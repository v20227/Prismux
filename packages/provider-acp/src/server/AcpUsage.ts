import {
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderTurnTokenUsage,
  type ThreadTokenUsageSnapshot,
  type TurnTokenUsage,
} from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "@prismux/effect-acp/compat";

import type { TrackedContextInjectionPayload } from "@prismux/provider-core/server/contextInjectionTracker";
import {
  toLiveTurnTimingFields,
  type TurnStepTimingSummary,
} from "@prismux/provider-core/server/turnStepTiming";

// ACP token usage accounting and context-injection enrichment, extracted from
// adapter.ts (pure computations over usage snapshots; no session/process state).

export function addAcpUsage(
  total: EffectAcpSchema.Usage | undefined,
  usage: EffectAcpSchema.Usage | null | undefined,
): EffectAcpSchema.Usage | undefined {
  if (usage == null) return total;
  if (total === undefined) return usage;
  const optional = (left: number | null | undefined, right: number | null | undefined) =>
    left == null && right == null ? {} : { value: (left ?? 0) + (right ?? 0) };
  const thought = optional(total.thoughtTokens, usage.thoughtTokens);
  const cachedRead = optional(total.cachedReadTokens, usage.cachedReadTokens);
  const cachedWrite = optional(total.cachedWriteTokens, usage.cachedWriteTokens);
  return {
    totalTokens: total.totalTokens + usage.totalTokens,
    inputTokens: total.inputTokens + usage.inputTokens,
    outputTokens: total.outputTokens + usage.outputTokens,
    ...("value" in thought ? { thoughtTokens: thought.value } : {}),
    ...("value" in cachedRead ? { cachedReadTokens: cachedRead.value } : {}),
    ...("value" in cachedWrite ? { cachedWriteTokens: cachedWrite.value } : {}),
  };
}

export function resolveAcpPromptInputTokens(
  usage: Pick<
    EffectAcpSchema.Usage,
    | "inputTokens"
    | "outputTokens"
    | "totalTokens"
    | "cachedReadTokens"
    | "cachedWriteTokens"
    | "thoughtTokens"
  >,
  geminiUsage: boolean,
): number {
  const rawInput = Math.max(0, usage.inputTokens);
  const cachedRead = Math.max(0, usage.cachedReadTokens ?? 0);
  const cachedWrite = Math.max(0, usage.cachedWriteTokens ?? 0);
  const cacheTotal = cachedRead + cachedWrite;
  if (cacheTotal === 0) return rawInput;
  const total = usage.totalTokens;
  if (Number.isFinite(total) && total > 0) {
    const output = Math.max(0, usage.outputTokens);
    const thought = Math.max(0, usage.thoughtTokens ?? 0);
    const inclusiveDiff = Math.min(
      Math.abs(total - (rawInput + output)),
      Math.abs(total - (rawInput + output + thought)),
    );
    const exclusiveDiff = Math.min(
      Math.abs(total - (rawInput + cacheTotal + output)),
      Math.abs(total - (rawInput + cacheTotal + output + thought)),
    );
    if (inclusiveDiff < exclusiveDiff) return rawInput;
    if (exclusiveDiff < inclusiveDiff) return rawInput + cacheTotal;
  }
  return geminiUsage ? rawInput + cacheTotal : rawInput;
}

