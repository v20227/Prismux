import { formatEffortLabel } from "@prismux/appearance";
import type { ProviderDriverKind, ProviderInstanceId } from "@prismux/core-contracts";

import {
  formatAgentBrandName,
  inferAgentBrandFromModel,
  resolveProviderEntryDisplayName,
  type AgentBrandId,
} from "../../prismux/agentBrand";
import { orderProviderInstanceEntries } from "../../providerInstances";
import type { ModelEsque } from "./providerIconUtils";

export { orderProviderInstanceEntries };

export const DEFAULT_AGENT_SCOPED_VISIBLE_MODELS = 10;
/** Maximum number of single-line model rows shown simultaneously before scrolling kicks in. */
export const MODEL_PICKER_VISIBLE_MODEL_LIMIT = 8;
export const MODEL_PICKER_ROW_HEIGHT_PX = 36;
export const MODEL_PICKER_DIVIDER_HEIGHT_PX = 28;
/** Fixed 8-row list viewport height (8 * 36px rows + 7 * 2px gaps + 14px vertical padding). */
export const MODEL_PICKER_EIGHT_ROW_VIEWPORT_HEIGHT_PX = 316;
/** Legacy export alias kept for existing test compatibility. */
export const MODEL_PICKER_FIVE_ROW_VIEWPORT_HEIGHT_PX = MODEL_PICKER_EIGHT_ROW_VIEWPORT_HEIGHT_PX;

export interface HarnessSectionOffset {
  readonly instanceId: ProviderInstanceId;
  readonly top: number;
}

const ORCHESTRATOR_MODEL_PATTERN = /(?:^|[^a-z0-9])orchestrator(?:$|[^a-z0-9])/i;
const LEADING_HARNESS_WRAPPER_PREFIX = /^(?:antigravity|agy)[/:_-]+/i;

/**
 * Resolves the vendor/model-family brand logo for a model row.
 * Antigravity Orchestrator models always map to `"antigravity"`; unmatched custom models return `null`.
 */
export function resolveModelRowBrandId(input: {
  readonly slug: string;
  readonly name?: string | null | undefined;
}): Exclude<AgentBrandId, "acp" | "custom"> | null {
  const slug = input.slug.trim();
  const name = input.name?.trim() ?? "";
  if (ORCHESTRATOR_MODEL_PATTERN.test(slug) || ORCHESTRATOR_MODEL_PATTERN.test(name)) {
    return "antigravity";
  }
  const strippedSlug = slug.replace(LEADING_HARNESS_WRAPPER_PREFIX, "");
  if (strippedSlug && strippedSlug !== slug) {
    const innerBrand = inferAgentBrandFromModel(strippedSlug);
    if (innerBrand) return innerBrand;
  }
  const slugBrand = inferAgentBrandFromModel(slug);
  if (slugBrand && slugBrand !== "antigravity") {
    return slugBrand;
  }
  const nameBrand = inferAgentBrandFromModel(name);
  if (nameBrand) {
    return nameBrand;
  }
  return slugBrand;
}

/**
 * Computes scroll target via top-divider anchoring clamped to `maxScrollTop`
 * so short tail Harnesses anchor from the bottom with zero trailing whitespace.
 */
export function computeHarnessAnchorScrollTop(input: {
  readonly sectionTop: number;
  readonly totalHeight: number;
  readonly viewportHeight: number;
}): number {
  const maxScrollTop = Math.max(0, input.totalHeight - input.viewportHeight);
  return Math.max(0, Math.min(input.sectionTop, maxScrollTop));
}

