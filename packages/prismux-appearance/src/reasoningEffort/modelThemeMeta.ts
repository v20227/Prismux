/**
 * Lightweight model-first brand theme metadata & per-runner dynamic lazy sprite loader
 * for the Prismux reasoning-effort slider.
 *
 * Adapted with MIT attribution from HanaAyane/dsh-reasoning-effort v1.0.0
 * (Copyright (c) 2026 HanaAyane, MIT; initial multi-model artwork by xihucuyudaichi in PR #9).
 *
 * Kept strictly decoupled from `./runnerSprites.js` (~650 KB across 10 x 16-frame strips)
 * so initial bundles never eagerly pull sprites and opening a slider only loads the single
 * active character chunk (~65 KB).
 */

import type { ReasoningRunnerId, ReasoningRunnerSpriteKey } from "./runnerSprites.js";

export type ReasoningModelFamily =
  | "deepseek"
  | "openai"
  | "claude"
  | "gemini"
  | "grok"
  | "kimi"
  | "glm"
  | "qwen"
  | "minimax";

export type ReasoningRunnerPreference = ReasoningRunnerId | "auto" | "off";

export type DeepSeekDefaultRunner = "deepseek" | "deepseek-winter";

export function normalizeDeepSeekDefaultRunner(raw: unknown): DeepSeekDefaultRunner {
  if (raw === "deepseek-winter" || raw === "winter") return "deepseek-winter";
  return "deepseek";
}

export interface ReasoningRunnerDescriptor {
  readonly id: ReasoningRunnerId;
  readonly family: ReasoningModelFamily;
  readonly labelZh: string;
  readonly labelEn: string;
}

export interface ReasoningModelThemeMeta {
  readonly id: ReasoningModelFamily;
  readonly displayName: string;
  readonly spriteKey: ReasoningRunnerId;
  /** Accessible brand accent for light surfaces (WCAG >= 4.5:1 on #ffffff). */
  readonly accentLight: string;
  /** Accessible brand accent for dark & dark-glass surfaces (WCAG >= 4.5:1 on #0d1524). */
  readonly accentDark: string;
}

export const REASONING_RUNNER_SIZE_LIMITS = {
  min: 50,
  baseline: 50,
  defaultPercent: 100,
  max: 125,
  step: 5,
} as const;

export const REASONING_RUNNER_FRAME_COUNT = 16 as const;
export const REASONING_RUNNER_LOOP_MS = 720;
export const REASONING_RUNNER_DRAG_LOOP_MS = 420;

export const REASONING_RUNNER_DESCRIPTORS: readonly ReasoningRunnerDescriptor[] = [
  { id: "deepseek", family: "deepseek", labelZh: "大肥鱼", labelEn: "Big Fat Fish" },
  {
    id: "deepseek-winter",
    family: "deepseek",
    labelZh: "大肥鱼·冬装",
    labelEn: "Big Fat Fish · Winter",
  },
  { id: "openai", family: "openai", labelZh: "GPT 龙娘", labelEn: "OpenAI / GPT" },
  { id: "claude", family: "claude", labelZh: "Claude 娘", labelEn: "Claude" },
  { id: "gemini", family: "gemini", labelZh: "Gemini 哈基咪", labelEn: "Gemini" },
  { id: "grok", family: "grok", labelZh: "Grok 大小姐", labelEn: "Grok Lady" },
  { id: "kimi", family: "kimi", labelZh: "Kimi 娘", labelEn: "Kimi" },
  { id: "glm", family: "glm", labelZh: "GLM 小 Z 狐", labelEn: "GLM" },
  { id: "qwen", family: "qwen", labelZh: "Qwen 娘", labelEn: "Qwen" },
  { id: "minimax", family: "minimax", labelZh: "MiniMax 海螺娘", labelEn: "MiniMax" },
] as const;

export const REASONING_RUNNER_FAMILY_MAP: Readonly<
  Record<ReasoningRunnerId, ReasoningModelFamily>
