import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import type {
  HookExecutionResult,
  HookInvocationContext,
  InstalledPluginRecord,
  LifecycleHookEvent,
  PluginContext,
  PluginCredentialsHandle,
  PluginDisposable,
  PluginDistribution,
  PluginHostBridge,
  PluginLogger,
  PluginManifest,
  PluginRealm,
  PluginUnmountReason,
  PrismuxPluginModule,
} from "@prismux/protocol";
import {
  DECLARATIVE_UI_MODE,
  DeclarativeAtomStore,
  assertJsonSafeProps,
  isDeclarativePanelSpecLike,
  validateDeclarativePanelSpec,
  validateDeclarativeUiTree,
  type DeclarativeActionInvocation,
  type DeclarativeAtomListener,
  type DeclarativeAtomStorage,
  type DeclarativeAtomValue,
  type DeclarativePanelHandlers,
  type DeclarativeUiNode,
  type DeclarativeUiPanelSpec,
  type JsonSafeRecord,
} from "./DeclarativeUi.js";
import { migrateLegacyPluginDataDir, resolvePluginDataDir } from "./pluginDataStorage.js";

export interface PluginResourceCounts {
  routes: number;
  hooks: number;
  panels: number;
  styles: number;
  timers: number;
  effects: number;
}

export type HttpRouteMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface RegisteredRouteEntry {
  key: string;
  pluginId: string;
  method: HttpRouteMethod;
  path: string;
  handler: unknown;
}

export type PluginHookHandler = (
  context: HookInvocationContext,
) => Promise<HookExecutionResult | void> | HookExecutionResult | void;

export interface RegisteredPluginHookEntry {
  id: string;
  pluginId: string;
  event: LifecycleHookEvent;
  handler: PluginHookHandler;
}

export interface RegisteredPanelEntry {
  pluginId: string;
  panelId: string;
  title: string;
  component?: unknown;
  ui?: typeof DECLARATIVE_UI_MODE;
}

export interface RegisteredDeclarativePanelEntry {
  pluginId: string;
  panelId: string;
  title: string;
  spec: DeclarativeUiPanelSpec;
  atoms: Readonly<Record<string, DeclarativeAtomValue>>;
}

export interface DeclarativePanelHandle {
  readonly panelId: string;
  getAtom(key: string): DeclarativeAtomValue | undefined;
  setAtom(key: string, value: DeclarativeAtomValue): void;
  getAtoms(): Record<string, DeclarativeAtomValue>;
  subscribeAtom(key: string, listener: DeclarativeAtomListener): () => void;
  updateTree(nextRoot: DeclarativeUiNode): void;
}

export interface DeclarativeRuntimeCounts {
  declarativePanels: number;
  atomSubscriptions: number;
  actionHandlers: number;
}

export interface RegisteredStyleEntry {
  key: string;
  pluginId: string;
  styleId: string;
  cssText: string;
}

export interface RegisteredTimerEntry {
  id: string;
  pluginId: string;
  kind: "interval" | "timeout" | "custom";
}

export interface CordisPluginContext extends PluginContext {
  registerStyle(styleId: string, cssText: string): void;
  registerDeclarativePanel(
    panelId: string,
    spec: DeclarativeUiPanelSpec,
    handlers?: DeclarativePanelHandlers,
  ): DeclarativePanelHandle;
  setInterval(fn: () => void, intervalMs: number): ReturnType<typeof setInterval>;
  setTimeout(fn: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  registerTimer(cancel: () => void, kind?: "interval" | "timeout" | "custom"): void;
}

export interface CordisPluginModule {
  manifest: PluginManifest;
  apply(ctx: CordisPluginContext): void | Promise<void>;
}

export interface CordisPluginHostAdapters {
  onRegisterRoute?: (entry: RegisteredRouteEntry) => (() => void) | void;
  onRegisterPanel?: (entry: RegisteredPanelEntry) => (() => void) | void;
  onRegisterDeclarativePanel?: (entry: RegisteredDeclarativePanelEntry) => (() => void) | void;
  onUpdateDeclarativePanel?: (entry: RegisteredDeclarativePanelEntry) => void;
  declarativeAtomStorage?: DeclarativeAtomStorage;
  onRegisterStyle?: (entry: RegisteredStyleEntry) => (() => void) | void;
  loggerFactory?: (pluginId: string, realm: PluginRealm) => PluginLogger;
  hostBridge?: PluginHostBridge;
  hostBridgeForPlugin?: (pluginId: string) => PluginHostBridge;
  revokeHostBridgeForPlugin?: (pluginId: string) => void;
  /** Load plugins in a worker thread with a proxied ctx (default false = in-process). */
  workerIsolation?: boolean;
  /** On macOS, run the plugin worker as a sandbox-exec confined child process (default true when workerIsolation is on). */
  pluginSandboxExec?: boolean;
  /** Extra host paths denied to sandboxed plugin workers (daemon data, master key, ...). */
  pluginSandboxDenyReadPaths?: string[];
  /** Per-plugin egress policy for the sandbox-exec profile (default "allow"). */
  pluginSandboxEgressForPlugin?: (pluginId: string) => "allow" | "localhost-only";
}

export interface CordisPluginHostOptions {
  adapters?: CordisPluginHostAdapters;
  /**
   * Persistent root directory for per-plugin user data (e.g. `~/.prismux/plugin-data`).
   * Physically separated from `record.installPath` (`~/.prismux/plugins/<pluginId>`) so
   * plugin upgrades never wipe configuration or runtime state.
   */
  pluginDataRoot?: string;
}

/**
 * Thrown when a plugin installed with `distribution: "managed"` attempts
 * an in-app runtime self-update instead of going through the host plugin center.
 */
export class ManagedPluginSelfUpdateError extends Error {
  readonly pluginId: string;
  readonly distribution: PluginDistribution;

  constructor(pluginId: string, distribution: PluginDistribution = "managed") {
    super(
      `Plugin "${pluginId}" is protected by managed single-write lock (distribution="${distribution}"); runtime in-app self-update is forbidden.`,
    );
    this.name = "ManagedPluginSelfUpdateError";
    this.pluginId = pluginId;
    this.distribution = distribution;
  }
}

/**
 * Enforces the managed single-write lock: managed plugins cannot self-update in-app.
 */
export function assertPluginSelfUpdateAllowed(
  record: Pick<InstalledPluginRecord, "distribution"> & {
    manifest: Pick<PluginManifest, "id">;
  },
): void {
  if (record.distribution === "managed") {
    throw new ManagedPluginSelfUpdateError(record.manifest.id, record.distribution);
  }
}

/**
 * LIFO disposable scope ensuring zero residual listeners, routes, panels, styles,
 * timers, or custom effects upon plugin unload or apply rollback.
 */
export class ReversibleEffectScope {
  private readonly disposables: PluginDisposable[] = [];
  private disposed = false;

