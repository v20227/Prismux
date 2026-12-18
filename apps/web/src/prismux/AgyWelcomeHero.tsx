import { ArrowUpRightIcon, SparklesIcon } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import {
  resolveSeasonalSnapshot,
  type FestivalAtmosphereTone,
  type FestivalDescriptor,
  type FestivalId,
  type SeasonalSceneSnapshot,
  type SolarTermDescriptor,
  type SolarTermId,
} from "@prismux/appearance";
import { getI18nSnapshot, subscribeI18n } from "../i18n/runtime";
import { cn } from "../lib/utils";
import { getSeasonalBridgeState, subscribeSeasonalBridge } from "./seasonal/seasonalSceneBridge";
import {
  AgentBrandLogo,
  formatAgentBrandName,
  resolveAgentBrandId,
  type AgentBrandId,
} from "./agentBrand";

const SYSTEM_USER_FOLDER_NAMES = new Set([
  "public",
  "default",
  "default user",
  "all users",
  "shared",
  "root",
  "guest",
  "administrator",
]);

export const DEFAULT_WELCOME_USER_FALLBACK = "User";

export const WELCOME_EASTER_EGG_TEXT =
  "雑魚〜♡ ご主人ったら、就凭这点本事到底打算干嘛呀～？ぷぷっ♡";

export const WELCOME_EASTER_EGG_CHANCE_REGULAR = 0.06;
export const WELCOME_EASTER_EGG_CHANCE_LATE_NIGHT = 0.12;
export const WELCOME_LOGO_EASTER_TAP_THRESHOLD = 5;
export const WELCOME_LOGO_EASTER_TAP_WINDOW_MS = 1800;

export type WelcomeLanguage = "zh" | "en";

export type WelcomeTimeBand =
  | "earlyMorning"
  | "morning"
  | "midday"
  | "afternoon"
  | "evening"
  | "lateNight";

export type WelcomeWatermarkBrandId = Exclude<AgentBrandId, "custom"> | "prismux";

export const WELCOME_GREETING_POOLS: Readonly<
  Record<WelcomeTimeBand, Readonly<Record<WelcomeLanguage, readonly string[]>>>
> = {
  // 05:00–08:59
  earlyMorning: {
    zh: ["早安", "早上好", "早八人报道", "早起鸟上线啦", "晨光正好", "满血复活的一天"],
    en: [
      "Good morning",
      "Rise and shine",
      "Early bird online",
      "Fresh caffeine boost",
      "New day, clean slate",
    ],
  },
  // 09:00–11:59
  morning: {
    zh: ["上午好", "很高兴见到你", "欢迎回来", "电量满格", "进入心流模式", "今日份灵感已送达"],
    en: [
      "Good morning",
      "Welcome back",
      "Great to see you",
      "Full battery mode",
      "Flow state ready",
      "Let's lock in",
    ],
  },
  // 12:00–13:59
  midday: {
    zh: ["中午好", "干饭时间到", "午间摸鱼时刻", "能量补给中", "记得好好吃饭呀"],
    en: ["Happy midday", "Lunch break check-in", "Midday recharge", "Fueling up", "Good afternoon"],
  },
  // 14:00–17:59
  afternoon: {
    zh: ["下午好", "欢迎回来", "续杯冰美式", "拒绝下午犯困", "午后高能时段", "很高兴见到你"],
    en: [
      "Good afternoon",
      "Welcome back",
      "Coffee refill time",
      "Afternoon sprint",
      "Beat the afternoon slump",
    ],
  },
  // 18:00–22:59
  evening: {
    zh: ["晚上好", "黄金写码时间", "夜晚高产模式", "欢迎回到秘密基地", "辛苦了一天"],
    en: ["Good evening", "Welcome back", "Prime coding hours", "Evening flow", "Back at HQ"],
  },
  // 23:00–04:59
  lateNight: {
    zh: [
      "夜猫子上线",
      "深夜修仙中",
      "熬夜冠军",
      "月亮不睡你不睡",
      "凌晨档灵感爆棚",
      "夜深了",
      "熬夜也要爱惜头发哦",
    ],
    en: [
      "Night owl online",
      "Burning the midnight oil",
      "Late-night legend",
      "Still up",
      "3 AM inspiration mode",
      "Quiet hours, loud ideas",
    ],
  },
};

export const WELCOME_CLOSING_PROMPTS: Readonly<Record<WelcomeLanguage, readonly string[]>> = {
  zh: [
    "接下来做什么？",
    "我们从哪里继续？",
    "今天打算整点什么活？",
    "今天要爆改点什么？",
    "先拿哪个 Bug 开刀？",
    "又有什么奇思妙想？",
    "准备好发车了吗？",
  ],
  en: [
    "What's next?",
    "Where should we pick up?",
    "What are we shipping today?",
    "Which bug goes first?",
    "Got a wild idea to build?",
    "Ready to lock in?",
  ],
};

export interface WelcomeUserNameSources {
  readonly osUsername?: string | null | undefined;
  readonly explicitName?: string | null | undefined;
  readonly keybindingsConfigPath?: string | null | undefined;
  readonly scratchWorkspaceRoot?: string | null | undefined;
  readonly newProjectsRoot?: string | null | undefined;
  readonly cwd?: string | null | undefined;
  readonly hostname?: string | null | undefined;
}

function readDesktopBridgeOsUsername(): string | null {
  if (typeof window === "undefined") return null;
  const bridge = window.desktopBridge;
  if (!bridge) return null;
  if (typeof bridge.osUsername === "string") {
    const direct = bridge.osUsername.trim();
    if (direct) return direct;
  }
  if (typeof bridge.getOsUsername === "function") {
    try {
      const fromFn = bridge.getOsUsername();
      if (typeof fromFn === "string") {
        const trimmed = fromFn.trim();
        if (trimmed) return trimmed;
      }
    } catch {
      // Ignore preload bridge read errors and fall back cleanly.
    }
  }
  return null;
}

/**
 * Extracts the current OS username from real local paths (Windows `C:\Users\<name>`,
 * macOS `/Users/<name>`, Linux `/home/<name>`), skipping generic OS directories.
 */
