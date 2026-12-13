// @effect-diagnostics-next-line nodeBuiltinImport:off - Daemon supervision spawns and reaps a local child process directly via node:child_process.
import * as NodeChildProcess from "node:child_process";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import type * as Electron from "electron";
import type { PrismuxDaemonInfo } from "@prismux/core-contracts";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import * as NetService from "@prismux/core-shared/Net";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import {
  buildHostMetricsPayload,
  HOST_METRICS_WARMUP_DELAY,
  postHostMetricsToDaemon,
  resolveHostMetricsCadence,
  shouldWakeHostMetricsReporter,
  type HostMetricsActivityState,
} from "./PrismuxHostMetricsReporter.ts";

class PrismuxDaemonSpawnError extends Schema.TaggedError<PrismuxDaemonSpawnError>()(
  "PrismuxDaemonSpawnError",
  {
    entryPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to spawn Prismux daemon at ${this.entryPath}.`;
  }
}

const DAEMON_HOST = "127.0.0.1";
const DAEMON_HEALTH_ATTEMPTS = 200;
const DAEMON_HEALTH_POLL_INTERVAL = Duration.millis(50);
const DAEMON_HEALTH_REQUEST_TIMEOUT = Duration.seconds(1);
const DAEMON_STOP_GRACE_MS = 2_500;
const STDERR_TAIL_MAX_CHARS = 2_048;

const { logInfo: logDaemonInfo, logWarning: logDaemonWarning } =
  makeComponentLogger("prismux-daemon");

export function normalizeCoreWebSocketUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:") {
      parsed.protocol = "ws:";
    } else if (parsed.protocol === "https:") {
      parsed.protocol = "wss:";
    }
    if (parsed.pathname === "" || parsed.pathname === "/") {
      parsed.pathname = "/ws";
    }
    return parsed.href;
  } catch {
    return trimmed;
  }
}

export function normalizeCoreHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "ws:") {
      parsed.protocol = "http:";
    } else if (parsed.protocol === "wss:") {
      parsed.protocol = "https:";
    }
    if (parsed.pathname === "/ws" || parsed.pathname === "/rpc") {
      parsed.pathname = "/";
    }
    return parsed.origin;
  } catch {
    return trimmed;
  }
}

export function resolvePrismuxDaemonCwd(input: {
  readonly isPackaged: boolean;
  readonly homeDirectory?: string | undefined;
  readonly entryPath: string;
  readonly dirname: (path: string) => string;
}): string {
  // 打包态严禁将工作目录设为安装目录（如 resources\prismux-daemon），
  // 否则守护进程派生的脱离式子进程（如 WSL wslhost.exe）会长期持有该子目录句柄，
  // 导致 Windows NSIS 覆盖安装时 CopyFiles (SHFileOperationW) 返回 0x7C 失败。
  if (input.isPackaged) {
    const home = input.homeDirectory?.trim();
    if (home && home.length > 0) {
      return home;
    }
  }
  return input.dirname(input.entryPath);
}

export function buildPrismuxDaemonChildEnv(input: {
  readonly hostEnv: NodeJS.ProcessEnv;
  readonly catalogPath: string;
  readonly mainPid: number;
  readonly resourcesPath?: string | undefined;
  readonly coreServerPid?: number | undefined;
  readonly coreHttpUrl?: string | undefined;
  readonly coreWsUrl?: string | undefined;
  readonly authToken?: string | undefined;
  readonly coreToken?: string | undefined;
}): NodeJS.ProcessEnv {
  const normalizedHttpUrl = input.coreHttpUrl
    ? normalizeCoreHttpUrl(input.coreHttpUrl)
    : input.coreWsUrl
      ? normalizeCoreHttpUrl(input.coreWsUrl)
      : undefined;
  const validCorePid =
    typeof input.coreServerPid === "number" &&
    Number.isInteger(input.coreServerPid) &&
    input.coreServerPid > 0
      ? input.coreServerPid
      : undefined;
  const trimmedResourcesPath = input.resourcesPath?.trim();
  const trimmedAuthToken = input.authToken?.trim();
  const trimmedCoreToken = input.coreToken?.trim();
  const env: NodeJS.ProcessEnv = {
    ...input.hostEnv,
    ELECTRON_RUN_AS_NODE: "1",
    PRISMUX_CATALOG_PATH: input.catalogPath,
    PRISMUX_MAIN_PID: String(input.mainPid),
    ...(trimmedResourcesPath && trimmedResourcesPath.length > 0
      ? { PRISMUX_RESOURCES_PATH: trimmedResourcesPath }
      : {}),
    ...(validCorePid !== undefined ? { PRISMUX_CORE_SERVER_PID: String(validCorePid) } : {}),
    ...(normalizedHttpUrl
      ? {
          PRISMUX_CORE_SERVER_URL: normalizedHttpUrl,
          PRISMUX_SERVER_URL: normalizedHttpUrl,
        }
      : {}),
  };
  // Tokens travel via child env only, never argv (world-readable in process listings).
  // Inherited host values are dropped unless explicitly re-issued for this child.
  if (trimmedAuthToken) {
    env["PRISMUX_DAEMON_AUTH_TOKEN"] = trimmedAuthToken;
  } else {
    delete env["PRISMUX_DAEMON_AUTH_TOKEN"];
  }
  if (trimmedCoreToken) {
    env["PRISMUX_CORE_TOKEN"] = trimmedCoreToken;
  } else {
    delete env["PRISMUX_CORE_TOKEN"];
  }
  return env;
}

function appendTailBuffer(current: string, chunk: string, maxChars: number): string {
  const combined = current + chunk;
  return combined.length <= maxChars ? combined : combined.slice(combined.length - maxChars);
}

export interface PrismuxDaemonStartInput {
  readonly coreUrl?: string | undefined;
  readonly coreHttpUrl?: string | undefined;
  readonly coreToken?: string | undefined;
}

interface PrismuxDaemonState {
  readonly child: NodeChildProcess.ChildProcess | null;
  readonly baseUrl: string;
  readonly token: string;
  readonly ready: boolean;
  readonly stopping: boolean;
}

const INITIAL_DAEMON_STATE: PrismuxDaemonState = {
  child: null,
  baseUrl: "",
  token: "",
  ready: false,
  stopping: false,
};

export class PrismuxDaemonService extends Context.Service<
  PrismuxDaemonService,
  {
    readonly start: (input?: PrismuxDaemonStartInput) => Effect.Effect<void>;
    readonly stop: Effect.Effect<void>;
    readonly getInfo: Effect.Effect<PrismuxDaemonInfo>;
    readonly setCoreToken?: (coreToken: string) => Effect.Effect<void>;
  }
>()("@prismux/desktop/prismux/PrismuxDaemonService") {}

function forceKillProcessTree(pid: number, platform: NodeJS.Platform): void {
  if (platform === "win32") {
    try {
      const killer = NodeChildProcess.spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.unref();
    } catch {
      // Fall through to direct signal below.
    }
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Process already exited.
  }
}

function waitForChildExit(child: NodeChildProcess.ChildProcess): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(Effect.void);
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      child.off("exit", onExit);
      child.off("error", onExit);
      resume(Effect.void);
    };

    const onExit = () => finish();
    child.once("exit", onExit);
    child.once("error", onExit);

    return Effect.sync(() => {
      child.off("exit", onExit);
      child.off("error", onExit);
    });
  });
}

const terminateChildProcess = Effect.fn("PrismuxDaemonService.terminateChildProcess")(function* (
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const signalSent = yield* Effect.sync(() => {
    try {
      child.kill("SIGTERM");
      return true;
    } catch {
      return false;
    }
  });
  if (!signalSent) {
    if (child.pid !== undefined) {
      forceKillProcessTree(child.pid, platform);
    }
    return;
  }
  const exited = yield* waitForChildExit(child).pipe(
    Effect.as(true),
    Effect.timeoutOrElse({
      duration: Duration.millis(DAEMON_STOP_GRACE_MS),
      orElse: () => Effect.succeed(false),
    }),
  );
  if (!exited && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
    forceKillProcessTree(child.pid, platform);
  }
});

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const net = yield* NetService.NetService;
  const random = yield* SecureRandom.SecureRandom;
  const httpClient = yield* HttpClient.HttpClient;
  const executablePath = yield* HostProcess.ExecutablePath;
  const hostEnv = yield* HostProcess.Environment;
  const electronAppOption = yield* Effect.serviceOption(ElectronApp.ElectronApp);
  const electronWindowOption = yield* Effect.serviceOption(ElectronWindow.ElectronWindow);
  const powerMonitorOption = yield* Effect.serviceOption(ElectronPowerMonitor.ElectronPowerMonitor);
  const backendPoolOption = yield* Effect.serviceOption(DesktopBackendPool.DesktopBackendPool);

  const stateRef = yield* Ref.make<PrismuxDaemonState>(INITIAL_DAEMON_STATE);
  const pendingCoreTokenRef = yield* Ref.make<string | null>(null);
  const lifecycleMutex = yield* Semaphore.make(1);
  const metricsReporterHandle = yield* FiberHandle.make<void>();
  let activityState: HostMetricsActivityState = {
    windowVisible: true,
    windowFocused: true,
    systemLocked: false,
    systemSuspended: false,
  };
  const activityWakeQueue = yield* Queue.sliding<void>(1);
  const runtimeContext = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(runtimeContext);

  let hasObservedMainWindow = false;
  const attachedWindows = new WeakSet<Electron.BrowserWindow>();
  const windowListenerCleanups = new Map<Electron.BrowserWindow, () => void>();

  const updateActivityState = (
    update: (current: HostMetricsActivityState) => HostMetricsActivityState,
  ): void => {
    const previous = activityState;
    const next = update(previous);
    if (
      previous.windowVisible === next.windowVisible &&
      previous.windowFocused === next.windowFocused &&
      previous.systemLocked === next.systemLocked &&
      previous.systemSuspended === next.systemSuspended
    ) {
      return;
    }
    activityState = next;
    if (
      shouldWakeHostMetricsReporter(
        resolveHostMetricsCadence(previous),
        resolveHostMetricsCadence(next),
      )
    ) {
      Queue.offerUnsafe(activityWakeQueue, undefined);
    }
  };

  const readWindowActivity = (
    window: Electron.BrowserWindow | null,
  ): Pick<HostMetricsActivityState, "windowVisible" | "windowFocused"> => {
    if (window !== null) {
      try {
        if (!window.isDestroyed()) {
          hasObservedMainWindow = true;
          const windowVisible = window.isVisible() && !window.isMinimized();
          const windowFocused = windowVisible && window.isFocused();
          return { windowVisible, windowFocused };
        }
      } catch {
        // Fall through if the window was destroyed concurrently.
      }
    }
    // Before the first main window is created at boot, keep background visibility so warmup works.
    // Once a window has existed and is closed/hidden to tray, pause polling completely.
    return hasObservedMainWindow
      ? { windowVisible: false, windowFocused: false }
      : { windowVisible: true, windowFocused: false };
  };

  const attachWindowListeners = (window: Electron.BrowserWindow): void => {
    if (attachedWindows.has(window)) {
      return;
    }
    try {
      if (window.isDestroyed()) {
        return;
      }
    } catch {
      return;
    }
    attachedWindows.add(window);
    hasObservedMainWindow = true;
    const events = ["minimize", "restore", "hide", "show", "focus", "blur"] as const;
    const syncThisWindow = () => {
      const nextWindow = readWindowActivity(window);
      updateActivityState((current) => ({ ...current, ...nextWindow }));
    };
    const cleanup = () => {
      if (!windowListenerCleanups.delete(window)) {
        return;
      }
      attachedWindows.delete(window);
      try {
        if (window.isDestroyed()) return;
        for (const eventName of events) {
          window.removeListener(eventName as any, syncThisWindow);
        }
        window.removeListener("closed", onClosed);
      } catch {
        // Ignore cleanup errors during window teardown.
      }
    };
    const onClosed = () => {
      cleanup();
      updateActivityState((current) => ({
        ...current,
        windowVisible: false,
        windowFocused: false,
      }));
    };
    for (const eventName of events) {
      window.on(eventName as any, syncThisWindow);
    }
    window.on("closed", onClosed);
    windowListenerCleanups.set(window, cleanup);
    syncThisWindow();
  };

  const syncActivityFromCurrentWindow: Effect.Effect<HostMetricsActivityState> = Effect.gen(
    function* () {
      if (Option.isSome(electronWindowOption)) {
        const currentWindow = yield* electronWindowOption.value.currentMainOrFirst.pipe(
          Effect.orElseSucceed(() => Option.none<Electron.BrowserWindow>()),
        );
        if (Option.isSome(currentWindow)) {
          attachWindowListeners(currentWindow.value);
          const nextWindow = readWindowActivity(currentWindow.value);
          updateActivityState((current) => ({ ...current, ...nextWindow }));
        } else if (hasObservedMainWindow) {
          updateActivityState((current) => ({
            ...current,
            windowVisible: false,
            windowFocused: false,
          }));
        }
      }
      return activityState;
    },
  );

  if (Option.isSome(powerMonitorOption)) {
    const powerMonitor = powerMonitorOption.value;
    yield* Effect.all(
      [
        powerMonitor.onSimpleEvent("lock-screen", () =>
          updateActivityState((current) => ({ ...current, systemLocked: true })),
        ),
        powerMonitor.onSimpleEvent("unlock-screen", () =>
          updateActivityState((current) => ({ ...current, systemLocked: false })),
        ),
        powerMonitor.onSimpleEvent("suspend", () =>
          updateActivityState((current) => ({ ...current, systemSuspended: true })),
        ),
        powerMonitor.onSimpleEvent("resume", () =>
          updateActivityState((current) => ({ ...current, systemSuspended: false })),
        ),
      ],
      { concurrency: "unbounded" },
    );
  }

  if (Option.isSome(electronAppOption)) {
    const electronApp = electronAppOption.value;
    yield* Effect.all(
      [
        electronApp.on("browser-window-created", (_event: unknown, window: unknown) => {
          if (window && typeof window === "object" && "on" in window && "isDestroyed" in window) {
            attachWindowListeners(window as Electron.BrowserWindow);
          }
        }),
        electronApp.on("browser-window-focus", (_event: unknown, window: unknown) => {
          if (window && typeof window === "object" && "on" in window && "isDestroyed" in window) {
            attachWindowListeners(window as Electron.BrowserWindow);
            const nextWindow = readWindowActivity(window as Electron.BrowserWindow);
            updateActivityState((current) => ({ ...current, ...nextWindow }));
          }
        }),
        electronApp.on("browser-window-blur", (_event: unknown, window: unknown) => {
          if (window && typeof window === "object" && "on" in window && "isDestroyed" in window) {
            const nextWindow = readWindowActivity(window as Electron.BrowserWindow);
            updateActivityState((current) => ({ ...current, ...nextWindow }));
          }
        }),
      ],
      { concurrency: "unbounded" },
    );
  }

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const cleanup of windowListenerCleanups.values()) {
        cleanup();
      }
      windowListenerCleanups.clear();
    }),
  );

  const readPrimaryBackendSnapshot = Option.match(backendPoolOption, {
    onNone: () => Effect.succeed(null),
    onSome: (pool) =>
      pool.primary.pipe(
        Effect.flatMap((primary) => primary.snapshot),
        Effect.orElseSucceed(() => null),
      ),
  });

  const pushHostMetricsOnce =
    /* Periodic host metrics loop; avoid a span per telemetry tick. */
    Effect.fnUntraced(function* (baseUrl: string, token: string, coreHttpUrl: string | undefined) {
      const metrics = yield* Option.match(electronAppOption, {
        onNone: () => Effect.succeed([] as const),
        onSome: (electronApp) =>
          electronApp.getAppMetrics.pipe(Effect.orElseSucceed(() => [] as const)),
      });
      const backendSnapshot = yield* readPrimaryBackendSnapshot;
      if (metrics.length === 0 && backendSnapshot === null) {
        return false;
      }
      const collectedAt = yield* Clock.currentTimeMillis;
      const payload = buildHostMetricsPayload({
        metrics,
        mainPid: process.pid,
        collectedAt,
        coreBackendSnapshot: backendSnapshot,
        coreHttpUrl: coreHttpUrl ?? null,
      });
      return yield* postHostMetricsToDaemon({
        baseUrl,
        token,
        payload,
        httpClient,
      });
    });

  const startHostMetricsReporter = (
    child: NodeChildProcess.ChildProcess,
    baseUrl: string,
    token: string,
    coreHttpUrl: string | undefined,
  ): Effect.Effect<void> => {
    if (Option.isNone(electronAppOption) && Option.isNone(backendPoolOption)) {
      return Effect.void;
    }
    const isActive = Ref.get(stateRef).pipe(
      Effect.map(
        (state) =>
          state.child === child &&
          state.ready &&
          !state.stopping &&
          child.exitCode === null &&
          child.signalCode === null,
      ),
    );
    const loop = Effect.gen(function* () {
      // Immediate first push delivers Electron memory & T3 Server PID within <100ms,
      // and primes Electron app.getAppMetrics() CPU interval.
      yield* pushHostMetricsOnce(baseUrl, token, coreHttpUrl);
      // Short follow-up push (300ms) yields real non-zero CPU% deltas on startup.
      yield* Effect.sleep(HOST_METRICS_WARMUP_DELAY);
      while (yield* isActive) {
        const activity = yield* syncActivityFromCurrentWindow;
        const cadence = resolveHostMetricsCadence(activity);
        if (cadence.mode === "paused") {
          // Completely pause polling while minimized, hidden, locked, or suspended.
          yield* Queue.take(activityWakeQueue);
          continue;
        }
        yield* pushHostMetricsOnce(baseUrl, token, coreHttpUrl);
        // @effect-diagnostics-next-line raceFirstWithSleepToTimeout:off - races window/power wakeups against the active/background cadence interval.
        yield* Effect.raceFirst(Queue.take(activityWakeQueue), Effect.sleep(cadence.interval));
      }
    }).pipe(Effect.ignore);

    return FiberHandle.run(metricsReporterHandle, loop).pipe(Effect.asVoid);
  };

  const resolveEntryPath = Effect.gen(function* () {
    const candidates = environment.isPackaged
      ? [
          environment.path.join(environment.resourcesPath, "prismux-daemon", "cli.js"),
          environment.path.join(environment.resourcesPath, "prismux-daemon", "dist", "cli.js"),
        ]
      : [
          environment.path.resolve(environment.rootDir, "apps/daemon/dist/cli.js"),
          environment.path.resolve(environment.dirname, "../../../apps/daemon/dist/cli.js"),
        ];

    for (const candidate of candidates) {
      const exists = yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
      if (exists) {
        return Option.some(candidate);
      }
    }
    return Option.none<string>();
  });

  const probeHealth = (baseUrl: string) =>
    httpClient.get(new URL("/health", baseUrl)).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout(DAEMON_HEALTH_REQUEST_TIMEOUT),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  const waitForDaemonHealth = Effect.fn("PrismuxDaemonService.waitForDaemonHealth")(function* (
    baseUrl: string,
    child: NodeChildProcess.ChildProcess,
  ) {
    for (let attempt = 0; attempt < DAEMON_HEALTH_ATTEMPTS; attempt += 1) {
      if (child.exitCode !== null || child.signalCode !== null) {
        return false;
      }
      const ok = yield* probeHealth(baseUrl);
      if (ok) {
        return true;
      }
      yield* Effect.sleep(DAEMON_HEALTH_POLL_INTERVAL);
    }
    return false;
  });

  const stop = lifecycleMutex.withPermits(1)(
    Effect.gen(function* () {
      yield* FiberHandle.clear(metricsReporterHandle);
      const current = yield* Ref.getAndUpdate(stateRef, (state) => ({
        ...state,
        child: null,
        ready: false,
        stopping: true,
      }));
      if (current.child === null) {
        return;
      }
      yield* logDaemonInfo("stopping prismux daemon", {
        pid: current.child.pid ?? null,
        baseUrl: current.baseUrl,
      });
      yield* terminateChildProcess(current.child, environment.platform);
    }),
  );

  const pushCoreTokenToDaemon = Effect.fn("PrismuxDaemonService.pushCoreTokenToDaemon")(function* (
    baseUrl: string,
    daemonToken: string,
    coreToken: string,
  ) {
    const trimmed = coreToken.trim();
    if (trimmed.length === 0 || baseUrl.length === 0 || daemonToken.length === 0) {
      return;
    }
    yield* HttpClientRequest.post(`${baseUrl}/v1/internal/core-token`).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${daemonToken}`),
      HttpClientRequest.bodyJson({ coreToken: trimmed }),
      Effect.flatMap((req) => httpClient.execute(req)),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout(Duration.seconds(3)),
      Effect.asVoid,
      Effect.catchCause((cause) =>
        logDaemonWarning("failed to push signed core token to prismux daemon", {
          cause: String(cause),
        }),
      ),
    );
  });

  const start = Effect.fn("desktop.prismux.daemon.start")(function* (
    input?: PrismuxDaemonStartInput,
  ) {
    yield* lifecycleMutex.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(stateRef);
        if (
          current.child !== null &&
          current.child.exitCode === null &&
          current.child.signalCode === null
        ) {
          return;
        }

        const entryOption = yield* resolveEntryPath;
        if (Option.isNone(entryOption)) {
          yield* logDaemonWarning("prismux daemon entry not found; continuing without daemon", {
            isPackaged: environment.isPackaged,
            resourcesPath: environment.resourcesPath,
            rootDir: environment.rootDir,
          });
          return;
        }
        const entryPath = entryOption.value;

        const preReserved = DesktopBackendManager.getLoopbackDaemonCredentials();
        const preReservedPort =
          preReserved !== null ? Number.parseInt(new URL(preReserved.url).port, 10) : Number.NaN;
        let port: number;
        let token: string;
        if (
          preReserved !== null &&
          Number.isInteger(preReservedPort) &&
          preReservedPort > 0 &&
          preReservedPort <= 65535 &&
          preReserved.token.length > 0
        ) {
          port = preReservedPort;
          token = preReserved.token;
        } else {
          const portResult = yield* net.reserveLoopbackPort(DAEMON_HOST).pipe(Effect.option);
          if (Option.isNone(portResult)) {
            yield* logDaemonWarning("failed to reserve loopback port for prismux daemon");
            return;
          }
          port = portResult.value;
          const tokenBytes = yield* random.randomBytes(32);
          token = Hex.encode(tokenBytes);
        }
        const baseUrl = `http://${DAEMON_HOST}:${port}`;

        const args: string[] = [
          entryPath,
          "start",
          "--headless",
          "--host",
          DAEMON_HOST,
          "--port",
          String(port),
        ];
        const normalizedCoreUrl = input?.coreUrl
          ? normalizeCoreWebSocketUrl(input.coreUrl)
          : input?.coreHttpUrl
            ? normalizeCoreWebSocketUrl(input.coreHttpUrl)
            : undefined;
        const normalizedCoreHttpUrl = input?.coreHttpUrl
          ? normalizeCoreHttpUrl(input.coreHttpUrl)
          : input?.coreUrl
            ? normalizeCoreHttpUrl(input.coreUrl)
            : undefined;
        if (normalizedCoreUrl) {
          args.push("--prismux-url", normalizedCoreUrl);
        }

        const catalogPath = environment.isPackaged
          ? environment.path.join(
              environment.resourcesPath,
              "prismux-daemon",
              "catalog",
              "official.json",
            )
          : environment.path.resolve(environment.rootDir, "plugins-official/catalog/official.json");

        const initialBackendSnapshot = yield* readPrimaryBackendSnapshot;
        const initialCorePid =
          initialBackendSnapshot !== null
            ? Option.getOrUndefined(initialBackendSnapshot.activePid)
            : undefined;

        // Only set ELECTRON_RUN_AS_NODE on the isolated daemon child env; never mutate parent process.env.
        const childEnv = buildPrismuxDaemonChildEnv({
          hostEnv,
          catalogPath,
          mainPid: process.pid,
          resourcesPath: environment.isPackaged ? environment.resourcesPath : undefined,
          coreServerPid: initialCorePid,
          coreHttpUrl: normalizedCoreHttpUrl,
          coreWsUrl: normalizedCoreUrl,
          authToken: token,
          coreToken: input?.coreToken,
        });

        const daemonCwd = resolvePrismuxDaemonCwd({
          isPackaged: environment.isPackaged,
          homeDirectory: environment.homeDirectory,
          entryPath,
          dirname: environment.path.dirname,
        });

        const child = yield* Effect.try({
          try: () =>
            NodeChildProcess.spawn(executablePath, args, {
              cwd: daemonCwd,
              env: childEnv,
              stdio: ["ignore", "pipe", "pipe"],
              windowsHide: true,
            }),
          catch: (cause) => new PrismuxDaemonSpawnError({ entryPath, cause }),
        }).pipe(
          Effect.match({
            onFailure: () => null,
            onSuccess: (spawned) => spawned,
          }),
        );

        if (child === null) {
          yield* logDaemonWarning("failed to spawn prismux daemon process", { entryPath });
          return;
        }

        let stderrTail = "";
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (chunk: string) => {
          stderrTail = appendTailBuffer(stderrTail, chunk, STDERR_TAIL_MAX_CHARS);
        });
        child.stdout?.resume();

        yield* Ref.set(stateRef, {
          child,
          baseUrl,
          token,
          ready: false,
          stopping: false,
        });

        child.once("exit", (code, signal) => {
          void runPromise(
            FiberHandle.clear(metricsReporterHandle).pipe(
              Effect.andThen(
                Ref.modify(stateRef, (state) => {
                  if (state.child !== child) {
                    return [false, state] as const;
                  }
                  return [
                    !state.stopping || (code !== null && code !== 0),
                    {
                      ...state,
                      child: null,
                      ready: false,
                    },
                  ] as const;
                }),
              ),
              Effect.flatMap((shouldLog) =>
                shouldLog
                  ? logDaemonWarning("prismux daemon exited unexpectedly", {
                      code,
                      signal,
                      stderrTail: stderrTail.trim(),
                    })
                  : Effect.void,
              ),
            ),
          );
        });

        child.once("error", (error) => {
          void runPromise(
            logDaemonWarning("prismux daemon process error", {
              message: error.message,
              stderrTail: stderrTail.trim(),
            }),
          );
        });

        yield* logDaemonInfo("spawned prismux daemon", {
          pid: child.pid ?? null,
          baseUrl,
          entryPath,
          catalogPath,
          coreUrl: normalizedCoreUrl ?? null,
          hasCoreToken: Boolean(input?.coreToken),
        });

        const healthy = yield* waitForDaemonHealth(baseUrl, child);
        if (healthy) {
          yield* Ref.update(stateRef, (state) =>
            state.child === child ? { ...state, ready: true } : state,
          );
          if (Option.isSome(electronWindowOption)) {
            yield* electronWindowOption.value
              .sendAll(IpcChannels.PRISMUX_DAEMON_READY_CHANNEL, {
                baseUrl,
                token,
                ready: true,
              } satisfies PrismuxDaemonInfo)
              .pipe(Effect.ignoreCause);
          }
          const queuedCoreToken = yield* Ref.getAndSet(pendingCoreTokenRef, null);
          if (queuedCoreToken !== null && queuedCoreToken.length > 0) {
            yield* pushCoreTokenToDaemon(baseUrl, token, queuedCoreToken);
          }
          yield* startHostMetricsReporter(child, baseUrl, token, normalizedCoreHttpUrl);
          yield* logDaemonInfo("prismux daemon ready", { baseUrl });
        } else {
          yield* logDaemonWarning(
            "prismux daemon did not pass /health within timeout; continuing",
            {
              baseUrl,
              exitCode: child.exitCode,
              stderrTail: stderrTail.trim(),
            },
          );
        }
      }),
    );
  });

  const setCoreToken = Effect.fn("desktop.prismux.daemon.setCoreToken")(function* (
    coreToken: string,
  ) {
    const trimmed = coreToken.trim();
    if (trimmed.length === 0) {
      return;
    }
    const current = yield* Ref.get(stateRef);
    if (current.ready && current.baseUrl.length > 0 && current.token.length > 0) {
      yield* pushCoreTokenToDaemon(current.baseUrl, current.token, trimmed);
      return;
    }
    yield* Ref.set(pendingCoreTokenRef, trimmed);
    // Re-check in case daemon transitioned to ready right before Ref.set ran.
    const latest = yield* Ref.get(stateRef);
    if (latest.ready && latest.baseUrl.length > 0 && latest.token.length > 0) {
      const queued = yield* Ref.getAndSet(pendingCoreTokenRef, null);
      if (queued !== null && queued.length > 0) {
        yield* pushCoreTokenToDaemon(latest.baseUrl, latest.token, queued);
      }
    }
  });

  yield* Effect.addFinalizer(() => stop.pipe(Effect.ignore));

  return PrismuxDaemonService.of({
    start,
    stop,
    setCoreToken,
    getInfo: Ref.get(stateRef).pipe(
      Effect.map(({ baseUrl, token, ready }) => ({
        baseUrl,
        token,
        ready,
      })),
    ),
  });
});

export const layer = Layer.effect(PrismuxDaemonService, make);