  get size(): number {
    return this.disposables.length;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  add(disposable: PluginDisposable): void {
    if (this.disposed) {
      throw new Error("Cannot attach effect to an already disposed plugin scope.");
    }
    this.disposables.push(disposable);
  }

  async disposeAll(reason?: PluginUnmountReason): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const errors: unknown[] = [];

    while (this.disposables.length > 0) {
      const dispose = this.disposables.pop();
      if (dispose !== undefined) {
        try {
          await dispose(reason);
        } catch (error) {
          errors.push(error);
        }
      }
    }

    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(
        errors,
        `Multiple errors occurred while disposing plugin scope (${errors.length}).`,
      );
    }
  }
}

const SAFE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

interface DeclarativePanelRuntimeRecord {
  pluginId: string;
  panelId: string;
  title: string;
  spec: DeclarativeUiPanelSpec;
  atomStore: DeclarativeAtomStore;
  onAction?: (invocation: DeclarativeActionInvocation) => void | Promise<void>;
}

/**
 * Dual-realm (`daemon` / `ui`) reversible Cordis plugin host with real resource registries
 * and atomic LIFO cleanup on unmount, uninstall, or `apply()` failure rollback.
 */
const PLUGIN_WORKER_BOOTSTRAP_CODE = String.raw`
import { parentPort, workerData as threadWorkerData } from "node:worker_threads";
let sendMsg;
let workerData;
if (parentPort !== null) {
  sendMsg = (m) => parentPort.postMessage(m);
  workerData = threadWorkerData;
} else {
  sendMsg = (m) => { if (typeof process.send === "function") process.send(m); };
  workerData = await new Promise((resolve, reject) => {
    let buf = "";
    process.stdin.setEncoding("utf8");
    const onData = (chunk) => {
      buf += chunk;
      const idx = buf.indexOf("\n");
      if (idx >= 0) {
        process.stdin.off("data", onData);
        resolve(JSON.parse(buf.slice(0, idx)));
      }
    };
    process.stdin.on("data", onData);
    process.stdin.on("end", () => reject(new Error("plugin worker data channel closed")));
  });
}
const onMessage = parentPort !== null
  ? (fn) => parentPort.on("message", fn)
  : (fn) => process.on("message", fn);
const entryUrl = workerData.entryUrl;
const manifest = workerData.manifest;
const realm = workerData.realm;
const distribution = workerData.distribution;
const dataDir = workerData.dataDir;
const hostSnapshot = workerData.hostSnapshot ?? {};
let daemonUrlValue = hostSnapshot.daemonUrl;
let scopedTokenValue = hostSnapshot.scopedToken;
let nextId = 1;
let nextCallbackId = 1;
const pending = new Map();
const callbacks = new Map();
const disposers = [];

function callHost(op, payload) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    sendMsg({ kind: "call", id, op, payload });
  });
}
function fireHost(op, payload) {
  callHost(op, payload).catch(() => undefined);
}
function registerCallback(fn) {
  const id = "cb-" + String(nextCallbackId++);
  callbacks.set(id, fn);
  return id;
}
onMessage(async (msg) => {
  if (msg.kind === "result") {
    const entry = pending.get(msg.id);
    if (entry !== undefined) {
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.value);
      else entry.reject(new Error(msg.error ?? "host call failed"));
    }
    return;
  }
  if (msg.kind === "invoke") {
    const fn = callbacks.get(msg.callbackId);
    if (typeof fn !== "function") {
      sendMsg({ kind: "invokeResult", id: msg.id, ok: false, error: "callback unavailable" });
      return;
    }
    try {
      const value = await fn(...(msg.args ?? []));
      sendMsg({ kind: "invokeResult", id: msg.id, ok: true, value });
    } catch (error) {
      sendMsg({ kind: "invokeResult", id: msg.id, ok: false, error: String(error?.message ?? error) });
    }
    return;
  }
  if (msg.kind === "hostSnapshotUpdate") {
    if ("daemonUrl" in msg) daemonUrlValue = msg.daemonUrl;
    if ("scopedToken" in msg) scopedTokenValue = msg.scopedToken;
    return;
  }
  if (msg.kind === "dispose") {
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try { await disposers[i](msg.reason); } catch {}
    }
    sendMsg({ kind: "disposed" });
  }
});

const host = {};
if (hostSnapshot.hasDaemonUrlGetter === true || daemonUrlValue !== undefined) {
  host.getDaemonUrl = () => daemonUrlValue;
}
if (hostSnapshot.hasScopedTokenGetter === true || scopedTokenValue !== undefined) {
  host.getScopedDaemonToken = () => scopedTokenValue;
}
for (const method of hostSnapshot.asyncMethods ?? []) {
  host[method] = (...args) => callHost("hostMethod", { method, args });
}
if (hostSnapshot.hasRegisterQqOutboundHandlers === true) {
  host.registerQqOutboundHandlers = (handlers) => {
    const handlerIds = {};
    for (const [name, fn] of Object.entries(handlers ?? {})) {
      if (typeof fn === "function") handlerIds[name] = registerCallback(fn);
    }
    let disposed = false;
    let setId;
    callHost("registerQqOutboundHandlers", { handlerIds })
      .then((id) => { setId = id; if (disposed) fireHost("unregisterQqOutboundHandlers", { setId }); })
      .catch(() => undefined);
    return () => {
      disposed = true;
      if (setId !== undefined) fireHost("unregisterQqOutboundHandlers", { setId });
    };
  };
}

const credentials = {
  get: (key) => callHost("credentialsGet", { key }),
  set: (key, value) => callHost("credentialsSet", { key, value }),
  delete: (key) => callHost("credentialsDelete", { key }),
};
const logger = {
  info: (...args) => fireHost("log", { level: "info", args }),
  warn: (...args) => fireHost("log", { level: "warn", args }),
  error: (...args) => fireHost("log", { level: "error", args }),
};

const ctx = {
  manifest,
  realm,
  distribution,
  ...(dataDir !== undefined ? { dataDir } : {}),
  host,
  credentials,
  logger,
  effect: (disposable) => { disposers.push(disposable); },
  onHook: (event, handler) => {
    const callbackId = registerCallback(handler);
    fireHost("registerHook", { callbackId, event });
  },
  registerRoute: (method, path, handler) => {
    const callbackId = registerCallback(handler);
    fireHost("registerRoute", { callbackId, method, path });
  },
  registerPanel: (panelId, definition) => {
    fireHost("registerPanel", { panelId, definition });
  },
  registerStyle: (styleId, cssText) => {
    fireHost("registerStyle", { styleId, cssText });
  },
  registerDeclarativePanel: (panelId, spec, handlers) => {
    const handlerIds = {};
    for (const [name, fn] of Object.entries(handlers ?? {})) {
      if (typeof fn === "function") handlerIds[name] = registerCallback(fn);
    }
    fireHost("registerDeclarativePanel", { panelId, spec, handlerIds });
    return {
      panelId,
      getAtom: (key) => callHost("panelHandle", { panelId, op: "getAtom", args: [key] }),
      setAtom: (key, value) => { fireHost("panelHandle", { panelId, op: "setAtom", args: [key, value] }); },
      getAtoms: () => callHost("panelHandle", { panelId, op: "getAtoms", args: [] }),
      subscribeAtom: (key, listener) => {
        const callbackId = registerCallback(listener);
        let serverSubId;
        let unsubbed = false;
        callHost("panelSubscribe", { panelId, key, callbackId })
          .then((id) => { serverSubId = id; if (unsubbed) fireHost("panelUnsubscribe", { subId: id }); })
          .catch(() => undefined);
        return () => {
          unsubbed = true;
          if (serverSubId !== undefined) fireHost("panelUnsubscribe", { subId: serverSubId });
        };
      },
      updateTree: (nextRoot) => { fireHost("panelHandle", { panelId, op: "updateTree", args: [nextRoot] }); },
    };
  },
  setInterval: (fn, ms) => setInterval(fn, ms),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  registerTimer: (cancel) => { disposers.push(cancel); },
};

try {
  const mod = await import(entryUrl);
  const candidate =
    mod !== null && typeof mod === "object"
      ? mod.default && typeof mod.default.apply === "function"
        ? mod.default
        : mod
      : null;
  if (candidate === null || typeof candidate.apply !== "function") {
    throw new Error("Plugin entry does not export apply(ctx).");
  }
  await candidate.apply(ctx);
  sendMsg({ kind: "ready", manifestId: candidate.manifest?.id });
} catch (error) {
  sendMsg({ kind: "applyError", error: String(error?.message ?? error) });
}
`;