export function extractUsernameFromPath(filePath: string | null | undefined): string | null {
  if (typeof filePath !== "string") return null;
  const trimmed = filePath.trim();
  if (!trimmed) return null;

  const patterns = [/^[A-Za-z]:[\\/]Users[\\/]([^\\/]+)/i, /^\/Users\/([^/]+)/, /^\/home\/([^/]+)/];
  for (const pattern of patterns) {
    const match = pattern.exec(trimmed);
    const candidate = match?.[1]?.trim();
    if (candidate && !SYSTEM_USER_FOLDER_NAMES.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolves a friendly current user display name for the AGY 2.0 welcome hero greeting.
 * Priority: `sources.osUsername` -> `window.desktopBridge?.osUsername` / `getOsUsername()`
 * -> `sources.explicitName` -> local user home path extraction -> `null` (`"User"` fallback).
 */
export function resolveCurrentUserDisplayName(sources: WelcomeUserNameSources): string | null {
  const osUsername = sources.osUsername?.trim();
  if (osUsername) return osUsername;

  const bridgeOsUsername = readDesktopBridgeOsUsername();
  if (bridgeOsUsername) return bridgeOsUsername;

  const explicit = sources.explicitName?.trim();
  if (explicit) return explicit;

  for (const pathCandidate of [
    sources.keybindingsConfigPath,
    sources.scratchWorkspaceRoot,
    sources.newProjectsRoot,
    sources.cwd,
  ]) {
    const extracted = extractUsernameFromPath(pathCandidate);
    if (extracted) return extracted;
  }

  return null;
}

export function resolveWelcomeLanguage(rawLocale: string | null | undefined): WelcomeLanguage {
  const normalized = (rawLocale ?? "").trim().toLowerCase();
  if (normalized.startsWith("zh")) return "zh";
  if (normalized.startsWith("en")) return "en";
  if (typeof document !== "undefined") {
    const docLang = (document.documentElement.lang ?? "").trim().toLowerCase();
    if (docLang.startsWith("zh")) return "zh";
    if (docLang.startsWith("en")) return "en";
  }
  if (typeof navigator !== "undefined") {
    const navLang = (navigator.language ?? "").trim().toLowerCase();
    if (navLang.startsWith("zh")) return "zh";
  }
  return "en";
}

function normalizeHour(hour: number): number {
  if (!Number.isFinite(hour)) return 9;
  const floored = Math.floor(hour);
  return ((floored % 24) + 24) % 24;
}

/**
 * Maps local system hour (`0..23`) into the 6 approved time-of-day greeting bands:
 * - `05:00–08:59`: `earlyMorning`
 * - `09:00–11:59`: `morning`
 * - `12:00–13:59`: `midday`
 * - `14:00–17:59`: `afternoon`
 * - `18:00–22:59`: `evening`
 * - `23:00–04:59`: `lateNight`
 */
export function resolveWelcomeTimeBand(hour: number): WelcomeTimeBand {
  const h = normalizeHour(hour);
  if (h >= 5 && h <= 8) return "earlyMorning";
  if (h >= 9 && h <= 11) return "morning";
  if (h >= 12 && h <= 13) return "midday";
  if (h >= 14 && h <= 17) return "afternoon";
  if (h >= 18 && h <= 22) return "evening";
  return "lateNight";
}

/**
 * Resolves the hidden easter-egg trigger chance by local hour:
 * - `00:00–04:59`: `12%` (`0.12`)
 * - `05:00–23:59`: `6%` (`0.06`)
 */
export function resolveWelcomeEasterEggChance(hour: number): number {
  const h = normalizeHour(hour);
  return h >= 0 && h <= 4
    ? WELCOME_EASTER_EGG_CHANCE_LATE_NIGHT
    : WELCOME_EASTER_EGG_CHANCE_REGULAR;
}

function pickFromPoolWithOffset<T>(
  pool: readonly T[],
  roll: number,
  offset = 0,
): { readonly item: T; readonly index: number } {
  const clamped = Number.isFinite(roll) ? Math.max(0, Math.min(0.9999999, roll)) : 0;
  const baseIdx = Math.floor(clamped * pool.length);
  const step = Number.isFinite(offset) ? Math.trunc(offset) : 0;
  const len = Math.max(1, pool.length);
  const idx = (((baseIdx + step) % len) + len) % len;
  return { item: pool[idx] ?? pool[0]!, index: idx };
}

export interface WelcomeGreetingRolls {
  readonly hour: number;
  readonly easterRoll: number;
  readonly greetingRoll: number;
  readonly promptRoll: number;
}

export interface ResolvedWelcomeGreeting {
  readonly text: string;
  readonly isEasterEgg: boolean;
  readonly timeBand: WelcomeTimeBand;
  readonly language: WelcomeLanguage;
  readonly resolvedUserName: string;
  readonly festivalId?: FestivalId | null;
  readonly festivalTone?: FestivalAtmosphereTone | null;
  readonly festivalBadge?: string | null;
  readonly solarTermId?: SolarTermId | null;
  readonly sloganIndex?: number | null;
  readonly sloganCount?: number | null;
}

export function createWelcomeGreetingRolls(
  date: Date = new Date(),
  rng: () => number = Math.random,
): WelcomeGreetingRolls {
  return {
    hour: date.getHours(),
    easterRoll: rng(),
    greetingRoll: rng(),
    promptRoll: rng(),
  };
}

export function formatWelcomeHeadlineLine(input: {
  readonly language: WelcomeLanguage;
  readonly greeting: string;
  readonly userName: string | null | undefined;
  readonly prompt: string;
}): string {
  const resolvedUser = input.userName?.trim() || DEFAULT_WELCOME_USER_FALLBACK;
  if (input.language === "zh") {
    return `${input.greeting}，${resolvedUser}。${input.prompt}`;
  }
  return `${input.greeting}, ${resolvedUser}. ${input.prompt}`;
}

export function formatFestivalWelcomeSlogan(
  template: string,
  userName: string | null | undefined,
): string {
  const resolvedUser = userName?.trim() || DEFAULT_WELCOME_USER_FALLBACK;
  return template.replace(/\{name\}/g, resolvedUser);
}

export function resolveWelcomeGreetingFromRolls(input: {
  readonly rolls: WelcomeGreetingRolls;
  readonly language: WelcomeLanguage;
  readonly userName?: string | null | undefined;
  readonly forceEasterEgg?: boolean | undefined;
  readonly festival?: FestivalDescriptor | null | undefined;
  readonly solarTerm?: SolarTermDescriptor | null | undefined;
  readonly greetingCycleSeq?: number | undefined;
}): ResolvedWelcomeGreeting {
  const timeBand = resolveWelcomeTimeBand(input.rolls.hour);
  const resolvedUserName = input.userName?.trim() || DEFAULT_WELCOME_USER_FALLBACK;
  const festival = input.festival ?? null;
  const solarTerm = input.solarTerm ?? null;
  const cycleSeq =
    typeof input.greetingCycleSeq === "number" && Number.isFinite(input.greetingCycleSeq)
      ? Math.max(0, Math.trunc(input.greetingCycleSeq))
      : 0;

  // On an active festival day (00:00..23:59 local timezone, or previewed festival),
  // show one of the festival's 5 culturally tuned slogans all day long and suppress
  // random cheeky easter-egg overrides (especially on solemn festivals like Qingming).
  if (festival && !input.forceEasterEgg) {
    const sloganPool =
      input.language === "zh" ? festival.welcomeSlogansZh : festival.welcomeSlogansEn;
    const picked = pickFromPoolWithOffset(sloganPool, input.rolls.greetingRoll, cycleSeq);
    return {
      text: formatFestivalWelcomeSlogan(picked.item, resolvedUserName),
      isEasterEgg: false,
      timeBand,
      language: input.language,
      resolvedUserName,
      festivalId: festival.id,
      festivalTone: festival.tone,
      festivalBadge: input.language === "zh" ? festival.badgeZh : festival.badgeEn,
      solarTermId: null,
      sloganIndex: picked.index,
      sloganCount: sloganPool.length,
    };
  }

  // On a 24 Solar Term day (00:00..23:59 local timezone, or previewed solar term) with no active
  // festival, display one of the solar term's 5 curated slogans while keeping default hero chrome.
  if (solarTerm && !input.forceEasterEgg) {
    const sloganPool =
      input.language === "zh" ? solarTerm.welcomeSlogansZh : solarTerm.welcomeSlogansEn;
    const picked = pickFromPoolWithOffset(sloganPool, input.rolls.greetingRoll, cycleSeq);
    return {
      text: formatFestivalWelcomeSlogan(picked.item, resolvedUserName),
      isEasterEgg: false,
      timeBand,
      language: input.language,
      resolvedUserName,
      festivalId: null,
      festivalTone: null,
      festivalBadge: null,
      solarTermId: solarTerm.id,
      sloganIndex: picked.index,
      sloganCount: sloganPool.length,
    };
  }

  const chance = resolveWelcomeEasterEggChance(input.rolls.hour);
  const isEasterEgg = Boolean(input.forceEasterEgg) || input.rolls.easterRoll < chance;

  if (isEasterEgg) {
    return {
      text: WELCOME_EASTER_EGG_TEXT,
      isEasterEgg: true,
      timeBand,
      language: input.language,
      resolvedUserName,
      festivalId: festival?.id ?? null,
      festivalTone: festival?.tone ?? null,
      festivalBadge: festival
        ? input.language === "zh"
          ? festival.badgeZh
          : festival.badgeEn
        : null,
      solarTermId: solarTerm?.id ?? null,
      sloganIndex: null,
      sloganCount: null,
    };
  }

  const greetingPool = WELCOME_GREETING_POOLS[timeBand][input.language];
  const promptPool = WELCOME_CLOSING_PROMPTS[input.language];
  const pickedGreeting = pickFromPoolWithOffset(greetingPool, input.rolls.greetingRoll, cycleSeq);
  const promptOffset = cycleSeq + Math.floor(cycleSeq / Math.max(1, greetingPool.length));
  const pickedPrompt = pickFromPoolWithOffset(promptPool, input.rolls.promptRoll, promptOffset);

  return {
    text: formatWelcomeHeadlineLine({
      language: input.language,
      greeting: pickedGreeting.item,
      userName: resolvedUserName,
      prompt: pickedPrompt.item,
    }),
    isEasterEgg: false,
    timeBand,
    language: input.language,
    resolvedUserName,
    festivalId: null,
    festivalTone: null,
    festivalBadge: null,
    solarTermId: null,
    sloganIndex: pickedGreeting.index,
    sloganCount: greetingPool.length,
  };
}

export function pickWelcomeGreeting(input: {
  readonly hour: number;
  readonly language: WelcomeLanguage;
  readonly userName?: string | null | undefined;
  readonly rng?: (() => number) | undefined;
  readonly forceEasterEgg?: boolean | undefined;
}): ResolvedWelcomeGreeting {
  const rng = input.rng ?? Math.random;
  return resolveWelcomeGreetingFromRolls({
    rolls: {
      hour: input.hour,
      easterRoll: rng(),
      greetingRoll: rng(),
      promptRoll: rng(),
    },
    language: input.language,
    userName: input.userName,
    forceEasterEgg: input.forceEasterEgg,
  });
}

/**
 * Legacy helper kept for backward compatibility; defaults missing username to `"User"`.
 */
export function formatAgyWelcomeHeadline(
  userName: string | null | undefined,
  language: WelcomeLanguage = "zh",
): string {
  return formatWelcomeHeadlineLine({
    language,
    greeting: language === "zh" ? "欢迎回来" : "Welcome back",
    userName,
    prompt: language === "zh" ? "我们从哪里继续？" : "Where should we pick up?",
  });
}

/**
 * Resolves which watermark logo to render above the welcome greeting.
 * Inspects provider hints (`driverKind`, `instanceId`, `displayName`) in priority order,
 * falling back to `"prismux"` when no specific Agent is active.
 */
export function resolveWelcomeWatermarkBrand(
  providerHints: ReadonlyArray<string | null | undefined>,
): WelcomeWatermarkBrandId {
  let sawAcp = false;
  for (const hint of providerHints) {
    if (typeof hint !== "string" || hint.trim().length === 0) continue;
    const brand = resolveAgentBrandId(hint);
    if (brand !== "custom" && brand !== "acp") {
      return brand;
    }
    if (brand === "acp") {
      sawAcp = true;
    }
  }
  return sawAcp ? "acp" : "prismux";
}

export interface WatermarkTapResult {
  readonly timestamps: readonly number[];
  readonly triggered: boolean;
}

/**
 * Pure rolling-window tap counter for the secret 5-tap easter egg summoner.
 */
export function recordWatermarkTap(
  previousTimestamps: readonly number[],
  nowMs: number,
  threshold: number = WELCOME_LOGO_EASTER_TAP_THRESHOLD,
  windowMs: number = WELCOME_LOGO_EASTER_TAP_WINDOW_MS,
): WatermarkTapResult {
  const cutoff = nowMs - windowMs;
  const active = previousTimestamps.filter((ts) => ts >= cutoff && ts <= nowMs);
  active.push(nowMs);
  if (active.length >= threshold) {
    return { timestamps: [], triggered: true };
  }
  return { timestamps: active, triggered: false };
}

export interface AgyWelcomeSuggestionItem {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly action?: () => void;
}

export const DEFAULT_AGY_WELCOME_SUGGESTIONS: readonly AgyWelcomeSuggestionItem[] = [
  {
    id: "review-recent-changes",
    label: "梳理当前工作区最近的代码改动与潜在风险",
    prompt: "请帮我梳理当前工作区最近的代码改动，指出潜在风险与缺失的测试点。",
  },
  {
    id: "diagnose-and-fix",
    label: "排查最新报错并给出最小可行修复方案",
    prompt: "请协助我定位当前项目的最新报错根因，并给出最小入侵的修复与验证步骤。",
  },
  {
    id: "plan-next-milestone",
    label: "制定下一阶段的模块化重构与回归验证计划",
    prompt: "请基于当前仓库结构，为下一阶段核心目标制定清晰的模块化实施与验收计划。",
  },
];

export const DEFAULT_AGY_WELCOME_SUGGESTIONS_EN: readonly AgyWelcomeSuggestionItem[] = [
  {
    id: "review-recent-changes",
    label: "Summarize recent workspace changes and highlight risks",
    prompt:
      "Summarize the latest changes in this workspace and highlight any potential risks or missing test coverage.",
  },
  {
    id: "diagnose-and-fix",
    label: "Diagnose the latest error and propose a minimal fix",
    prompt:
      "Help diagnose the root cause of the latest error in this project and propose a minimal fix with verification steps.",
  },
  {
    id: "plan-next-milestone",
    label: "Draft a modular refactor and verification plan",
    prompt:
      "Review the current repository structure and draft a clear modular implementation and regression test plan.",
  },
];

export type WelcomeFestivalMotif =
  | "cloud"
  | "willow"
  | "botanical"
  | "starlight"
  | "petal"
  | "arcane";

export type WelcomeFestivalMotionMode = "luminous" | "serene" | "still" | "playful";

export interface WelcomeFestivalTheme {
  readonly accentHex: string;
  readonly secondaryHex: string;
  readonly glowRgba: string;
  readonly motif: WelcomeFestivalMotif;
  readonly motion: WelcomeFestivalMotionMode;
}

export type WelcomeTopperBrandKey =
  | "antigravity"
  | "codex"
  | "claude-code"
  | "dsh"
  | "opencode"
  | "pi"
  | "universal";

export const ALL_WELCOME_TOPPER_BRAND_KEYS: readonly WelcomeTopperBrandKey[] = [
  "antigravity",
  "codex",
  "claude-code",
  "dsh",
  "opencode",
  "pi",
  "universal",
];

export interface WelcomeTopperAnchor {
  readonly brandKey: WelcomeTopperBrandKey;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly widthPx: number;
  readonly heightPx: number;
}

/** Maps a resolved welcome watermark brand to its topper asset key (`6` vendors + `"universal"`). */
export function resolveWelcomeTopperBrandKey(
  brand: WelcomeWatermarkBrandId | string | null | undefined,
): WelcomeTopperBrandKey {
  switch (brand) {
    case "antigravity":
    case "codex":
    case "claude-code":
    case "dsh":
    case "opencode":
    case "pi":
      return brand;
    default:
      return "universal";
  }
}

/**
 * Returns measured 68x68 SVG top-contour seating offsets so every topper drapes
 * directly onto its vendor logo silhouette without floating in mid-air.
 */
export function resolveWelcomeTopperAnchor(
  brand: WelcomeWatermarkBrandId | string | null | undefined,
): WelcomeTopperAnchor {
  switch (brand) {
    case "antigravity":
      return { brandKey: "antigravity", offsetX: 0, offsetY: 6, widthPx: 84, heightPx: 52 };
    case "codex":
      return { brandKey: "codex", offsetX: -1, offsetY: -1, widthPx: 88, heightPx: 55 };
    case "claude-code":
      return { brandKey: "claude-code", offsetX: 0, offsetY: 2, widthPx: 88, heightPx: 55 };
    case "dsh":
      return { brandKey: "dsh", offsetX: -3, offsetY: 8, widthPx: 94, heightPx: 59 };
    case "opencode":
      return { brandKey: "opencode", offsetX: 0, offsetY: -2, widthPx: 88, heightPx: 55 };
    case "pi":
      return { brandKey: "pi", offsetX: -7, offsetY: -2, widthPx: 78, heightPx: 49 };
    case "prismux":
      return { brandKey: "universal", offsetX: 0, offsetY: 5, widthPx: 88, heightPx: 55 };
    case "acp":
      return { brandKey: "universal", offsetX: 0, offsetY: 4, widthPx: 88, heightPx: 55 };
    default:
      return { brandKey: "universal", offsetX: 0, offsetY: 0, widthPx: 88, heightPx: 55 };
  }
}

/** Static URL manifest for all 12 festivals × 7 vendor top-of-logo topper WebPs (256x160). */
export const WELCOME_FESTIVAL_TOPPER_URLS: Readonly<
  Record<FestivalId, Readonly<Record<WelcomeTopperBrandKey, string>>>
> = {
  "spring-festival": {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/spring-festival/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/spring-festival/codex.webp", import.meta.url)
      .href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/spring-festival/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/spring-festival/dsh.webp", import.meta.url)
      .href,
    opencode: new URL(
      "./seasonal/assets/welcome-toppers/spring-festival/opencode.webp",
      import.meta.url,
    ).href,
    pi: new URL("./seasonal/assets/welcome-toppers/spring-festival/pi.webp", import.meta.url).href,
    universal: new URL(
      "./seasonal/assets/welcome-toppers/spring-festival/universal.webp",
      import.meta.url,
    ).href,
  },
  "lantern-festival": {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/lantern-festival/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/lantern-festival/codex.webp", import.meta.url)
      .href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/lantern-festival/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/lantern-festival/dsh.webp", import.meta.url)
      .href,
    opencode: new URL(
      "./seasonal/assets/welcome-toppers/lantern-festival/opencode.webp",
      import.meta.url,
    ).href,
    pi: new URL("./seasonal/assets/welcome-toppers/lantern-festival/pi.webp", import.meta.url).href,
    universal: new URL(
      "./seasonal/assets/welcome-toppers/lantern-festival/universal.webp",
      import.meta.url,
    ).href,
  },
  qingming: {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/qingming/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/qingming/codex.webp", import.meta.url).href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/qingming/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/qingming/dsh.webp", import.meta.url).href,
    opencode: new URL("./seasonal/assets/welcome-toppers/qingming/opencode.webp", import.meta.url)
      .href,
    pi: new URL("./seasonal/assets/welcome-toppers/qingming/pi.webp", import.meta.url).href,
    universal: new URL("./seasonal/assets/welcome-toppers/qingming/universal.webp", import.meta.url)
      .href,
  },
  "dragon-boat": {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/dragon-boat/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/dragon-boat/codex.webp", import.meta.url)
      .href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/dragon-boat/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/dragon-boat/dsh.webp", import.meta.url).href,
    opencode: new URL(
      "./seasonal/assets/welcome-toppers/dragon-boat/opencode.webp",
      import.meta.url,
    ).href,
    pi: new URL("./seasonal/assets/welcome-toppers/dragon-boat/pi.webp", import.meta.url).href,
    universal: new URL(
      "./seasonal/assets/welcome-toppers/dragon-boat/universal.webp",
      import.meta.url,
    ).href,
  },
  qixi: {
    antigravity: new URL("./seasonal/assets/welcome-toppers/qixi/antigravity.webp", import.meta.url)
      .href,
    codex: new URL("./seasonal/assets/welcome-toppers/qixi/codex.webp", import.meta.url).href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/qixi/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/qixi/dsh.webp", import.meta.url).href,
    opencode: new URL("./seasonal/assets/welcome-toppers/qixi/opencode.webp", import.meta.url).href,
    pi: new URL("./seasonal/assets/welcome-toppers/qixi/pi.webp", import.meta.url).href,
    universal: new URL("./seasonal/assets/welcome-toppers/qixi/universal.webp", import.meta.url)
      .href,
  },
  "mid-autumn": {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/mid-autumn/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/mid-autumn/codex.webp", import.meta.url).href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/mid-autumn/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/mid-autumn/dsh.webp", import.meta.url).href,
    opencode: new URL("./seasonal/assets/welcome-toppers/mid-autumn/opencode.webp", import.meta.url)
      .href,
    pi: new URL("./seasonal/assets/welcome-toppers/mid-autumn/pi.webp", import.meta.url).href,
    universal: new URL(
      "./seasonal/assets/welcome-toppers/mid-autumn/universal.webp",
      import.meta.url,
    ).href,
  },
  "double-ninth": {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/double-ninth/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/double-ninth/codex.webp", import.meta.url)
      .href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/double-ninth/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/double-ninth/dsh.webp", import.meta.url).href,
    opencode: new URL(
      "./seasonal/assets/welcome-toppers/double-ninth/opencode.webp",
      import.meta.url,
    ).href,
    pi: new URL("./seasonal/assets/welcome-toppers/double-ninth/pi.webp", import.meta.url).href,
    universal: new URL(
      "./seasonal/assets/welcome-toppers/double-ninth/universal.webp",
      import.meta.url,
    ).href,
  },
  "new-year": {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/new-year/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/new-year/codex.webp", import.meta.url).href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/new-year/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/new-year/dsh.webp", import.meta.url).href,
    opencode: new URL("./seasonal/assets/welcome-toppers/new-year/opencode.webp", import.meta.url)
      .href,
    pi: new URL("./seasonal/assets/welcome-toppers/new-year/pi.webp", import.meta.url).href,
    universal: new URL("./seasonal/assets/welcome-toppers/new-year/universal.webp", import.meta.url)
      .href,
  },
  valentines: {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/valentines/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/valentines/codex.webp", import.meta.url).href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/valentines/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/valentines/dsh.webp", import.meta.url).href,
    opencode: new URL("./seasonal/assets/welcome-toppers/valentines/opencode.webp", import.meta.url)
      .href,
    pi: new URL("./seasonal/assets/welcome-toppers/valentines/pi.webp", import.meta.url).href,
    universal: new URL(
      "./seasonal/assets/welcome-toppers/valentines/universal.webp",
      import.meta.url,
    ).href,
  },
  easter: {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/easter/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/easter/codex.webp", import.meta.url).href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/easter/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/easter/dsh.webp", import.meta.url).href,
    opencode: new URL("./seasonal/assets/welcome-toppers/easter/opencode.webp", import.meta.url)
      .href,
    pi: new URL("./seasonal/assets/welcome-toppers/easter/pi.webp", import.meta.url).href,
    universal: new URL("./seasonal/assets/welcome-toppers/easter/universal.webp", import.meta.url)
      .href,
  },
  halloween: {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/halloween/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/halloween/codex.webp", import.meta.url).href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/halloween/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/halloween/dsh.webp", import.meta.url).href,
    opencode: new URL("./seasonal/assets/welcome-toppers/halloween/opencode.webp", import.meta.url)
      .href,
    pi: new URL("./seasonal/assets/welcome-toppers/halloween/pi.webp", import.meta.url).href,
    universal: new URL(
      "./seasonal/assets/welcome-toppers/halloween/universal.webp",
      import.meta.url,
    ).href,
  },
  christmas: {
    antigravity: new URL(
      "./seasonal/assets/welcome-toppers/christmas/antigravity.webp",
      import.meta.url,
    ).href,
    codex: new URL("./seasonal/assets/welcome-toppers/christmas/codex.webp", import.meta.url).href,
    "claude-code": new URL(
      "./seasonal/assets/welcome-toppers/christmas/claude-code.webp",
      import.meta.url,
    ).href,
    dsh: new URL("./seasonal/assets/welcome-toppers/christmas/dsh.webp", import.meta.url).href,
    opencode: new URL("./seasonal/assets/welcome-toppers/christmas/opencode.webp", import.meta.url)
      .href,
    pi: new URL("./seasonal/assets/welcome-toppers/christmas/pi.webp", import.meta.url).href,
    universal: new URL(
      "./seasonal/assets/welcome-toppers/christmas/universal.webp",
      import.meta.url,
    ).href,
  },
};

