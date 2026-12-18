import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { backupCorruptConfigFileSync, writeFileAtomicSync } from "../version.js";
import {
  isNonSymlinkDirectory,
  isPathStrictlyInside,
  isRegularNonSymlinkFile,
} from "./fsSecurity.js";
import {
  buildNativeNeroNetActionPolicy,
  SAFE_TOGGLEABLE_NERONET_CATEGORIES,
  updateNeroNetActionsConfig,
  type NeroNetActionCategoryKey,
  type NeroNetNativeActionPolicy,
} from "./neronetActions.js";
import type { NeroNetRuntimeManager } from "./neronetManager.js";
import { NERONET_ATTRIBUTION, NERONET_VERSION, type QqRuntimeMode } from "./types.js";
import { buildWslWorkdirGuardLines, execWslBashScript } from "./wslExec.js";
import { resolveLinuxNativeWorkdirPath } from "./linuxHostExec.js";

export type NeroNetPanelPosition = "top" | "sidebar" | "bottom";

export interface NeroNetPackPluginSpec {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly description: string;
  readonly ecosystemOrigin: string;
  readonly category: string;
  readonly defaultEnabled: boolean;
  readonly defaultOrder: number;
  readonly linkedCategories: readonly NeroNetActionCategoryKey[];
  readonly linkedProfiles: readonly string[];
  readonly linkedExtraActions: readonly string[];
  readonly entryDir: string;
}

export interface NeroNetPackManifest {
  readonly schema: number;
  readonly packId: string;
  readonly packVersion: string;
  readonly targetNeroNetVersion: string;
  readonly distribution: string;
  readonly requiredNotice: string;
  readonly licensePreservationNote: string;
  readonly defaultPanelPosition: NeroNetPanelPosition;
  readonly plugins: readonly NeroNetPackPluginSpec[];
}

export interface NeroNetPackPluginState extends NeroNetPackPluginSpec {
  readonly enabled: boolean;
  readonly order: number;
}

export interface NeroNetPackPersistedConfig {
  readonly schema: 1;
  readonly panelPosition: NeroNetPanelPosition;
  readonly autoSyncActions: boolean;
  readonly plugins: Record<string, { enabled: boolean; order: number }>;
  readonly lastDeployedAt: string | null;
  readonly lastDeployedMode: QqRuntimeMode | null;
  readonly lastDeployedTarget: string | null;
  readonly overlayInjected: boolean;
}

export interface NeroNetPackSnapshot {
  readonly packId: string;
  readonly packVersion: string;
  readonly targetNeroNetVersion: string;
  readonly distribution: string;
  readonly requiredNotice: string;
  readonly licensePreservationNote: string;
  readonly bundledAssetsAvailable: boolean;
  readonly bundledAssetsDir: string;
  readonly panelPosition: NeroNetPanelPosition;
  readonly autoSyncActions: boolean;
  readonly plugins: readonly NeroNetPackPluginState[];
  readonly lastDeployedAt: string | null;
  readonly lastDeployedMode: QqRuntimeMode | null;
  readonly lastDeployedTarget: string | null;
  readonly overlayInjected: boolean;
  readonly computedActionPolicy: NeroNetNativeActionPolicy;
}

export interface NeroNetPackConfigPatch {
  readonly panelPosition?: NeroNetPanelPosition;
  readonly autoSyncActions?: boolean;
  readonly pluginToggle?: { readonly id: string; readonly enabled: boolean };
  readonly plugins?: Record<string, { readonly enabled?: boolean; readonly order?: number }>;
  readonly order?: readonly string[];
  readonly move?: { readonly id: string; readonly direction: "up" | "down" };
}

export interface NeroNetPackDeployResult {
  readonly ok: boolean;
  readonly mode: QqRuntimeMode;
  readonly targetDir: string | null;
  readonly deployedPlugins: number;
  readonly overlayInjected: boolean;
  readonly actionsSynced: boolean;
  readonly actionPolicy: NeroNetNativeActionPolicy;
  readonly message: string;
  readonly snapshot: NeroNetPackSnapshot;
}

export interface NeroNetLegacyCleanupResult {
  readonly ok: boolean;
  readonly mode: QqRuntimeMode;
  readonly removedCount: number;
  readonly freedBytes: number;
  readonly removedItems: readonly string[];
  readonly protectedFiles: readonly string[];
  readonly message: string;
}

export const NERONET_PACK_CONFIG_FILENAME = "neronet-plugin-pack.json" as const;
export const NERONET_OVERLAY_START_MARKER = "<!-- prismux-panel-overlay:start -->" as const;
export const NERONET_OVERLAY_END_MARKER = "<!-- prismux-panel-overlay:end -->" as const;
export const NERONET_INDEX_BACKUP_NAME = "index.html.prismux-orig.bak" as const;

export const PROTECTED_NERONET_DATA_FILES: readonly string[] = Object.freeze([
  "account-binding.json",
  "onebot_*.json",
  "runtime.json",
  "webui.json",
  "local-token",
  "neronet-actions.json",
  "webui-initial-password.txt",
  "deployment.json",
  "active-supervisor.json",
  "startup-result.json",
]);

const MAX_SUPERVISOR_LOGS_KEEP = 10;
const MAX_SUPERVISOR_LOG_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const STOP_COMPLETED_RE = /^STOP-completed-[0-9A-Za-z._-]+$/;
const SUPERVISOR_LOG_RE = /^supervisor-[0-9A-Za-z._-]+\.log$/;
const STALE_PACK_STAGING_RE = /^prismux-plugins(?:-legacy|\.(?:staging|bak))-[0-9A-Za-z._-]+$/;

const FALLBACK_MANIFEST: NeroNetPackManifest = {
  schema: 1,
  packId: "prismux-neronet-pack",
  packVersion: "1.0.0",
  targetNeroNetVersion: NERONET_VERSION,
  distribution: "offline-bundled",
  requiredNotice: NERONET_ATTRIBUTION.requiredNotice,
  licensePreservationNote:
    "完整保留 NeroNet 原始 LICENSE、EULA.md、THIRD_PARTY_NOTICES.md 与全部版权声明；修改 webui/index.html 前自动生成 .prismux-orig.bak 支持一键还原。",
  defaultPanelPosition: "top",
  plugins: [],
};

