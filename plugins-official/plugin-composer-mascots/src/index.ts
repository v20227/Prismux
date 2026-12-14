import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import type { PluginContext, PluginManifest } from "@prismux/protocol";

export type MascotDisplayMode = "peek-first" | "full";
export type MascotPixelSize = 48 | 64 | 80;

export interface MascotPluginConfig {
  readonly enabled: boolean;
  readonly mode: MascotDisplayMode;
  readonly sizePx: MascotPixelSize;
  readonly positionXRatio: number;
  readonly overrideHarnessId: string | null;
  /** Enable seasonal/festival roof prop interactions & festive accessories via Prismux Seasonal Bridge. */
  readonly seasonalInteractionEnabled: boolean;
}

export interface MascotCatalogEntry {
  readonly harnessId: string;
  readonly displayName: string;
  readonly status: "ready" | "pending";
  readonly hasAtlas: boolean;
  readonly accentColor?: string;
}

interface AtlasSpec {
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly cols: number;
  readonly rows: number;
  readonly defaultMode: string;
  readonly rowsByState?: Readonly<Record<string, number>>;
}

interface LoadedCatalog {
  readonly schemaVersion: string;
  readonly defaultHarnessId: string;
  readonly atlasSpec: AtlasSpec;
  readonly mascots: ReadonlyArray<MascotCatalogEntry>;
  readonly atlasFileByHarness: ReadonlyMap<string, string>;
}

interface DeclarativePanelRegistrar {
  registerDeclarativePanel?: (
    panelId: string,
    spec: Record<string, unknown>,
    handlers?: {
      onAtomChange?: (key: string, value: unknown) => void;
      onAction?: (invocation: { readonly actionId: string }) => void;
    },
  ) => void;
}

interface RouteRequestMeta {
  readonly query?: Readonly<Record<string, string | undefined>>;
}

const PLUGIN_ID = "composer-mascots";
const FALLBACK_PLUGIN_VERSION = "0.6.0-rc.1";

const VALID_SIZES: ReadonlySet<number> = new Set([48, 64, 80]);
const OVERRIDE_HARNESS_PATTERN = /^[a-z0-9][a-z0-9_-]{0,48}$/;
const MIN_POSITION_RATIO = 0.04;
const MAX_POSITION_RATIO = 0.84;
const DEFAULT_POSITION_RATIO = 0.14;

const DEFAULT_CONFIG: MascotPluginConfig = Object.freeze({
  enabled: true,
  mode: "peek-first",
  sizePx: 64,
  positionXRatio: DEFAULT_POSITION_RATIO,
  overrideHarnessId: null,
  seasonalInteractionEnabled: true,
});

function resolvePluginRootDir(): string {
  const cleanUrl = new URL(import.meta.url);
  cleanUrl.search = "";
  const currentFile = NodeURL.fileURLToPath(cleanUrl);
  return NodePath.resolve(NodePath.dirname(currentFile), "..");
}

function readBundledManifestVersion(pluginRootDir: string): string {
  try {
    const manifestPath = NodePath.join(pluginRootDir, "plugin.manifest.json");
    const parsed = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8")) as unknown;
    if (
      isPlainRecord(parsed) &&
      typeof parsed["version"] === "string" &&
      parsed["version"].trim().length > 0
    ) {
      return parsed["version"].trim();
    }
  } catch {
    // Fall back to static release version when manifest file is unavailable.
  }
  return FALLBACK_PLUGIN_VERSION;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampPositionRatio(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_POSITION_RATIO;
  }
  return Math.min(MAX_POSITION_RATIO, Math.max(MIN_POSITION_RATIO, value));
}

function normalizeOverrideHarnessId(value: unknown, fallback: string | null = null): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed === "auto") return null;
  if (!OVERRIDE_HARNESS_PATTERN.test(trimmed)) return fallback;
  return trimmed === "agy" ? "antigravity" : trimmed;
}