/**
 * 面向欢迎页主图标光晕、细线刻纹与眉标的节日文化视觉谱系（兼顾明暗主题、壁纸与液态玻璃可读性）。
 * 清明节（solemn）强制采用低饱和青瓷灰绿与静止态，严禁喜庆亮红或跳动动效。
 */
export const WELCOME_FESTIVAL_THEMES: Readonly<Record<FestivalId, WelcomeFestivalTheme>> = {
  "spring-festival": {
    accentHex: "#e85d56",
    secondaryHex: "#f5c451",
    glowRgba: "rgba(232, 93, 86, 0.30)",
    motif: "cloud",
    motion: "luminous",
  },
  "lantern-festival": {
    accentHex: "#f2993f",
    secondaryHex: "#fde06e",
    glowRgba: "rgba(242, 153, 63, 0.30)",
    motif: "cloud",
    motion: "luminous",
  },
  qingming: {
    accentHex: "#6c9a8b",
    secondaryHex: "#9ab8ae",
    glowRgba: "rgba(108, 154, 139, 0.16)",
    motif: "willow",
    motion: "still",
  },
  "dragon-boat": {
    accentHex: "#2d9d78",
    secondaryHex: "#e6bc5c",
    glowRgba: "rgba(45, 157, 120, 0.24)",
    motif: "botanical",
    motion: "serene",
  },
  qixi: {
    accentHex: "#9b8afb",
    secondaryHex: "#f08ab8",
    glowRgba: "rgba(155, 138, 251, 0.26)",
    motif: "starlight",
    motion: "serene",
  },
  "mid-autumn": {
    accentHex: "#e5a632",
    secondaryHex: "#fae39e",
    glowRgba: "rgba(229, 166, 50, 0.28)",
    motif: "cloud",
    motion: "luminous",
  },
  "double-ninth": {
    accentHex: "#d3972c",
    secondaryHex: "#e38b4f",
    glowRgba: "rgba(211, 151, 44, 0.24)",
    motif: "botanical",
    motion: "serene",
  },
  "new-year": {
    accentHex: "#e5b63b",
    secondaryHex: "#67bdf2",
    glowRgba: "rgba(229, 182, 59, 0.28)",
    motif: "starlight",
    motion: "luminous",
  },
  valentines: {
    accentHex: "#e86f88",
    secondaryHex: "#f5a3b5",
    glowRgba: "rgba(232, 111, 136, 0.25)",
    motif: "petal",
    motion: "serene",
  },
  easter: {
    accentHex: "#b185f2",
    secondaryHex: "#5ac6a0",
    glowRgba: "rgba(177, 133, 242, 0.26)",
    motif: "petal",
    motion: "luminous",
  },
  halloween: {
    accentHex: "#ef7f30",
    secondaryHex: "#a46bf5",
    glowRgba: "rgba(239, 127, 48, 0.28)",
    motif: "arcane",
    motion: "playful",
  },
  christmas: {
    accentHex: "#34a86e",
    secondaryHex: "#f2c65e",
    glowRgba: "rgba(52, 168, 110, 0.28)",
    motif: "starlight",
    motion: "luminous",
  },
};