> = {
  deepseek: "deepseek",
  "deepseek-winter": "deepseek",
  openai: "openai",
  claude: "claude",
  gemini: "gemini",
  grok: "grok",
  kimi: "kimi",
  glm: "glm",
  qwen: "qwen",
  minimax: "minimax",
};

const VALID_RUNNER_ID_SET = new Set<string>(Object.keys(REASONING_RUNNER_FAMILY_MAP));

export function canonicalizeReasoningRunnerSpriteKey(
  key: ReasoningRunnerSpriteKey,
): ReasoningRunnerId {
  if (key === "chibi") return "deepseek";
  if (key === "gpt") return "openai";
  return key;
}

export function normalizeReasoningRunnerPreference(raw: unknown): ReasoningRunnerPreference {
  if (raw === "off" || raw === "false" || raw === false) return "off";
  if (raw === "auto" || raw === undefined || raw === null || raw === "") return "auto";
  if (raw === "chibi") return "deepseek";
  if (raw === "gpt") return "openai";
  if (typeof raw === "string" && VALID_RUNNER_ID_SET.has(raw)) {
    return raw as ReasoningRunnerId;
  }
  return "auto";
}

export function normalizeReasoningRunnerSizePercent(raw: unknown): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : NaN;
  if (!Number.isFinite(num)) return REASONING_RUNNER_SIZE_LIMITS.defaultPercent;
  const snapped =
    Math.round(num / REASONING_RUNNER_SIZE_LIMITS.step) * REASONING_RUNNER_SIZE_LIMITS.step;
  return Math.max(
    REASONING_RUNNER_SIZE_LIMITS.min,
    Math.min(REASONING_RUNNER_SIZE_LIMITS.max, snapped),
  );
}

/**
 * Resolve the effective track/trail family and runner character given user preference,
 * detected model family (`off` = plain orb, `auto` = model default or unadapted winter fallback,
 * or fixed runner id), and optional DeepSeek default outfit ('deepseek' | 'deepseek-winter').
 *
 * Unadapted / unmatched models (`autoRunnerFallback === 'deepseek-winter'`, e.g. hy4 / mimo / seed)
 * always fall back to `'deepseek-winter'` (冬装大肥鱼), while explicitly matched DeepSeek models
 * honor `deepseekDefaultRunner` (default `'deepseek'` 普通大肥鱼).
 */
export function resolveReasoningSliderAppearance(
  preference: ReasoningRunnerPreference,
  modelFamily: ReasoningModelFamily,
  autoRunnerFallback?: ReasoningRunnerId | undefined,
  deepseekDefaultRunner?: DeepSeekDefaultRunner | undefined,
): { readonly family: ReasoningModelFamily; readonly runner: ReasoningRunnerId | null } {
  if (preference === "off") {
    return { family: modelFamily, runner: null };
  }
  if (preference !== "auto") {
    return {
      family: REASONING_RUNNER_FAMILY_MAP[preference],
      runner: preference,
    };
  }
  if (autoRunnerFallback === "deepseek-winter") {
    return { family: "deepseek", runner: "deepseek-winter" };
  }
  if (modelFamily === "deepseek") {
    const runner: ReasoningRunnerId =
      deepseekDefaultRunner === "deepseek-winter" ? "deepseek-winter" : "deepseek";
    return { family: "deepseek", runner };
  }
  const runner: ReasoningRunnerId = autoRunnerFallback ?? modelFamily;
  return {
    family: REASONING_RUNNER_FAMILY_MAP[runner],
    runner,
  };
}

export const REASONING_MODEL_THEME_META: Readonly<
  Record<ReasoningModelFamily, ReasoningModelThemeMeta>
