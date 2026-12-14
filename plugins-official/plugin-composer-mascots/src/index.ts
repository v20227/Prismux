import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import type { PluginContext, PluginManifest } from "@prismux/protocol";

export type MascotDisplayMode = "peek-first" | "full";
export type MascotPixelSize = 48 | 64 | 80;
export type MascotAtlasPack = "base" | "seasonal";

export interface MascotPluginConfig {
  readonly enabled: boolean;
  readonly mode: MascotDisplayMode;
  readonly sizePx: MascotPixelSize;
  readonly positionXRatio: number;
  readonly overrideHarnessId: string | null;
  /** Enable native seasonal/festival pixel animations & roof prop interactions via Prismux Seasonal Bridge. */
  readonly seasonalInteractionEnabled: boolean;
}

export interface MascotCatalogEntry {
  readonly harnessId: string;
  readonly displayName: string;
  readonly status: "ready" | "pending";
  readonly hasAtlas: boolean;
  readonly hasSeasonalAtlas: boolean;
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

export interface SeasonalAtlasSpec {
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly cols: number;
  readonly rows: number;
  readonly rowsByActivity: Readonly<Record<string, number>>;
}

interface LoadedCatalog {
  readonly schemaVersion: string;
  readonly defaultHarnessId: string;
  readonly atlasSpec: AtlasSpec;
  readonly seasonalAtlasSpec: SeasonalAtlasSpec;
  readonly mascots: ReadonlyArray<MascotCatalogEntry>;
  readonly atlasFileByHarness: ReadonlyMap<string, string>;
  readonly seasonalAtlasFileByHarness: ReadonlyMap<string, string>;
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

export const CANONICAL_MODEL_MASCOT_IDS: ReadonlySet<string> = new Set([
  "claude",
  "gemini",
  "gpt",
  "deepseek",
  "glm",
  "qwen",
  "grok",
  "minimax",
  "kimi",
  "hunyuan",
  "muse",
  "mimo",
]);

/** Backward-compatible mapping from legacy agent/harness IDs to canonical model mascot IDs. */
export const LEGACY_MASCOT_ID_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "claude-code": "claude",
  antigravity: "gemini",
  agy: "gemini",
  codex: "gpt",
  openai: "gpt",
  dsh: "deepseek",
  zcode: "glm",
  qoder: "qwen",
  grokbuild: "grok",
  "muse-code": "muse",
  musecode: "muse",
  "muse-spark": "muse",
  llama: "muse",
});

export function normalizeMascotIdAlias(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return LEGACY_MASCOT_ID_ALIASES[trimmed] ?? trimmed;
}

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
  if (!OVERRIDE_HARNESS_PATTERN.test(trimmed)) return null;
  const canonical = normalizeMascotIdAlias(trimmed);
  return CANONICAL_MODEL_MASCOT_IDS.has(canonical) ? canonical : null;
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

const DEFAULT_SEASONAL_ROWS_BY_ACTIVITY: Readonly<Record<string, number>> = Object.freeze({
  walk: 0,
  "season:spring": 1,
  "season:summer": 2,
  "season:autumn": 3,
  "season:winter": 4,
  "festival:spring-festival": 5,
  "festival:lantern-festival": 6,
  "festival:qingming": 7,
  "festival:dragon-boat": 8,
  "festival:qixi": 9,
  "festival:mid-autumn": 10,
  "festival:double-ninth": 11,
  "festival:new-year": 12,
  "festival:valentines": 13,
  "festival:easter": 14,
  "festival:halloween": 15,
  "festival:christmas": 16,
});

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function parseSeasonalAtlasSpec(raw: unknown): SeasonalAtlasSpec {
  const rawSpec = isPlainRecord(raw) ? raw : null;
  const frameWidth = readPositiveInt(rawSpec?.["frameWidth"], 80);
  const frameHeight = readPositiveInt(rawSpec?.["frameHeight"], 80);
  const cols = readPositiveInt(rawSpec?.["cols"], 6);
  const rows = readPositiveInt(rawSpec?.["rows"], 17);

  const parsedRowsByActivity: Record<string, number> = {};
  const rawRowsByActivity = isPlainRecord(rawSpec?.["rowsByActivity"])
    ? rawSpec["rowsByActivity"]
    : null;
  if (rawRowsByActivity) {
    for (const [key, value] of Object.entries(rawRowsByActivity)) {
      const normalizedKey = key.trim();
      if (
        normalizedKey.length > 0 &&
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value < rows
      ) {
        parsedRowsByActivity[normalizedKey] = value;
      }
    }
  }

  return {
    frameWidth,
    frameHeight,
    cols,
    rows,
    rowsByActivity:
      Object.keys(parsedRowsByActivity).length > 0
        ? parsedRowsByActivity
        : { ...DEFAULT_SEASONAL_ROWS_BY_ACTIVITY },
  };
}