export function getWelcomeFestivalTopperUrl(
  festivalId: FestivalId,
  brandKey: WelcomeTopperBrandKey = "universal",
): string {
  return WELCOME_FESTIVAL_TOPPER_URLS[festivalId][brandKey];
}

export function getWelcomeFestivalTheme(festivalId: FestivalId): WelcomeFestivalTheme {
  return WELCOME_FESTIVAL_THEMES[festivalId];
}

const WELCOME_HERO_STYLE_ID = "pmx-welcome-hero-styles";

const WELCOME_HERO_ANIMATION_CSS = `
@keyframes pmx-welcome-watermark-in {
  0% {
    opacity: 0;
    transform: scale(0.92);
  }
  100% {
    opacity: 1;
    transform: scale(1);
  }
}

@keyframes pmx-welcome-easter-pop {
  0% {
    opacity: 0.45;
    transform: translateY(4px) scale(0.97);
  }
  65% {
    opacity: 1;
    transform: translateY(-2px) scale(1.018);
  }
  100% {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes pmx-welcome-aura-breathe {
  0%, 100% {
    opacity: 0.72;
    transform: scale(0.97);
  }
  50% {
    opacity: 1;
    transform: scale(1.05);
  }
}

@keyframes pmx-welcome-topper-breathe {
  0%, 100% {
    transform: translateY(0) scale(1);
  }
  50% {
    transform: translateY(-1px) scale(1.016);
  }
}

@keyframes pmx-welcome-topper-playful {
  0%, 100% {
    transform: rotate(-1.6deg) scale(1);
  }
  50% {
    transform: rotate(1.6deg) scale(1.02);
  }
}

@keyframes pmx-welcome-slogan-in {
  0% {
    opacity: 0;
    transform: translateY(3px);
  }
  100% {
    opacity: 1;
    transform: translateY(0);
  }
}

.pmx-welcome-watermark-enter {
  animation: pmx-welcome-watermark-in 260ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.pmx-welcome-easter-enter {
  animation: pmx-welcome-easter-pop 340ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.pmx-welcome-slogan-enter {
  animation: pmx-welcome-slogan-in 180ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

[data-pmx-welcome-aura-motion='luminous'] {
  animation: pmx-welcome-aura-breathe 5.2s ease-in-out infinite;
}

[data-pmx-welcome-aura-motion='serene'] {
  animation: pmx-welcome-aura-breathe 6.8s ease-in-out infinite;
}

[data-pmx-welcome-aura-motion='playful'] {
  animation: pmx-welcome-aura-breathe 4.2s ease-in-out infinite;
}

[data-pmx-welcome-topper-motion='luminous'] {
  transform-origin: bottom center;
  animation: pmx-welcome-topper-breathe 5.8s ease-in-out infinite;
}

[data-pmx-welcome-topper-motion='playful'] {
  transform-origin: bottom center;
  animation: pmx-welcome-topper-playful 4.4s ease-in-out infinite;
}

[data-pmx-welcome-eyebrow-text='1'] {
  color: color-mix(in srgb, var(--pmx-festival-accent, currentColor) 76%, var(--foreground) 24%);
  text-shadow: 0 0 18px color-mix(in srgb, var(--pmx-festival-glow, transparent) 62%, transparent);
}

[data-pmx-welcome-eyebrow-text='1'][data-pmx-welcome-eyebrow-lang='zh'] {
  letter-spacing: 0.22em;
}

[data-pmx-welcome-eyebrow-text='1'][data-pmx-welcome-eyebrow-lang='en'] {
  letter-spacing: 0.16em;
}

[data-pmx-theme='light'] [data-pmx-welcome-eyebrow-text='1'] {
  color: color-mix(in srgb, var(--pmx-festival-accent, currentColor) 62%, var(--foreground) 38%);
  text-shadow: 0 1px 10px rgba(255, 255, 255, 0.72);
}

[data-pmx-glass='1'] [data-pmx-welcome-eyebrow-text='1'],
[data-pmx-wallpaper='1'] [data-pmx-welcome-eyebrow-text='1'] {
  text-shadow:
    0 1px 12px rgba(0, 0, 0, 0.42),
    0 0 16px color-mix(in srgb, var(--pmx-festival-glow, transparent) 65%, transparent);
}

[data-pmx-theme='light'][data-pmx-glass='1'] [data-pmx-welcome-eyebrow-text='1'] {
  text-shadow: 0 1px 10px rgba(255, 255, 255, 0.78);
}

[data-pmx-welcome-festival-tone='solemn'] [data-pmx-welcome-eyebrow-text='1'] {
  color: color-mix(in srgb, var(--pmx-festival-accent, var(--muted-foreground)) 46%, var(--muted-foreground) 54%);
  text-shadow: none;
}

[data-pmx-gpu='0'] [data-pmx-welcome-aura-motion],
[data-pmx-gpu='0'] [data-pmx-welcome-topper-motion],
[data-pmx-gpu='0'] .pmx-welcome-slogan-enter {
  animation: none !important;
}

@media (prefers-reduced-motion: reduce) {
  .pmx-welcome-watermark-enter,
  .pmx-welcome-easter-enter,
  .pmx-welcome-slogan-enter,
  [data-pmx-welcome-aura-motion],
  [data-pmx-welcome-topper-motion] {
    animation: none !important;
    transition: none !important;
  }
}
`;