/**
 * Resolves the bundled `assets/neronet-pack/` directory shipped inside `@prismux/plugin-qq`.
 * Works identically from compiled `dist/runtime/` and source `src/runtime/`.
 */
export function resolveBundledNeroNetPackDir(): string {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDir, "..", "..", "assets", "neronet-pack"),
    resolve(moduleDir, "..", "..", "..", "assets", "neronet-pack"),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "manifest.json"))) {
      return candidate;
    }
  }
  return candidates[0]!;
}

function isValidPanelPosition(value: unknown): value is NeroNetPanelPosition {
  return value === "top" || value === "sidebar" || value === "bottom";
}

export function loadBundledNeroNetPackManifest(packDir: string = resolveBundledNeroNetPackDir()): {
  manifest: NeroNetPackManifest;
  available: boolean;
  packDir: string;
} {
  const manifestPath = join(packDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    return { manifest: FALLBACK_MANIFEST, available: false, packDir };
  }
  try {
    const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    const rawPlugins = Array.isArray(raw["plugins"]) ? raw["plugins"] : [];
    const plugins: NeroNetPackPluginSpec[] = [];
    for (let i = 0; i < rawPlugins.length; i += 1) {
      const item = rawPlugins[i] as Record<string, unknown>;
      if (!item || typeof item !== "object" || typeof item["id"] !== "string") continue;
      const linkedCategories = Array.isArray(item["linkedCategories"])
        ? item["linkedCategories"].filter(
            (c): c is NeroNetActionCategoryKey =>
              typeof c === "string" &&
              (SAFE_TOGGLEABLE_NERONET_CATEGORIES as readonly string[]).includes(c),
          )
        : [];
      const linkedProfiles = Array.isArray(item["linkedProfiles"])
        ? item["linkedProfiles"].filter(
            (p): p is string => typeof p === "string" && p !== "web-credentials",
          )
        : [];
      const linkedExtraActions = Array.isArray(item["linkedExtraActions"])
        ? item["linkedExtraActions"].filter(
            (a): a is string =>
              typeof a === "string" &&
              a !== "get_cookies" &&
              a !== "get_csrf_token" &&
              a !== "get_credentials",
          )
        : [];
      plugins.push({
        id: item["id"].trim(),
        name: typeof item["name"] === "string" ? item["name"] : item["id"],
        shortName: typeof item["shortName"] === "string" ? item["shortName"] : item["id"],
        description: typeof item["description"] === "string" ? item["description"] : "",
        ecosystemOrigin:
          typeof item["ecosystemOrigin"] === "string" ? item["ecosystemOrigin"] : "Prismux 内置",
        category: typeof item["category"] === "string" ? item["category"] : "general",
        defaultEnabled: item["defaultEnabled"] !== false,
        defaultOrder:
          typeof item["defaultOrder"] === "number" && Number.isFinite(item["defaultOrder"])
            ? item["defaultOrder"]
            : i + 1,
        linkedCategories,
        linkedProfiles,
        linkedExtraActions,
        entryDir:
          typeof item["entryDir"] === "string" ? item["entryDir"] : `plugins/${item["id"].trim()}`,
      });
    }
    return {
      available: true,
      packDir,
      manifest: {
        schema: typeof raw["schema"] === "number" ? raw["schema"] : 1,
        packId: typeof raw["packId"] === "string" ? raw["packId"] : FALLBACK_MANIFEST.packId,
        packVersion:
          typeof raw["packVersion"] === "string"
            ? raw["packVersion"]
            : FALLBACK_MANIFEST.packVersion,
        targetNeroNetVersion:
          typeof raw["targetNeroNetVersion"] === "string"
            ? raw["targetNeroNetVersion"]
            : NERONET_VERSION,
        distribution:
          typeof raw["distribution"] === "string" ? raw["distribution"] : "offline-bundled",
        requiredNotice:
          typeof raw["requiredNotice"] === "string"
            ? raw["requiredNotice"]
            : NERONET_ATTRIBUTION.requiredNotice,
        licensePreservationNote:
          typeof raw["licensePreservationNote"] === "string"
            ? raw["licensePreservationNote"]
            : FALLBACK_MANIFEST.licensePreservationNote,
        defaultPanelPosition: isValidPanelPosition(raw["defaultPanelPosition"])
          ? raw["defaultPanelPosition"]
          : "top",
        plugins,
      },
    };
  } catch {
    return { manifest: FALLBACK_MANIFEST, available: false, packDir };
  }
}

export function injectOverlayIntoNeroNetHtml(rawHtml: string): string {
  const block = [
    NERONET_OVERLAY_START_MARKER,
    '    <link rel="stylesheet" href="/prismux-panel-overlay.css" />',
    '    <script defer src="/prismux-panel-overlay.js"></script>',
    `    ${NERONET_OVERLAY_END_MARKER}`,
  ].join("\n");

  const startIdx = rawHtml.indexOf(NERONET_OVERLAY_START_MARKER);
  const endIdx = rawHtml.indexOf(NERONET_OVERLAY_END_MARKER);
  if (startIdx >= 0 && endIdx > startIdx) {
    return `${rawHtml.slice(0, startIdx)}${block}${rawHtml.slice(endIdx + NERONET_OVERLAY_END_MARKER.length)}`;
  }
  const bodyClose = rawHtml.lastIndexOf("</body>");
  if (bodyClose >= 0) {
    return `${rawHtml.slice(0, bodyClose)}${block}\n  ${rawHtml.slice(bodyClose)}`;
  }
  return `${rawHtml}\n${block}\n`;
}

export function stripOverlayFromNeroNetHtml(rawHtml: string): string {
  const startIdx = rawHtml.indexOf(NERONET_OVERLAY_START_MARKER);
  const endIdx = rawHtml.indexOf(NERONET_OVERLAY_END_MARKER);
  if (startIdx < 0 || endIdx <= startIdx) {
    return rawHtml;
  }
  const before = rawHtml.slice(0, startIdx).replace(/[ \t]*\r?\n$/, "\n");
  const after = rawHtml.slice(endIdx + NERONET_OVERLAY_END_MARKER.length).replace(/^\r?\n/, "");
  return `${before}${after}`;
}

