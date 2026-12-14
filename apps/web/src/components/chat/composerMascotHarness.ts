import {
  CANONICAL_HARNESS_DISPLAY_NAMES,
  normalizeKnownCanonicalHarnessId,
  resolveCanonicalHarnessIdFromDriver,
  resolveCanonicalHarnessIdFromInstanceId,
  type KnownCanonicalHarnessId,
  type ServerProvider,
} from "@prismux/core-contracts";

export interface ComposerMascotHarnessInput {
  /** Active model slug/name in the Composer; takes priority over Harness identity. */
  readonly selectedModel?: string | null | undefined;
  readonly providerStatus?:
    | Pick<ServerProvider, "canonicalHarnessId" | "driver" | "instanceId">
    | null
    | undefined;
  readonly driverKind?: string | null | undefined;
  readonly instanceId?: string | null | undefined;
}

export interface ComposerMascotHarnessResolution {
  readonly harnessId: string;
  readonly displayLabel: string;
  readonly source: "model" | "canonical" | "driver" | "instance" | "fallback";
}

export interface MascotCatalogEntry {
  readonly harnessId: string;
  readonly displayName: string;
  readonly status: "ready" | "pending";
  readonly hasAtlas: boolean;
  readonly hasSeasonalAtlas?: boolean;
  readonly accentColor?: string;
}

export const MODEL_MASCOT_DISPLAY_NAMES = {
  claude: "Claude",
  gemini: "Gemini",
  gpt: "GPT",
  deepseek: "DeepSeek",
  glm: "GLM",
  qwen: "Qwen",
  grok: "Grok",
  minimax: "MiniMax",
  kimi: "Kimi",
  hunyuan: "Hunyuan",
  muse: "Muse",
  mimo: "MiMo",
} as const;

export type ModelMascotId = keyof typeof MODEL_MASCOT_DISPLAY_NAMES;

/**
 * Single source of truth for migrating legacy agent/harness IDs & persisted overrides
 * into canonical model mascot IDs (kept in sync with `plugin-composer-mascots`).
 */
