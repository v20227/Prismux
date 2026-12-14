import {
  DEFAULT_APPEARANCE_CONFIG,
  DEFAULT_REASONING_SLIDER_CONFIG,
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  DEFAULT_THINKING_INDICATOR_CONFIG,
  THINKING_GIF_MAX_STORED_BYTES,
  applyPrismuxAppearanceToDocument,
  bytesToBase64,
  installPrismuxFloatingScrollbars,
  installPrismuxShellCutout,
  normalizeAppearanceConfig,
  normalizeThinkingIndicatorConfig,
  resolveBasePolarity,
  setThemeModeWithGlassAutoWake,
  type AppearanceConfig,
  type DeepPartialAppearanceConfig,
  type ReasoningSliderConfig,
  type ThemeMode,
  type ThinkingGifOptimizationResult,
  type ThinkingGifResolvedUrls,
} from "@prismux/appearance";
import {
  installGlobalSeasonalBridge,
  refreshSeasonalClock,
  updateSeasonalAtmosphereConfig,
} from "./seasonal/seasonalSceneBridge";
import { SeasonalControlPanelDialog } from "./seasonal/SeasonalControlPanelDialog";
import {
  createBlobUrlRegistry,
  createDefaultSettings,
  createWallpaperStore,
  normalizeWallpaperSettingsPatch,
  type BlobUrlRegistry,
  type SystemFontsResult,
  type UserPropDef,
  type UserPropType,
  type WallpaperHostAdapter,
  type WallpaperInventoryResult,
  type WallpaperItem,
  type WallpaperSettingsState,
  type WallpaperSettingsTabId,
  type WallpaperStore,
} from "@prismux/wallpaper";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  setAppearanceMode,
  subscribeRenderedAppearance,
  syncBrowserChromeTheme,
} from "../hooks/useTheme";
import type { AppRouter } from "../router";
import {
  prismuxDaemonClient,
  type DaemonChiefStatusResponse,
  type DaemonConnectionInfo,
  type DaemonKillStalePtyResponse,
  type DaemonKillSystemPortResponse,
  type DaemonSystemResourcesResponse,
  type DaemonUpdaterStatusResponse,
  type DaemonWallpaperItemDto,
  type PrismuxDaemonClient,
} from "./daemonClient";
import {
  createPrismuxTelemetryMirror,
  PrismuxTelemetryProvider,
  useOptionalPrismuxTelemetry,
  usePrismuxTelemetry,
  type PrismuxTelemetryContextValue,
} from "./PrismuxTelemetryContext";
import type { PortsScanState } from "./statusBar/portsPolling";

export { useOptionalPrismuxTelemetry, usePrismuxTelemetry, type PrismuxTelemetryContextValue };

export type PrismuxDialMode = "agent" | "oracle" | "review";

export interface PrismuxChiefSlotState {
  readonly provider: string;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly dialMode: PrismuxDialMode;
  readonly secretaryName: string | null;
  readonly avatarRevision: string | null;
  readonly agentsMdPath: string | null;
  readonly threadId: string | null;
  readonly serverThreadId: string | null;
  readonly hydrated: boolean;
}

const CHIEF_SLOT_SYNC_EVENT = "prismux:chief-slot-updated";

const DEFAULT_CHIEF_SLOT_STATE: PrismuxChiefSlotState = {
  provider: "codex",
  model: null,
  reasoningEffort: null,
  dialMode: "agent",
  secretaryName: null,
  avatarRevision: null,
  agentsMdPath: null,
  threadId: null,
  serverThreadId: null,
  hydrated: false,
};

export interface PrismuxUpdaterBadgeState {
  readonly currentVersion: string | null;
  readonly latestVersion: string | null;
  readonly hasUpdate: boolean;
  readonly installState:
    | "idle"
    | "checking"
    | "available"
    | "up-to-date"
    | "downloading"
    | "extracting"
    | "verifying"
    | "ready"
    | "installing"
    | "error";
  readonly downloadPercent: number | null;
  readonly portableMode: boolean;
  readonly downloadedFilePath: string | null;
  readonly downloadedSha256: string | null;
  readonly sourceUsed: string | null;
  readonly checking: boolean;
}

export interface PrismuxPortsPopoverRequest {
  readonly id: number;
  readonly workspace?: string | null;
}

export interface PrismuxRuntimeContextValue {
  daemon: PrismuxDaemonClient;
  daemonInfo: DaemonConnectionInfo;
  appearance: AppearanceConfig;
  setAppearance: (next: AppearanceConfig | ((prev: AppearanceConfig) => AppearanceConfig)) => void;
  setThemeMode: (mode: ThemeMode) => void;
  thinkingGifUrls: ThinkingGifResolvedUrls | null;
  uploadThinkingGif: (result: ThinkingGifOptimizationResult) => Promise<AppearanceConfig>;
  resetThinkingGif: () => Promise<AppearanceConfig>;
  wallpaperStore: WallpaperStore;
  wallpaperHost: WallpaperHostAdapter;
  occluded: boolean;
  systemFonts: string[];
  refreshSystemFonts: (forceRefresh?: boolean) => Promise<string[]>;
  chiefSlot: PrismuxChiefSlotState;
  chiefProvider: string;
  dialMode: PrismuxDialMode;
  refreshChief: () => Promise<PrismuxChiefSlotState | null>;
  switchChief: (next: {
    provider?: string;
    model?: string;
    reasoningEffort?: string;
    defaultEffort?: string;
    dialMode?: PrismuxDialMode;
    secretaryName?: string;
  }) => Promise<void>;
  portsState: PortsScanState;
  refreshSystemPorts: (workspace?: string) => Promise<void>;
  killSystemPort: (pid: number) => Promise<DaemonKillSystemPortResponse>;
  systemResources: DaemonSystemResourcesResponse | null;
  resourcesLoading: boolean;
  resourcesError: string | null;
  refreshSystemResources: () => Promise<void>;
  killStalePty: (sessionId: string) => Promise<DaemonKillStalePtyResponse>;
  updaterBadge: PrismuxUpdaterBadgeState;
  refreshUpdaterStatus: () => Promise<void>;
  portsPopoverRequest: PrismuxPortsPopoverRequest | null;
  requestOpenPortsPopover: (workspace?: string | null) => void;
}

export interface PrismuxActionsContextValue {
  readonly daemon: PrismuxDaemonClient;
  readonly wallpaperStore: WallpaperStore;
  readonly wallpaperHost: WallpaperHostAdapter;
  readonly setAppearance: PrismuxRuntimeContextValue["setAppearance"];
  readonly setThemeMode: PrismuxRuntimeContextValue["setThemeMode"];
  readonly uploadThinkingGif: PrismuxRuntimeContextValue["uploadThinkingGif"];
  readonly resetThinkingGif: PrismuxRuntimeContextValue["resetThinkingGif"];
  readonly refreshSystemFonts: PrismuxRuntimeContextValue["refreshSystemFonts"];
  readonly refreshChief: PrismuxRuntimeContextValue["refreshChief"];
  readonly switchChief: PrismuxRuntimeContextValue["switchChief"];
  readonly refreshSystemPorts: PrismuxRuntimeContextValue["refreshSystemPorts"];
  readonly killSystemPort: PrismuxRuntimeContextValue["killSystemPort"];
  readonly refreshSystemResources: PrismuxRuntimeContextValue["refreshSystemResources"];
  readonly killStalePty: PrismuxRuntimeContextValue["killStalePty"];
  readonly refreshUpdaterStatus: PrismuxRuntimeContextValue["refreshUpdaterStatus"];
  readonly requestOpenPortsPopover: PrismuxRuntimeContextValue["requestOpenPortsPopover"];
}

export interface PrismuxThinkingIndicatorSlice {
  readonly thinkingIndicator: AppearanceConfig["thinkingIndicator"];
  readonly thinkingGifUrls: ThinkingGifResolvedUrls | null;
}

export interface PrismuxChiefSlotSlice {
  readonly chiefSlot: PrismuxChiefSlotState;
  readonly chiefProvider: string;
  readonly dialMode: PrismuxDialMode;
}

const PrismuxActionsContext = createContext<PrismuxActionsContextValue | null>(null);
const PrismuxThinkingIndicatorContext = createContext<PrismuxThinkingIndicatorSlice | null>(null);
const PrismuxReasoningSliderContext = createContext<ReasoningSliderConfig | null>(null);
const PrismuxUpdaterBadgeContext = createContext<PrismuxUpdaterBadgeState | null>(null);
const PrismuxChiefSlotContext = createContext<PrismuxChiefSlotSlice | null>(null);

const APPEARANCE_STORAGE_KEY = "prismux.appearance.v1";
const WALLPAPER_STORAGE_KEY = "prismux.wallpaper.settings.v1";
const ACTIVE_WALLPAPER_ITEM_STORAGE_KEY = "prismux.wallpaper.activeItem.v1";
const DAEMON_SAVE_DEBOUNCE_MS = 320;

const VALID_USER_PROP_TYPES = new Set<UserPropType>([
  "color",
  "bool",
  "slider",
  "combo",
  "text",
  "textinput",
  "file",
  "directory",
  "group",
  "other",
]);

function readLocalJson<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sanitizeAppearanceForStorage(
  cfg: AppearanceConfig,
  stripInlineBinary: boolean,
): AppearanceConfig {
  if (!stripInlineBinary) {
    return cfg;
  }
  const {
    inlineGifDataUrl: _gif,
    inlineStaticDataUrl: _png,
    ...cleanIndicator
  } = cfg.thinkingIndicator;
  return {
    ...cfg,
    thinkingIndicator: cleanIndicator,
  };
}

function writeLocalJson(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function clampInt(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, value)));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeUserProps(
  rawProps: DaemonWallpaperItemDto["userProperties"],
): UserPropDef[] | undefined {
  if (!Array.isArray(rawProps) || rawProps.length === 0) return undefined;
  return rawProps.map((prop) => {
    const ptype = VALID_USER_PROP_TYPES.has(prop.ptype as UserPropType)
      ? (prop.ptype as UserPropType)
      : "other";
    return {
      name: prop.name,
      ptype,
      text: prop.text,
      order: prop.order,
      value: prop.value,
      defaultValue: prop.defaultValue,
      overridden: prop.overridden,
      ...(prop.condition !== undefined ? { condition: prop.condition } : {}),
      ...(prop.min !== undefined ? { min: prop.min } : {}),
      ...(prop.max !== undefined ? { max: prop.max } : {}),
      ...(prop.step !== undefined ? { step: prop.step } : {}),
      ...(prop.options !== undefined ? { options: prop.options } : {}),
      ...(prop.fileType !== undefined ? { fileType: prop.fileType } : {}),
    };
  });
}