export function acpPerTurnPromptUsage(
  usage: EffectAcpSchema.Usage | null | undefined,
  hasSubagents: boolean,
  terminalStatus: OrchestrationV2ProviderTurn["status"],
  geminiUsage = false,
): TurnTokenUsage {
  if (usage == null) {
    return { usageScope: "main_agent", usageStatus: "unavailable", hasSubagents };
  }
  const inputTokens = resolveAcpPromptInputTokens(usage, geminiUsage);
  const rawOutputTokens = Math.max(0, usage.outputTokens);
  const rawThoughtTokens =
    usage.thoughtTokens == null ? undefined : Math.max(0, usage.thoughtTokens);
  const totalTokens = usage.totalTokens;
  const outputExcludesThought =
    rawThoughtTokens !== undefined &&
    rawThoughtTokens > 0 &&
    Number.isFinite(totalTokens) &&
    totalTokens > 0 &&
    Math.abs(totalTokens - (inputTokens + rawOutputTokens + rawThoughtTokens)) <
      Math.abs(totalTokens - (inputTokens + rawOutputTokens));
  const outputTokens = outputExcludesThought ? rawOutputTokens + rawThoughtTokens : rawOutputTokens;
  // TurnTokenUsage contract: input includes cache read + write and reasoning
  // is a subset of output, so clamp counters that exceed their parent and
  // drop the ones the agent left unset. Cache writes are capped at whatever
  // cache reads leave of input, so the pair cannot exceed it.
  const clampSubset = (value: number | null | undefined, parent: number) =>
    value == null ? undefined : Math.min(value, parent);
  const cachedInputTokens = clampSubset(usage.cachedReadTokens, inputTokens);
  const cacheCreationTokens = clampSubset(
    usage.cachedWriteTokens,
    inputTokens - (cachedInputTokens ?? 0),
  );
  const reasoningTokens = clampSubset(rawThoughtTokens, outputTokens);
  return {
    usageScope: "main_agent",
    usageStatus: terminalStatus === "completed" ? "complete" : "partial",
    hasSubagents,
    inputTokens,
    outputTokens,
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(cacheCreationTokens === undefined ? {} : { cacheCreationTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
  };
}

export interface AcpTurnLiveTokenUsage {
  readonly contextUsedTokens?: number;
  readonly contextMaxTokens?: number;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningOutputTokens?: number;
  readonly ttftMs?: number;
  readonly decodeMs?: number;
  readonly decodedOutputTokens?: number;
  readonly durationMs?: number;
  readonly latestStepOutputTokens?: number;
  readonly latestStepDecodeMs?: number;
}

export interface AcpTurnContextInjection extends TrackedContextInjectionPayload {
  readonly nativeId?: string | undefined;
  readonly timestampMs?: number | undefined;
}

export interface AcpNativeSubagentUsageSnapshot {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationTokens?: number;
  readonly models?: ReadonlyArray<string>;
  readonly childCount?: number;
}

export function asNonNegUsageInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

export function readUsageCounter(
  source: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): number | undefined {
  for (const key of keys) {
    const parsed = asNonNegUsageInt(source[key]);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

export function extractAcpUsageUpdateCounters(
  rawUpdate: unknown,
  geminiUsage: boolean,
): AcpTurnLiveTokenUsage | undefined {
  if (typeof rawUpdate !== "object" || rawUpdate === null || Array.isArray(rawUpdate)) {
    return undefined;
  }
  const updateRecord = rawUpdate as Record<string, unknown>;
  const metaRecord =
    typeof updateRecord._meta === "object" && updateRecord._meta !== null
      ? (updateRecord._meta as Record<string, unknown>)
      : undefined;
  const candidate =
    (typeof metaRecord?.usage === "object" && metaRecord.usage !== null
      ? (metaRecord.usage as Record<string, unknown>)
      : undefined) ??
    (typeof updateRecord.usage === "object" && updateRecord.usage !== null
      ? (updateRecord.usage as Record<string, unknown>)
      : undefined) ??
    updateRecord;

  const rawInput = readUsageCounter(candidate, [
    "inputTokens",
    "input_tokens",
    "promptTokens",
    "prompt_tokens",
    "promptTokenCount",
    "prompt_token_count",
  ]);
  const promptTokensDetails =
    typeof candidate.promptTokensDetails === "object" && candidate.promptTokensDetails !== null
      ? (candidate.promptTokensDetails as Record<string, unknown>)
      : typeof candidate.prompt_tokens_details === "object" &&
          candidate.prompt_tokens_details !== null
        ? (candidate.prompt_tokens_details as Record<string, unknown>)
        : typeof candidate.inputTokensDetails === "object" && candidate.inputTokensDetails !== null
          ? (candidate.inputTokensDetails as Record<string, unknown>)
          : typeof candidate.input_tokens_details === "object" &&
              candidate.input_tokens_details !== null
            ? (candidate.input_tokens_details as Record<string, unknown>)
            : undefined;
  const rawCachedRead =
    readUsageCounter(candidate, [
      "cachedReadTokens",
      "cachedInputTokens",
      "cacheReadTokens",
      "cachedContentTokenCount",
      "cached_read_tokens",
      "cached_input_tokens",
      "cache_read_input_tokens",
      "cached_content_token_count",
    ]) ??
    (promptTokensDetails === undefined
      ? undefined
      : readUsageCounter(promptTokensDetails, ["cachedTokens", "cached_tokens"]));
  const rawCachedWrite = readUsageCounter(candidate, [
    "cachedWriteTokens",
    "cacheCreationTokens",
    "cacheWriteTokens",
    "cached_write_tokens",
    "cache_creation_tokens",
    "cache_creation_input_tokens",
  ]);
  const rawOutput = readUsageCounter(candidate, [
    "outputTokens",
    "output_tokens",
    "completionTokens",
    "completion_tokens",
    "candidatesTokenCount",
    "candidates_token_count",
  ]);
  const rawThought = readUsageCounter(candidate, [
    "thoughtTokens",
    "thoughtsTokenCount",
    "thoughts_token_count",
    "thinkingTokens",
    "thinking_tokens",
    "reasoningTokens",
    "reasoningOutputTokens",
    "reasoning_tokens",
  ]);
  const rawTotal = readUsageCounter(candidate, [
    "totalTokens",
    "total_tokens",
    "totalTokenCount",
    "total_token_count",
  ]);

  const hasDirectional =
    (rawInput ?? 0) > 0 ||
    (rawCachedRead ?? 0) > 0 ||
    (rawCachedWrite ?? 0) > 0 ||
    (rawOutput ?? 0) > 0 ||
    (rawThought ?? 0) > 0;
  if (!hasDirectional) return undefined;

  const inputTokens = resolveAcpPromptInputTokens(
    {
      inputTokens: rawInput ?? 0,
      outputTokens: rawOutput ?? 0,
      totalTokens: rawTotal ?? 0,
      ...(rawCachedRead === undefined ? {} : { cachedReadTokens: rawCachedRead }),
      ...(rawCachedWrite === undefined ? {} : { cachedWriteTokens: rawCachedWrite }),
      ...(rawThought === undefined ? {} : { thoughtTokens: rawThought }),
    },
    geminiUsage,
  );
  const baseOutput = rawOutput ?? 0;
  const outputExcludesThought =
    rawThought !== undefined &&
    rawThought > 0 &&
    rawTotal !== undefined &&
    rawTotal > 0 &&
    Math.abs(rawTotal - (inputTokens + baseOutput + rawThought)) <
      Math.abs(rawTotal - (inputTokens + baseOutput));
  const outputTokens = outputExcludesThought ? baseOutput + rawThought : baseOutput;
  const cachedInputTokens =
    rawCachedRead === undefined ? undefined : Math.min(rawCachedRead, inputTokens);
  const cacheCreationTokens =
    rawCachedWrite === undefined
      ? undefined
      : Math.min(rawCachedWrite, Math.max(0, inputTokens - (cachedInputTokens ?? 0)));
  const reasoningOutputTokens =
    rawThought === undefined ? undefined : Math.min(rawThought, outputTokens);

  return {
    inputTokens,
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(cacheCreationTokens === undefined ? {} : { cacheCreationTokens }),
    outputTokens,
    ...(reasoningOutputTokens === undefined ? {} : { reasoningOutputTokens }),
  };
}

export interface AcpTurnUsageSample {
  readonly usage?: TurnTokenUsage;
  readonly liveTokenUsage?: AcpTurnLiveTokenUsage;
  readonly models?: ReadonlyArray<string>;
  readonly contextInjections?: ReadonlyArray<AcpTurnContextInjection>;
}

export interface AcpTurnLiveStatus {
  readonly changed?: boolean;
  readonly retry?: {
    readonly seq: number;
    readonly attempt?: number;
    readonly maxAttempts?: number;
    readonly delayMs?: number;
    readonly message: string;
  };
  readonly terminalError?: {
    readonly seq: number;
    readonly status: string;
    readonly message: string;
  };
}

export interface AcpTurnUsageWatcher {
  readonly sampleLive: () => Effect.Effect<AcpTurnUsageSample | undefined>;
  readonly pollLiveStatus?: () => Effect.Effect<AcpTurnLiveStatus | undefined>;
  readonly readContextInjections?: () => Effect.Effect<ReadonlyArray<AcpTurnContextInjection>>;
  readonly collectFinal: () => Effect.Effect<AcpTurnUsageSample | undefined>;
}

export function buildAcpProviderTurnTokenUsage(input: {
  readonly contextUsage: ThreadTokenUsageSnapshot | null | undefined;
  readonly sample: AcpTurnUsageSample | undefined;
  readonly updatedAt: string;
  readonly preferSampleContextUsed?: boolean;
}): OrchestrationV2ProviderTurnTokenUsage | undefined {
  const live = input.sample?.liveTokenUsage;
  const ctx = input.contextUsage;
  if (live === undefined && ctx == null) return undefined;
  const sampleContextUsed =
    live?.contextUsedTokens !== undefined &&
    Number.isFinite(live.contextUsedTokens) &&
    live.contextUsedTokens >= 0
      ? Math.trunc(live.contextUsedTokens)
      : undefined;
  const maxTokens =
    ctx?.maxTokens !== undefined && Number.isFinite(ctx.maxTokens) && ctx.maxTokens > 0
      ? Math.trunc(ctx.maxTokens)
      : live?.contextMaxTokens !== undefined &&
          Number.isFinite(live.contextMaxTokens) &&
          live.contextMaxTokens > 0
        ? Math.trunc(live.contextMaxTokens)
        : undefined;
  const rawFallbackUsed =
    sampleContextUsed ??
    (live === undefined
      ? 0
      : Math.max(0, Math.trunc((live.inputTokens ?? 0) + (live.outputTokens ?? 0))));
  // Guard against multi-step cumulative turn totals spilling above the model's context window.
  const fallbackUsed =
    maxTokens !== undefined && sampleContextUsed === undefined && rawFallbackUsed > maxTokens
      ? maxTokens
      : rawFallbackUsed;
  const ctxUsed =
    ctx != null && Number.isFinite(ctx.usedTokens) && ctx.usedTokens >= 0
      ? Math.trunc(ctx.usedTokens)
      : undefined;
  const ctxOverflowsWindow =
    ctxUsed !== undefined && maxTokens !== undefined && ctxUsed > maxTokens;
  const usedTokens =
    (input.preferSampleContextUsed === true || ctxOverflowsWindow) &&
    sampleContextUsed !== undefined &&
    sampleContextUsed > 0
      ? sampleContextUsed
      : (ctxUsed ?? fallbackUsed);
  return {
    usedTokens,
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(live?.inputTokens === undefined
      ? {}
      : { inputTokens: Math.max(0, Math.trunc(live.inputTokens)) }),
    ...(live?.cachedInputTokens === undefined
      ? {}
      : { cachedInputTokens: Math.max(0, Math.trunc(live.cachedInputTokens)) }),
    ...(live?.cacheCreationTokens === undefined
      ? {}
      : { cacheCreationTokens: Math.max(0, Math.trunc(live.cacheCreationTokens)) }),
    ...(live?.outputTokens === undefined
      ? {}
      : { outputTokens: Math.max(0, Math.trunc(live.outputTokens)) }),
    ...(live?.reasoningOutputTokens === undefined
      ? {}
      : { reasoningOutputTokens: Math.max(0, Math.trunc(live.reasoningOutputTokens)) }),
    ...(live?.ttftMs !== undefined && Number.isFinite(live.ttftMs) && live.ttftMs >= 0
      ? { ttftMs: live.ttftMs }
      : {}),
    ...(live?.decodeMs !== undefined && Number.isFinite(live.decodeMs) && live.decodeMs >= 0
      ? { decodeMs: live.decodeMs }
      : {}),
    ...(live?.decodedOutputTokens !== undefined &&
    Number.isFinite(live.decodedOutputTokens) &&
    live.decodedOutputTokens >= 0
      ? { decodedOutputTokens: Math.trunc(live.decodedOutputTokens) }
      : {}),
    ...(live?.durationMs !== undefined && Number.isFinite(live.durationMs) && live.durationMs >= 0
      ? { durationMs: live.durationMs }
      : {}),
    ...(live?.latestStepOutputTokens !== undefined &&
    Number.isFinite(live.latestStepOutputTokens) &&
    live.latestStepOutputTokens >= 0
      ? { latestStepOutputTokens: Math.trunc(live.latestStepOutputTokens) }
      : {}),
    ...(live?.latestStepDecodeMs !== undefined &&
    Number.isFinite(live.latestStepDecodeMs) &&
    live.latestStepDecodeMs >= 0
      ? { latestStepDecodeMs: live.latestStepDecodeMs }
      : {}),
    updatedAt: input.updatedAt,
  };
}

export function enrichAcpContextUsage(
  base: ThreadTokenUsageSnapshot,
  live: OrchestrationV2ProviderTurnTokenUsage,
  options: { readonly updateUsedTokens?: boolean } = {},
): ThreadTokenUsageSnapshot {
  const effectiveMaxTokens =
    base.maxTokens !== undefined && Number.isFinite(base.maxTokens) && base.maxTokens > 0
      ? base.maxTokens
      : live.maxTokens !== null &&
          live.maxTokens !== undefined &&
          Number.isFinite(live.maxTokens) &&
          live.maxTokens > 0
        ? Math.trunc(live.maxTokens)
        : undefined;
  const baseOverflowsWindow =
    effectiveMaxTokens !== undefined && base.usedTokens > effectiveMaxTokens;
  const nextUsedTokens =
    (options.updateUsedTokens === true || baseOverflowsWindow) &&
    Number.isFinite(live.usedTokens) &&
    live.usedTokens > 0
      ? Math.trunc(live.usedTokens)
      : base.usedTokens;
  return {
    ...base,
    ...(effectiveMaxTokens === undefined ? {} : { maxTokens: effectiveMaxTokens }),
    usedTokens: nextUsedTokens,
    lastUsedTokens: nextUsedTokens,
    ...(live.inputTokens === undefined
      ? {}
      : { inputTokens: live.inputTokens, lastInputTokens: live.inputTokens }),
    ...(live.cachedInputTokens === undefined
      ? {}
      : {
          cachedInputTokens: live.cachedInputTokens,
          lastCachedInputTokens: live.cachedInputTokens,
        }),
    ...(live.cacheCreationTokens === undefined
      ? {}
      : {
          cacheCreationTokens: live.cacheCreationTokens,
          lastCacheCreationTokens: live.cacheCreationTokens,
        }),
    ...(live.outputTokens === undefined
      ? {}
      : { outputTokens: live.outputTokens, lastOutputTokens: live.outputTokens }),
    ...(live.reasoningOutputTokens === undefined
      ? {}
      : {
          reasoningOutputTokens: live.reasoningOutputTokens,
          lastReasoningOutputTokens: live.reasoningOutputTokens,
        }),
    ...(live.durationMs === undefined ? {} : { durationMs: Math.round(live.durationMs) }),
  };
}

export function mergeAcpContextUsageCounters(
  next: ThreadTokenUsageSnapshot,
  previous: ThreadTokenUsageSnapshot | null | undefined,
): ThreadTokenUsageSnapshot {
  if (previous == null) return next;
  return {
    ...(previous.inputTokens === undefined ? {} : { inputTokens: previous.inputTokens }),
    ...(previous.cachedInputTokens === undefined
      ? {}
      : { cachedInputTokens: previous.cachedInputTokens }),
    ...(previous.cacheCreationTokens === undefined
      ? {}
      : { cacheCreationTokens: previous.cacheCreationTokens }),
    ...(previous.outputTokens === undefined ? {} : { outputTokens: previous.outputTokens }),
    ...(previous.reasoningOutputTokens === undefined
      ? {}
      : { reasoningOutputTokens: previous.reasoningOutputTokens }),
    ...(previous.lastUsedTokens === undefined ? {} : { lastUsedTokens: previous.lastUsedTokens }),
    ...(previous.lastInputTokens === undefined
      ? {}
      : { lastInputTokens: previous.lastInputTokens }),
    ...(previous.lastCachedInputTokens === undefined
      ? {}
      : { lastCachedInputTokens: previous.lastCachedInputTokens }),
    ...(previous.lastCacheCreationTokens === undefined
      ? {}
      : { lastCacheCreationTokens: previous.lastCacheCreationTokens }),
    ...(previous.lastOutputTokens === undefined
      ? {}
      : { lastOutputTokens: previous.lastOutputTokens }),
    ...(previous.lastReasoningOutputTokens === undefined
      ? {}
      : { lastReasoningOutputTokens: previous.lastReasoningOutputTokens }),
    ...(previous.durationMs === undefined ? {} : { durationMs: previous.durationMs }),
    ...next,
  };
}

export function enrichAcpContextUsageFromTurnTokenUsage(
  base: ThreadTokenUsageSnapshot | null,
  turnUsage: TurnTokenUsage | undefined,
  options: { readonly defaultZeroCacheWhenMissing?: boolean } = {},
): ThreadTokenUsageSnapshot | null {
  if (turnUsage === undefined || turnUsage.usageStatus === "unavailable") {
    return base;
  }
  const inputTokens =
    turnUsage.inputTokens === undefined
      ? undefined
      : Math.max(0, Math.trunc(turnUsage.inputTokens));
  const outputTokens =
    turnUsage.outputTokens === undefined
      ? undefined
      : Math.max(0, Math.trunc(turnUsage.outputTokens));
  const hasMeasuredInputOrOutput = (inputTokens ?? 0) > 0 || (outputTokens ?? 0) > 0;
  if (!hasMeasuredInputOrOutput) {
    return base;
  }
  const hadCachedCounters =
    base?.lastCachedInputTokens !== undefined || base?.cachedInputTokens !== undefined;
  const hadCacheCreateCounters =
    base?.lastCacheCreationTokens !== undefined || base?.cacheCreationTokens !== undefined;
  const cachedInputTokens =
    turnUsage.cachedInputTokens !== undefined
      ? Math.max(0, Math.trunc(turnUsage.cachedInputTokens))
      : (inputTokens ?? 0) > 0 &&
          (options.defaultZeroCacheWhenMissing === true || hadCachedCounters)
        ? 0
        : undefined;
  const cacheCreationTokens =
    turnUsage.cacheCreationTokens !== undefined
      ? Math.max(0, Math.trunc(turnUsage.cacheCreationTokens))
      : (inputTokens ?? 0) > 0 &&
          (options.defaultZeroCacheWhenMissing === true || hadCacheCreateCounters)
        ? 0
        : undefined;
  const reasoningOutputTokens =
    turnUsage.reasoningTokens === undefined
      ? undefined
      : Math.max(0, Math.trunc(turnUsage.reasoningTokens));
  const durationMs =
    turnUsage.modelDurationMs !== undefined &&
    Number.isFinite(turnUsage.modelDurationMs) &&
    turnUsage.modelDurationMs >= 0
      ? Math.round(turnUsage.modelDurationMs)
      : undefined;

  const usedTokens =
    base !== null ? base.usedTokens : Math.max(0, (inputTokens ?? 0) + (outputTokens ?? 0));

  const nextBase: ThreadTokenUsageSnapshot = {
    ...(base?.totalProcessedTokens === undefined
      ? {}
      : { totalProcessedTokens: base.totalProcessedTokens }),
    ...(base?.maxTokens === undefined ? {} : { maxTokens: base.maxTokens }),
    ...(base?.toolUses === undefined ? {} : { toolUses: base.toolUses }),
    ...(base?.compactsAutomatically === undefined
      ? {}
      : { compactsAutomatically: base.compactsAutomatically }),
    ...(base?.autoCompactThreshold === undefined
      ? {}
      : { autoCompactThreshold: base.autoCompactThreshold }),
    ...(base?.cost === undefined ? {} : { cost: base.cost }),
    usedTokens,
    lastUsedTokens: usedTokens,
    ...(inputTokens === undefined ? {} : { inputTokens, lastInputTokens: inputTokens }),
    ...(cachedInputTokens === undefined
      ? {}
      : { cachedInputTokens, lastCachedInputTokens: cachedInputTokens }),
    ...(cacheCreationTokens === undefined
      ? {}
      : { cacheCreationTokens, lastCacheCreationTokens: cacheCreationTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens, lastOutputTokens: outputTokens }),
    ...(reasoningOutputTokens === undefined
      ? {}
      : { reasoningOutputTokens, lastReasoningOutputTokens: reasoningOutputTokens }),
    ...(durationMs !== undefined
      ? { durationMs }
      : base?.durationMs === undefined
        ? {}
        : { durationMs: base.durationMs }),
  };
  return nextBase;
}
