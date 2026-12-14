import type {
  DeepSeekDefaultRunner,
  ReasoningRunnerPreference,
} from "./reasoningEffort/modelThemeMeta.js";

import {
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  type SeasonalAtmosphereConfig,
} from "./seasonal/seasonalCatalog.js";

export type ThemeMode = "light" | "dark" | "glass";

export type BaseThemePolarity = "light" | "dark";

export type AccentMode = "system" | "custom";

export type GlassPreset = "off" | "light" | "balanced" | "clear" | "custom";

export type GlassThemeBase =
  | "pure"
  | "starry-violet"
  | "emerald-stars"
  | "sakura-drift"
  | "ocean-caustics"
  | "gilded-lunar";

export interface GlassThemeBaseDescriptor {
  readonly id: GlassThemeBase;
  readonly label: string;
  readonly note: string;
  readonly swatchCss: string;
}

export type GlassRegionId = "surface" | "card" | "overlay" | "control";

export type ThinkingGlassMode = "off" | "glass" | "native";

export type ThinkingIndicatorMode = "default" | "custom";

export interface ReasoningSliderConfig {
  /** 'auto' follows active model family (unadapted models fall back to 'deepseek-winter'), 'off' renders plain glowing orb, or a fixed 16-frame runner id. */
  preference: ReasoningRunnerPreference;
  /** Runner visual scale percentage (50–125, step 5, default 100). */
  runnerSizePercent: number;
  /** Default DeepSeek runner outfit used when `preference === 'auto'` matches DeepSeek models ('deepseek' | 'deepseek-winter', default 'deepseek'). */
  deepseekDefaultRunner?: DeepSeekDefaultRunner;
}

export interface ThinkingIndicatorConfig {
  /** 'default' uses built-in PRTS neuron icon; 'custom' uses user-imported compressed GIF. */
  mode: ThinkingIndicatorMode;
  /** Display height in px inside WorkingTimelineRow (28-48, default 36). */
  displaySizePx: number;
  /** Enables `image-rendering: pixelated` for crisp small/pixel-art sprites (auto-true for <= 64px). */
  pixelCrisp: boolean;
  /** Rotate playful host-only status phrases beside the working timer every ~4.5s (default true, 0 LLM tokens). */
  phraseRotation?: boolean;
  /** Content-hash revision identifier for Daemon-persisted asset cache busting ('' when unset). */
  revision: string;
  /** Optimized GIF width in px (0 when unset). */
  width: number;
  /** Optimized GIF height in px (0 when unset). */
  height: number;
  /** Original uploaded GIF width in px (0 when unset). */
  originalWidth: number;
  /** Original uploaded GIF height in px (0 when unset). */
  originalHeight: number;
  /** Original uploaded GIF byte size (0 when unset). */
  originalBytes: number;
  /** Optimized GIF byte size (0 when unset). */
  optimizedBytes: number;
  /** Optimized frame count (0 when unset). */
  frameCount: number;
  /** Original frame count before deduplication / frame throttling. */
  originalFrameCount?: number;
  /** Total loop animation duration in ms. */
  durationMs?: number;
  /** Bounded pure-Web offline fallback GIF data URL (never persisted to Daemon appearance.json). */
  inlineGifDataUrl?: string;
  /** Bounded pure-Web offline fallback static first-frame PNG data URL. */
  inlineStaticDataUrl?: string;
}

export type SidebarCornerRadius = "native" | 6 | 12 | 20;

export type GlassSurfaceId =
  | "leftSidebar"
  | "titlebar"
  | "rightSidebar"
  | "conversation"
  | "settingsWindow"
  | "thinkingTrigger"
  | "floaters"
  | "hoverCard"
  | "filePreview"
  | "sidebarContent";

/**
 * Eight unified workbench liquid-glass zones for real-time per-zone customization:
 * shellFrame, rightSidebar, mainCanvas, workPanels, composer, overlays, userBubble, overviewPanel.
 */