function buildDefaultPersistedConfig(manifest: NeroNetPackManifest): NeroNetPackPersistedConfig {
  const plugins: Record<string, { enabled: boolean; order: number }> = {};
  for (const spec of manifest.plugins) {
    plugins[spec.id] = { enabled: spec.defaultEnabled, order: spec.defaultOrder };
  }
  return {
    schema: 1,
    panelPosition: manifest.defaultPanelPosition,
    autoSyncActions: true,
    plugins,
    lastDeployedAt: null,
    lastDeployedMode: null,
    lastDeployedTarget: null,
    overlayInjected: false,
  };
}

export function loadNeroNetPackConfig(
  pluginDataDir: string,
  manifest: NeroNetPackManifest,
): NeroNetPackPersistedConfig {
  const defaults = buildDefaultPersistedConfig(manifest);
  const configPath = join(pluginDataDir, NERONET_PACK_CONFIG_FILENAME);
  if (!existsSync(configPath)) {
    return defaults;
  }
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const rawPlugins =
      typeof raw["plugins"] === "object" && raw["plugins"] !== null
        ? (raw["plugins"] as Record<string, unknown>)
        : {};
    const mergedPlugins: Record<string, { enabled: boolean; order: number }> = {};
    for (const spec of manifest.plugins) {
      const entry = rawPlugins[spec.id] as Record<string, unknown> | undefined;
      mergedPlugins[spec.id] = {
        enabled: typeof entry?.["enabled"] === "boolean" ? entry["enabled"] : spec.defaultEnabled,
        order:
          typeof entry?.["order"] === "number" && Number.isFinite(entry["order"])
            ? entry["order"]
            : spec.defaultOrder,
      };
    }
    return {
      schema: 1,
      panelPosition: isValidPanelPosition(raw["panelPosition"])
        ? raw["panelPosition"]
        : defaults.panelPosition,
      autoSyncActions:
        typeof raw["autoSyncActions"] === "boolean"
          ? raw["autoSyncActions"]
          : defaults.autoSyncActions,
      plugins: mergedPlugins,
      lastDeployedAt: typeof raw["lastDeployedAt"] === "string" ? raw["lastDeployedAt"] : null,
      lastDeployedMode:
        raw["lastDeployedMode"] === "win-local" ||
        raw["lastDeployedMode"] === "win-isolated" ||
        raw["lastDeployedMode"] === "wsl-linux" ||
        raw["lastDeployedMode"] === "linux-native"
          ? raw["lastDeployedMode"]
          : null,
      lastDeployedTarget:
        typeof raw["lastDeployedTarget"] === "string" ? raw["lastDeployedTarget"] : null,
      overlayInjected: raw["overlayInjected"] === true,
    };
  } catch {
    backupCorruptConfigFileSync(configPath);
    return defaults;
  }
}

export function saveNeroNetPackConfig(
  pluginDataDir: string,
  config: NeroNetPackPersistedConfig,
): void {
  mkdirSync(pluginDataDir, { recursive: true });
  writeFileAtomicSync(
    join(pluginDataDir, NERONET_PACK_CONFIG_FILENAME),
    `${JSON.stringify(config, null, 2)}\n`,
  );
}

export function computeCategoriesFromPackPlugins(
  plugins: readonly NeroNetPackPluginState[],
): Record<NeroNetActionCategoryKey, boolean> {
  const categories: Record<NeroNetActionCategoryKey, boolean> = {
    "group-notice": false,
    "group-admin": false,
    "message-extended": false,
    "friend-ops": false,
    "file-ops": false,
    "web-credentials": false,
  };
  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    for (const cat of plugin.linkedCategories) {
      if (cat !== "web-credentials") {
        categories[cat] = true;
      }
    }
  }
  categories["web-credentials"] = false;
  return categories;
}

function buildSortedPlugins(
  manifest: NeroNetPackManifest,
  config: NeroNetPackPersistedConfig,
): NeroNetPackPluginState[] {
  return manifest.plugins
    .map((spec) => {
      const saved = config.plugins[spec.id];
      return {
        ...spec,
        enabled: saved ? saved.enabled : spec.defaultEnabled,
        order: saved ? saved.order : spec.defaultOrder,
      };
    })
    .sort(
      (a, b) => a.order - b.order || a.defaultOrder - b.defaultOrder || a.id.localeCompare(b.id),
    )
    .map((item, idx) => ({ ...item, order: idx + 1 }));
}

export function buildNeroNetPackSnapshot(
  pluginDataDir: string,
  packDir: string = resolveBundledNeroNetPackDir(),
): NeroNetPackSnapshot {
  const loaded = loadBundledNeroNetPackManifest(packDir);
  const config = loadNeroNetPackConfig(pluginDataDir, loaded.manifest);
  const sortedPlugins = buildSortedPlugins(loaded.manifest, config);
  const categories = computeCategoriesFromPackPlugins(sortedPlugins);
  const computedActionPolicy = buildNativeNeroNetActionPolicy(categories);

  return {
    packId: loaded.manifest.packId,
    packVersion: loaded.manifest.packVersion,
    targetNeroNetVersion: loaded.manifest.targetNeroNetVersion,
    distribution: loaded.manifest.distribution,
    requiredNotice: loaded.manifest.requiredNotice,
    licensePreservationNote: loaded.manifest.licensePreservationNote,
    bundledAssetsAvailable: loaded.available,
    bundledAssetsDir: loaded.packDir,
    panelPosition: config.panelPosition,
    autoSyncActions: config.autoSyncActions,
    plugins: sortedPlugins,
    lastDeployedAt: config.lastDeployedAt,
    lastDeployedMode: config.lastDeployedMode,
    lastDeployedTarget: config.lastDeployedTarget,
    overlayInjected: config.overlayInjected,
    computedActionPolicy,
  };
}