function ensureWelcomeHeroStyles(): void {
  if (typeof document === "undefined") return;
  const existing = document.getElementById(WELCOME_HERO_STYLE_ID);
  if (existing) {
    if (existing.textContent !== WELCOME_HERO_ANIMATION_CSS) {
      existing.textContent = WELCOME_HERO_ANIMATION_CSS;
    }
    return;
  }
  const style = document.createElement("style");
  style.id = WELCOME_HERO_STYLE_ID;
  style.textContent = WELCOME_HERO_ANIMATION_CSS;
  document.head.appendChild(style);
}

const TOPPER_DRAPE_OVERLAP_PX = 14;

/** Lightweight subtle crest arc shown only before a topper WebP finishes decoding. */
function FestivalTopperFallbackCrest({
  theme,
  tone,
  visible,
}: {
  readonly theme: WelcomeFestivalTheme;
  readonly tone: FestivalAtmosphereTone;
  readonly visible: boolean;
}) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradId = `pmx-fest-crest-${rawId}`;
  const isSolemn = tone === "solemn";

  return (
    <svg
      width={68}
      height={20}
      viewBox="0 0 68 20"
      fill="none"
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 transition-opacity duration-300",
        visible ? "opacity-100" : "opacity-0",
      )}
    >
      <defs>
        <linearGradient id={gradId} x1="6" y1="16" x2="62" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={theme.accentHex} stopOpacity="0" />
          <stop offset="50%" stopColor={theme.secondaryHex} stopOpacity={isSolemn ? 0.36 : 0.62} />
          <stop offset="100%" stopColor={theme.accentHex} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M 8 16 Q 34 4 60 16"
        stroke={`url(#${gradId})`}
        strokeWidth={isSolemn ? 1 : 1.25}
        strokeLinecap="round"
      />
      {!isSolemn ? (
        <path
          d="M 34 5 L 35.3 8.3 L 38.6 9.6 L 35.3 10.9 L 34 14.2 L 32.7 10.9 L 29.4 9.6 L 32.7 8.3 Z"
          fill={theme.secondaryHex}
          opacity="0.72"
        />
      ) : null}
    </svg>
  );
}

/**
 * Custom top-of-logo festival accessory draped directly onto the 68x68 vendor logo silhouette.
 * Uses per-vendor anchor offsets and keeps Qingming (`solemn`) strictly static.
 */
function FestivalLogoTopper({
  festivalId,
  topperUrl,
  anchor,
  theme,
  tone,
}: {
  readonly festivalId: FestivalId;
  readonly topperUrl: string;
  readonly anchor: WelcomeTopperAnchor;
  readonly theme: WelcomeFestivalTheme;
  readonly tone: FestivalAtmosphereTone;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "loaded" | "error">("loading");

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- syncs cached browser HTMLImageElement decode status on mount (keyed by topperUrl)
  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    if (img.complete) {
      setLoadState(img.naturalWidth > 0 ? "loaded" : "error");
    }
  }, []);

  const topperMotion =
    tone === "solemn"
      ? undefined
      : theme.motion === "playful"
        ? "playful"
        : theme.motion === "luminous"
          ? "luminous"
          : undefined;

  return (
    <span
      aria-hidden="true"
      data-pmx-welcome-festival-topper={festivalId}
      data-pmx-welcome-topper-brand={anchor.brandKey}
      data-pmx-welcome-topper-offset-x={String(anchor.offsetX)}
      data-pmx-welcome-topper-offset-y={String(anchor.offsetY)}
      className="pointer-events-none absolute left-1/2 z-3 inline-flex items-end justify-center overflow-visible"
      style={{
        bottom: `calc(100% - ${TOPPER_DRAPE_OVERLAP_PX}px)`,
        width: anchor.widthPx,
        height: anchor.heightPx,
        transform: `translate(calc(-50% + ${anchor.offsetX}px), ${anchor.offsetY}px)`,
      }}
    >
      <span
        data-pmx-welcome-topper-motion={topperMotion}
        className="relative inline-flex size-full items-end justify-center"
      >
        <FestivalTopperFallbackCrest theme={theme} tone={tone} visible={loadState !== "loaded"} />

        {loadState !== "error" ? (
          <img
            ref={imgRef}
            src={topperUrl}
            alt=""
            width={anchor.widthPx}
            height={anchor.heightPx}
            decoding="async"
            draggable={false}
            data-pmx-welcome-festival-topper-img={`${festivalId}/${anchor.brandKey}`}
            data-topper-loaded={loadState === "loaded" ? "1" : "0"}
            onLoad={() => setLoadState("loaded")}
            onError={() => setLoadState("error")}
            className={cn(
              "relative size-full object-contain object-bottom select-none transition-[opacity,transform] duration-300 ease-out",
              loadState === "loaded" ? "scale-100 opacity-100" : "scale-95 opacity-0",
            )}
            style={{
              filter:
                tone === "solemn"
                  ? "drop-shadow(0 2px 6px rgba(15, 23, 42, 0.16))"
                  : `drop-shadow(0 3px 8px rgba(15, 23, 42, 0.24)) drop-shadow(0 0 8px ${theme.glowRgba})`,
            }}
          />
        ) : null}
      </span>
    </span>
  );
}