export type GlassZoneId =
  | "shellFrame"
  | "rightSidebar"
  | "mainCanvas"
  | "workPanels"
  | "composer"
  | "overlays"
  | "userBubble"
  | "overviewPanel";

/** Legacy pre-shellFrame zone ids automatically migrated into `shellFrame` for 100% backward compatibility. */
export type LegacyGlassZoneId = "leftSidebar" | "chromeBars";

/** Zone identifier input accepted by mutators/normalizers (canonical 8-zone or legacy aliases). */
export type GlassZoneIdInput = GlassZoneId | LegacyGlassZoneId;

export type GlassZoneMode = "inherit" | "custom" | "solid";

export interface GlassZoneConfig {
  /** 'inherit' follows global glass settings (or shellFrame for rightSidebar), 'custom' uses independent sliders, 'solid' disables glass for opaque fill. */
  mode: GlassZoneMode;
  /** Surface fill opacity percentage (0-100; overlays enforces >= 68% readability floor). */
  opacity?: number;
  /** Backdrop blur radius in px (0-48). */
  blurPx?: number;
  /** Optional backdrop color saturation percentage (80-240). Omit to inherit zone default. */
  saturation?: number;
  /** Optional independent tint hex (#rrggbb) or '' to inherit global glass tint. */
  tint?: string;
}

export type GlassZonesConfig = Record<GlassZoneId, GlassZoneConfig>;

export interface GlassZoneDescriptor {
  readonly id: GlassZoneId;
  readonly cssName: string;
  readonly title: string;
  readonly compactTitle?: string;
  readonly shortLabel: string;
  readonly note: string;
  readonly compactNote?: string;
  readonly defaultRegion: GlassRegionId;
  readonly defaultSaturation: number;
  readonly minOpacity: number;
  readonly pinnedInCompact?: boolean;
}

export interface GlassRegionValues {
  /** Surface fill opacity percentage (0-100; 100 = solid, 0 = full clear with rim). */
  op: number;
  /** Backdrop blur radius in px (0-40). */
  blur: number;
}

export interface GlassRegionsConfig {
  surface: GlassRegionValues;
  card: GlassRegionValues;
  overlay: GlassRegionValues;
  control: GlassRegionValues;
}

export interface GlassSurfaceOverride {
  mode: "inherit" | "custom";
  /** Surface fill opacity percentage (0-100). */
  op?: number;
  /** Backdrop blur radius in px (0-60). */
  blur?: number;
  /** Surface tint hex (#rrggbb) or empty string to inherit. */
  color?: string;
  /** Surface readability fidelity (0-100). */
  fidelity?: number;
}

export interface SidebarSquareCorners {
  tl: boolean;
  tr: boolean;
  br: boolean;
  bl: boolean;
}

export interface UiCustomColors {
  enabled: boolean;
  /** Primary send / submit button tint. */
  send: string;
  /** Link foreground color. */
  link: string;
  /** File chip / code icon tint. */
  fileIcon: string;
  /** Active session tab & underline indicator tint. */
  tab: string;
  /** Reasoning / deep-diving status label & accent tint. */
  deepDiving: string;
}

export interface ThemeTypographyPalette {
  /** Heading & emphasized title color (#rrggbb or '' for theme default). */
  headingColor: string;
  /** Body & control foreground color (#rrggbb or '' for theme default). */
  textColor: string;
  /** Secondary & muted caption color (#rrggbb or '' for theme default). */
  mutedColor: string;
}

export interface AppearanceTypography {
  light: ThemeTypographyPalette;
  dark: ThemeTypographyPalette;
  /** Global UI font-family CSS stack or family name ('' = host native). */
  fontFamily: string;
  /** Global monospace / code font-family stack or name ('' = host native). */
  codeFontFamily: string;
  /** Optional base font weight override (300-700). */
  fontWeight?: number;
}