export const LEGACY_MASCOT_ID_ALIASES: Readonly<Record<string, ModelMascotId>> = Object.freeze({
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

export const MASCOT_EASTER_EGG_URL =
  "https://www.bilibili.com/toy/fx-simple/index.html?spm_id_from=333.40216.59038633039872.0" as const;
export const MASCOT_EASTER_EGG_TAP_THRESHOLD = 5;
export const MASCOT_EASTER_EGG_TAP_WINDOW_MS = 2_200;
export const MASCOT_EASTER_EGG_COOLDOWN_MS = 1_500;

export interface MascotEasterTapResult {
  readonly timestamps: readonly number[];
  readonly triggered: boolean;
}

function formatFallbackHarnessLabel(harnessId: string): string {
  const known = normalizeKnownCanonicalHarnessId(harnessId);
  if (known) return CANONICAL_HARNESS_DISPLAY_NAMES[known];
  if (harnessId === "default") return "Prismux";
  return harnessId
    .split(/[-_]+/u)
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(" ");
}

/**
 * Normalizes either a canonical model mascot ID (`claude`, `gemini`, ...) or a legacy
 * harness/agent alias (`claude-code`, `antigravity`, `dsh`, `zcode`, `qoder`, `grokbuild`,
 * `codex`, `llama`, ...) into one of the 12 canonical model IDs; returns `null` for removed
 * or unknown IDs (such as `pi`).
 */
export function resolveCanonicalMascotModelId(
  value: string | null | undefined,
): ModelMascotId | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  if (Object.prototype.hasOwnProperty.call(MODEL_MASCOT_DISPLAY_NAMES, trimmed)) {
    return trimmed as ModelMascotId;
  }
  if (Object.prototype.hasOwnProperty.call(LEGACY_MASCOT_ID_ALIASES, trimmed)) {
    return LEGACY_MASCOT_ID_ALIASES[trimmed] ?? null;
  }
  const knownCanonical = normalizeKnownCanonicalHarnessId(trimmed);
  if (
    knownCanonical &&
    Object.prototype.hasOwnProperty.call(LEGACY_MASCOT_ID_ALIASES, knownCanonical)
  ) {
    return LEGACY_MASCOT_ID_ALIASES[knownCanonical] ?? null;
  }
  return null;
}

/**
 * Pure rolling-window rapid-tap detector for the mascot FX Simple easter egg
 * (mirrors the 5-tap welcome logo easter egg while guarding against duplicate triggers).
 */
export function recordMascotEasterTap(
  previousTimestamps: readonly number[],
  nowMs: number,
  threshold: number = MASCOT_EASTER_EGG_TAP_THRESHOLD,
  windowMs: number = MASCOT_EASTER_EGG_TAP_WINDOW_MS,
): MascotEasterTapResult {
  const cutoff = nowMs - windowMs;
  const active = previousTimestamps.filter((ts) => ts >= cutoff && ts <= nowMs);
  active.push(nowMs);
  if (active.length >= threshold) {
    return { timestamps: [], triggered: true };
  }
  return { timestamps: active, triggered: false };
}

function resolveKnownModelMascotLabel(harnessId: string): string | null {
  const canonical = resolveCanonicalMascotModelId(harnessId);
  if (canonical) {
    return MODEL_MASCOT_DISPLAY_NAMES[canonical];
  }
  return null;
}

/**
 * Maps an active Composer model slug/name to its matching pixel mascot model ID.
 * Checks model family keywords before vendor prefixes; returns `null` when unrecognized.
 */
export function resolveMascotIdFromModel(
  selectedModel?: string | null | undefined,
): { readonly harnessId: ModelMascotId; readonly displayLabel: string } | null {
  const raw = selectedModel?.trim().toLowerCase();
  if (!raw || raw.length === 0) return null;

  const pick = (harnessId: ModelMascotId) => ({
    harnessId,
    displayLabel: MODEL_MASCOT_DISPLAY_NAMES[harnessId],
  });

  // 1. Specific model family keywords (checked before vendor prefixes so routed
  //    models like `openrouter/anthropic/claude-opus-4`, `tencent/deepseek-r1`,
  //    or `ollama/llama3.3` match the true model family without vendor collisions).
  if (/(?:claude|sonnet|opus|haiku)/u.test(raw)) {
    return pick("claude");
  }
  if (/(?:gemini|gemma|antigravity)/u.test(raw)) {
    return pick("gemini");
  }
  if (/(?:deepseek|\bdsh\b)/u.test(raw)) {
    return pick("deepseek");
  }
  if (/(?:minimax|abab)/u.test(raw)) {
    return pick("minimax");
  }
  if (/grok/u.test(raw)) {
    return pick("grok");
  }
  if (/(?:chatglm|glm|zcode)/u.test(raw)) {
    return pick("glm");
  }
  if (/(?:qwen|qwq|qoder)/u.test(raw)) {
    return pick("qwen");
  }
  if (/(?:^|[^a-z])kimi/u.test(raw)) {
    return pick("kimi");
  }
  if (/(?:hunyuan|混元|(?:^|[/:\s_.-])hy[0-9])/u.test(raw)) {
    return pick("hunyuan");
  }
  // Match Muse (`muse`, `muse-code`, `musecode`, `muse-spark`) and Meta Llama family while guarding against `ollama/...` and words like `museum`.
  if (
    /(?:(?:^|[^a-z])(?:muse(?:$|[-_:\s/.0-9]|code|spark)|(?:code|tiny|meta-)?llama)|羊驼)/u.test(
      raw,
    )
  ) {
    return pick("muse");
  }
  if (/(?:(?:^|[^a-z])mimo|米莫)/u.test(raw)) {
    return pick("mimo");
  }
  if (/(?:gpt|codex|chatgpt|(?:^|[/:\s_-])o[134](?:$|[-._\s]))/u.test(raw)) {
    return pick("gpt");
  }

  // 2. Vendor prefix fallbacks (e.g. `anthropic/...`, `moonshot/...`, `tencent/...`, `meta/...`, `xiaomi/...`).
  if (/(?:^|[/:\s_-])anthropic(?:$|[/:\s_-])/u.test(raw)) {
    return pick("claude");
  }
  if (/(?:^|[/:\s_-])google(?:$|[/:\s_-])/u.test(raw)) {
    return pick("gemini");
  }
  if (/(?:^|[/:\s_-])openai(?:$|[/:\s_-])/u.test(raw)) {
    return pick("gpt");
  }
  if (/(?:^|[/:\s_-])xai(?:$|[/:\s_-])/u.test(raw)) {
    return pick("grok");
  }
  if (/(?:^|[/:\s_-])(?:zhipu|bigmodel)(?:$|[/:\s_-])/u.test(raw)) {
    return pick("glm");
  }
  if (/(?:^|[/:\s_-])(?:tongyi|dashscope)(?:$|[/:\s_-])/u.test(raw)) {
    return pick("qwen");
  }
  if (/(?:^|[/:\s_-])moonshot/u.test(raw)) {
    return pick("kimi");
  }
  if (/(?:^|[/:\s_-])tencent/u.test(raw)) {
    return pick("hunyuan");
  }
  if (/(?:^|[/:\s_-])meta(?:\/|-llama)/u.test(raw)) {
    return pick("muse");
  }
  if (/(?:(?:^|[/:\s_-])xiaomi|小米)/u.test(raw)) {
    return pick("mimo");
  }

  return null;
}

/**
 * Resolves the active Composer mascot identity into one of the 12 canonical model IDs
 * (or `"default"` fallback), following `selectedModel` first and normalizing legacy Harness
 * metadata (`canonicalHarnessId` -> `driver` -> `instanceId`) when model is unrecognized.
 */
export function resolveComposerMascotHarness(
  input: ComposerMascotHarnessInput,
): ComposerMascotHarnessResolution {
  const fromModel = resolveMascotIdFromModel(input.selectedModel);
  if (fromModel) {
    return {
      harnessId: fromModel.harnessId,
      displayLabel: fromModel.displayLabel,
      source: "model",
    };
  }

  const rawCanonical = input.providerStatus?.canonicalHarnessId?.trim();
  if (rawCanonical && rawCanonical.length > 0) {
    const canonicalModelId = resolveCanonicalMascotModelId(rawCanonical);
    if (canonicalModelId) {
      return {
        harnessId: canonicalModelId,
        displayLabel: MODEL_MASCOT_DISPLAY_NAMES[canonicalModelId],
        source: "canonical",
      };
    }
  }

  const rawDriver = input.providerStatus?.driver ?? input.driverKind;
  const fromDriver = resolveCanonicalHarnessIdFromDriver(rawDriver);
  if (fromDriver) {
    const canonicalModelId = resolveCanonicalMascotModelId(fromDriver);
    if (canonicalModelId) {
      return {
        harnessId: canonicalModelId,
        displayLabel: MODEL_MASCOT_DISPLAY_NAMES[canonicalModelId],
        source: "driver",
      };
    }
  }

  const rawInstanceId = input.providerStatus?.instanceId ?? input.instanceId;
  const fromInstance = resolveCanonicalHarnessIdFromInstanceId(rawInstanceId);
  if (fromInstance) {
    const canonicalModelId = resolveCanonicalMascotModelId(fromInstance);
    if (canonicalModelId) {
      return {
        harnessId: canonicalModelId,
        displayLabel: MODEL_MASCOT_DISPLAY_NAMES[canonicalModelId],
        source: "instance",
      };
    }
  }

  return {
    harnessId: "default",
    displayLabel: "Prismux",
    source: "fallback",
  };
}

export function resolveMascotDisplayLabel(
  harnessId: string,
  catalogEntries?: ReadonlyArray<MascotCatalogEntry>,
): string {
  const modelLabel = resolveKnownModelMascotLabel(harnessId);
  if (modelLabel) {
    return modelLabel;
  }
  const canonicalId = resolveCanonicalMascotModelId(harnessId) ?? harnessId.trim().toLowerCase();
  const matched = catalogEntries?.find((entry) => entry.harnessId === canonicalId);
  if (matched?.displayName.trim()) {
    return matched.displayName.trim();
  }
  return formatFallbackHarnessLabel(harnessId);
}

/**
 * Picks which atlas model ID to draw from the installed mascot plugin catalog.
 * Normalizes legacy harness aliases and smoothly degrades to `claude` (or the first ready atlas)
 * when an entry is pending, removed (`pi`), or unknown.
 */
export function resolveMascotAtlasTarget(
  harnessId: string,
  catalogEntries: ReadonlyArray<MascotCatalogEntry>,
  defaultHarnessId = "claude",
): MascotCatalogEntry | null {
  const normalizedTarget =
    resolveCanonicalMascotModelId(harnessId) ?? harnessId.trim().toLowerCase();
  const exactReady = catalogEntries.find(
    (entry) => entry.harnessId === normalizedTarget && entry.hasAtlas,
  );
  if (exactReady) return exactReady;

  const normalizedDefault =
    resolveCanonicalMascotModelId(defaultHarnessId) ?? defaultHarnessId.trim().toLowerCase();
  const fallbackDefault = catalogEntries.find(
    (entry) => entry.harnessId === normalizedDefault && entry.hasAtlas,
  );
  if (fallbackDefault) return fallbackDefault;

  return catalogEntries.find((entry) => entry.hasAtlas) ?? null;
}

export interface EffectiveMascotSelection {
  readonly detectedHarnessId: string;
  readonly effectiveHarnessId: string;
  readonly isOverridden: boolean;
}

const OVERRIDE_HARNESS_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,48}$/;