function mapDaemonWallpaperItem(
  dto: DaemonWallpaperItemDto,
  daemon: PrismuxDaemonClient,
): WallpaperItem {
  const previewUrl = daemon.resolveMediaUrl(dto.previewUrl);
  const mediaUrl = daemon.resolveMediaUrl(dto.mediaUrl ?? dto.webEntryUrl ?? null);
  const userProperties = normalizeUserProps(dto.userProperties);
  return {
    id: dto.id,
    title: dto.title,
    type: dto.type,
    source: dto.source,
    previewUrl,
    mediaUrl,
    filePath: dto.filePath,
    ...(dto.dirPath !== undefined ? { dirPath: dto.dirPath } : {}),
    width: dto.width,
    height: dto.height,
    orientation: dto.orientation,
    contentRating: dto.contentRating,
    ...(userProperties !== undefined ? { userProperties } : {}),
    ...(dto.tags !== undefined ? { tags: dto.tags } : {}),
    ...(dto.schemeColor !== undefined ? { schemeColor: dto.schemeColor } : {}),
    ...(dto.builtinSceneId !== undefined ? { builtinSceneId: dto.builtinSceneId } : {}),
    ...(dto.sceneLiveSupported !== undefined ? { sceneLiveSupported: dto.sceneLiveSupported } : {}),
    ...(dto.webLiveSupported !== undefined ? { webLiveSupported: dto.webLiveSupported } : {}),
    ...(dto.fileSize !== undefined ? { fileSize: dto.fileSize } : {}),
    ...(dto.mtimeMs !== undefined ? { mtimeMs: dto.mtimeMs } : {}),
  };
}

function isCacheableActiveWallpaperItem(item: WallpaperItem): boolean {
  if (!item.id || item.source === "builtin") return false;
  if (item.mediaUrl?.startsWith("blob:") || item.mediaUrl?.startsWith("data:")) return false;
  return true;
}