export interface AppearanceConfig {
  themeMode: ThemeMode;
  /** Polarity used underneath liquid glass surfaces (defaults to 'dark'). */
  glassBasePolarity: BaseThemePolarity;
  accentMode: AccentMode;
  accent: string;
  glassPreset: GlassPreset;
  /** Pure CSS / inline SVG theme substrate active across Light, Dark, Glass, and Glass-off modes ('pure' by default). */
  glassThemeBase: GlassThemeBase;
  glassRegions: GlassRegionsConfig;
  /** Light (or unified) glass tint hex (#rrggbb). */
  glassColor: string;
  /** Whether dark theme uses an independent glass tint color. */
  glassDarkSeparate: boolean;
  /** Dark theme glass tint hex (#rrggbb) when glassDarkSeparate is true. */
  glassDarkColor: string;
  /** Readability floor & luminance clamping fidelity (0-100, default 100 = >=4.5:1 WCAG floor). */
  glassFidelity: number;
  /** 360-degree Fresnel specular border intensity (0-100, default 100). */
  fresnelStrength: number;
  /** Thinking block & markdown prose glass mode. */
  thinkingMode: ThinkingGlassMode;
  /** Independent chrome glass gates. */
  leftSidebarGlass: boolean;
  titlebarGlass: boolean;
  rightSidebarGlass: boolean;
  rightSidebarFullClear: boolean;
  /** Optional per-surface independent overrides. */
  perSurfaceOverrides: Partial<Record<GlassSurfaceId, GlassSurfaceOverride>>;
  /** Eight unified workbench glass zones (shellFrame, rightSidebar, mainCanvas, workPanels, composer, overlays, userBubble, overviewPanel). */
  glassZones: GlassZonesConfig;
  /** Unified sidebar corner radius ('native' | 6 | 12 | 20). */
  sidebarCornerRadius: SidebarCornerRadius;
  /** 4-corner explicit square (0px) overrides for left/primary sidebar. */
  sidebarSquareCorners: SidebarSquareCorners;
  /** Optional independent corner radius for right sidebar (defaults to sidebarCornerRadius). */
  rightSidebarCornerRadius?: SidebarCornerRadius;
  /** Optional independent 4-corner square overrides for right sidebar. */
  rightSidebarSquareCorners?: SidebarSquareCorners;
  /** 5 custom UI element accent overrides. */
  uiColorCustom: UiCustomColors;
  /** Text input caret color (#rrggbb or '' for native). */
  caretColor: string;
  /** Independent light/dark text palettes and global/code font families. */
  typography: AppearanceTypography;
  /** Skip the 5s Prismux boot splash immediately on cold start (0ms fast-path, 0 LLM token overhead). */
  /**
   * When true, enables the 5s cinematic AI-girl prism galaxy boot splash instead of the
   * default minimal handwritten-signature smoke-to-logo boot splash.
   * Pure host visual preference (0 LLM token overhead).
   */
  enableCinematicBootSplash: boolean;
  /**
   * Legacy mirror of `!enableCinematicBootSplash` kept in sync for backward compatibility.
   */
  skipBootSplash: boolean;
  /** Custom animated GIF indicator shown beside "正在处理，用时 X秒 ···" in the chat timeline. */
  thinkingIndicator: ThinkingIndicatorConfig;
  /** Pure host-layer visual customization for the reasoning-effort slider (0 LLM token overhead). */
  reasoningSlider?: ReasoningSliderConfig;
  /** Timezone-aware 24 solar terms, context-linked seasonal buildup, and Chinese/Western festival easter eggs (0 LLM token overhead). */
  seasonalAtmosphere?: SeasonalAtmosphereConfig;
}