/** Resolves which Harness icon should be highlighted on the left rail for the current scroll offset. */
export function resolveActiveHarnessFromScroll(input: {
  readonly sections: ReadonlyArray<HarnessSectionOffset>;
  readonly scrollTop: number;
  readonly totalHeight: number;
  readonly viewportHeight: number;
  readonly lockedTarget?: {
    readonly instanceId: ProviderInstanceId;
    readonly targetScrollTop: number;
  } | null;
}): ProviderInstanceId | null {
  const { sections, scrollTop, totalHeight, viewportHeight, lockedTarget } = input;
  if (sections.length === 0) return null;
  if (
    lockedTarget &&
    Math.abs(scrollTop - lockedTarget.targetScrollTop) <= 4 &&
    sections.some((section) => section.instanceId === lockedTarget.instanceId)
  ) {
    return lockedTarget.instanceId;
  }
  const maxScrollTop = Math.max(0, totalHeight - viewportHeight);
  if (maxScrollTop > 0 && scrollTop >= maxScrollTop - 2) {
    return sections[sections.length - 1]!.instanceId;
  }
  const probe = scrollTop + 12;
  let active = sections[0]!.instanceId;
  for (const section of sections) {
    if (section.top <= probe) {
      active = section.instanceId;
    } else {
      break;
    }
  }
  return active;
}

/**
 * Orders a single provider instance's models according to `providerModelPreferences[instanceId].modelOrder`,
 * preserving original relative order for models not explicitly listed.
 */
export function orderModelOptionsByPreference<T extends { readonly slug: string }>(
  models: ReadonlyArray<T>,
  modelOrder: ReadonlyArray<string> | null | undefined,
): ReadonlyArray<T> {
  if (!modelOrder || modelOrder.length === 0 || models.length <= 1) {
    return models;
  }
  const rankBySlug = new Map<string, number>();
  for (const [index, slug] of modelOrder.entries()) {
    if (!rankBySlug.has(slug)) {
      rankBySlug.set(slug, index);
    }
  }
  if (rankBySlug.size === 0) {
    return models;
  }
  return models
    .map((model, originalIndex) => ({
      model,
      rank: rankBySlug.get(model.slug) ?? Number.POSITIVE_INFINITY,
      originalIndex,
    }))
    .toSorted((left, right) =>
      left.rank !== right.rank ? left.rank - right.rank : left.originalIndex - right.originalIndex,
    )
    .map((item) => item.model);
}

/** Keeps a hidden model visible while its provider is locked or turned off. */
export function retainedModelWhileProviderLocked(
  entry: {
    readonly driverKind: ProviderDriverKind;
    readonly enabled: boolean;
    readonly isAvailable: boolean;
    readonly models: ReadonlyArray<Pick<ModelEsque, "slug" | "name" | "shortName" | "subProvider">>;
  } | null,
  model: string,
): ModelEsque | undefined {
  if (!entry || (entry.enabled && entry.isAvailable) || !model) return undefined;
  if (entry.driverKind === "opencode" || entry.driverKind === "antigravity") return undefined;
  return entry.models.find((candidate) => candidate.slug === model) ?? { slug: model, name: model };
}

/**
 * Determines whether the Model Picker should open in Orca-style single-agent focused mode
 * (hiding the multi-provider icon rail and scoping default list + search to the active Agent).
 */
export function shouldScopeModelPickerToActiveAgent(input: {
  readonly scopeToActiveAgent?: boolean | undefined;
  readonly hasUnifiedFooter: boolean;
  readonly hasActiveEntry: boolean;
}): boolean {
  if (!input.hasActiveEntry) return false;
  if (input.scopeToActiveAgent !== undefined) {
    return input.scopeToActiveAgent;
  }
  return input.hasUnifiedFooter;
}

/**
 * Formats the muted second-line source subtitle for a model card in the agent-scoped picker
 * (e.g. `Codex · via OpenRouter`, `Claude Code · via Custom Proxy`, or `Codex`).
 */