export function updateNeroNetPackConfig(options: {
  readonly pluginDataDir: string;
  readonly patch: NeroNetPackConfigPatch;
  readonly packDir?: string;
}): NeroNetPackSnapshot {
  const loaded = loadBundledNeroNetPackManifest(options.packDir);
  const current = loadNeroNetPackConfig(options.pluginDataDir, loaded.manifest);
  const sorted = buildSortedPlugins(loaded.manifest, current);
  const byId = new Map(sorted.map((p) => [p.id, { enabled: p.enabled, order: p.order }]));

  if (options.patch.pluginToggle) {
    const entry = byId.get(options.patch.pluginToggle.id);
    if (entry) {
      entry.enabled = options.patch.pluginToggle.enabled;
    }
  }

  if (options.patch.plugins) {
    for (const [id, patchItem] of Object.entries(options.patch.plugins)) {
      const entry = byId.get(id);
      if (!entry) continue;
      if (typeof patchItem.enabled === "boolean") {
        entry.enabled = patchItem.enabled;
      }
      if (typeof patchItem.order === "number" && Number.isFinite(patchItem.order)) {
        entry.order = patchItem.order;
      }
    }
  }

  let orderedIds = [...byId.entries()]
    .sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]))
    .map(([id]) => id);

  if (Array.isArray(options.patch.order) && options.patch.order.length > 0) {
    const known = new Set(orderedIds);
    const front = options.patch.order.filter((id) => known.has(id));
    const frontSet = new Set(front);
    const rest = orderedIds.filter((id) => !frontSet.has(id));
    orderedIds = [...front, ...rest];
  }

  if (options.patch.move) {
    const idx = orderedIds.indexOf(options.patch.move.id);
    if (idx >= 0) {
      const targetIdx = options.patch.move.direction === "up" ? idx - 1 : idx + 1;
      if (targetIdx >= 0 && targetIdx < orderedIds.length) {
        const tmp = orderedIds[idx]!;
        orderedIds[idx] = orderedIds[targetIdx]!;
        orderedIds[targetIdx] = tmp;
      }
    }
  }

  const nextPlugins: Record<string, { enabled: boolean; order: number }> = {};
  for (let i = 0; i < orderedIds.length; i += 1) {
    const id = orderedIds[i]!;
    const existing = byId.get(id)!;
    nextPlugins[id] = { enabled: existing.enabled, order: i + 1 };
  }

  const nextConfig: NeroNetPackPersistedConfig = {
    ...current,
    panelPosition: isValidPanelPosition(options.patch.panelPosition)
      ? options.patch.panelPosition
      : current.panelPosition,
    autoSyncActions:
      typeof options.patch.autoSyncActions === "boolean"
        ? options.patch.autoSyncActions
        : current.autoSyncActions,
    plugins: nextPlugins,
  };

  saveNeroNetPackConfig(options.pluginDataDir, nextConfig);
  return buildNeroNetPackSnapshot(options.pluginDataDir, loaded.packDir);
}

function buildWebUiStatePayload(
  snapshot: NeroNetPackSnapshot,
  actionPolicy: NeroNetNativeActionPolicy,
  deployedAt: string,
): string {
  return `${JSON.stringify(
    {
      schema: 1,
      packId: snapshot.packId,
      packVersion: snapshot.packVersion,
      targetNeroNetVersion: snapshot.targetNeroNetVersion,
      panelPosition: snapshot.panelPosition,
      deployedAt,
      requiredNotice: snapshot.requiredNotice,
      actionPolicy,
      plugins: snapshot.plugins.map((p) => ({
        id: p.id,
        name: p.name,
        shortName: p.shortName,
        description: p.description,
        ecosystemOrigin: p.ecosystemOrigin,
        category: p.category,
        enabled: p.enabled,
        order: p.order,
        linkedProfiles: p.linkedProfiles,
        linkedExtraActions: p.linkedExtraActions,
      })),
    },
    null,
    2,
  )}\n`;
}

function resolveWindowsNeroNetDirs(options: {
  mode: QqRuntimeMode;
  pluginDataDir: string;
  runtimeDataDir?: string;
  neronetWinDir?: string;
  isolatedDataDir?: string;
}): { installDir: string; dataDir: string } {
  if (options.mode === "linux-native") {
    const installDir = join(resolveLinuxNativeWorkdirPath(".prismux-qq-linux"), "neronet");
    return { installDir, dataDir: join(installDir, "data") };
  }
  const runtimeDir = options.runtimeDataDir?.trim()
    ? resolve(options.runtimeDataDir.trim())
    : resolve(options.pluginDataDir, "runtime-data");
  const installDir = options.neronetWinDir?.trim()
    ? resolve(options.neronetWinDir.trim())
    : resolve(runtimeDir, "runtimes", "neronet", `win-x64-${NERONET_VERSION}`);
  const dataDir =
    options.mode === "win-isolated"
      ? options.isolatedDataDir?.trim()
        ? resolve(options.isolatedDataDir.trim())
        : resolve(runtimeDir, "instances", "win-isolated", "neronet-data")
      : join(installDir, "data");
  return { installDir, dataDir };
}

/**
 * Deploys the bundled offline `@prismux/plugin-qq/assets/neronet-pack/` directly into
 * the active NeroNet runtime (Windows local, Windows isolated, or WSL2 Linux) with
 * zero external network calls, backing up `webui/index.html` and preserving all original
 * NeroNet LICENSE / EULA / Required Notice files.
 */