export type DeepPartialAppearanceConfig = {
  [K in keyof AppearanceConfig]?: K extends "glassRegions"
    ? { [R in GlassRegionId]?: Partial<GlassRegionValues> }
    : K extends "glassZones"
      ? { [Z in GlassZoneIdInput]?: Partial<GlassZoneConfig> }
      : K extends "sidebarSquareCorners" | "rightSidebarSquareCorners"
        ? Partial<SidebarSquareCorners>
        : K extends "uiColorCustom"
          ? Partial<UiCustomColors>
          : K extends "typography"
            ? {
                light?: Partial<ThemeTypographyPalette>;
                dark?: Partial<ThemeTypographyPalette>;
                fontFamily?: string;
                codeFontFamily?: string;
                fontWeight?: number;
              }
            : K extends "thinkingIndicator"
              ? Partial<ThinkingIndicatorConfig>
              : K extends "reasoningSlider"
                ? Partial<ReasoningSliderConfig>
                : K extends "seasonalAtmosphere"
                  ? Partial<SeasonalAtmosphereConfig>
                  : AppearanceConfig[K];
};

export const WB_THEME_FORMAT = "prismux.wb-theme" as const;
export const WB_THEME_VERSION = 1 as const;

export interface WbThemeSnapshot {
  format: typeof WB_THEME_FORMAT;
  version: typeof WB_THEME_VERSION;
  name: string;
  author?: string;
  description?: string;
  exportedAt: string;
  appearance: AppearanceConfig;
}

export interface WbThemeImportResult {
  ok: true;
  snapshot: WbThemeSnapshot;
  strippedFields: string[];
}

export interface WbThemeImportError {
  ok: false;
  error: string;
}

export type WbThemeParseOutcome = WbThemeImportResult | WbThemeImportError;

export const GLASS_REGION_LIMITS = {
  opMin: 0,
  opMax: 100,
  blurMin: 0,
  blurMax: 40,
  surfaceBlurMax: 60,
  fidelityMin: 0,
  fidelityMax: 100,
} as const;

export const GLASS_ZONE_LIMITS = {
  opacityMin: 0,
  opacityMax: 100,
  /** Built-in readability floor for overlays (modals, menus, drawers) guaranteeing >= 4.5:1 text contrast. */
  overlaysOpacityMin: 68,
  blurMin: 0,
  blurMax: 48,
  saturationMin: 80,
  saturationMax: 240,
  /** Natural native frosted-glass saturation baseline (105%-115%) avoiding warm/vivid color distortion. */
  defaultSaturation: 110,
} as const;

export const GLASS_ZONE_IDS: readonly GlassZoneId[] = [
  "shellFrame",
  "rightSidebar",
  "mainCanvas",
  "workPanels",
  "composer",
  "overlays",
  "userBubble",
  "overviewPanel",
] as const;

export const GLASS_ZONE_CSS_NAMES: Readonly<Record<GlassZoneId, string>> = {
  shellFrame: "shell-frame",
  rightSidebar: "right-sidebar",
  mainCanvas: "main-canvas",
  workPanels: "work-panels",
  composer: "composer",
  overlays: "overlays",
  userBubble: "user-bubble",
  overviewPanel: "overview-panel",
};