/**
 * 节日眉标两侧的极细文化刻纹装饰线（零边框胶囊，纯渐变发丝线 + 文化意象微缀）。
 */
function FestivalEyebrowFlourish({
  theme,
  tone,
  mirrored = false,
}: {
  readonly theme: WelcomeFestivalTheme;
  readonly tone: FestivalAtmosphereTone;
  readonly mirrored?: boolean;
}) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradId = `pmx-fest-line-${rawId}`;
  const isSolemn = tone === "solemn";

  return (
    <svg
      width={44}
      height={12}
      viewBox="0 0 44 12"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0 overflow-visible", mirrored && "-scale-x-100")}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="6" x2="44" y2="6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={theme.accentHex} stopOpacity="0" />
          <stop offset="68%" stopColor={theme.accentHex} stopOpacity={isSolemn ? 0.34 : 0.6} />
          <stop offset="100%" stopColor={theme.secondaryHex} stopOpacity={isSolemn ? 0.48 : 0.85} />
        </linearGradient>
      </defs>

      <line
        x1="0"
        y1="6"
        x2="31"
        y2="6"
        stroke={`url(#${gradId})`}
        strokeWidth="0.9"
        strokeLinecap="round"
        strokeDasharray={theme.motif === "arcane" ? "2 2.5" : undefined}
      />

      {theme.motif === "cloud" ? (
        <g stroke={`url(#${gradId})`} fill="none" strokeLinecap="round">
          <path
            d="M 31 6 C 33.4 2.8, 36.8 3.2, 36.8 6 C 36.8 8.3, 39.2 8.8, 41.2 6"
            strokeWidth="1"
          />
          <circle
            cx="42.5"
            cy="6"
            r="1.15"
            fill={theme.secondaryHex}
            stroke="none"
            opacity="0.88"
          />
        </g>
      ) : null}

      {theme.motif === "willow" ? (
        <g opacity="0.65">
          <path
            d="M 31.5 6 Q 36.5 3.3 41.5 6 Q 36.5 8.7 31.5 6 Z"
            fill={theme.secondaryHex}
            fillOpacity="0.26"
            stroke={theme.accentHex}
            strokeWidth="0.8"
          />
        </g>
      ) : null}

      {theme.motif === "botanical" ? (
        <g>
          <path
            d="M 31 6 Q 35.8 2.6 40.6 5.6 Q 36.2 8.2 31 6 Z"
            fill={theme.secondaryHex}
            fillOpacity="0.28"
            stroke={`url(#${gradId})`}
            strokeWidth="0.85"
          />
          <circle cx="42.4" cy="6" r="1" fill={theme.accentHex} opacity="0.78" />
        </g>
      ) : null}

      {theme.motif === "starlight" ? (
        <path
          d="M 38.5 2 L 39.6 4.9 L 42.5 6 L 39.6 7.1 L 38.5 10 L 37.4 7.1 L 34.5 6 L 37.4 4.9 Z"
          fill={theme.secondaryHex}
          opacity="0.86"
        />
      ) : null}

      {theme.motif === "petal" ? (
        <g>
          <path
            d="M 33 6 C 35.2 3.2, 39 3.6, 40.2 6 C 39 8.4, 35.2 8.8, 33 6 Z"
            fill={theme.secondaryHex}
            fillOpacity="0.34"
            stroke={`url(#${gradId})`}
            strokeWidth="0.85"
          />
          <circle cx="42.4" cy="6" r="1" fill={theme.accentHex} opacity="0.72" />
        </g>
      ) : null}

      {theme.motif === "arcane" ? (
        <g>
          <path
            d="M 38.6 3 A 3.2 3.2 0 1 0 38.6 9 A 2.4 2.4 0 1 1 38.6 3 Z"
            fill={theme.secondaryHex}
            opacity="0.86"
          />
          <circle cx="42.2" cy="6" r="1" fill={theme.accentHex} opacity="0.86" />
        </g>
      ) : null}
    </svg>
  );
}

/**
 * 标语两侧的克制微饰点缀与底部细线收束，衬托节日氛围而不喧宾夺主。
 */
function FestivalHeadlineSideAccent({
  theme,
  tone,
  mirrored = false,
}: {
  readonly theme: WelcomeFestivalTheme;
  readonly tone: FestivalAtmosphereTone;
  readonly mirrored?: boolean;
}) {
  const isSolemn = tone === "solemn";
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      className={cn(
        "hidden shrink-0 sm:inline-block",
        isSolemn ? "opacity-45" : "opacity-68",
        mirrored && "-scale-x-100",
      )}
    >
      {theme.motif === "willow" ? (
        <path
          d="M 2.5 8.8 Q 6 3.2 9.5 3.2 Q 7.4 7.8 2.5 8.8 Z"
          fill={theme.secondaryHex}
          fillOpacity="0.32"
          stroke={theme.accentHex}
          strokeWidth="0.85"
        />
      ) : theme.motif === "cloud" ? (
        <path
          d="M 1.5 7.5 C 3.4 4.2, 6.4 4.2, 6.6 6.5 C 6.8 8.3, 9.2 8.2, 10.6 5.5"
          stroke={theme.secondaryHex}
          strokeWidth="1.05"
          strokeLinecap="round"
        />
      ) : theme.motif === "arcane" ? (
        <path d="M 6.8 2 A 4 4 0 1 0 6.8 10 A 3 3 0 1 1 6.8 2 Z" fill={theme.secondaryHex} />
      ) : (
        <path
          d="M 6 1.5 L 7.1 4.9 L 10.5 6 L 7.1 7.1 L 6 10.5 L 4.9 7.1 L 1.5 6 L 4.9 4.9 Z"
          fill={theme.secondaryHex}
        />
      )}
    </svg>
  );
}

function FestivalHeadlineUnderlineWhisper({
  theme,
  tone,
}: {
  readonly theme: WelcomeFestivalTheme;
  readonly tone: FestivalAtmosphereTone;
}) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradId = `pmx-fest-ul-${rawId}`;
  const isSolemn = tone === "solemn";

  return (
    <svg
      width={116}
      height={7}
      viewBox="0 0 116 7"
      fill="none"
      aria-hidden="true"
      className={cn("pointer-events-none mt-2 shrink-0", isSolemn ? "opacity-42" : "opacity-65")}
    >
      <defs>
        <linearGradient
          id={gradId}
          x1="0"
          y1="3.5"
          x2="116"
          y2="3.5"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor={theme.accentHex} stopOpacity="0" />
          <stop offset="32%" stopColor={theme.accentHex} stopOpacity={isSolemn ? 0.35 : 0.55} />
          <stop offset="50%" stopColor={theme.secondaryHex} stopOpacity={isSolemn ? 0.5 : 0.85} />
          <stop offset="68%" stopColor={theme.accentHex} stopOpacity={isSolemn ? 0.35 : 0.55} />
          <stop offset="100%" stopColor={theme.accentHex} stopOpacity="0" />
        </linearGradient>
      </defs>
      <line x1="0" y1="3.5" x2="52" y2="3.5" stroke={`url(#${gradId})`} strokeWidth="0.85" />
      <line x1="64" y1="3.5" x2="116" y2="3.5" stroke={`url(#${gradId})`} strokeWidth="0.85" />
      {isSolemn ? (
        <ellipse cx="58" cy="3.5" rx="3" ry="1.15" fill={theme.accentHex} fillOpacity="0.58" />
      ) : (
        <path d="M 58 1.2 L 60.3 3.5 L 58 5.8 L 55.7 3.5 Z" fill={theme.secondaryHex} />
      )}
    </svg>
  );
}

function PrismuxPrismWatermarkSvg({ size }: { readonly size: number }) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradId = `pmx-prism-wm-${rawId}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="block shrink-0"
    >
      <defs>
        <linearGradient id={gradId} x1="10" y1="8" x2="54" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="1" />
          <stop offset="55%" stopColor="currentColor" stopOpacity="0.88" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.72" />
        </linearGradient>
      </defs>
      <path
        d="M32 6L54 19V45L32 58L10 45V19L32 6Z"
        stroke={`url(#${gradId})`}
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <path
        d="M32 6V32M32 32L54 19M32 32L10 19M32 32V58"
        stroke={`url(#${gradId})`}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.86"
      />
      <polygon points="32,16 44,23 32,30 20,23" fill="currentColor" opacity="0.26" />
    </svg>
  );
}