export async function deployNeroNetPackToRuntime(options: {
  readonly mode: QqRuntimeMode;
  readonly pluginDataDir: string;
  readonly runtimeDataDir?: string;
  readonly neronetWinDir?: string;
  readonly isolatedDataDir?: string;
  readonly wslDistro?: string;
  readonly webUiBaseUrl?: string | null;
  readonly packDir?: string;
  readonly liveSupportedActions?: readonly string[];
}): Promise<NeroNetPackDeployResult> {
  const packDir = options.packDir ?? resolveBundledNeroNetPackDir();
  const loaded = loadBundledNeroNetPackManifest(packDir);
  if (!loaded.available) {
    throw new Error(`未找到随 @prismux/plugin-qq 离线打包的 NeroNet 插件资产目录：${packDir}`);
  }

  const snapshotBefore = buildNeroNetPackSnapshot(options.pluginDataDir, packDir);
  const categories = computeCategoriesFromPackPlugins(snapshotBefore.plugins);
  let actionPolicy = buildNativeNeroNetActionPolicy(categories);
  let actionsSynced = false;

  if (snapshotBefore.autoSyncActions) {
    const updatedActions = await updateNeroNetActionsConfig({
      mode: options.mode,
      pluginDataDir: options.pluginDataDir,
      runtimeDataDir: options.runtimeDataDir,
      neronetWinDir: options.neronetWinDir,
      isolatedDataDir: options.isolatedDataDir,
      wslDistro: options.wslDistro,
      webUiBaseUrl: options.webUiBaseUrl,
      patch: categories,
      liveSupportedActions: options.liveSupportedActions,
    });
    actionPolicy = {
      profiles: updatedActions.profiles,
      extraActions: updatedActions.extraActions,
    };
    actionsSynced = true;
  }

  const deployedAt = new Date().toISOString();
  const panelSyncPlugin = snapshotBefore.plugins.find((p) => p.id === "prismux-panel-sync");
  const shouldInjectOverlay = panelSyncPlugin ? panelSyncPlugin.enabled : true;
  const webuiStateJson = buildWebUiStatePayload(snapshotBefore, actionPolicy, deployedAt);
  const cssSourcePath = join(packDir, "webui", "prismux-panel-overlay.css");
  const jsSourcePath = join(packDir, "webui", "prismux-panel-overlay.js");
  const cssText = existsSync(cssSourcePath) ? readFileSync(cssSourcePath, "utf8") : "";
  const jsText = existsSync(jsSourcePath) ? readFileSync(jsSourcePath, "utf8") : "";

  let overlayInjected = false;
  let targetDir: string | null = null;

  if (options.mode === "wsl-linux") {
    const distro = options.wslDistro?.trim();
    if (!distro) {
      throw new Error("未配置 WSL2 发行版名称，无法离线装配插件包至 WSL2 内 NeroNet。");
    }
    targetDir = "~/.prismux-qq-wsl/neronet";
    const manifestB64 = Buffer.from(
      readFileSync(join(packDir, "manifest.json"), "utf8"),
      "utf8",
    ).toString("base64");
    const stateB64 = Buffer.from(webuiStateJson, "utf8").toString("base64");
    const cssB64 = Buffer.from(cssText, "utf8").toString("base64");
    const jsB64 = Buffer.from(jsText, "utf8").toString("base64");

    const pluginFileLines: string[] = [];
    for (const p of snapshotBefore.plugins) {
      const srcJson = join(packDir, p.entryDir, "plugin.json");
      if (!existsSync(srcJson)) continue;
      const pB64 = Buffer.from(readFileSync(srcJson, "utf8"), "utf8").toString("base64");
      pluginFileLines.push(
        `mkdir -p "\${WORKDIR:?}/neronet/data/prismux-plugins/plugins/${p.id}"`,
        `printf '%s' '${pB64}' | base64 -d > "\${WORKDIR:?}/neronet/data/prismux-plugins/plugins/${p.id}/plugin.json"`,
      );
    }

    const selfHealWebUiJs = [
      `const fs = require("node:fs");`,
      `const path = require("node:path");`,
      `const webui = path.join(process.env.WORKDIR, "neronet", "webui");`,
      `const idx = path.join(webui, "index.html");`,
      `const bak = path.join(webui, "${NERONET_INDEX_BACKUP_NAME}");`,
      `let healed = false;`,
      `if (fs.existsSync(bak)) {`,
      `  fs.copyFileSync(bak, idx);`,
      `  fs.rmSync(bak, { force: true });`,
      `  healed = true;`,
      `} else if (fs.existsSync(idx)) {`,
      `  const raw = fs.readFileSync(idx, "utf8");`,
      `  const s = raw.indexOf(${JSON.stringify(NERONET_OVERLAY_START_MARKER)});`,
      `  const e = raw.indexOf(${JSON.stringify(NERONET_OVERLAY_END_MARKER)});`,
      `  if (s >= 0 && e > s) {`,
      `    const next = (raw.slice(0, s) + raw.slice(e + ${NERONET_OVERLAY_END_MARKER.length})).replace(/\\n{3,}/g, "\\n\\n");`,
      `    fs.writeFileSync(idx, next, "utf8");`,
      `    healed = true;`,
      `  }`,
      `}`,
      `for (const f of ["prismux-panel-overlay.css", "prismux-panel-overlay.js", "prismux-pack-state.json"]) {`,
      `  const p = path.join(webui, f);`,
      `  if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); healed = true; }`,
      `}`,
      `if (healed) process.stdout.write("WEBUI_HEALED\\n");`,
    ].join(" ");

    const scriptLines = [
      ...buildWslWorkdirGuardLines(),
      'if [ ! -d "${WORKDIR:?}/neronet" ]; then echo "NERONET_DIR_MISSING" >&2; exit 41; fi',
      'mkdir -p "${WORKDIR:?}/neronet/data/prismux-plugins/plugins" "${WORKDIR:?}/neronet/data/prismux-plugins/webui"',
      `printf '%s' '${manifestB64}' | base64 -d > "\${WORKDIR:?}/neronet/data/prismux-plugins/manifest.json"`,
      `printf '%s' '${stateB64}' | base64 -d > "\${WORKDIR:?}/neronet/data/prismux-plugins/state.json"`,
      `printf '%s' '${cssB64}' | base64 -d > "\${WORKDIR:?}/neronet/data/prismux-plugins/webui/prismux-panel-overlay.css"`,
      `printf '%s' '${jsB64}' | base64 -d > "\${WORKDIR:?}/neronet/data/prismux-plugins/webui/prismux-panel-overlay.js"`,
      ...pluginFileLines,
      'if [ -d "${WORKDIR:?}/neronet/webui" ]; then',
      "  export WORKDIR",
      '  NODE_BIN="node"',
      '  if [ -x "${WORKDIR:?}/neronet/node" ]; then NODE_BIN="${WORKDIR:?}/neronet/node"; fi',
      `  "$NODE_BIN" -e '${selfHealWebUiJs.replace(/'/g, "'\\''")}'`,
      "fi",
    ];

    await execWslBashScript({
      distro,
      script: scriptLines.join("\n"),
      timeoutMs: 15_000,
    });
    overlayInjected = shouldInjectOverlay;
  } else {
    const { installDir, dataDir } = resolveWindowsNeroNetDirs(options);
    targetDir = installDir;
    const targetPluginsDir = join(dataDir, "prismux-plugins");
    mkdirSync(join(targetPluginsDir, "plugins"), { recursive: true });
    mkdirSync(join(targetPluginsDir, "webui"), { recursive: true });
    cpSync(join(packDir, "manifest.json"), join(targetPluginsDir, "manifest.json"));
    writeFileAtomicSync(join(targetPluginsDir, "state.json"), webuiStateJson);
    writeFileAtomicSync(join(targetPluginsDir, "webui", "prismux-panel-overlay.css"), cssText);
    writeFileAtomicSync(join(targetPluginsDir, "webui", "prismux-panel-overlay.js"), jsText);
    for (const p of snapshotBefore.plugins) {
      const srcDir = join(packDir, p.entryDir);
      if (existsSync(srcDir)) {
        cpSync(srcDir, join(targetPluginsDir, "plugins", p.id), { recursive: true });
      }
    }

    // Never tamper with NeroNet's verified webui/index.html (breaks SHA256SUMS integrity check).
    // Self-heal any legacy v0.3.5-rc.1 on-disk overlay files automatically.
    const webuiDir = join(installDir, "webui");
    const indexPath = join(webuiDir, "index.html");
    const backupPath = join(webuiDir, NERONET_INDEX_BACKUP_NAME);
    if (existsSync(backupPath)) {
      writeFileAtomicSync(indexPath, readFileSync(backupPath, "utf8"));
      rmSync(backupPath, { force: true });
    } else if (existsSync(indexPath)) {
      const currentHtml = readFileSync(indexPath, "utf8");
      if (currentHtml.includes(NERONET_OVERLAY_START_MARKER)) {
        writeFileAtomicSync(indexPath, stripOverlayFromNeroNetHtml(currentHtml));
      }
    }
    for (const f of [
      "prismux-panel-overlay.css",
      "prismux-panel-overlay.js",
      "prismux-pack-state.json",
    ]) {
      const full = join(webuiDir, f);
      if (existsSync(full)) rmSync(full, { force: true });
    }
    overlayInjected = shouldInjectOverlay;
  }

  const persisted = loadNeroNetPackConfig(options.pluginDataDir, loaded.manifest);
  saveNeroNetPackConfig(options.pluginDataDir, {
    ...persisted,
    lastDeployedAt: deployedAt,
    lastDeployedMode: options.mode,
    lastDeployedTarget: targetDir,
    overlayInjected,
  });

  const snapshot = buildNeroNetPackSnapshot(options.pluginDataDir, packDir);
  const enabledCount = snapshot.plugins.filter((p) => p.enabled).length;
  return {
    ok: true,
    mode: options.mode,
    targetDir,
    deployedPlugins: enabledCount,
    overlayInjected,
    actionsSynced,
    actionPolicy,
    message: `已离线装配 ${enabledCount}/${snapshot.plugins.length} 款内置插件到 NeroNet data/ 目录${overlayInjected ? "（重构版 WebUI 面板通过本机代理零篡改生效，NeroNet 原始包校验文件保持完好）" : ""}${actionsSynced ? "，动作策略已按 NeroNet 2.1.1 原生 Schema 落盘" : ""}。`,
    snapshot,
  };
}