export const GLASS_ZONE_META: readonly GlassZoneDescriptor[] = [
  {
    id: "shellFrame",
    cssName: "shell-frame",
    title: "窗口外框（左侧边栏、顶栏与底栏）",
    compactTitle: "窗口外框",
    shortLabel: "窗口外框",
    note: "左侧边栏、顶部标签栏、底部状态栏与右侧细边连体统一调节，零拼接色差",
    compactNote: "左侧边栏、顶栏、底栏与右细边统一连体",
    defaultRegion: "surface",
    defaultSaturation: 110,
    minOpacity: GLASS_ZONE_LIMITS.opacityMin,
    pinnedInCompact: true,
  },
  {
    id: "rightSidebar",
    cssName: "right-sidebar",
    title: "右侧功能边栏",
    compactTitle: "右侧功能边栏",
    shortLabel: "右侧栏",
    note: "展开壁纸、差异、文件、终端、浏览器与手机模拟面板时独立微调（默认跟随外框）",
    compactNote: "展开功能面板独立微调，默认跟随外框",
    defaultRegion: "surface",
    defaultSaturation: 110,
    minOpacity: GLASS_ZONE_LIMITS.opacityMin,
    pinnedInCompact: true,
  },
  {
    id: "mainCanvas",
    cssName: "main-canvas",
    title: "主内容画布",
    shortLabel: "主画布",
    note: "中央圆角画窗，默认清透 1:1 还原原生壁纸色彩",
    defaultRegion: "surface",
    defaultSaturation: 105,
    minOpacity: GLASS_ZONE_LIMITS.opacityMin,
  },
  {
    id: "workPanels",
    cssName: "work-panels",
    title: "工作面板",
    compactTitle: "工作面板",
    shortLabel: "工作面板",
    note: "任务面板、实时指挥台与定时任务统一调节",
    compactNote: "任务面板、实时指挥台与定时任务统一调节",
    defaultRegion: "surface",
    defaultSaturation: 108,
    minOpacity: GLASS_ZONE_LIMITS.opacityMin,
  },
  {
    id: "composer",
    cssName: "composer",
    title: "输入框与卡片",
    shortLabel: "输入框",
    note: "消息输入框、工具卡与控制条",
    defaultRegion: "card",
    defaultSaturation: 108,
    minOpacity: GLASS_ZONE_LIMITS.opacityMin,
  },
  {
    id: "overlays",
    cssName: "overlays",
    title: "弹窗与设置面板",
    shortLabel: "弹窗层",
    note: "弹窗、下拉菜单与设置面板（内置高可读下限）",
    defaultRegion: "overlay",
    defaultSaturation: 108,
    minOpacity: GLASS_ZONE_LIMITS.overlaysOpacityMin,
  },
  {
    id: "userBubble",
    cssName: "user-bubble",
    title: "用户消息气泡",
    compactTitle: "用户消息气泡",
    shortLabel: "消息气泡",
    note: "对话流用户消息胶囊与左上微光液态玻璃折射边（默认清透磨砂）",
    compactNote: "对话用户胶囊与微光折射边缘",
    defaultRegion: "card",
    defaultSaturation: 110,
    minOpacity: GLASS_ZONE_LIMITS.opacityMin,
  },
  {
    id: "overviewPanel",
    cssName: "overview-panel",
    title: "概览面板",
    compactTitle: "概览面板",
    shortLabel: "概览面板",
    note: "悬浮会话概览卡（与右侧功能边栏解耦，默认轻透单层磨砂）",
    compactNote: "悬浮会话概览卡独立调节",
    defaultRegion: "card",
    defaultSaturation: 110,
    minOpacity: GLASS_ZONE_LIMITS.opacityMin,
  },
] as const;

export const DEFAULT_GLASS_ZONES: GlassZonesConfig = {
  shellFrame: { mode: "inherit" },
  rightSidebar: { mode: "inherit" },
  mainCanvas: { mode: "inherit" },
  workPanels: { mode: "inherit" },
  composer: { mode: "inherit" },
  overlays: { mode: "inherit" },
  userBubble: { mode: "inherit" },
  overviewPanel: { mode: "inherit" },
};

/**
 * Exact 4-region liquid glass presets calibrated against FISH-Dock production curves.
 */
export const GLASS_PRESETS: Record<Exclude<GlassPreset, "custom">, GlassRegionsConfig> = {
  off: {
    surface: { op: 100, blur: 0 },
    card: { op: 100, blur: 0 },
    overlay: { op: 100, blur: 0 },
    control: { op: 100, blur: 0 },
  },
  light: {
    surface: { op: 62, blur: 10 },
    card: { op: 46, blur: 8 },
    overlay: { op: 68, blur: 12 },
    control: { op: 52, blur: 6 },
  },
  balanced: {
    surface: { op: 38, blur: 18 },
    card: { op: 22, blur: 12 },
    overlay: { op: 45, blur: 16 },
    control: { op: 28, blur: 8 },
  },
  clear: {
    surface: { op: 18, blur: 24 },
    card: { op: 12, blur: 16 },
    overlay: { op: 25, blur: 20 },
    control: { op: 16, blur: 10 },
  },
};