export interface AgyWelcomeGreetingProps {
  readonly userName: string | null | undefined;
  /** Active provider driver / brand ID (e.g. `codex`, `claudeAgent`, `antigravity`, `omp`, `gemini`). */
  readonly provider?: string | null | undefined;
  /** Optional provider instance ID for ACP entries (e.g. `oh-my-pi`, `gemini-cli`). */
  readonly providerInstanceId?: string | null | undefined;
  /** Optional provider display name fallback for brand resolution. */
  readonly providerDisplayName?: string | null | undefined;
  /** Optional explicit locale override (`zh` / `en`); defaults to active GT UI locale. */
  readonly locale?: string | null | undefined;
  /** Optional fixed date/hour or RNG injection (primarily for deterministic tests). */
  readonly initialDate?: Date | undefined;
  readonly rng?: (() => number) | undefined;
  readonly forceEasterEgg?: boolean | undefined;
  /** Optional explicit seasonal snapshot override (primarily for deterministic tests/previews). */
  readonly seasonalSnapshot?: SeasonalSceneSnapshot | null | undefined;
  readonly subtitle?: ReactNode;
  readonly className?: string;
}

export function useWelcomeLanguage(localeOverride?: string | null | undefined): WelcomeLanguage {
  const { locale } = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot);
  return resolveWelcomeLanguage(localeOverride ?? locale);
}

/**
 * Open, wallpaper-friendly center-stage AGY 2.0 welcome hero:
 * - Dynamic full-saturation Agent brand logo (`68px`, `opacity-100`, crisp adaptive shadow; falls back to Prismux prism)
 * - Secret 5-tap logo summoner (within 1.8s) forces the hidden easter egg with gentle spring motion
 * - 6 time-of-day bilingual greeting pools locked once per mount (zero flicker while typing)
 */
export const AgyWelcomeGreeting = memo(function AgyWelcomeGreeting({
  userName,
  provider,
  providerInstanceId,
  providerDisplayName,
  locale: localeOverride,
  initialDate,
  rng,
  forceEasterEgg: forceEasterEggProp = false,
  seasonalSnapshot: seasonalSnapshotProp,
  subtitle,
  className,
}: AgyWelcomeGreetingProps) {
  const language = useWelcomeLanguage(localeOverride);
  const seasonalBridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );

  // Lock rolls once on mount so typing never jitters or re-rolls the greeting.
  const [rolls] = useState<WelcomeGreetingRolls>(() =>
    createWelcomeGreetingRolls(initialDate ?? new Date(), rng ?? Math.random),
  );
  const [manualEasterEgg, setManualEasterEgg] = useState<boolean>(false);
  const [easterPulseSeq, setEasterPulseSeq] = useState<number>(0);
  const tapTimestampsRef = useRef<readonly number[]>([]);

  useEffect(() => {
    ensureWelcomeHeroStyles();
  }, []);

  const watermarkBrand = useMemo(
    () => resolveWelcomeWatermarkBrand([provider, providerInstanceId, providerDisplayName]),
    [provider, providerInstanceId, providerDisplayName],
  );

  const effectiveSeasonalSnapshot = useMemo<SeasonalSceneSnapshot>(() => {
    if (seasonalSnapshotProp !== undefined && seasonalSnapshotProp !== null) {
      return seasonalSnapshotProp;
    }
    // When callers pass an explicit `initialDate` (e.g. deterministic tests) without a manual
    // preview override active, resolve the festival against that exact calendar date.
    if (initialDate && !seasonalBridge.snapshot.isPreview) {
      return resolveSeasonalSnapshot({
        now: initialDate,
        config: seasonalBridge.config,
      });
    }
    return seasonalBridge.snapshot;
  }, [initialDate, seasonalBridge.config, seasonalBridge.snapshot, seasonalSnapshotProp]);

  const activeFestival =
    effectiveSeasonalSnapshot.active && effectiveSeasonalSnapshot.festival
      ? effectiveSeasonalSnapshot.festival
      : null;

  const activeSolarTerm =
    effectiveSeasonalSnapshot.active && !activeFestival && effectiveSeasonalSnapshot.isSolarTermDay
      ? effectiveSeasonalSnapshot.solarTerm
      : null;

  const greetingCycleSeq = seasonalBridge.greetingCycleSeq;
  const resolvedGreeting = useMemo(
    () =>
      resolveWelcomeGreetingFromRolls({
        rolls,
        language,
        userName,
        forceEasterEgg: forceEasterEggProp || manualEasterEgg,
        festival: activeFestival,
        solarTerm: activeSolarTerm,
        greetingCycleSeq,
      }),
    [
      activeFestival,
      activeSolarTerm,
      forceEasterEggProp,
      greetingCycleSeq,
      language,
      manualEasterEgg,
      rolls,
      userName,
    ],
  );

  const handleWatermarkClick = useCallback(() => {
    const result = recordWatermarkTap(tapTimestampsRef.current, Date.now());
    tapTimestampsRef.current = result.timestamps;
    if (result.triggered) {
      setManualEasterEgg(true);
      setEasterPulseSeq((seq) => seq + 1);
    }
  }, []);

  const watermarkLabel =
    watermarkBrand === "prismux"
      ? "Prismux"
      : providerDisplayName?.trim() || formatAgentBrandName(watermarkBrand);

  const showFestivalDecor = activeFestival !== null;
  const isFestivalEasterEgg = activeFestival !== null && resolvedGreeting.isEasterEgg;
  const festivalTheme = showFestivalDecor ? getWelcomeFestivalTheme(activeFestival.id) : null;
  const topperAnchor = showFestivalDecor ? resolveWelcomeTopperAnchor(watermarkBrand) : null;
  const festivalTopperUrl =
    showFestivalDecor && topperAnchor
      ? getWelcomeFestivalTopperUrl(activeFestival.id, topperAnchor.brandKey)
      : null;

  const festivalCssVars: CSSProperties | undefined = festivalTheme
    ? ({
        "--pmx-festival-accent": festivalTheme.accentHex,
        "--pmx-festival-secondary": festivalTheme.secondaryHex,
        "--pmx-festival-glow": festivalTheme.glowRgba,
      } as CSSProperties)
    : undefined;

  const festivalAuraMotion =
    showFestivalDecor && festivalTheme && activeFestival.tone !== "solemn"
      ? festivalTheme.motion === "playful"
        ? "playful"
        : festivalTheme.motion === "serene"
          ? "serene"
          : "luminous"
      : undefined;

  return (
    <div
      data-pmx-welcome-hero="1"
      data-pmx-welcome-lang={resolvedGreeting.language}
      data-pmx-welcome-band={resolvedGreeting.timeBand}
      data-pmx-welcome-easter-egg={resolvedGreeting.isEasterEgg ? "1" : "0"}
      data-pmx-welcome-easter-festival={isFestivalEasterEgg ? activeFestival.id : undefined}
      data-pmx-welcome-festival={resolvedGreeting.festivalId ?? ""}
      data-pmx-welcome-festival-tone={resolvedGreeting.festivalTone ?? ""}
      data-pmx-welcome-slogan-index={
        resolvedGreeting.sloganIndex !== null && resolvedGreeting.sloganIndex !== undefined
          ? String(resolvedGreeting.sloganIndex)
          : undefined
      }
      style={festivalCssVars}
      className={cn(
        "pointer-events-none mx-auto flex w-full max-w-4xl flex-col items-center justify-center px-5 text-center select-none",
        className,
      )}
    >
      {/* 主品牌图标（保留 5 连点杂鱼彩蛋触发器；节日态佩戴按厂商轮廓定制的顶饰配件） */}
      <button
        type="button"
        data-pmx-welcome-watermark="1"
        data-pmx-welcome-watermark-brand={watermarkBrand}
        data-pmx-welcome-watermark-trigger="1"
        data-pmx-welcome-festival-emblem={showFestivalDecor ? activeFestival.id : undefined}
        aria-label={watermarkLabel}
        onClick={handleWatermarkClick}
        className={cn(
          "pointer-events-auto relative inline-flex size-18 cursor-default appearance-none items-center justify-center overflow-visible rounded-full border-0 bg-transparent p-0 text-foreground opacity-100 transition-[transform,filter] duration-200",
          showFestivalDecor ? "mt-8 mb-3.5" : "mb-4",
          "hover:scale-[1.03] active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/40",
          "drop-shadow-[0_4px_14px_rgba(15,23,42,0.16)] dark:drop-shadow-[0_6px_20px_rgba(0,0,0,0.52)]",
          "[[data-pmx-glass='1']_&]:drop-shadow-[0_4px_18px_rgba(0,0,0,0.34)] [[data-pmx-wallpaper='1']_&]:drop-shadow-[0_4px_18px_rgba(0,0,0,0.36)]",
          "[[data-pmx-theme='light'][data-pmx-glass='1']_&]:drop-shadow-[0_3px_14px_rgba(15,23,42,0.24)]",
        )}
      >
        {showFestivalDecor && festivalTheme ? (
          /* 节日氛围柔和径向光晕层 */
          <span
            aria-hidden="true"
            data-pmx-welcome-aura-motion={festivalAuraMotion}
            className="pointer-events-none absolute -inset-3 rounded-full blur-lg"
            style={{
              background:
                activeFestival.tone === "solemn"
                  ? `radial-gradient(circle, ${festivalTheme.glowRgba} 0%, transparent 66%)`
                  : `radial-gradient(circle, ${festivalTheme.glowRgba} 0%, color-mix(in srgb, ${festivalTheme.secondaryHex} 16%, transparent) 48%, transparent 74%)`,
            }}
          />
        ) : null}

        <span
          key={watermarkBrand}
          className="pmx-welcome-watermark-enter relative z-2 inline-flex size-[68px] items-center justify-center"
          style={
            showFestivalDecor && festivalTheme && activeFestival.tone !== "solemn"
              ? {
                  filter: `drop-shadow(0 0 12px ${festivalTheme.glowRgba})`,
                }
              : undefined
          }
        >
          {watermarkBrand === "prismux" ? (
            <PrismuxPrismWatermarkSvg size={68} />
          ) : (
            <AgentBrandLogo
              provider={watermarkBrand}
              online
              breathing={false}
              size={68}
              className="opacity-100"
            />
          )}

          {showFestivalDecor && festivalTheme && topperAnchor && festivalTopperUrl ? (
            <FestivalLogoTopper
              key={festivalTopperUrl}
              festivalId={activeFestival.id}
              topperUrl={festivalTopperUrl}
              anchor={topperAnchor}
              theme={festivalTheme}
              tone={activeFestival.tone}
            />
          ) : null}
        </span>
      </button>

      {/* 精致无边框节日文化眉标（常规显示节日徽章；节日限定彩蛋态显示节日限定彩蛋眉标） */}
      {showFestivalDecor && festivalTheme ? (
        <div
          data-pmx-welcome-festival-eyebrow={activeFestival.id}
          className="mb-1.5 inline-flex items-center justify-center gap-2.5"
        >
          <FestivalEyebrowFlourish theme={festivalTheme} tone={activeFestival.tone} />
          <span
            data-pmx-welcome-eyebrow-text="1"
            data-pmx-welcome-eyebrow-lang={language}
            className={cn(
              "font-medium leading-none",
              language === "zh" ? "text-2xs" : "text-3xs uppercase",
            )}
          >
            {isFestivalEasterEgg
              ? language === "zh"
                ? `${activeFestival.nameZh}限定 · 彩蛋`
                : `${activeFestival.nameEn} · Secret`
              : language === "zh"
                ? `${activeFestival.nameZh} · ${activeFestival.badgeZh}`
                : `${activeFestival.nameEn} · ${activeFestival.badgeEn}`}
          </span>
          <FestivalEyebrowFlourish theme={festivalTheme} tone={activeFestival.tone} mirrored />
        </div>
      ) : null}

      <div
        data-pmx-welcome-festival-ornament={showFestivalDecor ? activeFestival.id : undefined}
        className="relative inline-flex max-w-full flex-col items-center justify-center"
      >
        {showFestivalDecor && festivalTheme ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -inset-x-8 -inset-y-2.5 rounded-full blur-xl"
            style={{
              background:
                activeFestival.tone === "solemn"
                  ? `radial-gradient(ellipse at center, ${festivalTheme.glowRgba} 0%, transparent 70%)`
                  : isFestivalEasterEgg
                    ? `radial-gradient(ellipse at center, color-mix(in srgb, ${festivalTheme.accentHex} 22%, transparent) 0%, color-mix(in srgb, ${festivalTheme.secondaryHex} 14%, transparent) 52%, transparent 78%)`
                    : `radial-gradient(ellipse at center, color-mix(in srgb, ${festivalTheme.accentHex} 14%, transparent) 0%, color-mix(in srgb, ${festivalTheme.secondaryHex} 8%, transparent) 46%, transparent 74%)`,
            }}
          />
        ) : null}

        <div className="relative inline-flex max-w-full items-center justify-center gap-2.5">
          {showFestivalDecor && festivalTheme ? (
            isFestivalEasterEgg && activeFestival.tone !== "solemn" ? (
              <span
                aria-hidden="true"
                className="hidden shrink-0 text-xs font-medium opacity-85 sm:inline-block"
                style={{
                  color: festivalTheme.accentHex,
                  textShadow: `0 0 10px ${festivalTheme.glowRgba}`,
                }}
              >
                ♡
              </span>
            ) : (
              <FestivalHeadlineSideAccent theme={festivalTheme} tone={activeFestival.tone} />
            )
          ) : null}

          <h1
            key={
              resolvedGreeting.isEasterEgg
                ? `easter-${activeFestival?.id ?? "base"}-${easterPulseSeq}`
                : `${resolvedGreeting.festivalId ?? resolvedGreeting.solarTermId ?? "normal"}-${greetingCycleSeq}`
            }
            data-pmx-welcome-headline="1"
            className={cn(
              "font-medium text-[clamp(1.05rem,1.55vw,1.375rem)] leading-snug tracking-[-0.015em] text-foreground",
              resolvedGreeting.isEasterEgg
                ? "pmx-welcome-easter-enter"
                : greetingCycleSeq > 0 && "pmx-welcome-slogan-enter",
              "[[data-pmx-glass='1']_&]:drop-shadow-[0_2px_14px_rgba(0,0,0,0.45)] [[data-pmx-wallpaper='1']_&]:drop-shadow-[0_2px_14px_rgba(0,0,0,0.38)]",
              "[[data-pmx-theme='light'][data-pmx-glass='1']_&]:drop-shadow-[0_1px_10px_rgba(255,255,255,0.65)]",
            )}
            style={
              isFestivalEasterEgg && festivalTheme && activeFestival.tone !== "solemn"
                ? {
                    textShadow: `0 0 16px ${festivalTheme.glowRgba}`,
                  }
                : undefined
            }
          >
            {resolvedGreeting.text}
          </h1>

          {showFestivalDecor && festivalTheme ? (
            isFestivalEasterEgg && activeFestival.tone !== "solemn" ? (
              <span
                aria-hidden="true"
                className="hidden shrink-0 text-xs font-medium opacity-85 sm:inline-block"
                style={{
                  color: festivalTheme.secondaryHex,
                  textShadow: `0 0 10px ${festivalTheme.glowRgba}`,
                }}
              >
                ♡
              </span>
            ) : (
              <FestivalHeadlineSideAccent
                theme={festivalTheme}
                tone={activeFestival.tone}
                mirrored
              />
            )
          ) : null}
        </div>

        {showFestivalDecor && festivalTheme ? (
          <FestivalHeadlineUnderlineWhisper theme={festivalTheme} tone={activeFestival.tone} />
        ) : null}
      </div>

      {subtitle ? (
        <div className="pointer-events-auto mt-2.5 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
          {subtitle}
        </div>
      ) : null}
    </div>
  );
});