function escapeSbplString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildPluginSandboxProfile(options: {
  installPath?: string;
  dataDir?: string;
  pluginDataRoot?: string;
  denyReadPaths?: string[];
  egress?: "allow" | "localhost-only";
}): string {
  // SBPL matches canonical paths (e.g. /private/var/... on macOS), so resolve
  // symlinks the same way WorktreeSandbox does before emitting subpaths.
  const canonicalize = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const canonAll = (paths: string[]): string[] => paths.map(canonicalize);
  const denyReadRoots = canonAll([
    ...(options.pluginDataRoot !== undefined ? [options.pluginDataRoot] : []),
    ...(options.denyReadPaths ?? []),
    resolve(homedir(), ".ssh"),
  ]).filter((entry) => entry.trim().length > 0);
  const denyWriteRoots = canonAll([
    ...(options.installPath !== undefined ? [options.installPath] : []),
    ...(options.pluginDataRoot !== undefined ? [options.pluginDataRoot] : []),
    ...(options.denyReadPaths ?? []),
  ]).filter((entry) => entry.trim().length > 0);
  const lines: string[] = ["(version 1)", "(allow default)"];
  if (denyReadRoots.length > 0) {
    lines.push(
      `(deny file-read* ${denyReadRoots.map((root) => `(subpath "${escapeSbplString(root)}")`).join(" ")})`,
    );
  }
  if (options.dataDir !== undefined && options.dataDir.trim().length > 0) {
    lines.push(`(allow file-read* (subpath "${escapeSbplString(canonicalize(options.dataDir))}"))`);
  }
  if (denyWriteRoots.length > 0) {
    lines.push(
      `(deny file-write* ${denyWriteRoots.map((root) => `(subpath "${escapeSbplString(root)}")`).join(" ")})`,
    );
  }
  if (options.dataDir !== undefined && options.dataDir.trim().length > 0) {
    lines.push(
      `(allow file-write* (subpath "${escapeSbplString(canonicalize(options.dataDir))}"))`,
    );
  }
  if (options.egress === "localhost-only") {
    lines.push("(deny network-outbound)");
    lines.push(`(allow network-outbound (remote ip "localhost:*"))`);
  }
  return lines.join("\n");
}

export class CordisPluginHost {
  private readonly records = new Map<string, InstalledPluginRecord>();
  private readonly scopes = new Map<string, ReversibleEffectScope>();
  private readonly realm: PluginRealm;
  private readonly adapters: CordisPluginHostAdapters;
  private readonly pluginDataRoot: string | undefined;
  private readonly pluginWorkerPosters = new Map<string, (msg: unknown) => void>();

  private readonly routes = new Map<string, RegisteredRouteEntry>();
  private readonly hooks = new Map<string, RegisteredPluginHookEntry>();
  private readonly panels = new Map<string, RegisteredPanelEntry>();
  private readonly declarativePanels = new Map<string, DeclarativePanelRuntimeRecord>();
  private readonly styles = new Map<string, RegisteredStyleEntry>();
  private readonly timers = new Map<string, { entry: RegisteredTimerEntry; cancel: () => void }>();
  private readonly customEffects = new Map<string, Set<string>>();
  private readonly pluginLocks = new Map<string, Promise<void>>();

  private seqCounter = 0;