export const DEFAULT_TYPOGRAPHY_FALLBACKS: Record<BaseThemePolarity, ThemeTypographyPalette> = {
  light: {
    headingColor: "#111113",
    textColor: "#1b1b1f",
    mutedColor: "#5c6470",
  },
  dark: {
    headingColor: "#ffffff",
    textColor: "#f5f5f7",
    mutedColor: "#98a1b2",
  },
};

export const DEFAULT_QUICK_SWATCHES: readonly string[] = [
  "#5e9bff",
  "#005fb8",
  "#38bdf8",
  "#8b5cf6",
  "#f472b6",
  "#10b981",
  "#f59e0b",
  "#ffffff",
  "#94a3b8",
  "#0d1524",
] as const;

export const GLASS_THEME_BASE_IDS: readonly GlassThemeBase[] = [
  "pure",
  "starry-violet",
  "emerald-stars",
  "sakura-drift",
  "ocean-caustics",
  "gilded-lunar",
] as const;

export const GLASS_THEME_BASE_META: readonly GlassThemeBaseDescriptor[] = [
  {
    id: "pure",
    label: "纯净官方",
    note: "保留官方原生纯色与纯净液态玻璃质感，不额外叠加氛围光场与光学纹理",
    swatchCss:
      "linear-gradient(135deg, rgba(255, 255, 255, 0.34) 0%, rgba(148, 163, 184, 0.14) 50%, rgba(255, 255, 255, 0.22) 100%), linear-gradient(180deg, #273040 0%, #181e2c 100%)",
  },
  {
    id: "starry-violet",
    label: "星语紫夜",
    note: "1:1 复刻 AGY 星语紫夜：深紫夜幕、薰衣草顶边高光、135° 纤细流光丝纹与微星光晕",
    swatchCss:
      "radial-gradient(circle at 82% 24%, rgba(240, 197, 255, 0.92) 0 1px, transparent 2px), radial-gradient(circle at 24% 72%, rgba(196, 181, 253, 0.78) 0 0.85px, transparent 1.8px), repeating-linear-gradient(135deg, transparent 0 6px, rgba(185, 148, 238, 0.22) 6px 6.8px), radial-gradient(ellipse at 12% 8%, rgba(168, 142, 229, 0.62), transparent 64%), radial-gradient(ellipse at 90% 96%, rgba(236, 120, 184, 0.36), transparent 62%), linear-gradient(145deg, #151221 0%, #201936 52%, #120f1c 100%)",
  },
  {
    id: "emerald-stars",
    label: "翠星漫野",
    note: "深幽松林极光与清露竹雾底韵，融合翡翠柔光带与远近层次微星萤火",
    swatchCss:
      "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 22'%3E%3Cpath d='M11 4.2 L11.55 6.45 L13.8 7 L11.55 7.55 L11 9.8 L10.45 7.55 L8.2 7 L10.45 6.45 Z' fill='%23a7f3d0' fill-opacity='0.92'/%3E%3Ccircle cx='25' cy='8.5' r='2.1' fill='%2334d399' fill-opacity='0.22'/%3E%3Ccircle cx='25' cy='8.5' r='0.9' fill='%23a7f3d0' fill-opacity='0.95'/%3E%3Ccircle cx='18.5' cy='15.2' r='0.75' fill='%236ee7b7' fill-opacity='0.85'/%3E%3Ccircle cx='7.5' cy='15.8' r='0.6' fill='%235eead4' fill-opacity='0.78'/%3E%3C/svg%3E\"), linear-gradient(128deg, rgba(16, 185, 129, 0.38) 0%, rgba(45, 212, 191, 0.14) 45%, transparent 72%), radial-gradient(ellipse at 16% 18%, rgba(52, 211, 153, 0.44), transparent 62%), radial-gradient(ellipse at 86% 88%, rgba(20, 184, 166, 0.34), transparent 62%), linear-gradient(145deg, #0a1412 0%, #112822 52%, #0c1b19 100%)",
  },
  {
    id: "sakura-drift",
    label: "樱雪浮岚",
    note: "夜樱绯紫雾晕与晨樱云霞暖白，轻盈柔焦落樱薄岚光带与细腻冰晶微芒",
    swatchCss:
      "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 22'%3E%3Cpath d='M12.2 5.4 C14.6 5.9 15.2 8.9 12.6 11.4 C10.4 9.5 10.1 6.7 12.2 5.4 Z' fill='%23f9a8d4' fill-opacity='0.86'/%3E%3Cpath d='M23.5 11.2 C25.2 11.7 25.4 13.8 23.6 15.3 C22.1 14 22 12.1 23.5 11.2 Z' fill='%23fbcfe8' fill-opacity='0.72'/%3E%3Cpath d='M26.5 4.4 L26.9 6.1 L28.6 6.5 L26.9 6.9 L26.5 8.6 L26.1 6.9 L24.4 6.5 L26.1 6.1 Z' fill='%23fce7f3' fill-opacity='0.92'/%3E%3Ccircle cx='8.2' cy='15.4' r='0.7' fill='%23e0f2fe' fill-opacity='0.82'/%3E%3C/svg%3E\"), linear-gradient(132deg, rgba(244, 114, 182, 0.36) 0%, rgba(192, 132, 252, 0.14) 50%, transparent 74%), radial-gradient(ellipse at 16% 18%, rgba(244, 114, 182, 0.46), transparent 62%), radial-gradient(ellipse at 86% 86%, rgba(192, 132, 252, 0.34), transparent 62%), linear-gradient(145deg, #160e18 0%, #2a1627 52%, #191224 100%)",
  },
  {
    id: "ocean-caustics",
    label: "沧海浮光",
    note: "深海渊蓝极光与冰川天青，丝滑光学折射水波焦散弧光与微透深海光晕",
    swatchCss:
      "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 22'%3E%3Cpath d='M-2 15.5 C7 7.5 16 14.5 25 9.5 C29.5 7 33.5 8 38 11' fill='none' stroke='%237dd3fc' stroke-width='0.95' stroke-opacity='0.82'/%3E%3Cpath d='M-2 19 C9 12.5 18 18.5 28 13.5 C32 11.5 35 12 38 14.5' fill='none' stroke='%2338bdf8' stroke-width='0.75' stroke-opacity='0.62'/%3E%3Ccircle cx='13.2' cy='11.2' r='0.85' fill='%23e0f2fe' fill-opacity='0.92'/%3E%3Ccircle cx='25.4' cy='9.4' r='0.7' fill='%23bae6fd' fill-opacity='0.82'/%3E%3C/svg%3E\"), linear-gradient(126deg, rgba(56, 189, 248, 0.36) 0%, rgba(34, 211, 238, 0.16) 46%, transparent 72%), radial-gradient(ellipse at 16% 16%, rgba(56, 189, 248, 0.44), transparent 62%), radial-gradient(ellipse at 86% 88%, rgba(6, 182, 212, 0.38), transparent 64%), linear-gradient(145deg, #09121d 0%, #0e243a 52%, #0a1b2b 100%)",
  },
  {
    id: "gilded-lunar",
    label: "鎏金织月",
    note: "黑曜玄夜暖金与宣纸淡金底韵，纤细天文星轨弧线、柔光月晕与细腻金砂微尘",
    swatchCss:
      "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 22'%3E%3Cpath d='M-2 20.5 A25 25 0 0 1 28.5 2' fill='none' stroke='%23f5c876' stroke-width='0.75' stroke-opacity='0.76'/%3E%3Cpath d='M5 22 A19 19 0 0 1 33 7.5' fill='none' stroke='%23f59e0b' stroke-width='0.6' stroke-opacity='0.5' stroke-dasharray='7 3'/%3E%3Cpath d='M26.2 5 A3.6 3.6 0 1 0 28.9 10.8 A2.8 2.8 0 1 1 26.2 5 Z' fill='%23fde68a' fill-opacity='0.94'/%3E%3Ccircle cx='10.5' cy='8.4' r='0.75' fill='%23fde68a' fill-opacity='0.88'/%3E%3Ccircle cx='17.2' cy='14.8' r='0.6' fill='%23fcd34d' fill-opacity='0.78'/%3E%3C/svg%3E\"), radial-gradient(ellipse at 84% 18%, rgba(245, 190, 96, 0.44), transparent 58%), radial-gradient(ellipse at 14% 86%, rgba(147, 112, 219, 0.34), transparent 62%), linear-gradient(145deg, #121018 0%, #211a26 52%, #17131e 100%)",
  },
] as const;