export function formatModelSourceSubtitle(input: {
  readonly driverKind: ProviderDriverKind;
  readonly instanceDisplayName: string;
  readonly hasCustomDisplayName?: boolean | undefined;
  readonly subProvider?: string | undefined;
  readonly isDefaultInstance?: boolean | undefined;
}): string {
  const resolvedName = resolveProviderEntryDisplayName({
    driverKind: input.driverKind,
    displayName: input.instanceDisplayName,
    hasCustomDisplayName: input.hasCustomDisplayName,
  });
  const canonicalBrand = formatAgentBrandName(
    input.driverKind,
    input.driverKind === "acpRegistry" || input.driverKind === "openaiCompatible"
      ? resolvedName
      : undefined,
  );
  const sub = input.subProvider?.trim();
  if (sub && sub.toLowerCase() !== resolvedName.toLowerCase()) {
    return `${resolvedName} · via ${sub}`;
  }
  if (resolvedName.length > 0 && resolvedName.toLowerCase() !== canonicalBrand.toLowerCase()) {
    return input.isDefaultInstance ? resolvedName : `${canonicalBrand} · via ${resolvedName}`;
  }
  return canonicalBrand;
}

/**
 * Partitions an agent's models into primary visible cards and folded "More models (N)" overflow.
 * Always keeps the currently active model and favorited models in `primaryModels` so active picks
 * are never buried inside the fold.
 */
export function partitionAgentScopedModels<
  T extends {
    readonly slug: string;
    readonly instanceId: ProviderInstanceId;
    readonly isLegacy?: boolean | undefined;
  },
>(input: {
  readonly models: ReadonlyArray<T>;
  readonly activeModelKey: string | null;
  readonly favoriteModelKeys: ReadonlySet<string>;
  readonly keyOf: (item: T) => string;
  readonly maxPrimaryCount?: number | undefined;
}): {
  readonly primaryModels: ReadonlyArray<T>;
  readonly overflowModels: ReadonlyArray<T>;
} {
  const maxPrimaryCount = Math.max(1, input.maxPrimaryCount ?? DEFAULT_AGENT_SCOPED_VISIBLE_MODELS);
  const pinned: T[] = [];
  const regular: T[] = [];
  const legacy: T[] = [];

  for (const model of input.models) {
    const key = input.keyOf(model);
    const isActive = input.activeModelKey !== null && key === input.activeModelKey;
    const isFavorite = input.favoriteModelKeys.has(key);
    if (isActive || isFavorite) {
      pinned.push(model);
    } else if (model.isLegacy) {
      legacy.push(model);
    } else {
      regular.push(model);
    }
  }

  // Preserve original relative order among all items that land in primaryModels.
  const regularSlots = Math.max(0, maxPrimaryCount - pinned.length);
  const keptRegular = new Set(regular.slice(0, regularSlots));
  const pinnedSet = new Set(pinned);

  const primaryModels: T[] = [];
  const overflowRegular: T[] = [];
  for (const model of input.models) {
    if (pinnedSet.has(model) || keptRegular.has(model)) {
      primaryModels.push(model);
    } else if (!model.isLegacy) {
      overflowRegular.push(model);
    }
  }

  return {
    primaryModels,
    overflowModels: [...overflowRegular, ...legacy],
  };
}

const PHANTOM_REASONING_CHOICE_IDS = new Set([
  "",
  "_t3/empty",
  "default",
  "t3:default",
  "provider_default",
  "provider-default",
  "providerdefault",
  "provider default",
  "model_default",
  "model-default",
  "modeldefault",
  "model default",
  "system_default",
  "system-default",
  "systemdefault",
  "system default",
  "agent_default",
  "agent-default",
  "agentdefault",
  "agent default",
  "unset",
  "inherit",
]);

const PHANTOM_REASONING_CHOICE_LABELS = new Set([
  "",
  "default",
  "provider default",
  "model default",
  "system default",
  "agent default",
  "use default",
  "use provider default",
  "默认",
  "提供商默认",
  "模型默认",
  "系统默认",
]);

/**
 * Detects phantom/sentinel reasoning-effort choices (e.g. DeepSeek Harness / ACP
 * `"Provider default"`, `"provider_default"`, `"default"`, or `_t3/empty`).
 */