export interface NeroNetWebUiOverlayBundle {
  readonly enabled: boolean;
  readonly css: string;
  readonly js: string;
  readonly stateJson: string;
}

/**
 * Resolves live Prismux WebUI overlay assets from the bundled offline pack +
 * persisted plugin config so the local reverse proxy can inject the redesigned
 * NeroNet console without modifying any SHA256SUMS-verified NeroNet package file.
 */
export function resolveNeroNetWebUiOverlayBundle(
  pluginDataDir: string,
  packDir: string = resolveBundledNeroNetPackDir(),
): NeroNetWebUiOverlayBundle | null {
  const loaded = loadBundledNeroNetPackManifest(packDir);
  if (!loaded.available) return null;
  const snapshot = buildNeroNetPackSnapshot(pluginDataDir, packDir);
  const panelSyncPlugin = snapshot.plugins.find((p) => p.id === "prismux-panel-sync");
  const enabled = panelSyncPlugin ? panelSyncPlugin.enabled : true;
  const categories = computeCategoriesFromPackPlugins(snapshot.plugins);
  const actionPolicy = buildNativeNeroNetActionPolicy(categories);
  const cssSourcePath = join(packDir, "webui", "prismux-panel-overlay.css");
  const jsSourcePath = join(packDir, "webui", "prismux-panel-overlay.js");
  const css = existsSync(cssSourcePath) ? readFileSync(cssSourcePath, "utf8") : "";
  const js = existsSync(jsSourcePath) ? readFileSync(jsSourcePath, "utf8") : "";
  const stateJson = buildWebUiStatePayload(
    snapshot,
    actionPolicy,
    snapshot.lastDeployedAt ?? new Date().toISOString(),
  );
  return { enabled, css, js, stateJson };
}

/**
 * Restores NeroNet's original `webui/index.html` from `.prismux-orig.bak` and removes
 * Prismux WebUI overlay assets cleanly without touching NeroNet data or account bindings.
 */