export function normalizeConfig(
  raw: unknown,
  base: MascotPluginConfig = DEFAULT_CONFIG,
): MascotPluginConfig {
  const rec = isPlainRecord(raw) ? raw : {};
  const enabled = typeof rec["enabled"] === "boolean" ? rec["enabled"] : base.enabled;
  const mode: MascotDisplayMode =
    rec["mode"] === "full" || rec["mode"] === "peek-first" ? rec["mode"] : base.mode;
  const sizeCandidate = rec["sizePx"];
  const sizePx: MascotPixelSize =
    typeof sizeCandidate === "number" && VALID_SIZES.has(sizeCandidate)
      ? (sizeCandidate as MascotPixelSize)
      : base.sizePx;
  const positionXRatio =
    typeof rec["positionXRatio"] === "number"
      ? clampPositionRatio(rec["positionXRatio"])
      : base.positionXRatio;
  const hasOverrideField = Object.prototype.hasOwnProperty.call(rec, "overrideHarnessId");
  const overrideHarnessId = hasOverrideField
    ? normalizeOverrideHarnessId(rec["overrideHarnessId"], base.overrideHarnessId)
    : base.overrideHarnessId;
  const seasonalInteractionEnabled =
    typeof rec["seasonalInteractionEnabled"] === "boolean"
      ? rec["seasonalInteractionEnabled"]
      : base.seasonalInteractionEnabled;
  return {
    enabled,
    mode,
    sizePx,
    positionXRatio,
    overrideHarnessId,
    seasonalInteractionEnabled,
  };
}

function isPathInsideDir(candidatePath: string, baseDir: string): boolean {
  const resolvedBase = NodePath.resolve(baseDir);
  const resolvedCandidate = NodePath.resolve(candidatePath);
  const rel = NodePath.relative(resolvedBase, resolvedCandidate);
  return rel.length > 0 && !rel.startsWith("..") && !NodePath.isAbsolute(rel);
}

function loadCatalog(pluginRootDir: string): LoadedCatalog {
  const catalogPath = NodePath.join(pluginRootDir, "assets", "catalog.json");
  const atlasesDir = NodePath.join(pluginRootDir, "assets", "atlases");
  const raw = JSON.parse(NodeFS.readFileSync(catalogPath, "utf8")) as unknown;
  const rawRecord = isPlainRecord(raw) ? raw : {};
  const mascotsRaw = Array.isArray(rawRecord["mascots"]) ? rawRecord["mascots"] : [];

  const mascots: MascotCatalogEntry[] = [];
  const atlasFileByHarness = new Map<string, string>();

  for (const item of mascotsRaw) {
    if (!isPlainRecord(item) || typeof item["harnessId"] !== "string") continue;
    const harnessId = item["harnessId"].trim().toLowerCase();
    const displayName =
      typeof item["displayName"] === "string" && item["displayName"].trim().length > 0
        ? item["displayName"].trim()
        : harnessId;
    const atlasFile =
      typeof item["atlasFile"] === "string" && item["atlasFile"].trim().length > 0
        ? item["atlasFile"].trim()
        : `${harnessId}.png`;
    const candidatePath = NodePath.join(atlasesDir, atlasFile);
    const hasAtlas = isPathInsideDir(candidatePath, atlasesDir) && NodeFS.existsSync(candidatePath);

    if (hasAtlas) {
      atlasFileByHarness.set(harnessId, candidatePath);
    }

    mascots.push({
      harnessId,
      displayName,
      status: hasAtlas ? "ready" : "pending",
      hasAtlas,
      ...(typeof item["accentColor"] === "string" ? { accentColor: item["accentColor"] } : {}),
    });
  }

  const rawSpec = isPlainRecord(rawRecord["atlasSpec"]) ? rawRecord["atlasSpec"] : null;
  const atlasSpec: AtlasSpec = rawSpec
    ? {
        frameWidth: typeof rawSpec["frameWidth"] === "number" ? rawSpec["frameWidth"] : 80,
        frameHeight: typeof rawSpec["frameHeight"] === "number" ? rawSpec["frameHeight"] : 80,
        cols: typeof rawSpec["cols"] === "number" ? rawSpec["cols"] : 4,
        rows: typeof rawSpec["rows"] === "number" ? rawSpec["rows"] : 9,
        defaultMode:
          typeof rawSpec["defaultMode"] === "string" ? rawSpec["defaultMode"] : "peek-first",
        ...(isPlainRecord(rawSpec["rowsByState"])
          ? { rowsByState: rawSpec["rowsByState"] as Record<string, number> }
          : {}),
      }
    : {
        frameWidth: 80,
        frameHeight: 80,
        cols: 4,
        rows: 9,
        defaultMode: "peek-first",
      };

  return {
    schemaVersion:
      typeof rawRecord["schemaVersion"] === "string" ? rawRecord["schemaVersion"] : "1.1.0",
    defaultHarnessId:
      typeof rawRecord["defaultHarnessId"] === "string" &&
      rawRecord["defaultHarnessId"].trim().length > 0
        ? rawRecord["defaultHarnessId"].trim().toLowerCase()
        : "claude-code",
    atlasSpec,
    mascots,
    atlasFileByHarness,
  };
}