export function isPhantomReasoningEffortChoice(choice: {
  readonly id: string;
  readonly label?: string | null | undefined;
}): boolean {
  const normalizedId = choice.id.trim().toLowerCase();
  if (PHANTOM_REASONING_CHOICE_IDS.has(normalizedId)) {
    return true;
  }
  const normalizedLabel = (choice.label ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/gu, " ");
  return (
    PHANTOM_REASONING_CHOICE_LABELS.has(normalizedLabel) ||
    /^provider default(?:\s*\(|$)/u.test(normalizedLabel)
  );
}

/**
 * Filters out phantom `"Provider default"` / sentinel options from a reasoning-effort choice list
 * whenever at least one concrete effort level exists (preserving all real levels like Low/Medium/High/Max).
 */
export function filterConcreteReasoningChoices<
  T extends { readonly id: string; readonly label: string },
>(choices: ReadonlyArray<T>): ReadonlyArray<T> {
  if (choices.length === 0) return choices;
  const concrete = choices.filter((choice) => !isPhantomReasoningEffortChoice(choice));
  return concrete.length > 0 ? concrete : choices;
}

/**
 * Resolves the effective concrete reasoning-effort value for display/selection.
 * When `currentValue` matches a concrete option, preserves it; when it pointed at a
 * stripped phantom sentinel (e.g. `"provider_default"` / `"_t3/empty"` / `"default"`),
 * falls back cleanly to the model's concrete default or `medium` / `high` / middle stop.
 */
export function resolveConcreteReasoningValue<
  T extends {
    readonly id: string;
    readonly label: string;
    readonly isDefault?: boolean | undefined;
  },
>(
  concreteChoices: ReadonlyArray<T>,
  currentValue: string | null | undefined,
  hadPhantomChoices = false,
): string | null {
  if (concreteChoices.length === 0) {
    return currentValue ?? null;
  }
  const trimmed = currentValue?.trim();
  if (trimmed) {
    const exact = concreteChoices.find((choice) => choice.id === trimmed);
    if (exact) return exact.id;
    const lowered = trimmed.toLowerCase();
    const ci = concreteChoices.find((choice) => choice.id.trim().toLowerCase() === lowered);
    if (ci) return ci.id;
  }
  const shouldFallback =
    hadPhantomChoices ||
    (trimmed !== undefined &&
      trimmed.length > 0 &&
      isPhantomReasoningEffortChoice({ id: trimmed, label: "" }));
  if (!shouldFallback) {
    return currentValue ?? null;
  }
  const markedDefault = concreteChoices.find((choice) => choice.isDefault);
  if (markedDefault) return markedDefault.id;
  const medium = concreteChoices.find((choice) => choice.id.trim().toLowerCase() === "medium");
  if (medium) return medium.id;
  const high = concreteChoices.find((choice) => choice.id.trim().toLowerCase() === "high");
  if (high) return high.id;
  return concreteChoices[Math.floor((concreteChoices.length - 1) / 2)]?.id ?? null;
}

const KNOWN_CANONICAL_EFFORT_IDS = new Set([
  "default",
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "extra_high",
  "extra-high",
  "max",
  "ultra",
  "persistent",
  "ultracode",
  "ultrathink",
  "extreme",
  "auto",
]);

/** Compact English tick labels for reasoning-effort slider stops and badges. */
export const SHORT_EFFORT_TICK_LABELS: Readonly<Record<string, string>> = {
  default: "Default",
  off: "Off",
  none: "None",
  minimal: "Mini",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "XHigh",
  extra_high: "XHigh",
  "extra-high": "XHigh",
  "extra high": "XHigh",
  max: "Max",
  ultra: "Ultra",
  persistent: "∞",
  ultracode: "Ultracode",
  ultrathink: "Ultrathink",
  extreme: "Extreme",
  auto: "Auto",
};

const FULL_EFFORT_LABELS: Readonly<Record<string, string>> = {
  default: "Default",
  off: "Off",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  extra_high: "Extra High",
  "extra-high": "Extra High",
  "extra high": "Extra High",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
  ultracode: "Ultracode",
  ultrathink: "Ultrathink",
  extreme: "Extreme",
  auto: "Auto",
};

export function formatEffortTickLabel(
  id: string,
  fallbackLabel?: string,
): { readonly tickLabel: string; readonly fullLabel: string } {
  const key = id.trim().toLowerCase();
  const isCanonical = KNOWN_CANONICAL_EFFORT_IDS.has(key);
  const fullLabel =
    FULL_EFFORT_LABELS[key] ??
    (isCanonical ? formatEffortLabel(id) : fallbackLabel?.trim() || formatEffortLabel(id));
  const tickLabel = SHORT_EFFORT_TICK_LABELS[key] ?? fullLabel;
  return { tickLabel, fullLabel };
}

export interface EffortSemanticColors {
  readonly dark: string;
  readonly light: string;
  readonly glowDark: string;
  readonly glowLight: string;
}

const EFFORT_SEMANTIC_PALETTE: Readonly<Record<string, EffortSemanticColors>> = {
  off: {
    dark: "#94a3b8",
    light: "#475569",
    glowDark: "rgba(148, 163, 184, 0.14)",
    glowLight: "rgba(71, 85, 105, 0.09)",
  },
  none: {
    dark: "#94a3b8",
    light: "#475569",
    glowDark: "rgba(148, 163, 184, 0.14)",
    glowLight: "rgba(71, 85, 105, 0.09)",
  },
  minimal: {
    dark: "#38bdf8",
    light: "#0284c7",
    glowDark: "rgba(56, 189, 248, 0.18)",
    glowLight: "rgba(2, 132, 199, 0.12)",
  },
  mini: {
    dark: "#38bdf8",
    light: "#0284c7",
    glowDark: "rgba(56, 189, 248, 0.18)",
    glowLight: "rgba(2, 132, 199, 0.12)",
  },
  low: {
    dark: "#38bdf8",
    light: "#0284c7",
    glowDark: "rgba(56, 189, 248, 0.18)",
    glowLight: "rgba(2, 132, 199, 0.12)",
  },
  med: {
    dark: "#34d399",
    light: "#059669",
    glowDark: "rgba(52, 211, 153, 0.18)",
    glowLight: "rgba(5, 150, 105, 0.12)",
  },
  medium: {
    dark: "#34d399",
    light: "#059669",
    glowDark: "rgba(52, 211, 153, 0.18)",
    glowLight: "rgba(5, 150, 105, 0.12)",
  },
  on: {
    dark: "#34d399",
    light: "#059669",
    glowDark: "rgba(52, 211, 153, 0.18)",
    glowLight: "rgba(5, 150, 105, 0.12)",
  },
  auto: {
    dark: "#34d399",
    light: "#059669",
    glowDark: "rgba(52, 211, 153, 0.18)",
    glowLight: "rgba(5, 150, 105, 0.12)",
  },
  high: {
    dark: "#818cf8",
    light: "#4f46e5",
    glowDark: "rgba(129, 140, 248, 0.2)",
    glowLight: "rgba(79, 70, 229, 0.12)",
  },
  xhigh: {
    dark: "#fbbf24",
    light: "#d97706",
    glowDark: "rgba(251, 191, 36, 0.2)",
    glowLight: "rgba(217, 119, 6, 0.13)",
  },
  extra_high: {
    dark: "#fbbf24",
    light: "#d97706",
    glowDark: "rgba(251, 191, 36, 0.2)",
    glowLight: "rgba(217, 119, 6, 0.13)",
  },
  "extra-high": {
    dark: "#fbbf24",
    light: "#d97706",
    glowDark: "rgba(251, 191, 36, 0.2)",
    glowLight: "rgba(217, 119, 6, 0.13)",
  },
  max: {
    dark: "#fbbf24",
    light: "#d97706",
    glowDark: "rgba(251, 191, 36, 0.2)",
    glowLight: "rgba(217, 119, 6, 0.13)",
  },
  ultra: {
    dark: "#fb7185",
    light: "#e11d48",
    glowDark: "rgba(251, 113, 133, 0.22)",
    glowLight: "rgba(225, 29, 72, 0.13)",
  },
  ultracode: {
    dark: "#fb7185",
    light: "#e11d48",
    glowDark: "rgba(251, 113, 133, 0.22)",
    glowLight: "rgba(225, 29, 72, 0.13)",
  },
  ultrathink: {
    dark: "#fb7185",
    light: "#e11d48",
    glowDark: "rgba(251, 113, 133, 0.22)",
    glowLight: "rgba(225, 29, 72, 0.13)",
  },
  extreme: {
    dark: "#fb7185",
    light: "#e11d48",
    glowDark: "rgba(251, 113, 133, 0.22)",
    glowLight: "rgba(225, 29, 72, 0.13)",
  },
  persistent: {
    dark: "#f472b6",
    light: "#db2777",
    glowDark: "rgba(244, 114, 182, 0.22)",
    glowLight: "rgba(219, 39, 119, 0.13)",
  },
};

const DEFAULT_EFFORT_SEMANTIC_COLORS: EffortSemanticColors = {
  dark: "#a1a1aa",
  light: "#52525b",
  glowDark: "rgba(161, 161, 170, 0.14)",
  glowLight: "rgba(82, 82, 91, 0.08)",
};

/** Resolves Monolith Console semantic effort colors (Dark luminous + Light WCAG AA darkened). */
export function resolveEffortSemanticColors(
  effortIdOrLabel: string | null | undefined,
): EffortSemanticColors {
  if (!effortIdOrLabel) return DEFAULT_EFFORT_SEMANTIC_COLORS;
  const key = effortIdOrLabel.trim().toLowerCase().replace(/\s+/g, "_");
  return EFFORT_SEMANTIC_PALETTE[key] ?? DEFAULT_EFFORT_SEMANTIC_COLORS;
}

const MODEL_CODENAME_PATTERNS: ReadonlyArray<{
  readonly regex: RegExp;
  readonly format: (match: RegExpMatchArray) => string;
}> = [
  { regex: /\borchestrator\s*\(([^)]+)\)/i, format: () => "Orch" },
  { regex: /\borchestrator\b/i, format: () => "Orch" },
  { regex: /\b(opus|sonnet|haiku|fable)\b/i, format: (m) => capitalizeShortToken(m[1]!) },
  {
    regex: /\b(astra|sol|neon|hydrogen|carbon|spark|codex)\b/i,
    format: (m) => capitalizeShortToken(m[1]!),
  },
  {
    regex: /\bdeepseek[-_\s]+(v\d+(?:\.\d+)?|r\d+(?:\.\d+)?)/i,
    format: (m) => m[1]!.toUpperCase(),
  },
  { regex: /\bminimax[-_\s]+(m\d+(?:\.\d+)?)/i, format: (m) => m[1]!.toUpperCase() },
  { regex: /\bkimi[-_\s]+(k\d+(?:\.\d+)?)/i, format: (m) => m[1]!.toUpperCase() },
  {
    regex: /\b(glm[-_\s]?\d+(?:\.\d+)?)/i,
    format: (m) => m[1]!.replace(/[-_\s]+/g, "").toUpperCase(),
  },
  {
    regex: /\b(qwen[-_\s]?\d+(?:\.\d+)?)/i,
    format: (m) => `Qwen${m[1]!.replace(/^qwen[-_\s]?/i, "")}`,
  },
  {
    regex: /\b(grok[-_\s]?\d+(?:\.\d+)?)/i,
    format: (m) => `Grok ${m[1]!.replace(/^grok[-_\s]?/i, "")}`,
  },
  { regex: /\b(?:hunyuan|hy)[-_\s]?(\d+(?:\.\d+)?)/i, format: (m) => `HY${m[1]!}` },
  { regex: /\bgpt[-_\s]+(\d+(?:\.\d+)?)/i, format: (m) => `GPT-${m[1]!}` },
  {
    regex: /\bgemini[-_\s]+(\d+(?:\.\d+)?)\s*(pro|flash|ultra|lite)?/i,
    format: (m) => (m[2] ? capitalizeShortToken(m[2]) : `G${m[1]!}`),
  },
];