function rehydrateCachedWallpaperItem(
  raw: unknown,
  daemon: PrismuxDaemonClient,
): WallpaperItem | null {
  if (!isPlainRecord(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const type = raw.type;
  const source = raw.source;
  if (
    id.length === 0 ||
    (type !== "video" && type !== "image" && type !== "web" && type !== "scene") ||
    (source !== "steam" && source !== "custom")
  ) {
    return null;
  }
  const sceneLiveSupported = raw.sceneLiveSupported === true;
  const mediaUrl =
    type === "web"
      ? daemon.buildMediaUrl("web", id, "index.html")
      : type === "scene" && source === "steam" && sceneLiveSupported
        ? daemon.buildMediaUrl("scene", id, "index.html")
        : daemon.buildMediaUrl("media", id);
  const previewUrl =
    typeof raw.previewUrl === "string" && raw.previewUrl.length > 0
      ? daemon.buildMediaUrl("preview", id)
      : null;
  return {
    id,
    title: typeof raw.title === "string" ? raw.title : id,
    type,
    source,
    previewUrl,
    mediaUrl,
    filePath: typeof raw.filePath === "string" ? raw.filePath : null,
    ...(typeof raw.dirPath === "string" ? { dirPath: raw.dirPath } : {}),
    width: typeof raw.width === "number" ? raw.width : null,
    height: typeof raw.height === "number" ? raw.height : null,
    orientation:
      raw.orientation === "landscape" ||
      raw.orientation === "portrait" ||
      raw.orientation === "square"
        ? raw.orientation
        : "unknown",
    contentRating:
      raw.contentRating === "everyone" ||
      raw.contentRating === "pg13" ||
      raw.contentRating === "mature"
        ? raw.contentRating
        : "unrated",
    ...(sceneLiveSupported ? { sceneLiveSupported: true } : {}),
    ...(raw.webLiveSupported === true ? { webLiveSupported: true } : {}),
    ...(typeof raw.schemeColor === "string" ? { schemeColor: raw.schemeColor } : {}),
  };
}

function appearanceToWallpaperPatch(
  cfg: AppearanceConfig,
  current: WallpaperSettingsState,
): Partial<WallpaperSettingsState> {
  const patch: Partial<WallpaperSettingsState> = {};
  const setIfChanged = <K extends keyof WallpaperSettingsState>(
    key: K,
    nextVal: WallpaperSettingsState[K],
  ) => {
    if (current[key] !== nextVal) {
      patch[key] = nextVal;
    }
  };

  setIfChanged("themeMode", cfg.themeMode);
  if (
    current.glassColor.light !== cfg.glassColor ||
    current.glassColor.dark !== cfg.glassDarkColor
  ) {
    patch.glassColor = {
      light: cfg.glassColor,
      dark: cfg.glassDarkColor,
    };
  }
  setIfChanged("glassDarkSeparate", cfg.glassDarkSeparate);
  setIfChanged("glassAlpha", clampInt(100 - cfg.glassRegions.surface.op, 0, 100));
  setIfChanged("blur", clampInt(cfg.glassRegions.surface.blur, 0, 48));
  setIfChanged("glassFidelity", clampInt(cfg.glassFidelity, 0, 100));
  setIfChanged("thinkingMode", cfg.thinkingMode);
  setIfChanged("leftSidebarGlass", cfg.leftSidebarGlass);
  setIfChanged("titlebarGlass", cfg.titlebarGlass);
  setIfChanged("sidebarGlass", cfg.rightSidebarGlass);
  setIfChanged("sidebarFullClear", cfg.rightSidebarFullClear);

  const nextAccent = cfg.accentMode === "custom" ? cfg.accent : "";
  setIfChanged("accent", nextAccent);
  setIfChanged("uiColorCustom", cfg.uiColorCustom.enabled);
  setIfChanged("uiColorSend", cfg.uiColorCustom.send);
  setIfChanged("uiColorLink", cfg.uiColorCustom.link);
  setIfChanged("uiColorFileIcon", cfg.uiColorCustom.fileIcon);
  setIfChanged("uiColorTab", cfg.uiColorCustom.tab);
  setIfChanged("uiColorDeepDiving", cfg.uiColorCustom.deepDiving);
  setIfChanged("caretColor", cfg.caretColor);
  setIfChanged("globalFamily", cfg.typography.fontFamily);
  setIfChanged("terminalFamily", cfg.typography.codeFontFamily);

  const curColors = current.themeColors;
  if (
    curColors.primary.light !== cfg.typography.light.headingColor ||
    curColors.primary.dark !== cfg.typography.dark.headingColor ||
    curColors.secondary.light !== cfg.typography.light.textColor ||
    curColors.secondary.dark !== cfg.typography.dark.textColor ||
    curColors.muted.light !== cfg.typography.light.mutedColor ||
    curColors.muted.dark !== cfg.typography.dark.mutedColor
  ) {
    patch.themeColors = {
      primary: {
        light: cfg.typography.light.headingColor,
        dark: cfg.typography.dark.headingColor,
      },
      secondary: {
        light: cfg.typography.light.textColor,
        dark: cfg.typography.dark.textColor,
      },
      tertiary: { ...curColors.tertiary },
      muted: {
        light: cfg.typography.light.mutedColor,
        dark: cfg.typography.dark.mutedColor,
      },
    };
  }

  return patch;
}

function diffWallpaperToAppearance(
  prevAppearance: AppearanceConfig,
  prevWs: WallpaperSettingsState,
  nextWs: WallpaperSettingsState,
): { changed: boolean; next: AppearanceConfig } {
  let changed = false;
  let next: AppearanceConfig = prevAppearance;

  if (nextWs.themeMode !== prevWs.themeMode && nextWs.themeMode !== next.themeMode) {
    next = setThemeModeWithGlassAutoWake(next, nextWs.themeMode);
    changed = true;
  }

  const surfaceOpChanged = nextWs.glassAlpha !== prevWs.glassAlpha;
  const surfaceBlurChanged = nextWs.blur !== prevWs.blur;
  if (surfaceOpChanged || surfaceBlurChanged) {
    const nextOp = clampInt(100 - nextWs.glassAlpha, 0, 100);
    const nextBlur = clampInt(nextWs.blur, 0, 40);
    if (next.glassRegions.surface.op !== nextOp || next.glassRegions.surface.blur !== nextBlur) {
      next = {
        ...next,
        glassPreset: next.glassPreset === "off" && next.themeMode !== "glass" ? "off" : "custom",
        glassRegions: {
          ...next.glassRegions,
          surface: { op: nextOp, blur: nextBlur },
        },
      };
      changed = true;
    }
  }

  if (
    nextWs.glassColor.light !== prevWs.glassColor.light ||
    nextWs.glassColor.dark !== prevWs.glassColor.dark ||
    nextWs.glassDarkSeparate !== prevWs.glassDarkSeparate
  ) {
    next = {
      ...next,
      glassColor: nextWs.glassColor.light || next.glassColor,
      glassDarkColor: nextWs.glassColor.dark || next.glassDarkColor,
      glassDarkSeparate: nextWs.glassDarkSeparate,
    };
    changed = true;
  }

  if (nextWs.glassFidelity !== prevWs.glassFidelity) {
    next = { ...next, glassFidelity: clampInt(nextWs.glassFidelity, 0, 100) };
    changed = true;
  }

  if (nextWs.thinkingMode !== prevWs.thinkingMode) {
    next = { ...next, thinkingMode: nextWs.thinkingMode };
    changed = true;
  }

  if (
    nextWs.leftSidebarGlass !== prevWs.leftSidebarGlass ||
    nextWs.titlebarGlass !== prevWs.titlebarGlass ||
    nextWs.sidebarGlass !== prevWs.sidebarGlass ||
    nextWs.sidebarFullClear !== prevWs.sidebarFullClear
  ) {
    next = {
      ...next,
      leftSidebarGlass: nextWs.leftSidebarGlass,
      titlebarGlass: nextWs.titlebarGlass,
      rightSidebarGlass: nextWs.sidebarGlass,
      rightSidebarFullClear: nextWs.sidebarFullClear,
    };
    changed = true;
  }

  if (nextWs.accent !== prevWs.accent) {
    next = {
      ...next,
      accentMode: nextWs.accent ? "custom" : "system",
      accent: nextWs.accent || next.accent,
    };
    changed = true;
  }

  if (
    nextWs.uiColorCustom !== prevWs.uiColorCustom ||
    nextWs.uiColorSend !== prevWs.uiColorSend ||
    nextWs.uiColorLink !== prevWs.uiColorLink ||
    nextWs.uiColorFileIcon !== prevWs.uiColorFileIcon ||
    nextWs.uiColorTab !== prevWs.uiColorTab ||
    nextWs.uiColorDeepDiving !== prevWs.uiColorDeepDiving
  ) {
    next = {
      ...next,
      uiColorCustom: {
        enabled: nextWs.uiColorCustom,
        send: nextWs.uiColorSend,
        link: nextWs.uiColorLink,
        fileIcon: nextWs.uiColorFileIcon,
        tab: nextWs.uiColorTab,
        deepDiving: nextWs.uiColorDeepDiving,
      },
    };
    changed = true;
  }

  if (nextWs.caretColor !== prevWs.caretColor) {
    next = { ...next, caretColor: nextWs.caretColor };
    changed = true;
  }

  if (
    nextWs.globalFamily !== prevWs.globalFamily ||
    nextWs.terminalFamily !== prevWs.terminalFamily ||
    nextWs.themeColors.primary.light !== prevWs.themeColors.primary.light ||
    nextWs.themeColors.primary.dark !== prevWs.themeColors.primary.dark ||
    nextWs.themeColors.secondary.light !== prevWs.themeColors.secondary.light ||
    nextWs.themeColors.secondary.dark !== prevWs.themeColors.secondary.dark ||
    nextWs.themeColors.muted.light !== prevWs.themeColors.muted.light ||
    nextWs.themeColors.muted.dark !== prevWs.themeColors.muted.dark
  ) {
    next = {
      ...next,
      typography: {
        ...next.typography,
        fontFamily: nextWs.globalFamily,
        codeFontFamily: nextWs.terminalFamily,
        light: {
          headingColor: nextWs.themeColors.primary.light,
          textColor: nextWs.themeColors.secondary.light,
          mutedColor: nextWs.themeColors.muted.light,
        },
        dark: {
          headingColor: nextWs.themeColors.primary.dark,
          textColor: nextWs.themeColors.secondary.dark,
          mutedColor: nextWs.themeColors.muted.dark,
        },
      },
    };
    changed = true;
  }

  return {
    changed,
    next: changed ? normalizeAppearanceConfig(next) : prevAppearance,
  };
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Unexpected FileReader result"));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function normalizeDialMode(raw: unknown): PrismuxDialMode {
  if (raw === "oracle" || raw === "review" || raw === "agent") {
    return raw;
  }
  return "agent";
}

function extractAppearanceConfigFromDaemonPayload(
  raw: Record<string, unknown>,
  fallback: AppearanceConfig,
): {
  appearance: AppearanceConfig;
  wallpaperPatch: Partial<WallpaperSettingsState> | null;
  wallpaperMigrated: boolean;
} {
  const { ok: _ok, recoveredFromCorruption: _recovered, wallpaper, ...rest } = raw;
  const appearance = normalizeAppearanceConfig(rest as DeepPartialAppearanceConfig, fallback);
  if (!isPlainRecord(wallpaper)) {
    return { appearance, wallpaperPatch: null, wallpaperMigrated: false };
  }
  const rawPatch = wallpaper as Partial<WallpaperSettingsState>;
  const wallpaperPatch = normalizeWallpaperSettingsPatch(rawPatch);
  const wallpaperMigrated =
    wallpaperPatch.wallpaperOpacity !== rawPatch.wallpaperOpacity ||
    wallpaperPatch.scrim !== rawPatch.scrim ||
    wallpaperPatch.selectedId !== rawPatch.selectedId;
  return { appearance, wallpaperPatch, wallpaperMigrated };
}

const DEFAULT_UPDATER_BADGE: PrismuxUpdaterBadgeState = Object.freeze({
  currentVersion: null,
  latestVersion: null,
  hasUpdate: false,
  installState: "idle",
  downloadPercent: null,
  portableMode: false,
  downloadedFilePath: null,
  downloadedSha256: null,
  sourceUsed: null,
  checking: false,
});

function deriveUpdaterBadgeFromPayload(
  raw: unknown,
  prev: PrismuxUpdaterBadgeState,
): PrismuxUpdaterBadgeState {
  if (!isPlainRecord(raw)) return prev;
  const status = raw as DaemonUpdaterStatusResponse;
  const lastCheck = isPlainRecord(status.lastCheck) ? status.lastCheck : null;
  const lastDownload = isPlainRecord(status.lastDownload) ? status.lastDownload : null;
  const progress = isPlainRecord(status.progress) ? status.progress : null;

  const currentVersion =
    typeof status.currentVersion === "string" && status.currentVersion.trim().length > 0
      ? status.currentVersion.trim()
      : prev.currentVersion;
  const latestVersion =
    typeof lastCheck?.latestVersion === "string" && lastCheck.latestVersion.trim().length > 0
      ? lastCheck.latestVersion.trim()
      : typeof status.version === "string" && status.version.trim().length > 0
        ? status.version.trim()
        : prev.latestVersion;
  const hasUpdate =
    typeof lastCheck?.hasUpdate === "boolean"
      ? lastCheck.hasUpdate
      : typeof status.hasUpdate === "boolean"
        ? status.hasUpdate
        : prev.hasUpdate;
  const checking = typeof status.checking === "boolean" ? status.checking : prev.checking;
  const portableMode =
    typeof status.portableMode === "boolean" ? status.portableMode : prev.portableMode;
  const downloadedFilePath =
    typeof status.downloadedFilePath === "string"
      ? status.downloadedFilePath
      : typeof lastDownload?.filePath === "string"
        ? lastDownload.filePath
        : prev.downloadedFilePath;
  const downloadedSha256 =
    typeof status.downloadedSha256 === "string"
      ? status.downloadedSha256
      : typeof lastDownload?.sha256 === "string"
        ? lastDownload.sha256
        : prev.downloadedSha256;
  const sourceUsed =
    typeof lastCheck?.sourceUsed === "string"
      ? lastCheck.sourceUsed
      : typeof lastDownload?.sourceUsed === "string"
        ? lastDownload.sourceUsed
        : prev.sourceUsed;

  const rawPercent =
    typeof progress?.percent === "number" && Number.isFinite(progress.percent)
      ? Math.max(0, Math.min(100, Math.round(progress.percent)))
      : typeof status.percent === "number" && Number.isFinite(status.percent)
        ? Math.max(0, Math.min(100, Math.round(status.percent)))
        : typeof progress?.bytesDownloaded === "number" &&
            typeof progress?.totalBytes === "number" &&
            progress.totalBytes > 0
          ? Math.max(
              0,
              Math.min(100, Math.round((progress.bytesDownloaded / progress.totalBytes) * 100)),
            )
          : prev.downloadPercent;

  const rawStage =
    typeof status.installState === "string"
      ? status.installState
      : typeof progress?.stage === "string"
        ? progress.stage
        : typeof progress?.phase === "string"
          ? progress.phase
          : typeof status.stage === "string"
            ? status.stage
            : null;

  let installState: PrismuxUpdaterBadgeState["installState"] = prev.installState;
  if (
    rawStage === "idle" ||
    rawStage === "checking" ||
    rawStage === "available" ||
    rawStage === "up-to-date" ||
    rawStage === "downloading" ||
    rawStage === "extracting" ||
    rawStage === "verifying" ||
    rawStage === "ready" ||
    rawStage === "installing" ||
    rawStage === "error"
  ) {
    installState = rawStage;
  } else if (downloadedFilePath && downloadedSha256) {
    installState = "ready";
  } else if (status.downloading === true) {
    installState = "downloading";
  } else if (checking) {
    installState = "checking";
  } else if (hasUpdate) {
    installState = "available";
  } else if (lastCheck !== null) {
    installState = "up-to-date";
  }

  return {
    currentVersion,
    latestVersion,
    hasUpdate: hasUpdate || installState === "ready",
    installState,
    downloadPercent:
      installState === "downloading" ||
      installState === "extracting" ||
      installState === "verifying"
        ? rawPercent
        : installState === "ready"
          ? 100
          : null,
    portableMode,
    downloadedFilePath,
    downloadedSha256,
    sourceUsed,
    checking,
  };
}

function readDaemonChiefProvider(slot: Record<string, unknown> | null | undefined): string | null {
  if (!slot) return null;
  if (typeof slot.activeProvider === "string" && slot.activeProvider.trim().length > 0) {
    return slot.activeProvider.trim();
  }
  if (typeof slot.provider === "string" && slot.provider.trim().length > 0) {
    return slot.provider.trim();
  }
  return null;
}

function normalizeChiefSlotFromDaemonResponse(
  res: DaemonChiefStatusResponse | null | undefined,
  fallback: PrismuxChiefSlotState,
): PrismuxChiefSlotState {
  const slotRec = isPlainRecord(res?.slot) ? res.slot : null;
  const nextProvider = readDaemonChiefProvider(slotRec) ?? fallback.provider;
  const nextModel =
    typeof slotRec?.model === "string" ? slotRec.model.trim() || null : fallback.model;
  const rawEffort =
    typeof slotRec?.reasoningEffort === "string"
      ? slotRec.reasoningEffort.trim()
      : typeof slotRec?.defaultEffort === "string"
        ? slotRec.defaultEffort.trim()
        : null;
  const nextEffort =
    rawEffort !== null ? (rawEffort.length > 0 ? rawEffort : null) : fallback.reasoningEffort;
  const nextDialMode = res?.dialMode ? normalizeDialMode(res.dialMode) : fallback.dialMode;
  const rawSecretaryName =
    typeof res?.secretaryName === "string"
      ? res.secretaryName.trim() || null
      : typeof slotRec?.secretaryName === "string"
        ? slotRec.secretaryName.trim() || null
        : fallback.secretaryName;
  const rawAvatarRevision =
    res?.avatarRevision !== undefined
      ? typeof res.avatarRevision === "string" && res.avatarRevision.trim().length > 0
        ? res.avatarRevision.trim()
        : null
      : slotRec && "avatarRevision" in slotRec
        ? typeof slotRec.avatarRevision === "string" && slotRec.avatarRevision.trim().length > 0
          ? slotRec.avatarRevision.trim()
          : null
        : fallback.avatarRevision;
  const rawAgentsMdPath =
    typeof res?.agentsMdPath === "string"
      ? res.agentsMdPath.trim() || null
      : typeof slotRec?.agentsMdPath === "string"
        ? slotRec.agentsMdPath.trim() || null
        : fallback.agentsMdPath;
  const rawThreadId =
    typeof slotRec?.threadId === "string" && slotRec.threadId.trim().length > 0
      ? slotRec.threadId.trim()
      : fallback.threadId;
  const rawServerThreadId =
    typeof slotRec?.serverThreadId === "string" && slotRec.serverThreadId.trim().length > 0
      ? slotRec.serverThreadId.trim()
      : fallback.serverThreadId;
  return {
    provider: nextProvider,
    model: nextModel,
    reasoningEffort: nextEffort,
    dialMode: nextDialMode,
    secretaryName: rawSecretaryName,
    avatarRevision: rawAvatarRevision,
    agentsMdPath: rawAgentsMdPath,
    threadId: rawThreadId,
    serverThreadId: rawServerThreadId,
    hydrated: true,
  };
}

type PrismuxTelemetryMirror = ReturnType<typeof createPrismuxTelemetryMirror>;

function withBooleanRefGuard(ref: { current: boolean }, fn: () => void): void {
  ref.current = true;
  try {
    fn();
  } finally {
    ref.current = false;
  }
}

function createInitialWallpaperStore(appearance: AppearanceConfig): WallpaperStore {
  const rawCachedWs = readLocalJson<Partial<WallpaperSettingsState>>(WALLPAPER_STORAGE_KEY);
  const cachedWs = rawCachedWs ? normalizeWallpaperSettingsPatch(rawCachedWs) : null;
  const baseDefaults = createDefaultSettings();
  const mergedInitial: WallpaperSettingsState = {
    ...baseDefaults,
    ...(cachedWs ?? {}),
    glassColor: {
      ...baseDefaults.glassColor,
      ...(cachedWs?.glassColor ?? {}),
    },
    glassSurfacePolicy: {
      ...baseDefaults.glassSurfacePolicy,
      ...(cachedWs?.glassSurfacePolicy ?? {}),
    },
    themeColors: {
      primary: {
        ...baseDefaults.themeColors.primary,
        ...(cachedWs?.themeColors?.primary ?? {}),
      },
      secondary: {
        ...baseDefaults.themeColors.secondary,
        ...(cachedWs?.themeColors?.secondary ?? {}),
      },
      tertiary: {
        ...baseDefaults.themeColors.tertiary,
        ...(cachedWs?.themeColors?.tertiary ?? {}),
      },
      muted: {
        ...baseDefaults.themeColors.muted,
        ...(cachedWs?.themeColors?.muted ?? {}),
      },
    },
  };
  const syncedPatch = appearanceToWallpaperPatch(appearance, mergedInitial);
  const initialSettings: WallpaperSettingsState = {
    ...mergedInitial,
    ...syncedPatch,
  };
  return createWallpaperStore({
    settings: initialSettings,
    includeBuiltins: false,
  });
}

async function waitForDaemonReady(args: {
  readonly initialInfo: DaemonConnectionInfo;
  readonly prismuxBridge: NonNullable<NonNullable<Window["desktopBridge"]>["prismux"]> | undefined;
  readonly isCancelled: () => boolean;
}): Promise<DaemonConnectionInfo> {
  let info = args.initialInfo;
  let wakePush: ((pushed: DaemonConnectionInfo) => void) | null = null;
  const unsubscribeReady =
    typeof args.prismuxBridge?.onDaemonReady === "function"
      ? args.prismuxBridge.onDaemonReady((pushed) => {
          if (!pushed?.ready || !pushed.baseUrl) return;
          const seeded = prismuxDaemonClient.seedConnectionInfo(pushed);
          wakePush?.(seeded);
        })
      : undefined;
  try {
    const maxRetries = 60;
    for (
      let attempt = 0;
      attempt < maxRetries && !args.isCancelled() && !info.ready;
      attempt += 1
    ) {
      const delayMs = attempt < 20 ? 60 : attempt < 40 ? 120 : 250;
      const pushedInfo = await new Promise<DaemonConnectionInfo | null>((resolve) => {
        const timer = setTimeout(() => {
          wakePush = null;
          resolve(null);
        }, delayMs);
        wakePush = (seeded) => {
          clearTimeout(timer);
          wakePush = null;
          resolve(seeded);
        };
      });
      if (args.isCancelled()) return info;
      info = pushedInfo ?? (await prismuxDaemonClient.getConnectionInfo(true));
    }
    return info;
  } finally {
    wakePush = null;
    unsubscribeReady?.();
  }
}

type PrismuxRuntimeContextBase = Omit<
  PrismuxRuntimeContextValue,
  "portsState" | "systemResources" | "resourcesLoading" | "resourcesError"
>;

function buildPrismuxRuntimeContextValue(
  base: PrismuxRuntimeContextBase,
  telemetryMirror: PrismuxTelemetryMirror,
): PrismuxRuntimeContextValue {
  return {
    ...base,
    get portsState() {
      return telemetryMirror.portsState;
    },
    get systemResources() {
      return telemetryMirror.systemResources;
    },
    get resourcesLoading() {
      return telemetryMirror.resourcesLoading;
    },
    get resourcesError() {
      return telemetryMirror.resourcesError;
    },
  };
}

function PrismuxRuntimeContextBridge({
  base,
  telemetryMirror,
  children,
}: {
  readonly base: PrismuxRuntimeContextBase;
  readonly telemetryMirror: PrismuxTelemetryMirror;
  readonly children: ReactNode;
}) {
  const value = useMemo(
    () => buildPrismuxRuntimeContextValue(base, telemetryMirror),
    [base, telemetryMirror],
  );
  return <PrismuxRuntimeContext.Provider value={value}>{children}</PrismuxRuntimeContext.Provider>;
}

const PrismuxRuntimeContext = createContext<PrismuxRuntimeContextValue | null>(null);

export interface PrismuxRuntimeProviderProps {
  readonly router?: AppRouter;
  readonly children: ReactNode;
}

export function PrismuxRuntimeProvider({ router, children }: PrismuxRuntimeProviderProps) {
  const [daemonInfo, setDaemonInfo] = useState<DaemonConnectionInfo>(() =>
    prismuxDaemonClient.getCachedConnectionInfo(),
  );

  const [appearance, setAppearanceState] = useState<AppearanceConfig>(() => {
    const cached = readLocalJson<DeepPartialAppearanceConfig>(APPEARANCE_STORAGE_KEY);
    return normalizeAppearanceConfig(cached, DEFAULT_APPEARANCE_CONFIG);
  });

  const [occluded, setOccluded] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.visibilityState === "hidden" : false,
  );
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [chiefSlot, setChiefSlot] = useState<PrismuxChiefSlotState>(DEFAULT_CHIEF_SLOT_STATE);
  const chiefProvider = chiefSlot.provider;
  const dialMode = chiefSlot.dialMode;
  const chiefSlotRef = useRef<PrismuxChiefSlotState>(chiefSlot);
  const chiefSyncSeqRef = useRef<number>(0);
  const broadcastingChiefRef = useRef<boolean>(false);
  const [telemetryMirror] = useState(() => createPrismuxTelemetryMirror());
  const [updaterBadge, setUpdaterBadge] = useState<PrismuxUpdaterBadgeState>(DEFAULT_UPDATER_BADGE);
  const [portsPopoverRequest, setPortsPopoverRequest] = useState<PrismuxPortsPopoverRequest | null>(
    null,
  );
  const portsRequestSeqRef = useRef<number>(0);
  const [reducedTransparency, setReducedTransparency] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(prefers-reduced-transparency: reduce)").matches;
  });

  const appearanceRef = useRef<AppearanceConfig>(appearance);

  const daemonReadyRef = useRef<boolean>(daemonInfo.ready);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- mirrors latest committed state into refs before layout/passive effects and async callbacks run
  useInsertionEffect(() => {
    chiefSlotRef.current = chiefSlot;
    appearanceRef.current = appearance;
    daemonReadyRef.current = daemonInfo.ready;
  });

  const hydratedFromDaemonRef = useRef<boolean>(false);
  const userMutatedSelectedIdRef = useRef<boolean>(false);
  const syncingRef = useRef<boolean>(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleDaemonSave = useCallback(
    (nextAppearance: AppearanceConfig, nextWallpaper: WallpaperSettingsState) => {
      const hasDiskBackedThinkingGif =
        Boolean(nextAppearance.thinkingIndicator.revision) &&
        !nextAppearance.thinkingIndicator.revision.startsWith("inline-");
      const storageSafeAppearance = sanitizeAppearanceForStorage(
        nextAppearance,
        daemonReadyRef.current || hasDiskBackedThinkingGif,
      );
      writeLocalJson(APPEARANCE_STORAGE_KEY, storageSafeAppearance);
      writeLocalJson(WALLPAPER_STORAGE_KEY, nextWallpaper);
      if (!daemonReadyRef.current || !hydratedFromDaemonRef.current) {
        return;
      }
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void prismuxDaemonClient
          .saveAppearance({
            ...sanitizeAppearanceForStorage(nextAppearance, true),
            wallpaper: nextWallpaper,
          })
          .catch(() => {
            // Preserve local persistence even if daemon is restarting.
          });
      }, DAEMON_SAVE_DEBOUNCE_MS);
    },
    [],
  );

  const [wallpaperStore] = useState<WallpaperStore>(() => createInitialWallpaperStore(appearance));
  const lastSyncedWallpaperRef = useRef<WallpaperSettingsState | null>(null);

  const [wallpaperSelectedId, setWallpaperSelectedId] = useState<string | null>(
    () => wallpaperStore.getSnapshot().settings.selectedId,
  );

  // Sync Prismux theme polarity whenever AppearanceConfig themeMode or glassBasePolarity changes.
  const syncHostPolarity = useCallback((cfg: AppearanceConfig) => {
    const polarity = resolveBasePolarity(cfg);
    setAppearanceMode(polarity);
  }, []);

  const commitAppearance = useCallback(
    (
      nextOrUpdater: AppearanceConfig | ((prev: AppearanceConfig) => AppearanceConfig),
      options?: { syncPolarity?: boolean },
    ) => {
      const prev = appearanceRef.current;
      const rawNext = typeof nextOrUpdater === "function" ? nextOrUpdater(prev) : nextOrUpdater;
      const normalized = normalizeAppearanceConfig(rawNext);
      appearanceRef.current = normalized;
      setAppearanceState(normalized);

      if (
        options?.syncPolarity ||
        normalized.themeMode !== prev.themeMode ||
        normalized.glassBasePolarity !== prev.glassBasePolarity
      ) {
        syncHostPolarity(normalized);
      }

      if (!syncingRef.current) {
        withBooleanRefGuard(syncingRef, () => {
          const currentWs = wallpaperStore.getSnapshot().settings;
          const patch = appearanceToWallpaperPatch(normalized, currentWs);
          if (Object.keys(patch).length > 0) {
            wallpaperStore.updateSettings(patch);
          }
          lastSyncedWallpaperRef.current = wallpaperStore.getSnapshot().settings;
        });
      }

      scheduleDaemonSave(normalized, wallpaperStore.getSnapshot().settings);
    },
    [scheduleDaemonSave, syncHostPolarity, wallpaperStore],
  );

  const setAppearance = useCallback(
    (next: AppearanceConfig | ((prev: AppearanceConfig) => AppearanceConfig)) => {
      commitAppearance(next);
    },
    [commitAppearance],
  );

  const setThemeMode = useCallback(
    (mode: ThemeMode) => {
      commitAppearance((prev) => setThemeModeWithGlassAutoWake(prev, mode), {
        syncPolarity: true,
      });
    },
    [commitAppearance],
  );

  const thinkingGifUrls: ThinkingGifResolvedUrls | null = useMemo(() => {
    const ti = appearance.thinkingIndicator;
    if (ti.inlineGifDataUrl) {
      return {
        animatedUrl: ti.inlineGifDataUrl,
        staticUrl: ti.inlineStaticDataUrl || ti.inlineGifDataUrl,
      };
    }
    if (ti.revision && !ti.revision.startsWith("inline-") && daemonInfo.ready) {
      return prismuxDaemonClient.buildThinkingGifUrls(ti.revision);
    }
    return null;
  }, [
    appearance.thinkingIndicator.inlineGifDataUrl,
    appearance.thinkingIndicator.inlineStaticDataUrl,
    appearance.thinkingIndicator.revision,
    daemonInfo.ready,
  ]);

  const uploadThinkingGif = useCallback(
    async (result: ThinkingGifOptimizationResult): Promise<AppearanceConfig> => {
      const gifBase64 = bytesToBase64(result.gifBytes);
      const staticPngBase64 = bytesToBase64(result.staticPngBytes);
      const info = await prismuxDaemonClient
        .getConnectionInfo()
        .catch(() => prismuxDaemonClient.getCachedConnectionInfo());

      if (info.ready) {
        const res = await prismuxDaemonClient.uploadThinkingGif({
          gifBase64,
          staticPngBase64,
          width: result.width,
          height: result.height,
          originalWidth: result.originalWidth,
          originalHeight: result.originalHeight,
          originalBytes: result.originalBytes,
          optimizedBytes: result.optimizedBytes,
          frameCount: result.frameCount,
          pixelCrisp: result.pixelCrisp,
          displaySizePx: appearanceRef.current.thinkingIndicator.displaySizePx,
        });
        const resolvedRevision =
          (typeof res.revision === "string" && res.revision.trim()) ||
          (typeof res.meta?.revision === "string" && res.meta.revision.trim()) ||
          (typeof res.thinkingIndicator?.revision === "string" &&
            res.thinkingIndicator.revision.trim()) ||
          `rev-${Date.now().toString(36)}`;
        const {
          inlineGifDataUrl: _gif,
          inlineStaticDataUrl: _png,
          ...restIndicator
        } = appearanceRef.current.thinkingIndicator;
        const nextConfig = normalizeAppearanceConfig({
          ...appearanceRef.current,
          thinkingIndicator: normalizeThinkingIndicatorConfig({
            ...restIndicator,
            mode: "custom",
            pixelCrisp: result.pixelCrisp,
            revision: resolvedRevision,
            width: result.width,
            height: result.height,
            originalWidth: result.originalWidth,
            originalHeight: result.originalHeight,
            originalBytes: result.originalBytes,
            optimizedBytes: result.optimizedBytes,
            frameCount: result.frameCount,
          }),
        });
        commitAppearance(nextConfig);
        return nextConfig;
      }

      if (result.gifBytes.length > THINKING_GIF_MAX_STORED_BYTES) {
        throw new Error(
          `压缩后的 GIF 体积（${Math.round(result.gifBytes.length / 1024)} KB）超过离线存储上限（${Math.round(THINKING_GIF_MAX_STORED_BYTES / 1024)} KB）。`,
        );
      }

      // Pure-Web offline fallback: bounded compressed data URLs only when Daemon is unavailable.
      const nextConfig = normalizeAppearanceConfig({
        ...appearanceRef.current,
        thinkingIndicator: normalizeThinkingIndicatorConfig({
          ...appearanceRef.current.thinkingIndicator,
          mode: "custom",
          pixelCrisp: result.pixelCrisp,
          revision: `inline-${Date.now().toString(36)}`,
          width: result.width,
          height: result.height,
          originalWidth: result.originalWidth,
          originalHeight: result.originalHeight,
          originalBytes: result.originalBytes,
          optimizedBytes: result.optimizedBytes,
          frameCount: result.frameCount,
          inlineGifDataUrl: `data:image/gif;base64,${gifBase64}`,
          inlineStaticDataUrl: `data:image/png;base64,${staticPngBase64}`,
        }),
      });
      commitAppearance(nextConfig);
      return nextConfig;
    },
    [commitAppearance],
  );

  const resetThinkingGif = useCallback(async (): Promise<AppearanceConfig> => {
    if (daemonReadyRef.current) {
      await prismuxDaemonClient.deleteThinkingGif().catch(() => undefined);
    }
    const prevDisplaySizePx = appearanceRef.current.thinkingIndicator.displaySizePx;
    const nextConfig = normalizeAppearanceConfig({
      ...appearanceRef.current,
      thinkingIndicator: {
        ...DEFAULT_THINKING_INDICATOR_CONFIG,
        displaySizePx: prevDisplaySizePx,
      },
    });
    commitAppearance(nextConfig);
    return nextConfig;
  }, [commitAppearance]);

  // Subscribe to wallpaperStore changes → mirror shared appearance fields back into AppearanceConfig + persist.
  useEffect(() => {
    if (lastSyncedWallpaperRef.current === null) {
      lastSyncedWallpaperRef.current = wallpaperStore.getSnapshot().settings;
    }
    const unsubscribe = wallpaperStore.subscribe(() => {
      const snap = wallpaperStore.getSnapshot();
      const nextWs = snap.settings;
      setWallpaperSelectedId((prevId) =>
        prevId === nextWs.selectedId ? prevId : nextWs.selectedId,
      );

      // Persist active wallpaper metadata so reloads and cold boots can render immediately
      // once Daemon passes /health without waiting for a full Steam/custom directory scan.
      if (nextWs.selectedId) {
        const activeItem =
          snap.wallpapers.find((item) => item.id === nextWs.selectedId) ??
          (snap.retainedWallpaper?.id === nextWs.selectedId ? snap.retainedWallpaper : null);
        if (activeItem && isCacheableActiveWallpaperItem(activeItem)) {
          writeLocalJson(ACTIVE_WALLPAPER_ITEM_STORAGE_KEY, activeItem);
        }
      }

      if (syncingRef.current) {
        lastSyncedWallpaperRef.current = nextWs;
        return;
      }

      const prevWs = lastSyncedWallpaperRef.current ?? nextWs;
      if (nextWs === prevWs) {
        return;
      }
      if (nextWs.selectedId !== prevWs.selectedId) {
        userMutatedSelectedIdRef.current = true;
      }
      lastSyncedWallpaperRef.current = nextWs;

      const { changed, next: nextAppearance } = diffWallpaperToAppearance(
        appearanceRef.current,
        prevWs,
        nextWs,
      );
      if (changed) {
        const themeChanged =
          nextAppearance.themeMode !== appearanceRef.current.themeMode ||
          nextAppearance.glassBasePolarity !== appearanceRef.current.glassBasePolarity;
        appearanceRef.current = nextAppearance;
        setAppearanceState(nextAppearance);
        if (themeChanged) {
          syncHostPolarity(nextAppearance);
        }
      }

      scheduleDaemonSave(appearanceRef.current, nextWs);
    });
    return unsubscribe;
  }, [scheduleDaemonSave, syncHostPolarity, wallpaperStore]);

  const [offlineWallpaperBlobs] = useState<BlobUrlRegistry>(() => createBlobUrlRegistry());

  // Reconcile offline-imported blob URLs when wallpaper inventory changes & dispose cleanly on unmount.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- subscribes to external wallpaper store to revoke orphaned browser object URLs and disposes store on unmount
  useEffect(() => {
    let prevWallpapers = wallpaperStore.getSnapshot().wallpapers;
    const unsubscribeBlobs = wallpaperStore.subscribe(() => {
      const nextWallpapers = wallpaperStore.getSnapshot().wallpapers;
      if (nextWallpapers === prevWallpapers) return;
      prevWallpapers = nextWallpapers;
      offlineWallpaperBlobs.reconcile(nextWallpapers);
    });
    return () => {
      unsubscribeBlobs();
      offlineWallpaperBlobs.revokeAll();
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      wallpaperStore.dispose();
    };
  }, [offlineWallpaperBlobs, wallpaperStore]);

  // Install pointer-aware auto-hiding floating scrollbars for the workbench lifetime.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const handle = installPrismuxFloatingScrollbars(document);
    return () => {
      handle.dispose();
    };
  }, []);

  // Install single-layer viewport-wide SVG <mask> shell cutout backdrop before first paint
  // (eliminates Chromium multi-surface backdrop-filter corner color mismatch & subpixel seams).
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const handle = installPrismuxShellCutout(document);
    return () => {
      handle.dispose();
    };
  }, []);

  // Track prefers-reduced-transparency media query for live accessibility fallback.
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-transparency: reduce)");
    const update = () => setReducedTransparency(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Ensure Prismux's `.dark` class matches Prismux appearance polarity before the very first paint
  // (eliminates cold-start white FOUC on Light-OS hosts before Daemon hydration completes).
  useLayoutEffect(() => {
    syncHostPolarity(appearanceRef.current);
  }, [syncHostPolarity]);

  // Apply CSS custom properties & data-pmx-* attributes to document whenever appearance or wallpaper state changes.
  useLayoutEffect(() => {
    const wallpaperActive = Boolean(wallpaperSelectedId);
    applyPrismuxAppearanceToDocument(appearance, {
      wallpaperActive,
      reducedTransparency,
      syncDarkClass: false,
    });
    if (typeof window !== "undefined") {
      const hostWin = window as unknown as {
        __pmxCinematicBootSplash?: boolean;
        __pmxSkipBootSplash?: boolean;
      };
      hostWin.__pmxCinematicBootSplash = appearance.enableCinematicBootSplash;
      hostWin.__pmxSkipBootSplash = appearance.skipBootSplash;
    }
    syncBrowserChromeTheme();
    // Defense-in-depth for Issue #4: in non-glass Light/Dark modes, Prismux's
    // syncBrowserChromeTheme() stamps an inline background-color on html/body
    // that would hide the Z-0 wallpaper stage. Clear it whenever wallpaper is active.
    if (wallpaperActive && !reducedTransparency && typeof document !== "undefined") {
      document.documentElement.style.removeProperty("background-color");
      document.body?.style.removeProperty("background-color");
    }
  }, [appearance, reducedTransparency, wallpaperSelectedId]);

  // Re-apply Prismux accent & appearance tokens whenever host theme/polarity changes externally
  // (prevents useTheme/applyThemePalette from leaving stale inline --context-chip-* or overriding
  // accent tokens in Light/Dark modes, while yielding cleanly to Theme Editor `__preview`).
  useEffect(() => {
    return subscribeRenderedAppearance(() => {
      if (typeof document === "undefined") return;
      if (document.documentElement.dataset?.themeId === "__preview") return;
      const wallpaperActive = Boolean(wallpaperStore.getSnapshot().settings.selectedId);
      applyPrismuxAppearanceToDocument(appearanceRef.current, {
        wallpaperActive,
        reducedTransparency,
        syncDarkClass: false,
      });
    });
  }, [reducedTransparency, wallpaperStore]);

  // Guard against subsequent Prismux theme mutations re-stamping inline background-color on html/body
  // while a wallpaper is active in Light/Dark/Glass mode.
  useEffect(() => {
    const wallpaperActive = Boolean(wallpaperSelectedId);
    if (!wallpaperActive || reducedTransparency || typeof document === "undefined") {
      return;
    }
    const stripInlineBackground = () => {
      if (document.documentElement.style.getPropertyValue("background-color")) {
        document.documentElement.style.removeProperty("background-color");
      }
      if (document.body?.style.getPropertyValue("background-color")) {
        document.body.style.removeProperty("background-color");
      }
    };
    stripInlineBackground();
    if (typeof MutationObserver === "undefined") {
      return;
    }
    const observer = new MutationObserver(() => {
      stripInlineBackground();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    if (document.body) {
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ["style"],
      });
    }
    return () => {
      observer.disconnect();
    };
  }, [reducedTransparency, wallpaperSelectedId]);

  // Subscribe to Electron window occlusion + browser document.visibilitychange to enforce 0 FPS pause.
  useEffect(() => {
    let bridgeOccluded = false;
    let receivedLiveOcclusionEvent = false;
    let docHidden = typeof document !== "undefined" ? document.visibilityState === "hidden" : false;

    const syncRootPowerAttrs = (nextOccluded: boolean) => {
      if (typeof document === "undefined" || !document.documentElement) return;
      const html = document.documentElement;
      if (nextOccluded) {
        html.setAttribute("data-pmx-occluded", "1");
      } else {
        html.removeAttribute("data-pmx-occluded");
      }
    };

    const syncRootBlurAttr = (blurred: boolean) => {
      if (typeof document === "undefined" || !document.documentElement) return;
      const html = document.documentElement;
      if (blurred) {
        html.setAttribute("data-pmx-window-blurred", "1");
      } else {
        html.removeAttribute("data-pmx-window-blurred");
      }
    };

    const recompute = () => {
      const nextOccluded = bridgeOccluded || docHidden;
      setOccluded(nextOccluded);
      wallpaperStore.setOccluded(nextOccluded);
      syncRootPowerAttrs(nextOccluded);
    };

    const handleVisibility = () => {
      docHidden = document.visibilityState === "hidden";
      if (!docHidden) {
        receivedLiveOcclusionEvent = true;
        bridgeOccluded = false;
      }
      syncRootBlurAttr(
        docHidden || (typeof document.hasFocus === "function" && !document.hasFocus()),
      );
      recompute();
    };

    const handleWindowBlur = () => {
      syncRootBlurAttr(true);
    };

    const handleWindowFocus = () => {
      docHidden = typeof document !== "undefined" ? document.visibilityState === "hidden" : false;
      if (!docHidden) {
        receivedLiveOcclusionEvent = true;
        bridgeOccluded = false;
      }
      syncRootBlurAttr(docHidden);
      recompute();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
      syncRootBlurAttr(
        docHidden || (typeof document.hasFocus === "function" && !document.hasFocus()),
      );
    }
    if (typeof window !== "undefined") {
      window.addEventListener("blur", handleWindowBlur);
      window.addEventListener("focus", handleWindowFocus);
    }

    const prismuxBridge = typeof window !== "undefined" ? window.desktopBridge?.prismux : undefined;

    let unsubscribeOcclusion: (() => void) | undefined;
    if (prismuxBridge && typeof prismuxBridge.onWindowOcclusionChange === "function") {
      unsubscribeOcclusion = prismuxBridge.onWindowOcclusionChange((payload) => {
        receivedLiveOcclusionEvent = true;
        bridgeOccluded = Boolean(payload?.occluded);
        recompute();
      });
    }

    let cancelled = false;
    if (prismuxBridge && typeof prismuxBridge.getWindowOcclusion === "function") {
      void prismuxBridge
        .getWindowOcclusion()
        .then((res) => {
          if (cancelled || receivedLiveOcclusionEvent) return;
          bridgeOccluded = Boolean(res?.occluded);
          recompute();
        })
        .catch(() => {});
    }

    recompute();
    return () => {
      cancelled = true;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
        document.documentElement?.removeAttribute("data-pmx-occluded");
        document.documentElement?.removeAttribute("data-pmx-window-blurred");
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("blur", handleWindowBlur);
        window.removeEventListener("focus", handleWindowFocus);
      }
      unsubscribeOcclusion?.();
    };
  }, [wallpaperStore]);

  const refreshSystemFonts = useCallback(async (forceRefresh = false): Promise<string[]> => {
    try {
      const response = await prismuxDaemonClient.getSystemFonts(forceRefresh);
      const fonts = Array.isArray(response?.fonts) ? response.fonts : [];
      setSystemFonts(fonts);
      return fonts;
    } catch {
      return [];
    }
  }, []);

  const broadcastChiefSlot = useCallback((slot: PrismuxChiefSlotState) => {
    if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
    withBooleanRefGuard(broadcastingChiefRef, () => {
      window.dispatchEvent(
        new CustomEvent(CHIEF_SLOT_SYNC_EVENT, {
          detail: {
            provider: slot.provider,
            model: slot.model,
            reasoningEffort: slot.reasoningEffort,
            dialMode: slot.dialMode,
            secretaryName: slot.secretaryName,
            avatarRevision: slot.avatarRevision,
            agentsMdPath: slot.agentsMdPath,
            threadId: slot.threadId,
            serverThreadId: slot.serverThreadId,
          },
        }),
      );
    });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleChiefSlotUpdated = (event: Event) => {
      if (broadcastingChiefRef.current) return;
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      if (!isPlainRecord(detail)) return;
      const nextProvider =
        typeof detail.provider === "string" && detail.provider.trim().length > 0
          ? detail.provider.trim()
          : null;
      if (!nextProvider) return;
      chiefSyncSeqRef.current += 1;
      setChiefSlot((prev) => {
        const next: PrismuxChiefSlotState = {
          provider: nextProvider,
          model:
            detail.model !== undefined
              ? typeof detail.model === "string" && detail.model.trim().length > 0
                ? detail.model.trim()
                : null
              : prev.model,
          reasoningEffort:
            detail.reasoningEffort !== undefined
              ? typeof detail.reasoningEffort === "string" &&
                detail.reasoningEffort.trim().length > 0
                ? detail.reasoningEffort.trim()
                : null
              : prev.reasoningEffort,
          dialMode: detail.dialMode ? normalizeDialMode(detail.dialMode) : prev.dialMode,
          secretaryName:
            detail.secretaryName !== undefined
              ? typeof detail.secretaryName === "string" && detail.secretaryName.trim().length > 0
                ? detail.secretaryName.trim()
                : null
              : prev.secretaryName,
          avatarRevision:
            detail.avatarRevision !== undefined
              ? typeof detail.avatarRevision === "string" && detail.avatarRevision.trim().length > 0
                ? detail.avatarRevision.trim()
                : null
              : prev.avatarRevision,
          agentsMdPath:
            detail.agentsMdPath !== undefined
              ? typeof detail.agentsMdPath === "string" && detail.agentsMdPath.trim().length > 0
                ? detail.agentsMdPath.trim()
                : null
              : prev.agentsMdPath,
          threadId:
            typeof detail.threadId === "string" && detail.threadId.trim().length > 0
              ? detail.threadId.trim()
              : prev.threadId,
          serverThreadId:
            detail.serverThreadId !== undefined
              ? typeof detail.serverThreadId === "string" && detail.serverThreadId.trim().length > 0
                ? detail.serverThreadId.trim()
                : null
              : prev.serverThreadId,
          hydrated: true,
        };
        if (
          prev.provider === next.provider &&
          prev.model === next.model &&
          prev.reasoningEffort === next.reasoningEffort &&
          prev.dialMode === next.dialMode &&
          prev.secretaryName === next.secretaryName &&
          prev.avatarRevision === next.avatarRevision &&
          prev.agentsMdPath === next.agentsMdPath &&
          prev.threadId === next.threadId &&
          prev.serverThreadId === next.serverThreadId &&
          prev.hydrated === next.hydrated
        ) {
          return prev;
        }
        chiefSlotRef.current = next;
        return next;
      });
    };
    window.addEventListener(CHIEF_SLOT_SYNC_EVENT, handleChiefSlotUpdated);
    return () => {
      window.removeEventListener(CHIEF_SLOT_SYNC_EVENT, handleChiefSlotUpdated);
    };
  }, []);

  const refreshChief = useCallback(async (): Promise<PrismuxChiefSlotState | null> => {
    const seq = ++chiefSyncSeqRef.current;
    try {
      const chief = await prismuxDaemonClient.getChief();
      if (seq !== chiefSyncSeqRef.current) {
        return chiefSlotRef.current;
      }
      const normalized = normalizeChiefSlotFromDaemonResponse(chief, chiefSlotRef.current);
      chiefSlotRef.current = normalized;
      setChiefSlot(normalized);
      broadcastChiefSlot(normalized);
      return normalized;
    } catch {
      return null;
    }
  }, [broadcastChiefSlot]);

  const switchChief = useCallback(
    async (next: {
      provider?: string;
      model?: string;
      reasoningEffort?: string;
      defaultEffort?: string;
      dialMode?: PrismuxDialMode;
      secretaryName?: string;
    }): Promise<void> => {
      const seq = ++chiefSyncSeqRef.current;
      const prev = chiefSlotRef.current;
      const targetProvider = next.provider?.trim() || prev.provider;
      const targetDialMode = next.dialMode ?? prev.dialMode;
      const targetEffort =
        next.reasoningEffort !== undefined
          ? next.reasoningEffort.trim()
          : next.defaultEffort !== undefined
            ? next.defaultEffort.trim()
            : undefined;
      const optimistic: PrismuxChiefSlotState = {
        ...prev,
        provider: targetProvider,
        ...(next.model !== undefined ? { model: next.model.trim() || null } : {}),
        ...(targetEffort !== undefined ? { reasoningEffort: targetEffort || null } : {}),
        dialMode: targetDialMode,
        ...(next.secretaryName !== undefined
          ? { secretaryName: next.secretaryName.trim() || null }
          : {}),
        hydrated: true,
      };
      chiefSlotRef.current = optimistic;
      setChiefSlot(optimistic);
      broadcastChiefSlot(optimistic);
      try {
        const res = await prismuxDaemonClient.switchChief({
          provider: targetProvider,
          ...(next.model !== undefined ? { model: next.model.trim() } : {}),
          ...(targetEffort !== undefined
            ? { reasoningEffort: targetEffort, defaultEffort: targetEffort }
            : {}),
          dialMode: targetDialMode,
          ...(next.secretaryName !== undefined ? { secretaryName: next.secretaryName.trim() } : {}),
        });
        if (seq !== chiefSyncSeqRef.current) {
          return;
        }
        const normalized = normalizeChiefSlotFromDaemonResponse(res, optimistic);
        chiefSlotRef.current = normalized;
        setChiefSlot(normalized);
        broadcastChiefSlot(normalized);
      } catch {
        // Keep optimistic UI state when daemon is offline or restarting.
      }
    },
    [broadcastChiefSlot],
  );

  const navigateToSettings = useCallback(
    (section: WallpaperSettingsTabId | "") => {
      const targetPath = section === "appearance" ? "/settings/appearance" : "/settings/wallpaper";
      const search = section && section !== "appearance" ? ({ tab: section } as never) : undefined;
      if (router) {
        void router.navigate({
          to: targetPath as never,
          ...(search ? { search } : {}),
        });
        return;
      }
      if (typeof window !== "undefined") {
        const query =
          section && section !== "appearance" ? `?tab=${encodeURIComponent(section)}` : "";
        window.location.hash = `#${targetPath}${query}`;
      }
    },
    [router],
  );

  const lastSyncedWallpaperQueryRef = useRef<{
    steamRootOverride: string | undefined;
    customDir: string | undefined;
  }>({
    steamRootOverride: undefined,
    customDir: undefined,
  });

  const wallpaperHost = useMemo<WallpaperHostAdapter>(() => {
    const fetchInventory = async (opts?: {
      forceRefresh?: boolean;
      steamRootOverride?: string;
      customDir?: string;
    }): Promise<WallpaperInventoryResult> => {
      const info = await prismuxDaemonClient.getConnectionInfo(
        Boolean(opts?.forceRefresh) || !daemonReadyRef.current,
      );
      if (info.ready !== daemonReadyRef.current) {
        daemonReadyRef.current = info.ready;
        setDaemonInfo(info);
      }
      if (!info.ready) {
        return {
          wallpapers: [],
          steamRoots: [],
          customDir: opts?.customDir ?? "",
          error: null,
        };
      }
      try {
        const normalizedSteamOverride =
          opts?.steamRootOverride !== undefined ? opts.steamRootOverride.trim() : undefined;
        const normalizedCustomDir =
          opts?.customDir !== undefined ? opts.customDir.trim() : undefined;
        const steamOverrideChanged =
          normalizedSteamOverride !== undefined &&
          normalizedSteamOverride !== lastSyncedWallpaperQueryRef.current.steamRootOverride;
        const customDirChanged =
          normalizedCustomDir !== undefined &&
          normalizedCustomDir !== lastSyncedWallpaperQueryRef.current.customDir;
        const shouldRescan =
          Boolean(opts?.forceRefresh) || steamOverrideChanged || customDirChanged;
        const customDirs =
          normalizedCustomDir === undefined
            ? undefined
            : normalizedCustomDir.length > 0
              ? [normalizedCustomDir]
              : [];
        const res = shouldRescan
          ? await prismuxDaemonClient.rescanWallpapers(customDirs, normalizedSteamOverride)
          : await prismuxDaemonClient.getWallpaperInventory();
        if (normalizedSteamOverride !== undefined) {
          lastSyncedWallpaperQueryRef.current.steamRootOverride = normalizedSteamOverride;
        }
        if (normalizedCustomDir !== undefined) {
          lastSyncedWallpaperQueryRef.current.customDir = normalizedCustomDir;
        } else if (typeof res?.customWallpaperDir === "string") {
          lastSyncedWallpaperQueryRef.current.customDir = res.customWallpaperDir.trim();
        }
        const items = Array.isArray(res?.items)
          ? res.items.map((item) => mapDaemonWallpaperItem(item, prismuxDaemonClient))
          : [];
        return {
          wallpapers: items,
          steamRoots: Array.isArray(res?.steamRoots) ? res.steamRoots : [],
          customDir: typeof res?.customWallpaperDir === "string" ? res.customWallpaperDir : "",
          error: null,
        };
      } catch (err) {
        return {
          wallpapers: [],
          steamRoots: [],
          customDir: "",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    };

    const pickLocalFiles = async (): Promise<WallpaperItem[]> => {
      const bridge = typeof window !== "undefined" ? window.desktopBridge?.prismux : undefined;
      if (!bridge || typeof bridge.pickWallpaperFiles !== "function") {
        return [];
      }
      const paths = await bridge.pickWallpaperFiles();
      if (!Array.isArray(paths) || paths.length === 0) {
        return [];
      }
      const imported: WallpaperItem[] = [];
      for (const filePath of paths) {
        try {
          const res = await prismuxDaemonClient.importWallpaperFile(filePath);
          if (res?.item) {
            imported.push(mapDaemonWallpaperItem(res.item, prismuxDaemonClient));
          }
        } catch {
          // Continue importing remaining selected files.
        }
      }
      if (imported.length > 0) {
        await wallpaperStore.refreshLibrary(adapter, false);
      }
      return imported;
    };

    const importLocalFiles = async (files: FileList | File[]): Promise<WallpaperItem[]> => {
      const list = Array.from(files);
      if (list.length === 0) return [];
      const info = await prismuxDaemonClient.getConnectionInfo();
      const imported: WallpaperItem[] = [];

      for (const file of list) {
        if (info.ready) {
          try {
            const base64 = await readFileAsBase64(file);
            const res = await prismuxDaemonClient.importWallpaperFile({
              fileName: file.name,
              base64,
            });
            if (res?.item) {
              imported.push(mapDaemonWallpaperItem(res.item, prismuxDaemonClient));
            }
          } catch {
            // Skip failed item while preserving others.
          }
        } else {
          const isVideo = file.type.startsWith("video/");
          const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const blobUrl = URL.createObjectURL(file);
          offlineWallpaperBlobs.track(id, blobUrl);
          imported.push({
            id,
            title: file.name.replace(/\.[^.]+$/, ""),
            type: isVideo ? "video" : "image",
            source: "custom",
            previewUrl: isVideo ? null : blobUrl,
            mediaUrl: blobUrl,
            filePath: null,
            width: null,
            height: null,
            orientation: "unknown",
            contentRating: "everyone",
          });
        }
      }
      return imported;
    };

    const selectDirectory = async (): Promise<string | null> => {
      const bridge = typeof window !== "undefined" ? window.desktopBridge?.prismux : undefined;
      if (!bridge || typeof bridge.pickWallpaperDirectory !== "function") {
        return null;
      }
      return bridge.pickWallpaperDirectory();
    };

    const querySystemFonts = async (forceRefresh?: boolean): Promise<SystemFontsResult> => {
      try {
        const res = await prismuxDaemonClient.getSystemFonts(Boolean(forceRefresh));
        const fonts = Array.isArray(res?.fonts) ? res.fonts : [];
        setSystemFonts(fonts);
        return {
          fonts,
          approximate: Boolean(res?.approximate),
          error: null,
        };
      } catch (err) {
        return {
          fonts: [],
          approximate: true,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    };

    const adapter: WallpaperHostAdapter = {
      listWallpapers: fetchInventory,
      refreshSteamLibrary: (steamRootOverride) =>
        fetchInventory({
          forceRefresh: true,
          ...(steamRootOverride !== undefined ? { steamRootOverride } : {}),
        }),
      pickLocalFiles,
      importLocalFiles,
      selectDirectory,
      openSettingsSection: navigateToSettings,
      querySystemFonts,
      saveSettings: (settings) => {
        scheduleDaemonSave(appearanceRef.current, settings);
      },
      appearanceBridge: {
        onThemeModeChange: (mode) => {
          setThemeMode(mode);
        },
      },
    };

    return adapter;
  }, [navigateToSettings, offlineWallpaperBlobs, scheduleDaemonSave, setThemeMode, wallpaperStore]);

  // Initial asynchronous hydration from Prismux Daemon (/v1/appearance, /v1/wallpapers/inventory, /v1/chief, /v1/system/fonts).
  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      const prismuxBridge =
        typeof window !== "undefined" ? window.desktopBridge?.prismux : undefined;
      const hasDesktopBridge = typeof prismuxBridge?.getDaemonInfo === "function";

      let info = await prismuxDaemonClient.getConnectionInfo(true);
      // Wait for Daemon /health via instant IPC push (onDaemonReady) raced with a fast adaptive
      // fallback poll so wallpaper & appearance hydration start within milliseconds of readiness.
      if (!info.ready && hasDesktopBridge) {
        info = await waitForDaemonReady({
          initialInfo: info,
          prismuxBridge,
          isCancelled: () => cancelled,
        });
      }

      if (cancelled) return;
      setDaemonInfo(info);
      daemonReadyRef.current = info.ready;

      if (!info.ready) {
        hydratedFromDaemonRef.current = true;
        return;
      }

      // Fast-path seed: if localStorage already has the active wallpaper metadata for the
      // currently selectedId, hydrate it immediately with the fresh Daemon baseUrl/token so
      // WallpaperStage starts rendering at t = daemonReady + ~5ms before inventory scan finishes.
      const preSnap = wallpaperStore.getSnapshot();
      const preSelectedId = preSnap.settings.selectedId;
      let startedParallelInventoryRefresh = false;
      if (preSelectedId && preSnap.wallpapers.length === 0) {
        const cachedActiveRaw = readLocalJson<unknown>(ACTIVE_WALLPAPER_ITEM_STORAGE_KEY);
        const seededActive = rehydrateCachedWallpaperItem(cachedActiveRaw, prismuxDaemonClient);
        if (seededActive && seededActive.id === preSelectedId) {
          wallpaperStore.setWallpapers([seededActive]);
        }
        // Start full inventory fetch in parallel with /v1/appearance instead of waiting serially.
        startedParallelInventoryRefresh = true;
        void wallpaperStore.refreshLibrary(wallpaperHost, false);
      }

      // 1. Hydrate appearance + wallpaper settings from Daemon.
      let migratedWallpaperConfig = false;
      try {
        const raw = await prismuxDaemonClient.getAppearance();
        if (!cancelled && isPlainRecord(raw)) {
          const {
            appearance: remoteAppearance,
            wallpaperPatch,
            wallpaperMigrated,
          } = extractAppearanceConfigFromDaemonPayload(raw, appearanceRef.current);
          migratedWallpaperConfig = wallpaperMigrated;
          withBooleanRefGuard(syncingRef, () => {
            appearanceRef.current = remoteAppearance;
            setAppearanceState(remoteAppearance);
            syncHostPolarity(remoteAppearance);

            const currentWs = wallpaperStore.getSnapshot().settings;
            // Guard against stale initial getAppearance() response clobbering a wallpaper
            // selectedId the user already chose locally before Daemon hydration settled.
            let safeWallpaperPatch: Partial<WallpaperSettingsState> | null = wallpaperPatch;
            if (userMutatedSelectedIdRef.current && wallpaperPatch) {
              const { selectedId: _ignoredSelectedId, ...restPatch } = wallpaperPatch;
              safeWallpaperPatch = restPatch;
            }
            const mergedPatch: Partial<WallpaperSettingsState> = {
              ...(safeWallpaperPatch ?? {}),
              ...appearanceToWallpaperPatch(remoteAppearance, {
                ...currentWs,
                ...(safeWallpaperPatch ?? {}),
              }),
            };
            if (Object.keys(mergedPatch).length > 0) {
              wallpaperStore.updateSettings(mergedPatch);
            }
            lastSyncedWallpaperRef.current = wallpaperStore.getSnapshot().settings;
            writeLocalJson(APPEARANCE_STORAGE_KEY, remoteAppearance);
            writeLocalJson(WALLPAPER_STORAGE_KEY, wallpaperStore.getSnapshot().settings);
          });
        }
      } catch {
        // Keep local cache if daemon appearance endpoint isn't ready yet.
      }
      hydratedFromDaemonRef.current = true;

      if (cancelled) return;

      // Persist self-healed legacy wallpaper values (e.g. wallpaperOpacity: 100 → 0, scrim: 35 → 0.35)
      // or a user-selected wallpaper chosen before initial hydration settled back to Daemon.
      if (migratedWallpaperConfig || userMutatedSelectedIdRef.current) {
        scheduleDaemonSave(appearanceRef.current, wallpaperStore.getSnapshot().settings);
      }

      // 2. Hydrate chief thread status immediately; ensure wallpaper inventory is hydrated when
      // selectedId changed or was not already started in parallel above.
      const snap = wallpaperStore.getSnapshot();
      const activeSelectedId = snap.settings.selectedId;
      const needsImmediateWallpaperInventory =
        Boolean(activeSelectedId) && !snap.wallpapers.some((item) => item.id === activeSelectedId);
      if (needsImmediateWallpaperInventory) {
        if (!startedParallelInventoryRefresh || !snap.loading) {
          void wallpaperStore.refreshLibrary(wallpaperHost, false);
        }
      } else if (!startedParallelInventoryRefresh) {
        const scheduleDeferredLibraryRefresh = () => {
          if (cancelled) return;
          void wallpaperStore.refreshLibrary(wallpaperHost, false);
        };
        if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
          idleLibraryHandle = window.requestIdleCallback(scheduleDeferredLibraryRefresh, {
            timeout: 5_000,
          });
        } else {
          idleLibraryTimer = setTimeout(scheduleDeferredLibraryRefresh, 5_000);
        }
      }

      void refreshChief();
    };

    let idleLibraryHandle: number | null = null;
    let idleLibraryTimer: ReturnType<typeof setTimeout> | null = null;
    let splashRevealCleanup: (() => void) | null = null;

    // Defer heavy background daemon/wallpaper hydration until the opaque boot splash reveals
    // the workbench (hard-capped at 2.2s) so page reload / cold start never starves splash RAF frames.
    const isSplashBlocking =
      typeof document !== "undefined" &&
      document.documentElement?.dataset?.pmxBootSplashActive === "1";
    if (isSplashBlocking && typeof window !== "undefined") {
      let kicked = false;
      const kick = () => {
        if (kicked || cancelled) return;
        kicked = true;
        splashRevealCleanup?.();
        splashRevealCleanup = null;
        void hydrate();
      };
      const fallbackTimer = setTimeout(kick, 2_200);
      window.addEventListener("prismux:boot-splash-revealed", kick, { once: true });
      splashRevealCleanup = () => {
        clearTimeout(fallbackTimer);
        window.removeEventListener("prismux:boot-splash-revealed", kick);
      };
    } else {
      void hydrate();
    }

    return () => {
      cancelled = true;
      splashRevealCleanup?.();
      splashRevealCleanup = null;
      if (
        idleLibraryHandle !== null &&
        typeof window !== "undefined" &&
        typeof window.cancelIdleCallback === "function"
      ) {
        window.cancelIdleCallback(idleLibraryHandle);
      }
      if (idleLibraryTimer !== null) {
        clearTimeout(idleLibraryTimer);
      }
    };
  }, [refreshChief, scheduleDaemonSave, syncHostPolarity, wallpaperHost, wallpaperStore]);

  const refreshSystemPorts = useCallback(
    (workspace?: string): Promise<void> => telemetryMirror.refreshSystemPorts(workspace),
    [telemetryMirror],
  );

  const killSystemPort = useCallback(
    (pid: number): Promise<DaemonKillSystemPortResponse> => telemetryMirror.killSystemPort(pid),
    [telemetryMirror],
  );

  const refreshSystemResources = useCallback(
    (): Promise<void> => telemetryMirror.refreshSystemResources(),
    [telemetryMirror],
  );

  const killStalePty = useCallback(
    (sessionId: string): Promise<DaemonKillStalePtyResponse> =>
      telemetryMirror.killStalePty(sessionId),
    [telemetryMirror],
  );

  const refreshUpdaterStatus = useCallback(async (): Promise<void> => {
    if (!daemonReadyRef.current) return;
    try {
      const status = await prismuxDaemonClient.fetchUpdaterStatus();
      setUpdaterBadge((prev) => deriveUpdaterBadgeFromPayload(status, prev));
    } catch {
      // Ignore transient updater poll failures.
    }
  }, []);

  const requestOpenPortsPopover = useCallback((workspace?: string | null) => {
    portsRequestSeqRef.current += 1;
    setPortsPopoverRequest({
      id: portsRequestSeqRef.current,
      ...(workspace !== undefined ? { workspace } : {}),
    });
  }, []);

  // Subscribe to Daemon unified updater status & SSE events for non-intrusive update badge.
  useEffect(() => {
    if (!daemonInfo.ready) return;
    let cancelled = false;

    void prismuxDaemonClient
      .fetchUpdaterStatus()
      .then((status) => {
        if (cancelled) return;
        setUpdaterBadge((prev) => deriveUpdaterBadgeFromPayload(status, prev));
      })
      .catch(() => {});

    const unsubscribe = prismuxDaemonClient.subscribeUpdaterEvents((evt) => {
      if (cancelled) return;
      if (isPlainRecord(evt.data)) {
        const payload = isPlainRecord(evt.data.status) ? evt.data.status : evt.data;
        setUpdaterBadge((prev) => deriveUpdaterBadgeFromPayload(payload, prev));
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [daemonInfo.ready]);

  const contextBase = useMemo<PrismuxRuntimeContextBase>(
    () => ({
      daemon: prismuxDaemonClient,
      daemonInfo,
      appearance,
      setAppearance,
      setThemeMode,
      thinkingGifUrls,
      uploadThinkingGif,
      resetThinkingGif,
      wallpaperStore,
      wallpaperHost,
      occluded,
      systemFonts,
      refreshSystemFonts,
      chiefSlot,
      chiefProvider,
      dialMode,
      refreshChief,
      switchChief,
      refreshSystemPorts,
      killSystemPort,
      refreshSystemResources,
      killStalePty,
      updaterBadge,
      refreshUpdaterStatus,
      portsPopoverRequest,
      requestOpenPortsPopover,
    }),
    [
      daemonInfo,
      appearance,
      setAppearance,
      setThemeMode,
      thinkingGifUrls,
      uploadThinkingGif,
      resetThinkingGif,
      wallpaperStore,
      wallpaperHost,
      occluded,
      systemFonts,
      refreshSystemFonts,
      chiefSlot,
      chiefProvider,
      dialMode,
      refreshChief,
      switchChief,
      refreshSystemPorts,
      killSystemPort,
      refreshSystemResources,
      killStalePty,
      updaterBadge,
      refreshUpdaterStatus,
      portsPopoverRequest,
      requestOpenPortsPopover,
    ],
  );

  const actionsContextValue = useMemo<PrismuxActionsContextValue>(
    () => ({
      daemon: prismuxDaemonClient,
      wallpaperStore,
      wallpaperHost,
      setAppearance,
      setThemeMode,
      uploadThinkingGif,
      resetThinkingGif,
      refreshSystemFonts,
      refreshChief,
      switchChief,
      refreshSystemPorts,
      killSystemPort,
      refreshSystemResources,
      killStalePty,
      refreshUpdaterStatus,
      requestOpenPortsPopover,
    }),
    [
      wallpaperStore,
      wallpaperHost,
      setAppearance,
      setThemeMode,
      uploadThinkingGif,
      resetThinkingGif,
      refreshSystemFonts,
      refreshChief,
      switchChief,
      refreshSystemPorts,
      killSystemPort,
      refreshSystemResources,
      killStalePty,
      refreshUpdaterStatus,
      requestOpenPortsPopover,
    ],
  );

  const thinkingIndicatorSlice = useMemo<PrismuxThinkingIndicatorSlice>(
    () => ({
      thinkingIndicator: appearance.thinkingIndicator,
      thinkingGifUrls,
    }),
    [appearance.thinkingIndicator, thinkingGifUrls],
  );

  const reasoningSliderSlice = useMemo<ReasoningSliderConfig>(
    () => appearance.reasoningSlider ?? DEFAULT_REASONING_SLIDER_CONFIG,
    [appearance.reasoningSlider],
  );

  // Keep native seasonal / solar-term / festival scene bridge synced with appearance settings & clock
  useEffect(() => {
    installGlobalSeasonalBridge();
    updateSeasonalAtmosphereConfig(appearance.seasonalAtmosphere);
  }, [appearance.seasonalAtmosphere]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const timer = window.setInterval(() => {
      refreshSeasonalClock();
    }, 15 * 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const chiefSlotSlice = useMemo<PrismuxChiefSlotSlice>(
    () => ({
      chiefSlot,
      chiefProvider,
      dialMode,
    }),
    [chiefSlot, chiefProvider, dialMode],
  );

  return (
    <PrismuxActionsContext.Provider value={actionsContextValue}>
      <PrismuxThinkingIndicatorContext.Provider value={thinkingIndicatorSlice}>
        <PrismuxReasoningSliderContext.Provider value={reasoningSliderSlice}>
          <PrismuxUpdaterBadgeContext.Provider value={updaterBadge}>
            <PrismuxChiefSlotContext.Provider value={chiefSlotSlice}>
              <PrismuxRuntimeContextBridge base={contextBase} telemetryMirror={telemetryMirror}>
                <PrismuxTelemetryProvider
                  daemonReady={daemonInfo.ready}
                  occluded={occluded}
                  mirror={telemetryMirror}
                >
                  {children}
                  <SeasonalControlPanelDialog
                    config={appearance.seasonalAtmosphere ?? DEFAULT_SEASONAL_ATMOSPHERE_CONFIG}
                    onChange={(seasonalAtmosphere) => {
                      void setAppearance((prev) => ({ ...prev, seasonalAtmosphere }));
                    }}
                  />
                </PrismuxTelemetryProvider>
              </PrismuxRuntimeContextBridge>
            </PrismuxChiefSlotContext.Provider>
          </PrismuxUpdaterBadgeContext.Provider>
        </PrismuxReasoningSliderContext.Provider>
      </PrismuxThinkingIndicatorContext.Provider>
    </PrismuxActionsContext.Provider>
  );
}

export function useOptionalPrismuxActions(): PrismuxActionsContextValue | null {
  return useContext(PrismuxActionsContext);
}

export function useOptionalPrismuxThinkingIndicator(): PrismuxThinkingIndicatorSlice | null {
  return useContext(PrismuxThinkingIndicatorContext);
}

export function useOptionalPrismuxReasoningSlider(): ReasoningSliderConfig | null {
  return useContext(PrismuxReasoningSliderContext);
}

export function useOptionalPrismuxUpdaterBadge(): PrismuxUpdaterBadgeState | null {
  return useContext(PrismuxUpdaterBadgeContext);
}

export function useOptionalPrismuxChiefSlot(): PrismuxChiefSlotSlice | null {
  return useContext(PrismuxChiefSlotContext);
}

export function useOptionalPrismuxRuntime(): PrismuxRuntimeContextValue | null {
  return useContext(PrismuxRuntimeContext);
}

export function usePrismuxRuntime(): PrismuxRuntimeContextValue {
  const ctx = useContext(PrismuxRuntimeContext);
  if (!ctx) {
    throw new Error("usePrismuxRuntime must be used inside <PrismuxRuntimeProvider />");
  }
  return ctx;
}