export function normalizeMascotOverrideHarnessId(value: unknown): ModelMascotId | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed === "auto") return null;
  if (!OVERRIDE_HARNESS_ID_PATTERN.test(trimmed)) return null;
  return resolveCanonicalMascotModelId(trimmed);
}

/**
 * Applies an optional user-pinned mascot override on top of the detected model ID.
 * Legacy harness overrides normalize automatically; removed (`pi`) or unknown overrides
 * return to Auto (`isOverridden: false`).
 */
export function resolveEffectiveMascotSelection(input: {
  readonly detectedHarnessId: string;
  readonly overrideHarnessId?: string | null | undefined;
  readonly catalogEntries: ReadonlyArray<MascotCatalogEntry>;
}): EffectiveMascotSelection {
  const normalizedDetected =
    resolveCanonicalMascotModelId(input.detectedHarnessId) ?? input.detectedHarnessId;
  const normalizedOverride = normalizeMascotOverrideHarnessId(input.overrideHarnessId);
  if (normalizedOverride !== null) {
    const readyMatch = input.catalogEntries.find(
      (entry) => entry.harnessId === normalizedOverride && entry.hasAtlas,
    );
    if (readyMatch) {
      return {
        detectedHarnessId: normalizedDetected,
        effectiveHarnessId: readyMatch.harnessId,
        isOverridden: true,
      };
    }
  }

  return {
    detectedHarnessId: normalizedDetected,
    effectiveHarnessId: normalizedDetected,
    isOverridden: false,
  };
}

export function isKnownCanonicalHarnessId(value: string): value is KnownCanonicalHarnessId {
  return normalizeKnownCanonicalHarnessId(value) === value;
}