function capitalizeShortToken(token: string): string {
  if (!token) return token;
  return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
}

/**
 * Formats a compact single-line model codename for the 60px bottom-left telemetry tile
 * (e.g. "GPT 6.3 Astra" -> "Astra", "Gemini 4 Neon" -> "Neon", "Claude Opus 5.5" -> "Opus",
 * "DeepSeek-V4.1-Flash" -> "V4.1", "Minimax-M4" -> "M4").
 */
export function formatPickerBadgeModelCodeName(
  modelName: string | null | undefined,
  modelSlug?: string | null | undefined,
): string {
  const candidates = [modelName?.trim() ?? "", modelSlug?.trim() ?? ""].filter(Boolean);
  for (const raw of candidates) {
    const cleaned = raw.replace(/\s*\(unavailable\)\s*$/i, "").trim();
    for (const pattern of MODEL_CODENAME_PATTERNS) {
      const hit = cleaned.match(pattern.regex);
      if (hit) {
        return pattern.format(hit);
      }
    }
  }
  const fallbackSource = candidates[0] ?? "";
  if (!fallbackSource) return "-";
  const withoutVendor = fallbackSource
    .replace(
      /^(?:antigravity|agy|openai|anthropic|google|deepseek|minimax|alibaba|zhipu|xai|tencent)[/:_-]+/i,
      "",
    )
    .trim();
  const tokens = withoutVendor.split(/[\s/_-]+/).filter(Boolean);
  const meaningful =
    tokens.find((tok) => !/^(?:gpt|claude|gemini|model|chat)$/i.test(tok)) ??
    tokens[0] ??
    withoutVendor;
  return meaningful.length > 10 ? meaningful.slice(0, 10) : meaningful;
}