> = {
  deepseek: {
    id: "deepseek",
    displayName: "DeepSeek",
    spriteKey: "deepseek",
    accentLight: "#2855c9",
    accentDark: "#7ec0ff",
  },
  openai: {
    id: "openai",
    displayName: "GPT / Codex",
    spriteKey: "openai",
    accentLight: "#6d30c4",
    accentDark: "#c89bff",
  },
  claude: {
    id: "claude",
    displayName: "Claude",
    spriteKey: "claude",
    accentLight: "#b34406",
    accentDark: "#ff9b59",
  },
  gemini: {
    id: "gemini",
    displayName: "Gemini / Antigravity",
    spriteKey: "gemini",
    // WCAG 5.90:1 on #ffffff (upstream #6479ca is 4.09:1)
    accentLight: "#4b5db8",
    // WCAG 12.09:1 on #0d1524
    accentDark: "#b8d4ff",
  },
  grok: {
    id: "grok",
    displayName: "Grok / xAI",
    spriteKey: "grok",
    // WCAG 8.24:1 on #ffffff (upstream #ad7719 is 3.87:1)
    accentLight: "#961e3c",
    // WCAG 12.50:1 on #0d1524
    accentDark: "#ffcf68",
  },
  kimi: {
    id: "kimi",
    displayName: "Kimi",
    spriteKey: "kimi",
    // WCAG >= 5.9:1 on #ffffff & ~14.3:1 on #0d1524 (Radiant Lunar Champagne Gold)
    accentLight: "#8a5a00",
    accentDark: "#ffe074",
  },
  glm: {
    id: "glm",
    displayName: "GLM",
    spriteKey: "glm",
    // WCAG >= 5.8:1 on #ffffff & ~12.8:1 on #0d1524 (Spirit-Fox Emerald Jade)
    accentLight: "#0f7338",
    accentDark: "#68f5a2",
  },
  qwen: {
    id: "qwen",
    displayName: "Qwen",
    spriteKey: "qwen",
    // WCAG >= 5.7:1 on #ffffff & ~13.9:1 on #0d1524 (Electric Glacial Turquoise-Aqua)
    accentLight: "#067080",
    accentDark: "#5ef2ff",
  },
  minimax: {
    id: "minimax",
    displayName: "MiniMax",
    spriteKey: "minimax",
    // WCAG >= 6.4:1 on #ffffff & ~9.5:1 on #0d1524 (Pearlescent Sakura-Magenta Conch)
    accentLight: "#ab1664",
    accentDark: "#ff8fd2",
  },
};

/**
 * Match a known model family from modelId / modelName (precedence) or provider.
 * Returns `null` when the model is unadapted/unknown.
 */