export interface AgyWelcomeSuggestionsProps {
  readonly suggestions?: readonly AgyWelcomeSuggestionItem[];
  readonly locale?: string | null | undefined;
  readonly onSelectPrompt?: (prompt: string, item: AgyWelcomeSuggestionItem) => void;
  readonly className?: string;
}

/**
 * Bottom-left lightweight prompt suggestions resting gracefully above the elongated AGY composer.
 */
export const AgyWelcomeSuggestions = memo(function AgyWelcomeSuggestions({
  suggestions,
  locale: localeOverride,
  onSelectPrompt,
  className,
}: AgyWelcomeSuggestionsProps) {
  const language = useWelcomeLanguage(localeOverride);
  const resolvedSuggestions =
    suggestions ??
    (language === "zh" ? DEFAULT_AGY_WELCOME_SUGGESTIONS : DEFAULT_AGY_WELCOME_SUGGESTIONS_EN);
  const visible = resolvedSuggestions.slice(0, 3);
  if (visible.length === 0) return null;

  return (
    <div
      data-pmx-welcome-suggestions="1"
      role="list"
      aria-label={language === "zh" ? "快捷提问建议" : "Quick prompt suggestions"}
      className={cn("pointer-events-auto mb-3 flex flex-col items-start gap-1.5 px-1", className)}
    >
      {visible.map((item) => (
        <button
          key={item.id}
          type="button"
          role="listitem"
          data-pmx-welcome-suggestion={item.id}
          onClick={() => {
            if (item.action) {
              item.action();
              return;
            }
            onSelectPrompt?.(item.prompt, item);
          }}
          className={cn(
            "group inline-flex max-w-full cursor-pointer items-center gap-2 rounded-full border border-transparent px-2.5 py-1 text-left text-[12.5px] leading-snug text-foreground/80 transition-all duration-150",
            "hover:border-border/70 hover:bg-muted/55 hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            "[[data-pmx-glass='1']_&]:bg-background/25 [[data-pmx-glass='1']_&]:backdrop-blur-md [[data-pmx-glass='1']_&]:hover:bg-background/45",
          )}
        >
          <SparklesIcon
            aria-hidden="true"
            className="size-3 shrink-0 text-primary/75 transition-transform duration-150 group-hover:scale-110 group-hover:text-primary"
          />
          <span className="truncate">{item.label}</span>
          <ArrowUpRightIcon
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground/60 opacity-0 transition-opacity duration-150 group-hover:opacity-100"
          />
        </button>
      ))}
    </div>
  );
});