  private async withPluginLock<T>(pluginId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.pluginLocks.get(pluginId) ?? Promise.resolve();
    let release!: () => void;
    const currentGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => currentGate);
    this.pluginLocks.set(pluginId, tail);

    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (this.pluginLocks.get(pluginId) === tail) {
        this.pluginLocks.delete(pluginId);
      }
    }
  }

  constructor(realm: PluginRealm, options?: CordisPluginHostOptions) {
    this.realm = realm;
    this.adapters = options?.adapters ?? {};
    this.pluginDataRoot =
      options?.pluginDataRoot && options.pluginDataRoot.trim().length > 0
        ? resolve(options.pluginDataRoot)
        : undefined;
  }

  getPluginDataDir(pluginId: string, installPath?: string): string | undefined {
    return resolvePluginDataDir(pluginId, {
      pluginDataRoot: this.pluginDataRoot,
      installPath,
    });
  }

  getRealm(): PluginRealm {
    return this.realm;
  }

  listInstalled(): InstalledPluginRecord[] {
    return Array.from(this.records.values());
  }

  getRecord(pluginId: string): InstalledPluginRecord | undefined {
    return this.records.get(pluginId);
  }

  isMounted(pluginId: string): boolean {
    return this.scopes.has(pluginId);
  }

  getMountedPluginIds(): string[] {
    return Array.from(this.scopes.keys());
  }

  updatePluginHostSnapshot(
    pluginId: string,
    update: { daemonUrl?: string; scopedToken?: string },
  ): boolean {
    const post = this.pluginWorkerPosters.get(pluginId);
    if (post === undefined) {
      return false;
    }
    post({ kind: "hostSnapshotUpdate", ...update });
    return true;
  }

  getRoutes(): readonly RegisteredRouteEntry[] {
    return Array.from(this.routes.values());
  }

  getRoutesForPlugin(pluginId: string): readonly RegisteredRouteEntry[] {
    if (!this.isMounted(pluginId)) {
      return [];
    }
    return Array.from(this.routes.values()).filter((entry) => entry.pluginId === pluginId);
  }

  matchRoute(method: HttpRouteMethod, path: string): RegisteredRouteEntry | undefined {
    const entry = this.routes.get(`${method} ${path}`);
    if (entry === undefined || !this.isMounted(entry.pluginId)) {
      return undefined;
    }
    return entry;
  }

  getHooks(event?: LifecycleHookEvent): readonly RegisteredPluginHookEntry[] {
    const all = Array.from(this.hooks.values());
    if (event === undefined) {
      return all;
    }
    return all.filter((entry) => entry.event === event);
  }

  getPanels(): readonly RegisteredPanelEntry[] {
    return Array.from(this.panels.values());
  }

  private toDeclarativePanelEntry(
    record: DeclarativePanelRuntimeRecord,
  ): RegisteredDeclarativePanelEntry {
    return {
      pluginId: record.pluginId,
      panelId: record.panelId,
      title: record.title,
      spec: record.spec,
      atoms: record.atomStore.getSnapshot(),
    };
  }

  getDeclarativePanels(pluginId?: string): readonly RegisteredDeclarativePanelEntry[] {
    const out: RegisteredDeclarativePanelEntry[] = [];
    for (const record of this.declarativePanels.values()) {
      if (pluginId === undefined || record.pluginId === pluginId) {
        out.push(this.toDeclarativePanelEntry(record));
      }
    }
    return out;
  }

  getDeclarativePanel(panelId: string): RegisteredDeclarativePanelEntry | undefined {
    const record = this.declarativePanels.get(panelId);
    return record ? this.toDeclarativePanelEntry(record) : undefined;
  }

  getDeclarativePanelAtoms(panelId: string): Record<string, DeclarativeAtomValue> {
    const record = this.declarativePanels.get(panelId);
    if (!record) {
      throw new Error(`Declarative panel "${panelId}" is not registered.`);
    }
    return record.atomStore.getSnapshot();
  }

  setDeclarativePanelAtom(panelId: string, key: string, value: DeclarativeAtomValue): void {
    const record = this.declarativePanels.get(panelId);
    if (!record) {
      throw new Error(`Declarative panel "${panelId}" is not registered.`);
    }
    record.atomStore.set(key, value);
    this.adapters.onUpdateDeclarativePanel?.(this.toDeclarativePanelEntry(record));
  }

  async dispatchDeclarativeAction(
    panelId: string,
    actionId: string,
    payload?: JsonSafeRecord,
  ): Promise<void> {
    const record = this.declarativePanels.get(panelId);
    if (!record) {
      throw new Error(`Declarative panel "${panelId}" is not registered.`);
    }
    if (
      record.spec.actions &&
      record.spec.actions.length > 0 &&
      !record.spec.actions.some((item) => item.id === actionId)
    ) {
      throw new Error(`Declarative action "${actionId}" is not declared on panel "${panelId}".`);
    }
    const cleanPayload =
      payload !== undefined ? assertJsonSafeProps(payload, "$.action.payload") : undefined;
    if (record.onAction) {
      await record.onAction({
        panelId: record.panelId,
        pluginId: record.pluginId,
        actionId,
        ...(cleanPayload !== undefined ? { payload: cleanPayload } : {}),
        atomsSnapshot: record.atomStore.getSnapshot(),
      });
    }
  }

  getDeclarativeRuntimeCounts(pluginId?: string): DeclarativeRuntimeCounts {
    let declarativePanels = 0;
    let atomSubscriptions = 0;
    let actionHandlers = 0;
    for (const record of this.declarativePanels.values()) {
      if (pluginId !== undefined && record.pluginId !== pluginId) {
        continue;
      }
      declarativePanels += 1;
      atomSubscriptions += record.atomStore.getSubscriptionCount();
      if (record.onAction !== undefined) {
        actionHandlers += 1;
      }
    }
    return {
      declarativePanels,
      atomSubscriptions,
      actionHandlers,
    };
  }

  getStyles(): readonly RegisteredStyleEntry[] {
    return Array.from(this.styles.values());
  }

  async dispatchHook(context: HookInvocationContext): Promise<HookExecutionResult[]> {
    const matching = this.getHooks(context.event);
    const results: HookExecutionResult[] = [];
    for (const hook of matching) {
      const outcome = await hook.handler(context);
      if (outcome !== undefined) {
        results.push(outcome);
      }
    }
    return results;
  }

  getActiveResourceCounts(): PluginResourceCounts {
    let effects = 0;
    for (const set of this.customEffects.values()) {
      effects += set.size;
    }
    return {
      routes: this.routes.size,
      hooks: this.hooks.size,
      panels: this.panels.size,
      styles: this.styles.size,
      timers: this.timers.size,
      effects,
    };
  }

  getActiveResourceCountsForPlugin(pluginId: string): PluginResourceCounts {
    let routes = 0;
    for (const entry of this.routes.values()) {
      if (entry.pluginId === pluginId) routes += 1;
    }
    let hooks = 0;
    for (const entry of this.hooks.values()) {
      if (entry.pluginId === pluginId) hooks += 1;
    }
    let panels = 0;
    for (const entry of this.panels.values()) {
      if (entry.pluginId === pluginId) panels += 1;
    }
    let styles = 0;
    for (const entry of this.styles.values()) {
      if (entry.pluginId === pluginId) styles += 1;
    }
    let timers = 0;
    for (const entry of this.timers.values()) {
      if (entry.entry.pluginId === pluginId) timers += 1;
    }
    const effects = this.customEffects.get(pluginId)?.size ?? 0;

    return {
      routes,
      hooks,
      panels,
      styles,
      timers,
      effects,
    };
  }

  assertSelfUpdateAllowed(pluginId: string): void {
    const record = this.records.get(pluginId);
    if (record !== undefined) {
      assertPluginSelfUpdateAllowed(record);
    }
  }

  async mountPlugin(
    record: InstalledPluginRecord,
    module: PrismuxPluginModule | CordisPluginModule,
    credentials: PluginCredentialsHandle,
  ): Promise<void> {
    if (!this.validateManifest(record.manifest)) {
      throw new Error(`Invalid plugin manifest for "${record?.manifest?.id ?? "unknown"}".`);
    }
    if (record.manifest.id !== module.manifest.id) {
      throw new Error(
        `Plugin manifest ID mismatch: record="${record.manifest.id}", module="${module.manifest.id}".`,
      );
    }
    if (!record.manifest.realms.includes(this.realm)) {
      return;
    }

    const pluginId = record.manifest.id;
    return this.withPluginLock(pluginId, () =>
      this.mountPluginLocked(pluginId, record, credentials, async (pluginCtx) => {
        await module.apply(pluginCtx);
      }),
    );
  }

  isWorkerIsolationEnabled(): boolean {
    return this.adapters.workerIsolation === true;
  }

  async mountPluginFromEntry(
    record: InstalledPluginRecord,
    entryUrl: string,
    credentials: PluginCredentialsHandle,
  ): Promise<void> {
    if (!this.validateManifest(record.manifest)) {
      throw new Error(`Invalid plugin manifest for "${record?.manifest?.id ?? "unknown"}".`);
    }
    if (!record.manifest.realms.includes(this.realm)) {
      return;
    }
    const pluginId = record.manifest.id;
    return this.withPluginLock(pluginId, () =>
      this.mountPluginLocked(pluginId, record, credentials, (pluginCtx, scope) =>
        this.applyModuleInWorker(pluginCtx, scope, entryUrl, record.installPath),
      ),
    );
  }

  private async applyModuleInWorker(
    ctx: CordisPluginContext,
    scope: ReversibleEffectScope,
    entryUrl: string,
    installPath?: string,
  ): Promise<void> {
    const bridge = ctx.host;
    const syncGetterNames = new Set(["getDaemonUrl", "getDaemonToken", "getScopedDaemonToken"]);
    const hostSnapshot: Record<string, unknown> = {};
    const asyncMethods: string[] = [];
    if (bridge !== undefined) {
      const bridgeRecord = bridge as unknown as Record<string, unknown>;
      const snapshotGetter = (name: string, targetKey: string, hasKey: string): void => {
        const fn = bridgeRecord[name];
        if (typeof fn === "function") {
          hostSnapshot[hasKey] = true;
          const value = (fn as (this: unknown) => unknown).call(bridge);
          if (value !== undefined) hostSnapshot[targetKey] = value;
        }
      };
      snapshotGetter("getDaemonUrl", "daemonUrl", "hasDaemonUrlGetter");
      snapshotGetter("getScopedDaemonToken", "scopedToken", "hasScopedTokenGetter");
      // Deliberately no daemonToken snapshot: worker plugins only ever receive
      // the per-plugin scoped token, never the full daemon token.
      for (const [name, value] of Object.entries(bridgeRecord)) {
        if (
          typeof value === "function" &&
          !syncGetterNames.has(name) &&
          name !== "registerQqOutboundHandlers"
        ) {
          asyncMethods.push(name);
        }
      }
      hostSnapshot["asyncMethods"] = asyncMethods;
      hostSnapshot["hasRegisterQqOutboundHandlers"] =
        typeof bridgeRecord["registerQqOutboundHandlers"] === "function";
    }

    return new Promise<void>((resolveReady, rejectReady) => {
      const workerData = {
        entryUrl,
        manifest: ctx.manifest,
        realm: ctx.realm,
        distribution: ctx.distribution,
        dataDir: ctx.dataDir,
        hostSnapshot,
      };
      const useSandboxChild =
        process.platform === "darwin" &&
        this.adapters.pluginSandboxExec !== false &&
        existsSync("/usr/bin/sandbox-exec");
      let postToWorker: (msg: unknown) => void = () => undefined;
      let addMessageListener: (cb: (msg: unknown) => void) => () => void = () => () => undefined;
      let onWorkerError: ((cb: (error: Error) => void) => void) | undefined;
      let onWorkerExit:
        | ((cb: (code: number | null, signal: string | null) => void) => void)
        | undefined;
      let terminateWorker: () => Promise<void> = async () => undefined;

      if (useSandboxChild) {
        const profile = buildPluginSandboxProfile({
          installPath,
          dataDir: ctx.dataDir,
          pluginDataRoot: this.pluginDataRoot,
          denyReadPaths: this.adapters.pluginSandboxDenyReadPaths,
          egress: this.adapters.pluginSandboxEgressForPlugin?.(ctx.manifest.id) ?? "allow",
        });
        const cwdCandidate = ctx.dataDir ?? installPath;
        const child: ChildProcess = spawn(
          "/usr/bin/sandbox-exec",
          [
            "-p",
            profile,
            process.execPath,
            "--input-type=module",
            "--eval",
            PLUGIN_WORKER_BOOTSTRAP_CODE,
          ],
          {
            stdio: ["pipe", "pipe", "pipe", "ipc"],
            cwd:
              cwdCandidate !== undefined && existsSync(cwdCandidate) ? cwdCandidate : process.cwd(),
            env: {
              PATH: process.env["PATH"] ?? "/usr/bin:/bin",
              HOME: process.env["HOME"] ?? homedir(),
              TMPDIR: process.env["TMPDIR"],
              LANG: process.env["LANG"],
            },
          },
        );
        child.stdin?.write(`${JSON.stringify(workerData)}\n`);
        child.stdout?.on("data", () => undefined);
        child.stderr?.on("data", (chunk: Buffer) => {
          for (const line of String(chunk).split("\n")) {
            if (line.trim().length > 0) {
              ctx.logger.error(`[plugin:${ctx.manifest.id}] ${line}`);
            }
          }
        });
        postToWorker = (msg) => {
          if (child.connected) child.send(msg as never, () => undefined);
        };
        addMessageListener = (cb) => {
          child.on("message", cb);
          return () => child.off("message", cb);
        };
        onWorkerError = (cb) => {
          child.on("error", cb);
        };
        onWorkerExit = (cb) => {
          child.on("exit", (code, signal) => cb(code, signal));
        };
        terminateWorker = async () => {
          child.stdin?.destroy();
          if (child.exitCode !== null) return;
          child.kill("SIGTERM");
          const exited = new Promise<void>((done) => child.once("exit", () => done()));
          await Promise.race([
            exited,
            new Promise<void>((done) => {
              const timer = setTimeout(() => done(), 1_500);
              timer.unref?.();
            }),
          ]);
          if (child.exitCode === null) {
            child.kill("SIGKILL");
            await exited.catch(() => undefined);
          }
        };
      } else {
        const worker = new Worker(PLUGIN_WORKER_BOOTSTRAP_CODE, {
          eval: true,
          // @types/node in this workspace predates the `type` WorkerOption.
          ...({ type: "module" } as Record<string, unknown>),
          workerData,
        } as ConstructorParameters<typeof Worker>[1]);
        postToWorker = (msg) => worker.postMessage(msg);
        addMessageListener = (cb) => {
          worker.on("message", cb);
          return () => worker.off("message", cb);
        };
        onWorkerError = (cb) => {
          worker.on("error", cb);
        };
        onWorkerExit = (cb) => {
          worker.on("exit", (code) => cb(code, null));
        };
        terminateWorker = async () => {
          await worker.terminate().catch(() => undefined);
        };
      }
      this.pluginWorkerPosters.set(ctx.manifest.id, postToWorker);
      let settled = false;
      let hostSeq = 0;
      const pending = new Map<
        number,
        { resolve: (value: unknown) => void; reject: (error: Error) => void }
      >();
      const outboundDisposers = new Map<string, () => void>();
      const panelHandles = new Map<string, DeclarativePanelHandle>();
      const panelSubs = new Map<string, () => void>();

      const invokeWorker = (callbackId: string, args: unknown[]): Promise<unknown> =>
        new Promise((resolveInvoke, rejectInvoke) => {
          const id = ++hostSeq;
          pending.set(id, { resolve: resolveInvoke, reject: rejectInvoke });
          postToWorker({ kind: "invoke", id, callbackId, args });
        });
      const wrapCallback =
        (callbackId: string) =>
        async (...args: unknown[]) =>
          invokeWorker(callbackId, args);

      const dispatchCall = async (
        op: string,
        payload: Record<string, unknown>,
      ): Promise<unknown> => {
        switch (op) {
          case "hostMethod": {
            const method = String(payload["method"] ?? "");
            const fn = (bridge as unknown as Record<string, unknown> | undefined)?.[method];
            if (typeof fn !== "function") {
              throw new Error(`Host bridge method "${method}" is not available.`);
            }
            return await (fn as (...args: unknown[]) => unknown)(
              ...((payload["args"] as unknown[]) ?? []),
            );
          }
          case "credentialsGet":
            return ctx.credentials.get(String(payload["key"]));
          case "credentialsSet":
            await ctx.credentials.set(String(payload["key"]), String(payload["value"]));
            return null;
          case "credentialsDelete":
            await ctx.credentials.delete(String(payload["key"]));
            return null;
          case "log": {
            const level = String(payload["level"] ?? "info");
            const args = (payload["args"] as unknown[] | undefined) ?? [];
            const message = args
              .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
              .join(" ");
            if (level === "warn") ctx.logger.warn(message);
            else if (level === "error") ctx.logger.error(message);
            else ctx.logger.info(message);
            return null;
          }
          case "registerHook":
            ctx.onHook?.(
              payload["event"] as LifecycleHookEvent,
              wrapCallback(String(payload["callbackId"])) as never,
            );
            return null;
          case "registerRoute":
            ctx.registerRoute?.(
              payload["method"] as "GET",
              String(payload["path"]),
              async (body: unknown, meta?: unknown) => {
                const result = await invokeWorker(String(payload["callbackId"]), [body, meta]);
                if (
                  typeof result === "object" &&
                  result !== null &&
                  (result as { __binaryResponse?: unknown })["__binaryResponse"] === true &&
                  (result as { body?: unknown })["body"] instanceof Uint8Array
                ) {
                  return {
                    ...(result as Record<string, unknown>),
                    body: Buffer.from((result as { body: Uint8Array }).body),
                  };
                }
                return result;
              },
            );
            return null;
          case "registerPanel":
            ctx.registerPanel?.(
              String(payload["panelId"]),
              payload["definition"] as { title: string; component?: unknown },
            );
            return null;
          case "registerStyle":
            ctx.registerStyle?.(String(payload["styleId"]), String(payload["cssText"]));
            return null;
          case "registerDeclarativePanel": {
            const handlerIds = (payload["handlerIds"] ?? {}) as Record<string, unknown>;
            const handlers: Record<string, unknown> = {};
            for (const [name, callbackId] of Object.entries(handlerIds)) {
              handlers[name] = wrapCallback(String(callbackId));
            }
            const handle = ctx.registerDeclarativePanel?.(
              String(payload["panelId"]),
              payload["spec"] as never,
              handlers as never,
            );
            if (handle !== undefined) panelHandles.set(String(payload["panelId"]), handle);
            return null;
          }
          case "panelHandle": {
            const panelId = String(payload["panelId"]);
            const handle = panelHandles.get(panelId);
            if (handle === undefined) throw new Error(`Panel "${panelId}" handle unavailable.`);
            const handleOp = String(payload["op"] ?? "");
            const args = (payload["args"] as unknown[] | undefined) ?? [];
            if (handleOp === "getAtom") return handle.getAtom(String(args[0]));
            if (handleOp === "setAtom") {
              handle.setAtom(String(args[0]), args[1] as never);
              return null;
            }
            if (handleOp === "getAtoms") return handle.getAtoms();
            if (handleOp === "updateTree") {
              handle.updateTree(args[0] as never);
              return null;
            }
            throw new Error(`Unknown panel handle op "${handleOp}".`);
          }
          case "panelSubscribe": {
            const panelId = String(payload["panelId"]);
            const handle = panelHandles.get(panelId);
            if (handle === undefined) throw new Error(`Panel "${panelId}" handle unavailable.`);
            const subId = `sub-${++hostSeq}`;
            const unsubscribe = handle.subscribeAtom(
              String(payload["key"]),
              wrapCallback(String(payload["callbackId"])) as never,
            );
            panelSubs.set(subId, unsubscribe);
            return subId;
          }
          case "panelUnsubscribe": {
            const subId = String(payload["subId"]);
            panelSubs.get(subId)?.();
            panelSubs.delete(subId);
            return null;
          }
          case "registerQqOutboundHandlers": {
            const registerFn = bridge?.registerQqOutboundHandlers;
            if (typeof registerFn !== "function") {
              throw new Error('Host bridge method "registerQqOutboundHandlers" is not available.');
            }
            const handlerIds = (payload["handlerIds"] ?? {}) as Record<string, unknown>;
            const wrapped: Record<string, unknown> = {};
            for (const [name, callbackId] of Object.entries(handlerIds)) {
              wrapped[name] = wrapCallback(String(callbackId));
            }
            const disposer = registerFn(wrapped as never);
            const setId = `outbound-${++hostSeq}`;
            if (typeof disposer === "function") outboundDisposers.set(setId, disposer);
            return setId;
          }
          case "unregisterQqOutboundHandlers": {
            const setId = String(payload["setId"]);
            outboundDisposers.get(setId)?.();
            outboundDisposers.delete(setId);
            return null;
          }
          default:
            throw new Error(`Unknown plugin worker op "${op}".`);
        }
      };

      let messageQueue: Promise<void> = Promise.resolve();
      addMessageListener((msg: unknown) => {
        messageQueue = messageQueue
          .then(async () => {
            const record = msg as { kind?: unknown };
            if (record.kind === "ready") {
              if (!settled) {
                const manifestId = (msg as { manifestId?: unknown }).manifestId;
                if (manifestId !== undefined && manifestId !== ctx.manifest.id) {
                  settled = true;
                  rejectReady(
                    new Error(
                      `Plugin manifest ID mismatch: record="${ctx.manifest.id}", module="${String(manifestId)}".`,
                    ),
                  );
                  return;
                }
                settled = true;
                resolveReady();
              }
              return;
            }
            if (record.kind === "applyError") {
              if (!settled) {
                settled = true;
                rejectReady(
                  new Error(
                    String((msg as { error?: unknown }).error ?? "Plugin apply failed in worker."),
                  ),
                );
              }
              return;
            }
            if (record.kind === "invokeResult") {
              const id = Number((msg as { id?: unknown }).id);
              const pendingEntry = pending.get(id);
              if (pendingEntry !== undefined) {
                pending.delete(id);
                if ((msg as { ok?: unknown }).ok === true) {
                  pendingEntry.resolve((msg as { value?: unknown }).value);
                } else {
                  pendingEntry.reject(
                    new Error(
                      String((msg as { error?: unknown }).error ?? "worker callback failed"),
                    ),
                  );
                }
              }
              return;
            }
            if (record.kind === "call") {
              const call = msg as {
                id: number;
                op: string;
                payload?: Record<string, unknown>;
              };
              try {
                const value = await dispatchCall(call.op, call.payload ?? {});
                postToWorker({ kind: "result", id: call.id, ok: true, value });
              } catch (error) {
                postToWorker({
                  kind: "result",
                  id: call.id,
                  ok: false,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            }
          })
          .catch(() => undefined);
      });
      onWorkerError?.((error) => {
        if (!settled) {
          settled = true;
          rejectReady(error);
        } else {
          ctx.logger.error(`Plugin worker "${ctx.manifest.id}" error: ${error.message}`);
        }
      });
      onWorkerExit?.((code, signal) => {
        const failure = new Error(
          `Plugin worker "${ctx.manifest.id}" exited (${code ?? signal ?? "unknown"}).`,
        );
        for (const entry of pending.values()) entry.reject(failure);
        pending.clear();
        if (!settled) {
          settled = true;
          rejectReady(failure);
        }
      });

      scope.add(async () => {
        this.pluginWorkerPosters.delete(ctx.manifest.id);
        try {
          await new Promise<void>((resolveDone) => {
            const timer = setTimeout(() => resolveDone(), 5_000);
            timer.unref?.();
            let removeListener = (): void => undefined;
            const onMessage = (m: unknown) => {
              if ((m as { kind?: unknown }).kind === "disposed") {
                clearTimeout(timer);
                removeListener();
                resolveDone();
              }
            };
            removeListener = addMessageListener(onMessage);
            postToWorker({ kind: "dispose", reason: "unmount" });
          });
        } catch {
          // Worker may already be dead; termination below is the real cleanup.
        }
        await terminateWorker().catch(() => undefined);
      });
    });
  }

  private async mountPluginLocked(
    pluginId: string,
    record: InstalledPluginRecord,
    credentials: PluginCredentialsHandle,
    applyModule: (ctx: CordisPluginContext, scope: ReversibleEffectScope) => Promise<void>,
  ): Promise<void> {
    if (this.scopes.has(pluginId)) {
      await this.unmountPluginLocked(pluginId, "reload");
    }

    const scope = new ReversibleEffectScope();
    const pluginEffectSet = new Set<string>();
    this.customEffects.set(pluginId, pluginEffectSet);

    const nextSeq = (): string => {
      this.seqCounter += 1;
      return `${pluginId}#${this.seqCounter}`;
    };

    const logger: PluginLogger = this.adapters.loggerFactory?.(pluginId, this.realm) ?? {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };

    const registerTimerEntry = (kind: RegisteredTimerEntry["kind"], cancel: () => void): string => {
      const id = nextSeq();
      const entry: RegisteredTimerEntry = { id, pluginId, kind };
      this.timers.set(id, { entry, cancel });
      scope.add(() => {
        const active = this.timers.get(id);
        if (active !== undefined) {
          this.timers.delete(id);
          active.cancel();
        }
      });
      return id;
    };

    const resolvedDataDir = resolvePluginDataDir(pluginId, {
      pluginDataRoot: this.pluginDataRoot,
      installPath: record.installPath,
    });
    if (resolvedDataDir) {
      const shouldPrepareOnDisk =
        this.pluginDataRoot !== undefined ||
        (record.installPath !== undefined &&
          (existsSync(record.installPath) || existsSync(dirname(resolve(record.installPath)))));
      if (shouldPrepareOnDisk) {
        try {
          mkdirSync(resolvedDataDir, { recursive: true });
          migrateLegacyPluginDataDir({
            pluginId,
            targetDataDir: resolvedDataDir,
            installPath: record.installPath,
          });
        } catch {
          // Best-effort data directory initialization/migration should not break mount.
        }
      }
    }

    const resolvedHostBridge =
      this.adapters.hostBridgeForPlugin?.(pluginId) ?? this.adapters.hostBridge;
    const ctx: CordisPluginContext = {
      manifest: record.manifest,
      realm: this.realm,
      distribution: record.distribution,
      ...(resolvedDataDir ? { dataDir: resolvedDataDir } : {}),
      ...(resolvedHostBridge ? { host: resolvedHostBridge } : {}),
      credentials,
      logger,

      effect: (disposable: PluginDisposable): void => {
        const effectId = nextSeq();
        pluginEffectSet.add(effectId);
        scope.add(async (reason) => {
          pluginEffectSet.delete(effectId);
          await disposable(reason);
        });
      },

      onHook: (event, handler): void => {
        const id = nextSeq();
        const entry: RegisteredPluginHookEntry = {
          id,
          pluginId,
          event,
          handler,
        };
        this.hooks.set(id, entry);
        scope.add(() => {
          this.hooks.delete(id);
        });
      },

      registerRoute: (method, path, handler): void => {
        const key = `${method} ${path}`;
        if (this.routes.has(key)) {
          throw new Error(
            `Route "${key}" is already registered by plugin "${this.routes.get(key)!.pluginId}".`,
          );
        }
        const entry: RegisteredRouteEntry = {
          key,
          pluginId,
          method,
          path,
          handler,
        };
        this.routes.set(key, entry);
        const adapterCleanup = this.adapters.onRegisterRoute?.(entry);
        scope.add(() => {
          this.routes.delete(key);
          adapterCleanup?.();
        });
      },

      registerPanel: (panelId, definition): void => {
        const existing = this.panels.get(panelId);
        if (existing !== undefined) {
          throw new Error(
            `Panel "${panelId}" is already registered by plugin "${existing.pluginId}".`,
          );
        }
        let normalizedComponent = definition.component;
        let uiMode: typeof DECLARATIVE_UI_MODE | undefined;
        if (isDeclarativePanelSpecLike(definition.component)) {
          normalizedComponent = validateDeclarativePanelSpec(definition.component);
          uiMode = DECLARATIVE_UI_MODE;
        }
        const entry: RegisteredPanelEntry = {
          pluginId,
          panelId,
          title: definition.title,
          component: normalizedComponent,
          ...(uiMode !== undefined ? { ui: uiMode } : {}),
        };
        this.panels.set(panelId, entry);
        const adapterCleanup = this.adapters.onRegisterPanel?.(entry);
        scope.add(() => {
          this.panels.delete(panelId);
          adapterCleanup?.();
        });
      },

      registerDeclarativePanel: (panelId, rawSpec, handlers): DeclarativePanelHandle => {
        if (
          typeof panelId !== "string" ||
          panelId.trim().length === 0 ||
          panelId.includes("..") ||
          !SAFE_ID_PATTERN.test(panelId)
        ) {
          throw new Error(`Invalid declarative panel ID "${String(panelId)}".`);
        }
        const existing = this.panels.get(panelId) ?? this.declarativePanels.get(panelId);
        if (existing !== undefined) {
          throw new Error(
            `Panel "${panelId}" is already registered by plugin "${existing.pluginId}".`,
          );
        }

        const validatedSpec = validateDeclarativePanelSpec(rawSpec);
        const title = validatedSpec.title ?? panelId;
        const persistedInitial = this.adapters.declarativeAtomStorage?.load(pluginId, panelId);
        const atomStore = new DeclarativeAtomStore(
          validatedSpec.atoms,
          persistedInitial,
          this.adapters.declarativeAtomStorage
            ? (persisted) => {
                this.adapters.declarativeAtomStorage?.save(pluginId, panelId, persisted);
              }
            : undefined,
        );

        const runtimeRecord: DeclarativePanelRuntimeRecord = {
          pluginId,
          panelId,
          title,
          spec: validatedSpec,
          atomStore,
          ...(handlers?.onAction ? { onAction: handlers.onAction } : {}),
        };

        const panelEntry: RegisteredPanelEntry = {
          pluginId,
          panelId,
          title,
          ui: DECLARATIVE_UI_MODE,
          component: validatedSpec,
        };

        this.panels.set(panelId, panelEntry);
        this.declarativePanels.set(panelId, runtimeRecord);

        const panelAdapterCleanup = this.adapters.onRegisterPanel?.(panelEntry);
        const declarativeAdapterCleanup = this.adapters.onRegisterDeclarativePanel?.(
          this.toDeclarativePanelEntry(runtimeRecord),
        );

        // Register deterministic cleanup through ctx.effect() for zero residual state on unload.
        ctx.effect(() => {
          this.declarativePanels.delete(panelId);
          this.panels.delete(panelId);
          runtimeRecord.onAction = undefined;
          atomStore.dispose();
          declarativeAdapterCleanup?.();
          panelAdapterCleanup?.();
        });

        if (handlers?.onAtomChange) {
          const unsubscribeAll = atomStore.subscribeAll(handlers.onAtomChange);
          ctx.effect(() => {
            unsubscribeAll();
          });
        }

        return {
          panelId,
          getAtom: (key) => atomStore.get(key),
          setAtom: (key, value) => {
            atomStore.set(key, value);
            this.adapters.onUpdateDeclarativePanel?.(this.toDeclarativePanelEntry(runtimeRecord));
          },
          getAtoms: () => atomStore.getSnapshot(),
          subscribeAtom: (key, listener) => {
            let active = true;
            const unsubscribe = atomStore.subscribe(key, listener);
            const safeUnsub = () => {
              if (!active) return;
              active = false;
              unsubscribe();
            };
            ctx.effect(safeUnsub);
            return safeUnsub;
          },
          updateTree: (nextRoot) => {
            const validatedRoot = validateDeclarativeUiTree(nextRoot);
            const nextSpec: DeclarativeUiPanelSpec = {
              ...runtimeRecord.spec,
              root: validatedRoot,
            };
            const revalidatedSpec = validateDeclarativePanelSpec(nextSpec);
            runtimeRecord.spec = revalidatedSpec;
            panelEntry.component = revalidatedSpec;
            this.adapters.onUpdateDeclarativePanel?.(this.toDeclarativePanelEntry(runtimeRecord));
          },
        };
      },

      registerStyle: (styleId, cssText): void => {
        const key = `${pluginId}:${styleId}`;
        if (this.styles.has(key)) {
          throw new Error(`Style "${styleId}" is already registered by plugin "${pluginId}".`);
        }
        const entry: RegisteredStyleEntry = {
          key,
          pluginId,
          styleId,
          cssText,
        };
        this.styles.set(key, entry);
        const adapterCleanup = this.adapters.onRegisterStyle?.(entry);
        scope.add(() => {
          this.styles.delete(key);
          adapterCleanup?.();
        });
      },

      setInterval: (fn, intervalMs): ReturnType<typeof setInterval> => {
        const handle = globalThis.setInterval(fn, intervalMs);
        registerTimerEntry("interval", () => {
          globalThis.clearInterval(handle);
        });
        return handle;
      },

      setTimeout: (fn, delayMs): ReturnType<typeof setTimeout> => {
        let timerId = "";
        const handle = globalThis.setTimeout(() => {
          this.timers.delete(timerId);
          fn();
        }, delayMs);
        timerId = registerTimerEntry("timeout", () => {
          globalThis.clearTimeout(handle);
        });
        return handle;
      },

      registerTimer: (cancel, kind = "custom"): void => {
        registerTimerEntry(kind, cancel);
      },
    };

    this.records.set(pluginId, { ...record, enabled: true });
    this.scopes.set(pluginId, scope);

    try {
      await applyModule(ctx, scope);
    } catch (error) {
      try {
        await scope.disposeAll("reload");
      } catch {
        // Ensure original apply() failure is surfaced after full rollback attempt.
      } finally {
        this.scopes.delete(pluginId);
        this.customEffects.delete(pluginId);
        this.records.set(pluginId, { ...record, enabled: false });
      }
      throw error;
    }
  }

  async unmountPlugin(
    pluginId: string,
    options?: { readonly reason?: PluginUnmountReason },
  ): Promise<void> {
    return this.withPluginLock(pluginId, () => this.unmountPluginLocked(pluginId, options?.reason));
  }

  private async unmountPluginLocked(pluginId: string, reason?: PluginUnmountReason): Promise<void> {
    const scope = this.scopes.get(pluginId);
    try {
      if (scope !== undefined) {
        await scope.disposeAll(reason);
      }
    } finally {
      try {
        this.adapters.revokeHostBridgeForPlugin?.(pluginId);
      } catch {
        // Revocation is best-effort; unmount must not fail because of it.
      }
      this.scopes.delete(pluginId);
      this.customEffects.delete(pluginId);
      const existing = this.records.get(pluginId);
      if (existing !== undefined) {
        this.records.set(pluginId, { ...existing, enabled: false });
      }
    }
  }

  async uninstallPlugin(pluginId: string): Promise<void> {
    return this.withPluginLock(pluginId, async () => {
      await this.unmountPluginLocked(pluginId, "uninstall");
      this.records.delete(pluginId);
    });
  }

  validateManifest(manifest: PluginManifest): boolean {
    if (typeof manifest !== "object" || manifest === null) {
      return false;
    }
    if (
      typeof manifest.id !== "string" ||
      manifest.id.trim().length === 0 ||
      manifest.id.includes("..") ||
      !SAFE_ID_PATTERN.test(manifest.id)
    ) {
      return false;
    }
    if (typeof manifest.version !== "string" || manifest.version.trim().length === 0) {
      return false;
    }
    if (!Array.isArray(manifest.realms) || manifest.realms.length === 0) {
      return false;
    }
    if (!Array.isArray(manifest.permissions)) {
      return false;
    }
    const uiMode = (manifest as PluginManifest & { ui?: unknown }).ui;
    if (uiMode !== undefined && uiMode !== DECLARATIVE_UI_MODE) {
      return false;
    }
    return typeof manifest.modelVisible === "boolean";
  }
}