export async function restoreOriginalNeroNetPanel(options: {
  readonly mode: QqRuntimeMode;
  readonly pluginDataDir: string;
  readonly runtimeDataDir?: string;
  readonly neronetWinDir?: string;
  readonly isolatedDataDir?: string;
  readonly wslDistro?: string;
  readonly packDir?: string;
}): Promise<{ ok: boolean; restored: boolean; message: string; snapshot: NeroNetPackSnapshot }> {
  const packDir = options.packDir ?? resolveBundledNeroNetPackDir();
  const loaded = loadBundledNeroNetPackManifest(packDir);
  let restored = false;

  if (options.mode === "wsl-linux") {
    const distro = options.wslDistro?.trim();
    if (!distro) {
      throw new Error("未配置 WSL2 发行版名称，无法还原 WSL 内 NeroNet 原版面板。");
    }
    const restoreJs = [
      `const fs = require("node:fs");`,
      `const path = require("node:path");`,
      `const webui = path.join(process.env.WORKDIR, "neronet", "webui");`,
      `const idx = path.join(webui, "index.html");`,
      `const bak = path.join(webui, "${NERONET_INDEX_BACKUP_NAME}");`,
      `let didRestore = false;`,
      `if (fs.existsSync(bak)) { fs.copyFileSync(bak, idx); fs.rmSync(bak, { force: true }); didRestore = true; }`,
      `else if (fs.existsSync(idx)) {`,
      `  const raw = fs.readFileSync(idx, "utf8");`,
      `  const s = raw.indexOf(${JSON.stringify(NERONET_OVERLAY_START_MARKER)});`,
      `  const e = raw.indexOf(${JSON.stringify(NERONET_OVERLAY_END_MARKER)});`,
      `  if (s >= 0 && e > s) { fs.writeFileSync(idx, raw.slice(0, s) + raw.slice(e + ${NERONET_OVERLAY_END_MARKER.length}), "utf8"); didRestore = true; }`,
      `}`,
      `for (const f of ["prismux-panel-overlay.css", "prismux-panel-overlay.js", "prismux-pack-state.json"]) {`,
      `  const p = path.join(webui, f); if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); didRestore = true; }`,
      `}`,
      `process.stdout.write(didRestore ? "RESTORED\\n" : "ALREADY_CLEAN\\n");`,
    ].join(" ");
    const out = await execWslBashScript({
      distro,
      script: [
        ...buildWslWorkdirGuardLines(),
        "export WORKDIR",
        'NODE_BIN="node"',
        'if [ -x "${WORKDIR:?}/neronet/node" ]; then NODE_BIN="${WORKDIR:?}/neronet/node"; fi',
        `"$NODE_BIN" -e '${restoreJs.replace(/'/g, "'\\''")}'`,
      ].join("\n"),
      timeoutMs: 10_000,
    });
    restored = out.stdout.includes("RESTORED");
  } else {
    const { installDir } = resolveWindowsNeroNetDirs(options);
    const webuiDir = join(installDir, "webui");
    const indexPath = join(webuiDir, "index.html");
    const backupPath = join(webuiDir, NERONET_INDEX_BACKUP_NAME);
    if (existsSync(backupPath)) {
      writeFileAtomicSync(indexPath, readFileSync(backupPath, "utf8"));
      rmSync(backupPath, { force: true });
      restored = true;
    } else if (existsSync(indexPath)) {
      const raw = readFileSync(indexPath, "utf8");
      const stripped = stripOverlayFromNeroNetHtml(raw);
      if (stripped !== raw) {
        writeFileAtomicSync(indexPath, stripped);
        restored = true;
      }
    }
    for (const f of [
      "prismux-panel-overlay.css",
      "prismux-panel-overlay.js",
      "prismux-pack-state.json",
    ]) {
      const full = join(webuiDir, f);
      if (existsSync(full)) {
        rmSync(full, { force: true });
        restored = true;
      }
    }
  }

  const current = loadNeroNetPackConfig(options.pluginDataDir, loaded.manifest);
  const existingPanelSync = current.plugins["prismux-panel-sync"] ?? { enabled: true, order: 1 };
  const wasOverlayEnabled = existingPanelSync.enabled !== false || current.overlayInjected;
  if (wasOverlayEnabled) {
    restored = true;
  }
  saveNeroNetPackConfig(options.pluginDataDir, {
    ...current,
    plugins: {
      ...current.plugins,
      "prismux-panel-sync": {
        ...existingPanelSync,
        enabled: false,
      },
    },
    overlayInjected: false,
  });
  const snapshot = buildNeroNetPackSnapshot(options.pluginDataDir, packDir);
  return {
    ok: true,
    restored,
    message: restored
      ? "已从 .prismux-orig.bak 还原 NeroNet 原版 WebUI 面板，并清理覆盖层资源。"
      : "当前 NeroNet WebUI 已是原版状态，无需还原。",
    snapshot,
  };
}