export const THINKING_INDICATOR_LIMITS = {
  displaySizeMin: 28,
  displaySizeMax: 48,
  defaultDisplaySizePx: 36,
  maxUploadBytes: 15 * 1024 * 1024,
  maxStoredGifBytes: 512 * 1024,
  targetBudgetBytes: 320 * 1024,
  maxInlineDataUrlChars: 480 * 1024,
} as const;

export const DEFAULT_THINKING_INDICATOR_CONFIG: ThinkingIndicatorConfig = {
  mode: "default",
  displaySizePx: THINKING_INDICATOR_LIMITS.defaultDisplaySizePx,
  pixelCrisp: false,
  phraseRotation: true,
  revision: "",
  width: 0,
  height: 0,
  originalWidth: 0,
  originalHeight: 0,
  originalBytes: 0,
  optimizedBytes: 0,
  frameCount: 0,
};

export const DEFAULT_REASONING_SLIDER_CONFIG: ReasoningSliderConfig = {
  preference: "auto",
  runnerSizePercent: 100,
  deepseekDefaultRunner: "deepseek",
};

export const DEFAULT_APPEARANCE_CONFIG: AppearanceConfig = {
  themeMode: "glass",
  glassBasePolarity: "dark",
  accentMode: "system",
  accent: "#0078d4",
  glassPreset: "clear",
  glassThemeBase: "pure",
  glassRegions: {
    surface: { ...GLASS_PRESETS.clear.surface },
    card: { ...GLASS_PRESETS.clear.card },
    overlay: { ...GLASS_PRESETS.clear.overlay },
    control: { ...GLASS_PRESETS.clear.control },
  },
  glassColor: "#ffffff",
  glassDarkSeparate: true,
  glassDarkColor: "#000000",
  glassFidelity: 100,
  fresnelStrength: 100,
  thinkingMode: "off",
  leftSidebarGlass: true,
  titlebarGlass: true,
  rightSidebarGlass: true,
  rightSidebarFullClear: false,
  perSurfaceOverrides: {},
  glassZones: {
    shellFrame: { mode: "inherit" },
    rightSidebar: { mode: "inherit" },
    mainCanvas: { mode: "inherit" },
    workPanels: { mode: "inherit" },
    composer: { mode: "inherit" },
    overlays: { mode: "inherit" },
    userBubble: { mode: "inherit" },
    overviewPanel: { mode: "inherit" },
  },
  sidebarCornerRadius: "native",
  sidebarSquareCorners: {
    tl: false,
    tr: false,
    br: false,
    bl: false,
  },
  uiColorCustom: {
    enabled: false,
    send: "",
    link: "",
    fileIcon: "",
    tab: "",
    deepDiving: "",
  },
  caretColor: "",
  typography: {
    light: {
      headingColor: "",
      textColor: "",
      mutedColor: "",
    },
    dark: {
      headingColor: "",
      textColor: "",
      mutedColor: "",
    },
    fontFamily: "",
    codeFontFamily: "",
  },
  enableCinematicBootSplash: false,
  skipBootSplash: true,
  thinkingIndicator: { ...DEFAULT_THINKING_INDICATOR_CONFIG },
  reasoningSlider: { ...DEFAULT_REASONING_SLIDER_CONFIG },
  seasonalAtmosphere: { ...DEFAULT_SEASONAL_ATMOSPHERE_CONFIG },
};