function loadCatalog(pluginRootDir: string): LoadedCatalog {
  const catalogPath = NodePath.join(pluginRootDir, "assets", "catalog.json");
  const atlasesDir = NodePath.join(pluginRootDir, "assets", "atlases");
  const raw = JSON.parse(NodeFS.readFileSync(catalogPath, "utf8")) as unknown;
  const rawRecord = isPlainRecord(raw) ? raw : {};
  const mascotsRaw = Array.isArray(rawRecord["mascots"]) ? rawRecord["mascots"] : [];

  const mascots: MascotCatalogEntry[] = [];
  const atlasFileByHarness = new Map<string, string>();
  const seasonalAtlasFileByHarness = new Map<string, string>();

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

    const seasonalAtlasFile =
      typeof item["seasonalAtlasFile"] === "string" && item["seasonalAtlasFile"].trim().length > 0
        ? item["seasonalAtlasFile"].trim()
        : `seasonal/${harnessId}.png`;
    const seasonalCandidatePath = NodePath.join(atlasesDir, seasonalAtlasFile);
    const hasSeasonalAtlas =
      isPathInsideDir(seasonalCandidatePath, atlasesDir) &&
      NodeFS.existsSync(seasonalCandidatePath);

    if (hasSeasonalAtlas) {
      seasonalAtlasFileByHarness.set(harnessId, seasonalCandidatePath);
    }

    mascots.push({
      harnessId,
      displayName,
      status: hasAtlas ? "ready" : "pending",
      hasAtlas,
      hasSeasonalAtlas,
      ...(typeof item["accentColor"] === "string" ? { accentColor: item["accentColor"] } : {}),
    });
  }

  const rawSpec = isPlainRecord(rawRecord["atlasSpec"]) ? rawRecord["atlasSpec"] : null;
  const atlasSpec: AtlasSpec = rawSpec
    ? {
        frameWidth: readPositiveInt(rawSpec["frameWidth"], 80),
        frameHeight: readPositiveInt(rawSpec["frameHeight"], 80),
        cols: readPositiveInt(rawSpec["cols"], 6),
        rows: readPositiveInt(rawSpec["rows"], 9),
        defaultMode:
          typeof rawSpec["defaultMode"] === "string" ? rawSpec["defaultMode"] : "peek-first",
        ...(isPlainRecord(rawSpec["rowsByState"])
          ? { rowsByState: rawSpec["rowsByState"] as Record<string, number> }
          : {}),
      }
    : {
        frameWidth: 80,
        frameHeight: 80,
        cols: 6,
        rows: 9,
        defaultMode: "peek-first",
      };

  const seasonalAtlasSpec = parseSeasonalAtlasSpec(rawRecord["seasonalAtlasSpec"]);

  return {
    schemaVersion:
      typeof rawRecord["schemaVersion"] === "string" ? rawRecord["schemaVersion"] : "2.1.0",
    defaultHarnessId:
      typeof rawRecord["defaultHarnessId"] === "string" &&
      rawRecord["defaultHarnessId"].trim().length > 0
        ? normalizeMascotIdAlias(rawRecord["defaultHarnessId"])
        : "claude",
    atlasSpec,
    seasonalAtlasSpec,
    mascots,
    atlasFileByHarness,
    seasonalAtlasFileByHarness,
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
    const readySeasonalHarnesses = catalog.mascots
      .filter((entry) => entry.hasSeasonalAtlas)
      .map((entry) => entry.harnessId);
    return {
      ok: true,
      pluginId: PLUGIN_ID,
      version: pluginVersion,
      config: { ...currentConfig },
      readyHarnesses,
      pendingHarnesses,
      readySeasonalHarnesses,
    };
  });

  ctx.registerRoute?.("GET", `/plugins/${PLUGIN_ID}/manifest`, () => ({
    ok: true,
    pluginId: PLUGIN_ID,
    pluginVersion,
    schemaVersion: catalog.schemaVersion,
    defaultHarnessId: catalog.defaultHarnessId,
    atlasSpec: catalog.atlasSpec,
    seasonalAtlasSpec: catalog.seasonalAtlasSpec,
    mascots: catalog.mascots,
    config: { ...currentConfig },
  }));

  ctx.registerRoute?.(
    "GET",
    `/plugins/${PLUGIN_ID}/atlas`,
    (_body: unknown, meta?: RouteRequestMeta) => {
      const rawHarnessId =
        typeof meta?.query?.["harnessId"] === "string" ? meta.query["harnessId"] : "";
      const trimmedHarnessId = rawHarnessId.trim().toLowerCase();
      if (!OVERRIDE_HARNESS_PATTERN.test(trimmedHarnessId)) {
        return {
          statusCode: 400,
          body: { ok: false, error: "Invalid harnessId parameter." },
        };
      }
      const harnessId = normalizeMascotIdAlias(trimmedHarnessId);

      const rawPack = meta?.query?.["pack"];
      const normalizedPack =
        rawPack === undefined || rawPack === "" ? "base" : rawPack.trim().toLowerCase();
      if (normalizedPack !== "base" && normalizedPack !== "seasonal") {
        return {
          statusCode: 400,
          body: { ok: false, error: 'Invalid pack parameter. Expected "base" or "seasonal".' },
        };
      }
      const pack: MascotAtlasPack = normalizedPack;

      const atlasPath =
        pack === "seasonal"
          ? catalog.seasonalAtlasFileByHarness.get(harnessId)
          : catalog.atlasFileByHarness.get(harnessId);
      if (!atlasPath) {
        return {
          statusCode: 404,
          body: {
            ok: false,
            error:
              pack === "seasonal"
                ? `No ready seasonal atlas bundled for Harness "${harnessId}".`
                : `No ready atlas bundled for Harness "${harnessId}".`,
          },
        };
      }

      const cacheKey = `${pack}:${harnessId}`;
      let cached = atlasDataUrlCache.get(cacheKey);
      if (!cached) {
        const pngBytes = NodeFS.readFileSync(atlasPath);
        cached = {
          bytes: pngBytes.byteLength,
          dataUrl: `data:image/png;base64,${pngBytes.toString("base64")}`,
        };
        atlasDataUrlCache.set(cacheKey, cached);
      }

      return {
        ok: true,
        harnessId,
        pack,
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
    `Loaded ${catalog.atlasFileByHarness.size}/${catalog.mascots.length} base and ${catalog.seasonalAtlasFileByHarness.size}/${catalog.mascots.length} seasonal Harness sprite atlases (modelVisible=false).`,
  );
}