function cleanupLocalNeroNetDataDir(
  dataDir: string,
  nowMs: number,
  removedItems: string[],
): number {
  let freedBytes = 0;
  if (!isNonSymlinkDirectory(dataDir)) return freedBytes;

  const supervisorLogs: Array<{ name: string; full: string; mtimeMs: number; size: number }> = [];

  for (const name of readdirSync(dataDir)) {
    const full = resolve(dataDir, name);
    if (!isPathStrictlyInside(full, dataDir)) continue;

    if (STOP_COMPLETED_RE.test(name) && isRegularNonSymlinkFile(full)) {
      try {
        freedBytes += statSync(full).size;
        rmSync(full, { force: true });
        removedItems.push(name);
      } catch {
        // Ignore locked file
      }
      continue;
    }

    if (SUPERVISOR_LOG_RE.test(name) && isRegularNonSymlinkFile(full)) {
      try {
        const st = statSync(full);
        supervisorLogs.push({ name, full, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // Ignore unreadable file
      }
      continue;
    }

    if (STALE_PACK_STAGING_RE.test(name) && isNonSymlinkDirectory(full)) {
      try {
        rmSync(full, { recursive: true, force: true });
        removedItems.push(`${name}/`);
      } catch {
        // Ignore locked dir
      }
    }
  }

  // Keep the latest MAX_SUPERVISOR_LOGS_KEEP logs within 7 days; prune older or excess logs.
  supervisorLogs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (let i = 0; i < supervisorLogs.length; i += 1) {
    const entry = supervisorLogs[i]!;
    const isExcess = i >= MAX_SUPERVISOR_LOGS_KEEP;
    const isExpired = nowMs - entry.mtimeMs > MAX_SUPERVISOR_LOG_AGE_MS;
    if (isExcess || isExpired) {
      try {
        rmSync(entry.full, { force: true });
        freedBytes += entry.size;
        removedItems.push(entry.name);
      } catch {
        // Ignore locked log
      }
    }
  }

  return freedBytes;
}

/**
 * Safely cleans up legacy/stale NeroNet archives, staging directories, historical
 * `STOP-completed-*` markers, excess/expired `supervisor-*.log` files (>7 days or >10 newest),
 * and temporary plugin cache files across Windows and WSL2.
 *
 * HARD PROTECTION: Never touches `account-binding.json`, `onebot_*.json`, `runtime.json`,
 * `webui.json`, `local-token`, `neronet-actions.json`, `webui-initial-password.txt`,
 * or user stickers/governance configs.
 */
export async function cleanupLegacyNeroNetResources(options: {
  readonly mode: QqRuntimeMode;
  readonly pluginDataDir: string;
  readonly runtimeDataDir?: string;
  readonly neronetWinDir?: string;
  readonly isolatedDataDir?: string;
  readonly wslDistro?: string;
  readonly neronetManager?: NeroNetRuntimeManager;
  readonly nowMs?: number;
}): Promise<NeroNetLegacyCleanupResult> {
  const nowMs = options.nowMs ?? Date.now();
  const removedItems: string[] = [];
  let freedBytes = 0;

  // 1. Prune stale runtime version dirs, staging dirs, and obsolete archives via NeroNetRuntimeManager
  if (options.neronetManager) {
    const pruned = options.neronetManager.pruneAllStaleArtifacts();
    freedBytes += pruned.freedBytes;
    removedItems.push(...pruned.removedItems);
  }

  // 2. Clean expired temporary files in <runtimeDataDir>/tmp/ (excluding active dirs)
  const runtimeDir = options.runtimeDataDir?.trim()
    ? resolve(options.runtimeDataDir.trim())
    : resolve(options.pluginDataDir, "runtime-data");
  const tmpDir = resolve(runtimeDir, "tmp");
  if (isNonSymlinkDirectory(tmpDir) && isPathStrictlyInside(tmpDir, runtimeDir)) {
    for (const name of readdirSync(tmpDir)) {
      const full = resolve(tmpDir, name);
      if (!isPathStrictlyInside(full, tmpDir)) continue;
      if (isRegularNonSymlinkFile(full) && /\.(?:part|tmp|bak|old)$/i.test(name)) {
        try {
          freedBytes += statSync(full).size;
          rmSync(full, { force: true });
          removedItems.push(`tmp/${name}`);
        } catch {
          // Ignore locked temp file
        }
      }
    }
  }

  // 3. Clean NeroNet runtime data dir (STOP-completed-*, old supervisor-*.log, stale plugin pack staging)
  if (options.mode === "wsl-linux") {
    const distro = options.wslDistro?.trim();
    if (distro) {
      const cleanupJs = [
        `const fs = require("node:fs");`,
        `const path = require("node:path");`,
        `const dataDir = path.join(process.env.WORKDIR, "neronet", "data");`,
        `const removed = []; let freed = 0;`,
        `if (fs.existsSync(dataDir)) {`,
        `  const now = ${Math.floor(nowMs)};`,
        `  const logs = [];`,
        `  for (const name of fs.readdirSync(dataDir)) {`,
        `    const full = path.join(dataDir, name);`,
        `    let st; try { st = fs.lstatSync(full); } catch { continue; }`,
        `    if (st.isSymbolicLink()) continue;`,
        `    if (st.isFile() && /^STOP-completed-[0-9A-Za-z._-]+$/.test(name)) {`,
        `      try { freed += st.size; fs.rmSync(full, { force: true }); removed.push(name); } catch {}`,
        `    } else if (st.isFile() && /^supervisor-[0-9A-Za-z._-]+\\.log$/.test(name)) {`,
        `      logs.push({ name, full, mtimeMs: st.mtimeMs, size: st.size });`,
        `    } else if (st.isDirectory() && /^prismux-plugins(?:-legacy|\\.(?:staging|bak))-[0-9A-Za-z._-]+$/.test(name)) {`,
        `      try { fs.rmSync(full, { recursive: true, force: true }); removed.push(name + "/"); } catch {}`,
        `    }`,
        `  }`,
        `  logs.sort((a, b) => b.mtimeMs - a.mtimeMs);`,
        `  for (let i = 0; i < logs.length; i += 1) {`,
        `    if (i >= ${MAX_SUPERVISOR_LOGS_KEEP} || now - logs[i].mtimeMs > ${MAX_SUPERVISOR_LOG_AGE_MS}) {`,
        `      try { freed += logs[i].size; fs.rmSync(logs[i].full, { force: true }); removed.push(logs[i].name); } catch {}`,
        `    }`,
        `  }`,
        `}`,
        `const wslRoot = process.env.WORKDIR;`,
        `if (fs.existsSync(wslRoot)) {`,
        `  for (const name of fs.readdirSync(wslRoot)) {`,
        `    if (/^neronet\\.staging/.test(name)) {`,
        `      const full = path.join(wslRoot, name);`,
        `      try { const st = fs.lstatSync(full); if (!st.isSymbolicLink() && st.isDirectory()) { fs.rmSync(full, { recursive: true, force: true }); removed.push(name + "/"); } } catch {}`,
        `    }`,
        `  }`,
        `}`,
        `process.stdout.write(JSON.stringify({ removed, freed }));`,
      ].join(" ");
      try {
        const out = await execWslBashScript({
          distro,
          script: [
            ...buildWslWorkdirGuardLines(),
            "export WORKDIR",
            'NODE_BIN="node"',
            'if [ -x "${WORKDIR:?}/neronet/node" ]; then NODE_BIN="${WORKDIR:?}/neronet/node"; fi',
            `"$NODE_BIN" -e '${cleanupJs.replace(/'/g, "'\\''")}'`,
          ].join("\n"),
          timeoutMs: 12_000,
        });
        const parsed = JSON.parse(out.stdout.trim()) as { removed?: string[]; freed?: number };
        if (Array.isArray(parsed.removed)) removedItems.push(...parsed.removed);
        if (typeof parsed.freed === "number") freedBytes += parsed.freed;
      } catch {
        // Non-fatal if WSL is stopped or unreachable
      }
    }
  } else {
    const { dataDir } = resolveWindowsNeroNetDirs(options);
    freedBytes += cleanupLocalNeroNetDataDir(dataDir, nowMs, removedItems);
    // Also clean nested `<dataDir>/data` if portable isolated mode created it
    const nestedDataDir = join(dataDir, "data");
    if (isNonSymlinkDirectory(nestedDataDir)) {
      freedBytes += cleanupLocalNeroNetDataDir(nestedDataDir, nowMs, removedItems);
    }
  }

  const freedKb = Math.round(freedBytes / 1024);
  const message =
    removedItems.length > 0
      ? `已清理 ${removedItems.length} 项旧版缓存/残留标记/过期日志（释放约 ${freedKb >= 1024 ? `${(freedKb / 1024).toFixed(2)} MB` : `${freedKb} KB`}），账号绑定与核心配置已物理保护。`
      : "当前运行目录很整洁，未发现可清理的旧版缓存或残留日志（账号绑定与核心配置已保护）。";

  return {
    ok: true,
    mode: options.mode,
    removedCount: removedItems.length,
    freedBytes,
    removedItems,
    protectedFiles: PROTECTED_NERONET_DATA_FILES,
    message,
  };
}