function matchReasoningModelFamily(
  modelId?: string | null,
  modelName?: string | null,
  provider?: string | null,
): ReasoningModelFamily | null {
  const m = `${modelId ?? ""} ${modelName ?? ""}`.toLowerCase();
  const p = (provider ?? "").trim().toLowerCase();

  // 1. Model ID & display name take precedence (aggregators like OpenRouter / Vertex / Bedrock / Antigravity / OMP)
  if (
    m.includes("claude") ||
    m.includes("anthropic") ||
    m.includes("opus") ||
    m.includes("sonnet") ||
    m.includes("haiku")
  ) {
    return "claude";
  }

  if (m.includes("gemini") || m.includes("gemma") || m.includes("google")) {
    return "gemini";
  }

  if (m.includes("grok") || /(?:^|[\b\s/_.-])x-?ai(?:[\b\s/_.-]|$)/.test(m) || m.includes("x.ai")) {
    return "grok";
  }

  if (
    m.includes("kimi") ||
    m.includes("moonshot") ||
    m.includes("kimi-k1") ||
    m.includes("kimi-chat")
  ) {
    return "kimi";
  }

  if (
    m.includes("glm") ||
    m.includes("zcode") ||
    m.includes("zhipu") ||
    m.includes("chatglm") ||
    m.includes("codegeex") ||
    m.includes("cogview") ||
    m.includes("智谱")
  ) {
    return "glm";
  }

  if (
    m.includes("qwen") ||
    m.includes("qwq") ||
    m.includes("tongyi") ||
    m.includes("aliyun") ||
    m.includes("alibaba") ||
    m.includes("通义千问") ||
    m.includes("千问")
  ) {
    return "qwen";
  }

  if (
    m.includes("minimax") ||
    m.includes("abab") ||
    m.includes("hailuo") ||
    m.includes("mini-max") ||
    m.includes("海螺")
  ) {
    return "minimax";
  }

  if (
    m.includes("gpt") ||
    m.includes("chatgpt") ||
    m.includes("openai") ||
    m.includes("codex") ||
    m.includes("davinci") ||
    /(?:^|[\b\s/_.-])o[1-9](?:[\b\s/_.-]|$)/.test(m)
  ) {
    return "openai";
  }

  if (
    m.includes("deepseek") ||
    m.includes("deep-seek") ||
    m.includes("深度求索") ||
    /(?:^|[\b\s/_.-])r1(?:[\b\s/_.-]|$)/.test(m) ||
    /(?:^|[\b\s/_.-])v3(?:[\b\s/_.-]|$)/.test(m) ||
    /(?:^|[\b\s/_.-])v4(?:[\b\s/_.-]|$)/.test(m)
  ) {
    return "deepseek";
  }

  // 2. Fall back to provider identifier when model ID is generic / opaque
  if (p.includes("claude") || p.includes("anthropic")) {
    return "claude";
  }

  if (p.includes("gemini") || p.includes("google") || p.includes("antigravity")) {
    return "gemini";
  }

  if (p.includes("grok") || p === "xai" || p === "x-ai" || p === "x.ai" || p.includes("xai")) {
    return "grok";
  }

  if (p.includes("kimi") || p.includes("moonshot")) {
    return "kimi";
  }

  if (
    p.includes("zhipu") ||
    p.includes("bigmodel") ||
    p.includes("zcode") ||
    p.includes("glm") ||
    p === "zai" ||
    p === "z.ai"
  ) {
    return "glm";
  }

  if (
    p.includes("qwen") ||
    p.includes("aliyun") ||
    p.includes("alibaba") ||
    p.includes("tongyi") ||
    p.includes("dashscope") ||
    p.includes("bailian")
  ) {
    return "qwen";
  }

  if (p.includes("minimax") || p.includes("hailuo")) {
    return "minimax";
  }

  if (p.includes("openai") || p.includes("chatgpt") || p.includes("codex")) {
    return "openai";
  }

  if ((p.includes("deepseek") || p.includes("deep-seek")) && !p.includes("harness")) {
    return "deepseek";
  }

  return null;
}

/**
 * Detect model family using modelId & modelName first (including CJK Chinese brand names),
 * then provider fallback. Unknown/generic identifiers default to `'deepseek'`.
 */
export function detectReasoningModelFamily(
  modelId?: string | null,
  modelName?: string | null,
  provider?: string | null,
): ReasoningModelFamily {
  return matchReasoningModelFamily(modelId, modelName, provider) ?? "deepseek";
}

/**
 * Detect the auto-mode track family and runner character for a model.
 * Adapted families use their own runner; unadapted/unknown models (e.g. hy4, mimo, seed)
 * fall back to `'deepseek-winter'` (冬装大肥鱼) on the DeepSeek track.
 */
export function detectReasoningModelAutoTarget(
  modelId?: string | null,
  modelName?: string | null,
  provider?: string | null,
): {
  readonly family: ReasoningModelFamily;
  readonly runner: ReasoningRunnerId;
  readonly matched: boolean;
} {
  const matchedFamily = matchReasoningModelFamily(modelId, modelName, provider);
  if (matchedFamily !== null) {
    return { family: matchedFamily, runner: matchedFamily, matched: true };
  }
  return { family: "deepseek", runner: "deepseek-winter", matched: false };
}

export function resolveReasoningModelThemeMeta(
  modelId?: string | null,
  modelName?: string | null,
  provider?: string | null,
): ReasoningModelThemeMeta {
  const family = detectReasoningModelFamily(modelId, modelName, provider);
  return REASONING_MODEL_THEME_META[family];
}