function readPersistedConfig(configPath: string): MascotPluginConfig {
  try {
    if (!NodeFS.existsSync(configPath)) {
      return { ...DEFAULT_CONFIG };
    }
    const raw = JSON.parse(NodeFS.readFileSync(configPath, "utf8")) as unknown;
    return normalizeConfig(raw, DEFAULT_CONFIG);
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function writePersistedConfig(configPath: string, nextConfig: MascotPluginConfig): void {
  const dir = NodePath.dirname(configPath);
  NodeFS.mkdirSync(dir, { recursive: true });
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  NodeFS.writeFileSync(tempPath, `${JSON.stringify(nextConfig, null, 2)}\n`, "utf8");
  NodeFS.renameSync(tempPath, configPath);
}

const RESOLVED_VERSION = readBundledManifestVersion(resolvePluginRootDir());

export const manifest: PluginManifest & { readonly ui: "components" } = {
  id: PLUGIN_ID,
  version: RESOLVED_VERSION,
  icon: "assets/icon.png",
  realms: ["daemon", "ui"],
  permissions: ["ui:panel"],
  modelVisible: false,
  ui: "components",
  behaviors: {
    autostart: true,
    requiresConfiguration: false,
  },
};

export function apply(ctx: PluginContext & DeclarativePanelRegistrar): void {
  const pluginRootDir = resolvePluginRootDir();
  const pluginVersion = readBundledManifestVersion(pluginRootDir);
  const catalog = loadCatalog(pluginRootDir);
  const dataDir =
    typeof ctx.dataDir === "string" && ctx.dataDir.trim().length > 0
      ? ctx.dataDir
      : NodePath.join(pluginRootDir, ".runtime-data");
  const configPath = NodePath.join(dataDir, "config.json");

  let currentConfig = readPersistedConfig(configPath);
  const atlasDataUrlCache = new Map<string, { readonly bytes: number; readonly dataUrl: string }>();

  const saveConfigPatch = (patch: unknown): MascotPluginConfig => {
    currentConfig = normalizeConfig(patch, currentConfig);
    writePersistedConfig(configPath, currentConfig);
    return { ...currentConfig };
  };

  ctx.registerRoute?.("GET", `/plugins/${PLUGIN_ID}/status`, () => {
    const readyHarnesses = catalog.mascots
      .filter((entry) => entry.hasAtlas)
      .map((entry) => entry.harnessId);
    const pendingHarnesses = catalog.mascots
      .filter((entry) => !entry.hasAtlas)
      .map((entry) => entry.harnessId);
    return {
      ok: true,
      pluginId: PLUGIN_ID,
      version: pluginVersion,
      config: { ...currentConfig },
      readyHarnesses,
      pendingHarnesses,
    };
  });

  ctx.registerRoute?.("GET", `/plugins/${PLUGIN_ID}/manifest`, () => ({
    ok: true,
    pluginId: PLUGIN_ID,
    pluginVersion,
    schemaVersion: catalog.schemaVersion,
    defaultHarnessId: catalog.defaultHarnessId,
    atlasSpec: catalog.atlasSpec,
    mascots: catalog.mascots,
    config: { ...currentConfig },
  }));

  ctx.registerRoute?.(
    "GET",
    `/plugins/${PLUGIN_ID}/atlas`,
    (_body: unknown, meta?: RouteRequestMeta) => {
      const rawHarnessId =
        typeof meta?.query?.["harnessId"] === "string" ? meta.query["harnessId"] : "";
      const harnessId = rawHarnessId.trim().toLowerCase();
      if (!OVERRIDE_HARNESS_PATTERN.test(harnessId)) {
        return {
          statusCode: 400,
          body: { ok: false, error: "Invalid harnessId parameter." },
        };
      }

      const atlasPath = catalog.atlasFileByHarness.get(harnessId);
      if (!atlasPath) {
        return {
          statusCode: 404,
          body: { ok: false, error: `No ready atlas bundled for Harness "${harnessId}".` },
        };
      }

      let cached = atlasDataUrlCache.get(harnessId);
      if (!cached) {
        const pngBytes = NodeFS.readFileSync(atlasPath);
        cached = {
          bytes: pngBytes.byteLength,
          dataUrl: `data:image/png;base64,${pngBytes.toString("base64")}`,
        };
        atlasDataUrlCache.set(harnessId, cached);
      }

      return {
        ok: true,
        harnessId,
        mimeType: "image/png",
        bytes: cached.bytes,
        dataUrl: cached.dataUrl,
      };
    },
  );

  ctx.registerRoute?.("GET", `/plugins/${PLUGIN_ID}/config`, () => ({
    ok: true,
    config: { ...currentConfig },
  }));

  ctx.registerRoute?.("POST", `/plugins/${PLUGIN_ID}/config`, (body: unknown) => {
    if (!isPlainRecord(body)) {
      return {
        statusCode: 400,
        body: { ok: false, error: "Config patch body must be a JSON object." },
      };
    }
    const updated = saveConfigPatch(body);
    return { ok: true, config: updated };
  });

  if (typeof ctx.registerDeclarativePanel === "function") {
    const readyList = catalog.mascots
      .filter((entry) => entry.hasAtlas)
      .map((entry) => entry.displayName)
      .join(" / ");
    const pendingList = catalog.mascots
      .filter((entry) => !entry.hasAtlas)
      .map((entry) => entry.displayName)
      .join(" / ");

    ctx.registerDeclarativePanel(
      "composer-mascots-panel",
      {
        schemaVersion: 1,
        ui: "components",
        title: "灵檐像素伴宠",
        atoms: [
          {
            key: "enabled",
            type: "boolean",
            defaultValue: currentConfig.enabled,
            persist: "plugin",
          },
          {
            key: "peekFirst",
            type: "boolean",
            defaultValue: currentConfig.mode === "peek-first",
            persist: "plugin",
          },
        ],
        actions: [
          { id: "reset_position", label: "重置屋檐位置" },
          { id: "follow_harness", label: "自动跟随当前模型" },
        ],
        root: {
          type: "Stack",
          id: "root",
          direction: "column",
          gap: "md",
          children: [
            {
              type: "Card",
              id: "summary-card",
              title: "模型像素伴宠图鉴",
              children: [
                {
                  type: "Stack",
                  id: "summary-stack",
                  direction: "column",
                  gap: "sm",
                  children: [
                    {
                      type: "Text",
                      id: "ready-text",
                      content: `已就绪伴宠图集：${readyList || "无"}`,
                    },
                    {
                      type: "Text",
                      id: "pending-text",
                      content: `待补充图集（自动回退）：${pendingList || "无"}`,
                      tone: "muted",
                    },
                    {
                      type: "Badge",
                      id: "token-badge",
                      label: "0 Token · 随当前模型切换",
                      variant: "success",
                    },
                  ],
                },
              ],
            },
            {
              type: "Stack",
              id: "controls-stack",
              direction: "column",
              gap: "sm",
              children: [
                {
                  type: "Switch",
                  id: "enabled-switch",
                  label: "在输入框屋檐显示伴宠",
                  atomKey: "enabled",
                },
                {
                  type: "Switch",
                  id: "peek-switch",
                  label: "空闲时默认探头姿态",
                  atomKey: "peekFirst",
                },
                {
                  type: "Button",
                  id: "reset-btn",
                  label: "重置横向位置",
                  actionId: "reset_position",
                  variant: "secondary",
                },
                {
                  type: "Button",
                  id: "follow-harness-btn",
                  label: "自动跟随当前模型",
                  actionId: "follow_harness",
                  variant: "secondary",
                },
              ],
            },
          ],
        },
      },
      {
        onAtomChange: (key, value) => {
          if (key === "enabled" && typeof value === "boolean") {
            saveConfigPatch({ enabled: value });
          } else if (key === "peekFirst" && typeof value === "boolean") {
            saveConfigPatch({ mode: value ? "peek-first" : "full" });
          }
        },
        onAction: (invocation) => {
          if (invocation.actionId === "reset_position") {
            saveConfigPatch({ positionXRatio: DEFAULT_POSITION_RATIO });
          } else if (invocation.actionId === "follow_harness") {
            saveConfigPatch({ overrideHarnessId: null });
          }
        },
      },
    );
  }

  ctx.effect(() => {
    atlasDataUrlCache.clear();
  });

  ctx.logger?.info?.(
    `Loaded ${catalog.atlasFileByHarness.size}/${catalog.mascots.length} Harness sprite atlases (modelVisible=false).`,
  );
}