/**
 * Estimates visual character width units for the 60px Monolith Console bottom-left
 * telemetry tile so short labels stay crisp at 11px while longer codenames/efforts
 * shrink gracefully before truncating.
 */
export function measureTelemetryVisualUnits(label: string): number {
  let units = 0;
  for (const ch of label) {
    if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) {
      units += 1.75;
    } else if (/[WM@#%&]/.test(ch)) {
      units += 1.25;
    } else if (/[ijlI1.,!|:'\s-]/.test(ch)) {
      units += 0.55;
    } else {
      units += 1;
    }
  }
  return units;
}

/**
 * Picks an adaptive Tailwind font-size class for telemetry tile lines inside the 60px corner cell:
 * - Normal length (<= 6.2 units, e.g. "Astra", "Max", "Sonnet", "Ultra"): 11px (1:1 Monolith Console)
 * - Medium-long (6.2 < u <= 8.2, e.g. "Hydrogen", "DeepSeek"): 10px
 * - Long (8.2 < u <= 10.2, e.g. "Ultracode", "Ultrathink"): 9px
 * - Extreme (> 10.2): 8.5px (plus truncate fallback)
 */
export function resolveTelemetryLabelSizeClass(label: string): string {
  const units = measureTelemetryVisualUnits(label.trim());
  if (units <= 6.2) return "text-[11px]";
  if (units <= 8.2) return "text-[10px]";
  if (units <= 10.2) return "text-[9px]";
  return "text-[8.5px]";
}