const cachedSpritesById = new Map<ReasoningRunnerId, string>();
const inflightSpritesById = new Map<ReasoningRunnerId, Promise<string>>();

export function getCachedReasoningRunnerSprite(key: ReasoningRunnerSpriteKey): string | null {
  return cachedSpritesById.get(canonicalizeReasoningRunnerSpriteKey(key)) ?? null;
}

function importSingleRunnerSprite(id: ReasoningRunnerId): Promise<string> {
  switch (id) {
    case "deepseek":
      return import("./sprites/deepseek.js").then((m) => m.SPRITE_DEEPSEEK);
    case "deepseek-winter":
      return import("./sprites/deepseek-winter.js").then((m) => m.SPRITE_DEEPSEEK_WINTER);
    case "openai":
      return import("./sprites/openai.js").then((m) => m.SPRITE_OPENAI);
    case "claude":
      return import("./sprites/claude.js").then((m) => m.SPRITE_CLAUDE);
    case "gemini":
      return import("./sprites/gemini.js").then((m) => m.SPRITE_GEMINI);
    case "grok":
      return import("./sprites/grok.js").then((m) => m.SPRITE_GROK);
    case "kimi":
      return import("./sprites/kimi.js").then((m) => m.SPRITE_KIMI);
    case "glm":
      return import("./sprites/glm.js").then((m) => m.SPRITE_GLM);
    case "qwen":
      return import("./sprites/qwen.js").then((m) => m.SPRITE_QWEN);
    case "minimax":
      return import("./sprites/minimax.js").then((m) => m.SPRITE_MINIMAX);
  }
}

/**
 * Dynamically load only the single requested runner sprite chunk (~65 KB WebP) on demand.
 * Never pulls the other 9 sprites or the root startup closure.
 */
export function loadReasoningRunnerSprite(key: ReasoningRunnerSpriteKey): Promise<string> {
  const id = canonicalizeReasoningRunnerSpriteKey(key);
  const hit = cachedSpritesById.get(id);
  if (hit !== undefined) {
    return Promise.resolve(hit);
  }
  let inflight = inflightSpritesById.get(id);
  if (!inflight) {
    inflight = importSingleRunnerSprite(id)
      .then((uri) => {
        cachedSpritesById.set(id, uri);
        inflightSpritesById.delete(id);
        return uri;
      })
      .catch((error) => {
        inflightSpritesById.delete(id);
        throw error;
      });
    inflightSpritesById.set(id, inflight);
  }
  return inflight;
}

/** Load all 10 runner sprite data URIs lazily (used by the Settings character picker grid). */
export async function loadAllReasoningRunnerSprites(): Promise<
  Readonly<Record<ReasoningRunnerId, string>>
> {
  const entries = await Promise.all(
    REASONING_RUNNER_DESCRIPTORS.map(
      async (item) => [item.id, await loadReasoningRunnerSprite(item.id)] as const,
    ),
  );
  return Object.fromEntries(entries) as Record<ReasoningRunnerId, string>;
}

/** Preloads deduplicated runner sprites for multi-model preset tiers to prevent switch flashes. */
export async function preloadReasoningRunnerSprites(
  targets: readonly {
    readonly modelId?: string | null | undefined;
    readonly modelName?: string | null | undefined;
    readonly provider?: string | null | undefined;
  }[],
  deepseekDefaultRunner?: DeepSeekDefaultRunner | undefined,
): Promise<void> {
  const normalizedDeepSeek = normalizeDeepSeekDefaultRunner(deepseekDefaultRunner);
  const runnerIds = new Set<ReasoningRunnerId>();
  for (const target of targets) {
    const auto = detectReasoningModelAutoTarget(target.modelId, target.modelName, target.provider);
    const appearance = resolveReasoningSliderAppearance(
      "auto",
      auto.family,
      auto.runner,
      normalizedDeepSeek,
    );
    if (appearance.runner) {
      runnerIds.add(appearance.runner);
    }
  }
  await Promise.all([...runnerIds].map((id) => loadReasoningRunnerSprite(id).catch(() => "")));
}
