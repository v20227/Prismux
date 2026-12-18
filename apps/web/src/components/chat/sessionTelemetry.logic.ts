import type { ContextWindowSnapshot } from "@prismux/client-runtime/state/context-window";
import type { ThreadStructure } from "@prismux/client-runtime/state/models";
import type {
  OrchestrationV2ContextBreakdownBucketKey,
  OrchestrationV2ProviderTurn,
  ServerProvider,
} from "@prismux/core-contracts";
import {
  ATTACHMENT_TOKEN_ALLOWANCE,
  estimateContextTextTokens,
  estimateUnknownPayloadTokens,
  isSyntheticHostToolItem,
} from "@prismux/core-shared/contextTokens";
import type { MergedUsage } from "@prismux/core-shared/usageMerge";
import * as DateTime from "effect/DateTime";
import { useSyncExternalStore } from "react";

export { estimateContextTextTokens };

import {
  clampTtftToDuration,
  computeCacheHitRate,
  computeOutputTps,
  formatUsageModelDisplayName,
  resolveEffectiveDecodeDurationMs,
  unwrapUsageModelSlug,
  type SessionLiveTelemetrySnapshot,
  type UsageCallLogRecord,
} from "../usage/usageCallTelemetryStore";

export type TelemetryPopoverId = "stats" | "tokens" | "context";
export type ContextRingTone = "unknown" | "normal" | "warning" | "compact" | "overflow";
export type ContextBarTone = "unknown" | "normal" | "warning" | "critical";
export type TelemetryMetricScope = "session" | "none";
export type ContextBreakdownGroup = "system" | "conversation" | "tools" | "free";
export type ContextBreakdownSource =
  | "provider-categories"
  | "transcript-estimate"
  | "usage-split"
  | "total-only"
  | "empty";

export interface ContextBreakdownCategoryInput {
  readonly key?: string | undefined;
  readonly label: string;
  readonly tokens: number;
  readonly group?: ContextBreakdownGroup | undefined;
  readonly color?: string | undefined;
  readonly estimated?: boolean | undefined;
}

export interface ContextBreakdownCategory {
  readonly key: string;
  readonly label: string;
  readonly tokens: number;
  /** Percentage of `contextMaxTokens` (0..100), or null when limit is unknown. */
  readonly percent: number | null;
  readonly group: ContextBreakdownGroup;
  readonly color: string;
  readonly estimated: boolean;
}

export interface ContextBreakdownSummary {
  /** Tokens occupied by Prismux itself (Prismux instructions, Prismux MCP tools, SQLite memory recall). */
  readonly systemTokens: number;
  /** Tokens occupied by the native agent harness (base prompt, AGENTS.md/CLAUDE.md, skills, external MCP, built-in tools & tool executions). */
  readonly nativeTokens: number;
  /** Tokens in conversation messages (user, assistant, reasoning, plans, compaction/handoff summaries). */
  readonly conversationTokens: number;
}

export interface ContextVialTick {
  readonly fraction: number;
  readonly label: string;
}

export type ContextBreakdownBucketKey = OrchestrationV2ContextBreakdownBucketKey;

export interface ContextBreakdownDetailItem {
  readonly id: string;
  readonly bucket: ContextBreakdownBucketKey;
  readonly label: string;
  readonly path?: string | null | undefined;
  readonly badge?: string | null | undefined;
  readonly count?: number | undefined;
  readonly tokens: number;
  readonly percent: number | null;
  readonly color: string;
}

export interface SessionContextBreakdown {
  readonly usedTokens: number | null;
  readonly maxTokens: number | null;
  readonly remainingTokens: number | null;
  readonly usedPercent: number | null;
  readonly remainingPercent: number | null;
  readonly compactionCount: number;
  readonly source: ContextBreakdownSource;
  readonly summary: ContextBreakdownSummary;
  readonly categories: readonly ContextBreakdownCategory[];
  readonly items: readonly ContextBreakdownDetailItem[];
  readonly activeWindowTurnCount: number | null;
  readonly fullHistoryTurnCount: number | null;
  readonly hasFullHistorySummary: boolean;
}

export const CONTEXT_BREAKDOWN_COLORS: Readonly<Record<string, string>> = {
  system: "#7c3aed",
  system_prompt: "#7c3aed",
  "system-prompt": "#7c3aed",
  mcp: "#06b6d4",
  subagents: "#38bdf8",
  skills: "#10b981",
  plugins: "#10b981",
  rules: "#ec4899",
  tools: "#f97316",
  tool_calls: "#ec4899",
  reasoning: "#38bdf8",
  messages: "#3b82f6",
  cached_context: "#6366f1",
  uncached_input: "#f97316",
  output: "#10b981",
  memory: "#f59e0b",
  used: "#f59e0b",
};

const CONTEXT_BREAKDOWN_FALLBACK_PALETTE = [
  "#a855f7",
  "#8b5cf6",
  "#38bdf8",
  "#06b6d4",
  "#10b981",
  "#ec4899",
  "#f59e0b",
  "#f97316",
  "#6366f1",
] as const;

export const MAX_PUBLISHED_SESSION_DETAILS = 50;

export const MODEL_DISTRIBUTION_COLORS = [
  "#7ea18a",
  "#22c55e",
  "#38bdf8",
  "#a78bfa",
  "#f59e0b",
  "#fb7185",
  "#2dd4bf",
  "#f97316",
] as const;

const INTEGER_FORMATTER = new Intl.NumberFormat("en-US");

const TOOL_TURN_ITEM_TYPES = new Set<string>([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
]);

const NON_STEP_TURN_ITEM_TYPES = new Set<string>([
  "user_message",
  "notification",
  "system_notice",
  "checkpoint",
  "run_interrupt_request",
  "run_interrupt_result",
  "error",
]);

export interface TurnObservedTiming {
  readonly turnStartedAt: number;
  readonly firstTokenAt: number | null;
}

export interface SessionModelDistributionEntry {
  readonly modelId: string;
  readonly displayName: string;
  readonly totalTokens: number;
  readonly share: number;
  readonly percent: number;
  readonly compactTokens: string;
  readonly color: string;
}

export interface DonutSegmentGeometry {
  readonly modelId: string;
  readonly color: string;
  readonly dashArray: string;
  readonly dashOffset: number;
  readonly share: number;
}

export interface SessionTelemetryDetailSnapshot {
  readonly threadId: string;
  readonly rounds: number;
  readonly steps: number;
  readonly samples: number;
  readonly modelCallDurationMs: number | null;
  readonly toolCallDurationMs: number | null;
  readonly avgTtftMs: number | null;
  readonly ttftSampleCount: number;
  readonly sessionTps: number | null;
  readonly latestRequestTps: number | null;
  readonly textOutputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly sessionTotalTokens: number;
  readonly cacheHitRate: number | null;
  readonly subagentCount: number;
  readonly subagentTotalTokens: number;
  readonly subagentChildThreadIds: readonly string[];
  readonly measuredSubagentChildThreadIds?: readonly string[] | undefined;
  readonly subagentNativeSessionIds?: readonly string[] | undefined;
  /** Non-native (`app_owned` / `descendant`) unmeasured child IDs eligible for additive `callLogs` fallback. */
  readonly unmeasuredSubagentMatchIds?: readonly string[] | undefined;
  /** Native (`provider_native`) unmeasured child IDs whose `callLogs` overlap with parent `otherUsage` and must reconcile via `Math.max` rather than double-adding. */
  readonly unmeasuredNativeSubagentMatchIds?: readonly string[] | undefined;
  /** Native subagent token baseline already counted via parent `otherUsage` / `nativeWorkflowTokens`. */
  readonly nativeOtherUsageTokens?: number | undefined;
  /** Explicit model already credited with `nativeOtherUsageTokens` in `modelDistribution`, if any. */
  readonly nativeOtherUsageAttributedModel?: string | null | undefined;
  readonly subagentUncachedInputTokens?: number | undefined;
  readonly subagentCachedInputTokens?: number | undefined;
  readonly subagentCacheCreationTokens?: number | undefined;
  readonly subagentOutputTokens?: number | undefined;
  readonly aggregatedTaskTotalTokens: number;
  readonly modelDistribution: readonly SessionModelDistributionEntry[];
  readonly distinctSampledModels: readonly string[];
  readonly latestSampledModelId: string | null;
  readonly latestSampledModelDisplayName: string | null;
  readonly compactionCount: number;
  readonly latestCompletedCompactionKey?: string | null | undefined;
  readonly hasPostCompactionContextReset?: boolean | undefined;
  readonly contextBreakdown: SessionContextBreakdown;
  readonly updatedAt: number;
}

export interface ResolvedTelemetryDisplay {
  // Core trigger metrics (strictly active-session scoped — never global fallback)
  readonly tps: number | null;
  readonly tpsScope: TelemetryMetricScope;
  readonly ttftMs: number | null;
  readonly totalTokens: number;
  readonly tokensScope: TelemetryMetricScope;
  readonly cacheHitRate: number | null;
  readonly contextPercent: number | null;
  readonly contextUsedTokens: number | null;
  readonly contextMaxTokens: number | null;
  readonly contextTone: ContextRingTone;
  readonly contextBarTone: ContextBarTone;
  readonly active: boolean;

  // Popover 1: Session stats (图 6)
  readonly rounds: number;
  readonly steps: number;
  readonly samples: number;
  readonly modelCallDurationMs: number | null;
  readonly toolCallDurationMs: number | null;
  readonly avgTtftMs: number | null;
  readonly sessionTps: number | null;
  readonly latestRequestTps: number | null;
  readonly textOutputTokens: number;
  readonly reasoningOutputTokens: number;

  // Popover 2: Token usage (图 7)
  /** Uncached prompt input tokens (including cache write tokens so uncached + cached + output = total). */
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly aggregatedTaskTotalTokens: number;
  readonly subagentCount: number;
  readonly subagentTotalTokens: number;
  readonly modelDistribution: readonly SessionModelDistributionEntry[];
  readonly globalTodayTokens: number;
  readonly globalMonthTokens: number;

  // Popover 3: Context window (Liquid vial + breakdown)
  readonly sampledModelDisplayName: string | null;
  readonly primaryEntrypointId: string | null;
  readonly distinctSampledModelCount: number;
  readonly hasMultipleSampledModels: boolean;
  readonly compactionCount: number;
  readonly latestCompletedCompactionKey: string | null;
  readonly contextBreakdown: SessionContextBreakdown;
}

export type SessionProjectionLike = Partial<
  Pick<
    ThreadStructure,
    | "thread"
    | "providerThreads"
    | "runs"
    | "nodes"
    | "subagents"
    | "providerTurns"
    | "turnItems"
    | "visibleTurnItems"
    | "messages"
    | "contextBreakdownSummary"
  >
>;

export interface SubagentThreadTelemetryInput {
  readonly threadId: string;
  readonly parentThreadId?: string | null | undefined;
  readonly rootThreadId?: string | null | undefined;
  readonly creationSource?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly provider?: string | null | undefined;
  readonly projection?: SessionProjectionLike | null | undefined;
}

export interface DeriveSessionTelemetryDetailInput {
  readonly threadId: string;
  readonly serverProjection: SessionProjectionLike | null;
  readonly activeContextWindow: ContextWindowSnapshot | null;
  readonly providerStatuses?: readonly ServerProvider[] | undefined;
  readonly activeProvider?: string | null | undefined;
  readonly activeModel?: string | null | undefined;
  readonly turnTimingsById?: ReadonlyMap<string, TurnObservedTiming> | undefined;
  readonly activeLiveTps?: number | null | undefined;
  readonly activeLiveTtftMs?: number | null | undefined;
  readonly contextBreakdownCategories?: readonly ContextBreakdownCategoryInput[] | undefined;
  /** Descendant child threads (Swarm / MCP / server / provider / ACP child threads, multi-level recursive). */
  readonly descendantThreads?: readonly SubagentThreadTelemetryInput[] | undefined;
  readonly now?: number | undefined;
}

export interface SessionTelemetryDisplayInput {
  readonly threadId?: string | null | undefined;
  readonly detail?: SessionTelemetryDetailSnapshot | null | undefined;
  readonly live?: SessionLiveTelemetrySnapshot | null | undefined;
  readonly contextWindow?: ContextWindowSnapshot | null | undefined;
  readonly callLogs?: readonly UsageCallLogRecord[] | undefined;
  readonly mergedUsage?:
    | Pick<
        MergedUsage,
        | "totalTokens"
        | "uncachedInputTokens"
        | "cachedInputTokens"
        | "cacheCreationTokens"
        | "daily"
      >
    | null
    | undefined;
  readonly todayDay?: string | null | undefined;
  readonly providerStatuses?: readonly ServerProvider[] | undefined;
  readonly selectedModelId?: string | null | undefined;
  readonly selectedProvider?: string | null | undefined;
}

export type TurnCacheMissReasonKind =
  | "initial_warmup"
  | "model_or_tier_switched"
  | "ttl_expired"
  | "ttl_possible_expiry"
  | "short_gap_miss";

export interface TurnCacheMissDiagnosis {
  readonly kind: TurnCacheMissReasonKind;
  readonly gapMinutes: number | null;
  readonly tone: "muted" | "warning";
}

export interface DiagnoseTurnCacheMissInput {
  readonly cachedInputTokens: number;
  readonly uncachedInputTokens: number;
  readonly isFirstTurn: boolean;
  readonly modelOrTierChanged: boolean;
  readonly turnStartedAtMs: number | null;
  readonly prevTurnCompletedAtMs: number | null;
}

const CACHE_MISS_SHORT_GAP_MAX_MINUTES = 5;
const CACHE_MISS_TTL_EXPIRED_MIN_MINUTES = 10;

/**
 * Attributes a zero-cache-hit turn (`cachedInputTokens === 0 && uncachedInputTokens > 0`)
 * so users can immediately distinguish natural warm-up, model/tier switches, upstream TTL
 * expiration, and genuine short-gap misses (possible prefix drift).
 */
export function diagnoseTurnCacheMiss(
  input: DiagnoseTurnCacheMissInput,
): TurnCacheMissDiagnosis | null {
  if (input.cachedInputTokens > 0 || input.uncachedInputTokens <= 0) {
    return null;
  }
  if (input.isFirstTurn) {
    return { kind: "initial_warmup", gapMinutes: null, tone: "muted" };
  }
  if (input.modelOrTierChanged) {
    return { kind: "model_or_tier_switched", gapMinutes: null, tone: "muted" };
  }
  if (
    input.turnStartedAtMs === null ||
    input.prevTurnCompletedAtMs === null ||
    !Number.isFinite(input.turnStartedAtMs) ||
    !Number.isFinite(input.prevTurnCompletedAtMs)
  ) {
    return null;
  }
  const gapMs = Math.max(0, input.turnStartedAtMs - input.prevTurnCompletedAtMs);
  const gapMinutes = gapMs / 60_000;
  if (gapMinutes >= CACHE_MISS_TTL_EXPIRED_MIN_MINUTES) {
    return {
      kind: "ttl_expired",
      gapMinutes: Math.max(CACHE_MISS_TTL_EXPIRED_MIN_MINUTES, Math.round(gapMinutes)),
      tone: "muted",
    };
  }
  if (gapMinutes <= CACHE_MISS_SHORT_GAP_MAX_MINUTES) {
    return {
      kind: "short_gap_miss",
      gapMinutes: Math.max(0, Math.round(gapMinutes)),
      tone: "warning",
    };
  }
  return {
    kind: "ttl_possible_expiry",
    gapMinutes: Math.max(
      CACHE_MISS_SHORT_GAP_MAX_MINUTES,
      Math.min(CACHE_MISS_TTL_EXPIRED_MIN_MINUTES - 1, Math.round(gapMinutes)),
    ),
    tone: "muted",
  };
}

export function nonNegInt(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function parseTelemetryTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  if (value !== null && typeof value === "object" && DateTime.isDateTime(value)) {
    const epoch = DateTime.toEpochMillis(value);
    return Number.isFinite(epoch) && epoch > 0 ? epoch : null;
  }
  return null;
}

export function formatIntegerTokens(tokens: number | null | undefined): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) {
    return "0";
  }
  return INTEGER_FORMATTER.format(Math.round(tokens));
}

/**
 * Compact uppercase token readout matching Popover 2 & Popover 3 figures:
 * e.g. `132.4K`, `512K`, `189.9M`, `53.8M`, `397.6M`, `3.3B`.
 */
export function formatCompactPopoverTokens(tokens: number | null | undefined): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) {
    return "0";
  }
  if (tokens < 1_000) {
    return String(Math.round(tokens));
  }
  if (tokens < 999_950) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (tokens < 999_950_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  return `${(tokens / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
}

/**
 * Formats token counts for the liquid vial readout and breakdown list:
 * e.g. `139`, `3.75k`, `10.4k`, `318.1k`, `512.0k`, `1.0M`.
 */
export function formatContextBreakdownTokens(tokens: number | null | undefined): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) {
    return "0";
  }
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m >= 10 ? m.toFixed(1) : m.toFixed(2).replace(/0$/, "")}M`;
  }
  if (tokens >= 10_000) {
    return `${(tokens / 1_000).toFixed(1)}k`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(2)}k`;
  }
  return String(Math.round(tokens));
}

/**
 * Computes graduated 25% / 50% / 75% tick labels for the vertical liquid-tube gauge.
 * Recognizes standard binary/decimal context window capacities (512k, 1M, 256k, 200k, 128k).
 */
export function computeContextVialTicks(
  maxTokens: number | null | undefined,
): readonly ContextVialTick[] {
  const fractions = [0.25, 0.5, 0.75] as const;
  if (typeof maxTokens !== "number" || !Number.isFinite(maxTokens) || maxTokens <= 0) {
    return fractions.map((fraction) => ({
      fraction,
      label: `${Math.round(fraction * 100)}%`,
    }));
  }
  if (maxTokens === 524_288 || maxTokens === 512_000) {
    return [
      { fraction: 0.25, label: "128k" },
      { fraction: 0.5, label: "256k" },
      { fraction: 0.75, label: "384k" },
    ];
  }
  if (maxTokens === 1_048_576 || maxTokens === 1_000_000) {
    return [
      { fraction: 0.25, label: "250k" },
      { fraction: 0.5, label: "500k" },
      { fraction: 0.75, label: "750k" },
    ];
  }
  if (maxTokens === 262_144 || maxTokens === 256_000) {
    return [
      { fraction: 0.25, label: "64k" },
      { fraction: 0.5, label: "128k" },
      { fraction: 0.75, label: "192k" },
    ];
  }
  if (maxTokens === 131_072 || maxTokens === 128_000) {
    return [
      { fraction: 0.25, label: "32k" },
      { fraction: 0.5, label: "64k" },
      { fraction: 0.75, label: "96k" },
    ];
  }
  return fractions.map((fraction) => {
    const val = maxTokens * fraction;
    if (val >= 1_000_000) {
      const m = val / 1_000_000;
      return { fraction, label: `${m.toFixed(1).replace(/\.0$/, "")}M` };
    }
    if (val >= 1_000) {
      return { fraction, label: `${Math.round(val / 1_000)}k` };
    }
    return { fraction, label: String(Math.round(val)) };
  });
}

/** Occupancy tiers for the inline pill: <50% normal, 50-79% warning, 80-100% compact, >100% overflow. */
export function resolveContextRingTone(contextPercent: number | null | undefined): ContextRingTone {
  if (
    typeof contextPercent !== "number" ||
    !Number.isFinite(contextPercent) ||
    contextPercent < 0
  ) {
    return "unknown";
  }
  if (contextPercent > 100) return "overflow";
  if (contextPercent >= 80) return "compact";
  if (contextPercent >= 50) return "warning";
  return "normal";
}

/**
 * Classifies the Popover 3 liquid tube & bar occupancy tier:
 * - `< 50%`     → healthy emerald/green (`normal`)
 * - `50%–79.9%` → warning amber/gold (`warning`)
 * - `>= 80%`    → critical rose/red (`critical`)
 */
export function resolveContextBarTone(contextPercent: number | null | undefined): ContextBarTone {
  if (
    typeof contextPercent !== "number" ||
    !Number.isFinite(contextPercent) ||
    contextPercent < 0
  ) {
    return "unknown";
  }
  if (contextPercent >= 80) return "critical";
  if (contextPercent >= 50) return "warning";
  return "normal";
}

export function transitionTelemetryPopover(
  current: TelemetryPopoverId | null,
  target: TelemetryPopoverId,
  nextOpen: boolean,
): TelemetryPopoverId | null {
  if (nextOpen) {
    return target;
  }
  return current === target ? null : current;
}

export function resolveModelDisplayName(
  rawModelId: string | null | undefined,
  providerStatuses?: readonly ServerProvider[] | undefined,
  preferredProvider?: string | null | undefined,
): string | null {
  const trimmed = rawModelId?.trim();
  if (!trimmed || trimmed === "unknown") return null;
  const formatted = formatUsageModelDisplayName(trimmed, providerStatuses, preferredProvider);
  return formatted && formatted !== "unknown" ? formatted : null;
}

export function mergeTimeIntervals(
  intervals: readonly (readonly [number, number])[],
): readonly (readonly [number, number])[] {
  const valid = intervals
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (valid.length === 0) return [];
  const merged: Array<[number, number]> = [[valid[0]![0], valid[0]![1]]];
  for (let i = 1; i < valid.length; i += 1) {
    const [start, end] = valid[i]!;
    const last = merged[merged.length - 1]!;
    if (start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

export function sumIntervalMs(intervals: readonly (readonly [number, number])[]): number {
  let sum = 0;
  for (const [start, end] of intervals) {
    if (end > start) sum += end - start;
  }
  return sum;
}

function overlapDurationMs(
  a: readonly (readonly [number, number])[],
  b: readonly (readonly [number, number])[],
): number {
  let i = 0;
  let j = 0;
  let total = 0;
  while (i < a.length && j < b.length) {
    const [aStart, aEnd] = a[i]!;
    const [bStart, bEnd] = b[j]!;
    const start = Math.max(aStart, bStart);
    const end = Math.min(aEnd, bEnd);
    if (end > start) total += end - start;
    if (aEnd < bEnd) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return total;
}

/**
 * Allocates integer percentages summing to 100 using largest-remainder rounding.
 */
export function allocateRoundedPercentages(values: readonly number[]): readonly number[] {
  const total = values.reduce((acc, v) => acc + Math.max(0, v), 0);
  if (total <= 0 || values.length === 0) {
    return values.map(() => 0);
  }
  const exact = values.map((v) => (Math.max(0, v) / total) * 100);
  const floors = exact.map((p) => Math.floor(p));
  let remaining = 100 - floors.reduce((acc, f) => acc + f, 0);
  const order = exact
    .map((p, index) => ({ index, remainder: p - floors[index]! }))
    .toSorted((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let i = 0; i < order.length && remaining > 0; i += 1) {
    floors[order[i]!.index]! += 1;
    remaining -= 1;
  }
  return floors;
}

export function buildModelDistribution(
  tokensByModel: ReadonlyMap<string, number>,
  providerStatuses?: readonly ServerProvider[] | undefined,
  preferredProvider?: string | null | undefined,
): readonly SessionModelDistributionEntry[] {
  const sorted = [...tokensByModel.entries()]
    .filter(([modelId, tokens]) => modelId.trim().length > 0 && tokens > 0)
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  if (sorted.length === 0) return [];
  const total = sorted.reduce((acc, [, tokens]) => acc + tokens, 0);
  const percentages = allocateRoundedPercentages(sorted.map(([, tokens]) => tokens));

  return sorted.map(([modelId, tokens], index) => ({
    modelId,
    displayName: resolveModelDisplayName(modelId, providerStatuses, preferredProvider) ?? modelId,
    totalTokens: tokens,
    share: total > 0 ? tokens / total : 0,
    percent: percentages[index] ?? 0,
    compactTokens: formatCompactPopoverTokens(tokens),
    color: MODEL_DISTRIBUTION_COLORS[index % MODEL_DISTRIBUTION_COLORS.length]!,
  }));
}

export function computeDonutSegments(
  models: readonly Pick<SessionModelDistributionEntry, "modelId" | "color" | "share">[],
  radius: number,
): readonly DonutSegmentGeometry[] {
  const circumference = 2 * Math.PI * radius;
  const active = models.filter((m) => Number.isFinite(m.share) && m.share > 0);
  if (active.length === 0) return [];

  let cumulativeLength = 0;
  return active.map((entry) => {
    const clampedShare = Math.min(1, Math.max(0, entry.share));
    const segmentLength = clampedShare * circumference;
    const dashOffset = -cumulativeLength;
    cumulativeLength += segmentLength;
    return {
      modelId: entry.modelId,
      color: entry.color,
      dashArray: `${segmentLength} ${Math.max(0, circumference - segmentLength)}`,
      dashOffset,
      share: clampedShare,
    };
  });
}

export interface ExtractedTurnUsageDetail {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly totalTokens: number;
  readonly otherUsageTokens: number;
  readonly hasSubagents: boolean;
  readonly reportedModels: readonly string[];
  readonly hasMeasuredTokens: boolean;
  readonly ttftMs: number | null;
  readonly decodeMs: number | null;
  readonly decodedOutputTokens: number | null;
  readonly modelDurationMs: number | null;
  readonly latestStepOutputTokens: number | null;
  readonly latestStepDecodeMs: number | null;
}

function nonNegFiniteNullable(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function posFiniteNullable(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Splits canonical inclusive `inputTokens` into disjoint `(uncached, cached, cacheCreate)`
 * subsets using strict inclusive clamping (`cached + cacheCreate <= inputTokens`).
 */
export function splitPromptInputTokens(
  rawInput: number,
  cached: number,
  cacheCreate: number,
): { readonly uncached: number; readonly cached: number; readonly cacheCreate: number } {
  const safeInput = nonNegInt(rawInput);
  const safeCached = nonNegInt(cached);
  const safeCreate = nonNegInt(cacheCreate);
  if (safeInput === 0) {
    return { uncached: 0, cached: safeCached, cacheCreate: safeCreate };
  }
  const clampedCached = Math.min(safeCached, safeInput);
  const clampedCreate = Math.min(safeCreate, Math.max(0, safeInput - clampedCached));
  return {
    uncached: Math.max(0, safeInput - clampedCached - clampedCreate),
    cached: clampedCached,
    cacheCreate: clampedCreate,
  };
}

export function extractTurnUsageDetail(
  turn:
    | Pick<OrchestrationV2ProviderTurn, "turnTokenUsage" | "tokenUsage" | "model">
    | null
    | undefined,
): ExtractedTurnUsageDetail {
  if (!turn) {
    return {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      otherUsageTokens: 0,
      hasSubagents: false,
      reportedModels: [],
      hasMeasuredTokens: false,
      ttftMs: null,
      decodeMs: null,
      decodedOutputTokens: null,
      modelDurationMs: null,
      latestStepOutputTokens: null,
      latestStepDecodeMs: null,
    };
  }

  const finalUsage = turn.turnTokenUsage;
  const usableFinalUsage =
    finalUsage && finalUsage.usageStatus !== "unavailable" ? finalUsage : undefined;
  const liveUsage = turn.tokenUsage;
  const reportedModels: string[] = [];
  if (Array.isArray(finalUsage?.models)) {
    for (const m of finalUsage.models) {
      const cleaned = unwrapUsageModelSlug(m);
      if (cleaned && !reportedModels.includes(cleaned)) reportedModels.push(cleaned);
    }
  }
  const turnModel = turn.model ? unwrapUsageModelSlug(turn.model) : "";
  if (turnModel && !reportedModels.includes(turnModel)) {
    reportedModels.unshift(turnModel);
  }

  const modelDurationMs = nonNegFiniteNullable(
    usableFinalUsage?.modelDurationMs ?? liveUsage?.durationMs,
  );
  const ttftMs = clampTtftToDuration(
    usableFinalUsage?.ttftMs ?? liveUsage?.ttftMs,
    modelDurationMs,
  );
  const decodeMs = posFiniteNullable(usableFinalUsage?.decodeMs ?? liveUsage?.decodeMs);
  const decodedOutputTokens = posFiniteNullable(
    usableFinalUsage?.decodedOutputTokens ?? liveUsage?.decodedOutputTokens,
  );
  const latestStepOutputTokens = posFiniteNullable(
    usableFinalUsage?.latestStepOutputTokens ?? liveUsage?.latestStepOutputTokens,
  );
  const latestStepDecodeMs = posFiniteNullable(
    usableFinalUsage?.latestStepDecodeMs ?? liveUsage?.latestStepDecodeMs,
  );

  const otherUsageTokens = finalUsage?.otherUsage
    ? nonNegInt(finalUsage.otherUsage.inputTokens) + nonNegInt(finalUsage.otherUsage.outputTokens)
    : 0;
  const hasSubagents = finalUsage?.hasSubagents === true || otherUsageTokens > 0;

  if (usableFinalUsage) {
    const split = splitPromptInputTokens(
      nonNegInt(usableFinalUsage.inputTokens),
      nonNegInt(usableFinalUsage.cachedInputTokens),
      nonNegInt(usableFinalUsage.cacheCreationTokens),
    );
    const output = nonNegInt(usableFinalUsage.outputTokens);
    const reasoning = Math.min(
      output,
      nonNegInt(usableFinalUsage.reasoningTokens ?? liveUsage?.reasoningOutputTokens),
    );
    const total = split.uncached + split.cached + split.cacheCreate + output;
    if (total > 0) {
      return {
        uncachedInputTokens: split.uncached,
        cachedInputTokens: split.cached,
        cacheCreationTokens: split.cacheCreate,
        outputTokens: output,
        reasoningTokens: reasoning,
        totalTokens: total,
        otherUsageTokens,
        hasSubagents,
        reportedModels,
        hasMeasuredTokens: true,
        ttftMs,
        decodeMs,
        decodedOutputTokens,
        modelDurationMs,
        latestStepOutputTokens,
        latestStepDecodeMs,
      };
    }
  }

  if (liveUsage) {
    const cached = nonNegInt(liveUsage.cachedInputTokens);
    const cacheCreate = nonNegInt(liveUsage.cacheCreationTokens);
    const rawInput = nonNegInt(liveUsage.inputTokens);
    const output = nonNegInt(liveUsage.outputTokens);
    if (rawInput + cached + cacheCreate + output > 0) {
      const split = splitPromptInputTokens(rawInput, cached, cacheCreate);
      const reasoning = Math.min(output, nonNegInt(liveUsage.reasoningOutputTokens));
      const total = split.uncached + split.cached + split.cacheCreate + output;
      if (total > 0) {
        return {
          uncachedInputTokens: split.uncached,
          cachedInputTokens: split.cached,
          cacheCreationTokens: split.cacheCreate,
          outputTokens: output,
          reasoningTokens: reasoning,
          totalTokens: total,
          otherUsageTokens,
          hasSubagents,
          reportedModels,
          hasMeasuredTokens: true,
          ttftMs,
          decodeMs,
          decodedOutputTokens,
          modelDurationMs,
          latestStepOutputTokens,
          latestStepDecodeMs,
        };
      }
    }
  }

  return {
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    otherUsageTokens,
    hasSubagents,
    reportedModels,
    hasMeasuredTokens: false,
    ttftMs,
    decodeMs,
    decodedOutputTokens,
    modelDurationMs,
    latestStepOutputTokens,
    latestStepDecodeMs,
  };
}

function normalizeBreakdownCategoryKey(
  rawKey: string | undefined,
  label: string,
  index: number,
): string {
  const src = (rawKey || label || "").trim().toLowerCase();
  if (!src) return `category-${index}`;
  if (src === "free" || src.includes("remain") || src.includes("剩余")) return "free";
  if (src === "system_prompt") return "system_prompt";
  if (src === "system-prompt" || src.includes("system prompt")) return "system-prompt";
  if (src.includes("system")) return "system";
  if (src.includes("mcp")) return "mcp";
  if (src.includes("subagent")) return "subagents";
  if (src === "skills" || src.includes("skill")) return "skills";
  if (src.includes("plugin")) return "plugins";
  if (src.includes("rule")) return "rules";
  if (
    src === "tool_calls" ||
    src === "tool-calls" ||
    src.includes("tool output") ||
    src.includes("tool call") ||
    src.includes("工具调用")
  ) {
    return "tool_calls";
  }
  if (src === "tools" || src.includes("tool")) return "tools";
  if (src.includes("think") || src.includes("reason")) return "reasoning";
  if (src.includes("message") || src.includes("chat")) return "messages";
  if (src.includes("memory") || src.includes("artifact")) return "memory";
  return src.replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || `category-${index}`;
}

function classifyBreakdownGroup(key: string, label: string): ContextBreakdownGroup {
  if (key === "free") return "free";
  const normalized = `${key} ${label}`.toLowerCase();
  if (key === "tool_calls" || /tool_calls|tool.?call|tool.?output/.test(normalized)) {
    return "conversation";
  }
  if (/system|skill|rule|plugin|prompt|cached_context|memory/.test(normalized)) {
    return "system";
  }
  if (/tool|mcp|function/.test(normalized)) {
    return "tools";
  }
  return "conversation";
}

function resolveBreakdownColor(key: string, index: number, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  if (key === "free") return "var(--pmx-context-free-swatch, rgba(148, 163, 184, 0.35))";
  return (
    CONTEXT_BREAKDOWN_COLORS[key] ??
    CONTEXT_BREAKDOWN_FALLBACK_PALETTE[index % CONTEXT_BREAKDOWN_FALLBACK_PALETTE.length]!
  );
}

/**
 * Apportions `targetTotal` integers across `weights` via largest-remainder rounding
 * so the returned array sums to `targetTotal` exactly (zero drift, zero fabricated tokens).
 */
export function apportionTokensLargestRemainder(
  weights: readonly number[],
  targetTotal: number,
): readonly number[] {
  const safeTarget = Math.max(0, Math.round(targetTotal));
  if (weights.length === 0) return [];
  if (safeTarget === 0) return weights.map(() => 0);
  const weightSum = weights.reduce((acc, w) => acc + Math.max(0, w), 0);
  if (weightSum <= 0) return weights.map(() => 0);

  const exact = weights.map((w) => (Math.max(0, w) / weightSum) * safeTarget);
  const floors = exact.map((v) => Math.floor(v));
  let remainder = safeTarget - floors.reduce((acc, f) => acc + f, 0);
  const order = exact
    .map((v, index) => ({ index, frac: v - floors[index]! }))
    .toSorted((a, b) => b.frac - a.frac || a.index - b.index);
  for (let i = 0; i < order.length && remainder > 0; i += 1) {
    floors[order[i]!.index]! += 1;
    remainder -= 1;
  }
  return floors;
}

function extractProviderContextCategories(
  contextWindow: ContextWindowSnapshot | null | undefined,
  explicit?: readonly ContextBreakdownCategoryInput[] | undefined,
): readonly ContextBreakdownCategoryInput[] {
  if (Array.isArray(explicit) && explicit.length > 0) {
    return explicit;
  }
  if (!contextWindow || typeof contextWindow !== "object") return [];
  const raw = contextWindow as unknown as {
    readonly categories?: unknown;
    readonly breakdown?: unknown;
  };
  const candidate = Array.isArray(raw.categories)
    ? raw.categories
    : Array.isArray(raw.breakdown)
      ? raw.breakdown
      : null;
  if (!candidate) return [];
  const parsed: ContextBreakdownCategoryInput[] = [];
  for (const item of candidate) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const tokens = typeof rec.tokens === "number" && Number.isFinite(rec.tokens) ? rec.tokens : 0;
    const label =
      typeof rec.label === "string" ? rec.label : typeof rec.key === "string" ? rec.key : "";
    if (!label || tokens <= 0) continue;
    parsed.push({
      key: typeof rec.key === "string" ? rec.key : undefined,
      label,
      tokens,
      group:
        rec.group === "system" ||
        rec.group === "conversation" ||
        rec.group === "tools" ||
        rec.group === "free"
          ? rec.group
          : undefined,
      color: typeof rec.color === "string" ? rec.color : undefined,
      estimated: typeof rec.estimated === "boolean" ? rec.estimated : undefined,
    });
  }
  return parsed;
}

function isPrismuxOriginDetailItem(item: {
  readonly id: string;
  readonly bucket: ContextBreakdownBucketKey;
  readonly label: string;
  readonly badge?: string | null | undefined;
}): boolean {
  if (item.bucket === "system_prompt") {
    const idLower = item.id.toLowerCase();
    return (
      item.badge === "prismux" ||
      idLower.includes("prismux-instructions") ||
      idLower.includes("chief-supervisor-context")
    );
  }
  if (item.bucket === "mcp") {
    const idLower = item.id.toLowerCase();
    const labelLower = item.label.toLowerCase();
    return (
      idLower === "mcp:server:prismux" ||
      idLower.startsWith("mcp:server:prismux-") ||
      idLower.startsWith("mcp:call:prismux:") ||
      labelLower === "prismux" ||
      labelLower.startsWith("prismux-") ||
      labelLower.startsWith("prismux ·")
    );
  }
  if (item.bucket === "memory") {
    return item.badge === "sqlite-memory";
  }
  return false;
}

function summarizeContextCategories(
  categories: readonly ContextBreakdownCategory[],
): ContextBreakdownSummary {
  let systemTokens = 0;
  let nativeTokens = 0;
  let conversationTokens = 0;
  for (const category of categories) {
    if (category.group === "free") continue;
    if (category.group === "conversation") {
      conversationTokens += category.tokens;
    } else if (
      category.key.toLowerCase().includes("prismux") ||
      category.label.toLowerCase().includes("prismux")
    ) {
      systemTokens += category.tokens;
    } else {
      nativeTokens += category.tokens;
    }
  }
  return { systemTokens, nativeTokens, conversationTokens };
}

function summarizeTranscriptOriginBreakdown(
  apportionedByKey: ReadonlyMap<string, number>,
  detailItemsById: ReadonlyMap<
    string,
    {
      readonly id: string;
      readonly bucket: ContextBreakdownBucketKey;
      readonly label: string;
      readonly badge: string | null;
      readonly estimatedTokens: number;
    }
  >,
): ContextBreakdownSummary {
  let systemTokens = 0;
  let nativeTokens = 0;
  let conversationTokens = 0;

  for (const [key, bucketTokens] of apportionedByKey.entries()) {
    if (bucketTokens <= 0) continue;
    if (key === "messages" || key === "tool_calls") {
      conversationTokens += bucketTokens;
      continue;
    }
    if (key === "skills" || key === "tools") {
      nativeTokens += bucketTokens;
      continue;
    }
    if (key === "system_prompt" || key === "mcp" || key === "memory") {
      let prismuxWeight = 0;
      let nativeWeight = 0;
      for (const entry of detailItemsById.values()) {
        if (entry.bucket !== key || entry.estimatedTokens <= 0) continue;
        if (isPrismuxOriginDetailItem(entry)) {
          prismuxWeight += entry.estimatedTokens;
        } else {
          nativeWeight += entry.estimatedTokens;
        }
      }
      if (prismuxWeight <= 0) {
        nativeTokens += bucketTokens;
      } else if (nativeWeight <= 0) {
        // If `system_prompt` received harness baseline fill beyond recorded items, keep only the
        // Prismux items' share in `systemTokens` and route unattributed harness fill to `nativeTokens`.
        if (key === "system_prompt" && bucketTokens > prismuxWeight * 1.35) {
          systemTokens += prismuxWeight;
          nativeTokens += bucketTokens - prismuxWeight;
        } else {
          systemTokens += bucketTokens;
        }
      } else {
        const [prismuxShare, nativeShare] = apportionTokensLargestRemainder(
          [prismuxWeight, nativeWeight],
          bucketTokens,
        );
        systemTokens += prismuxShare ?? 0;
        nativeTokens += nativeShare ?? 0;
      }
      continue;
    }
    nativeTokens += bucketTokens;
  }

  return { systemTokens, nativeTokens, conversationTokens };
}

const EXPLICIT_COMPACTION_DRIVERS = new Set<string>(["claudeAgent", "codex", "opencode", "pi"]);

/**
 * Resolves real-time single-window context occupancy (DSH Magpie `contextPressure` semantics).
 * Never allows multi-turn cumulative billing totals to overflow the model's context window.
 */
export function resolveLiveContextWindowTotals(input: {
  readonly activeContextWindow?: ContextWindowSnapshot | null | undefined;
  readonly serverProjection?: SessionProjectionLike | null | undefined;
  readonly rolledBackRunIds?: ReadonlySet<string> | undefined;
}): {
  readonly usedTokens: number | null;
  readonly maxTokens: number | null;
  readonly remainingTokens: number | null;
  readonly usedPercent: number | null;
  readonly remainingPercent: number | null;
} {
  const { activeContextWindow = null, serverProjection = null, rolledBackRunIds } = input;
  const rawUsedTokens =
    typeof activeContextWindow?.usedTokens === "number" &&
    Number.isFinite(activeContextWindow.usedTokens) &&
    activeContextWindow.usedTokens >= 0
      ? Math.round(activeContextWindow.usedTokens)
      : null;
  const maxTokens =
    typeof activeContextWindow?.maxTokens === "number" &&
    Number.isFinite(activeContextWindow.maxTokens) &&
    activeContextWindow.maxTokens > 0
      ? Math.round(activeContextWindow.maxTokens)
      : null;

  let usedTokens = rawUsedTokens;
  if (usedTokens !== null && maxTokens !== null && usedTokens > maxTokens) {
    // Recover from upstream multi-step / cumulative leakage by checking the newest valid single-step
    // occupancy in active provider turns or `lastUsedTokens`, then capping to `maxTokens` (DSH parity).
    let recovered: number | null = null;
    const activeProviderThreadId = serverProjection?.thread?.activeProviderThreadId ?? null;
    const turns = serverProjection?.providerTurns ?? [];
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i]!;
      if (isDroppedProviderTurn(turn)) continue;
      if (activeProviderThreadId !== null && turn.providerThreadId !== activeProviderThreadId) {
        continue;
      }
      const turnRunId = (turn as { readonly runId?: string | null }).runId ?? null;
      if (turnRunId !== null && rolledBackRunIds?.has(turnRunId)) continue;
      const candidate = turn.tokenUsage?.usedTokens;
      if (
        typeof candidate === "number" &&
        Number.isFinite(candidate) &&
        candidate > 0 &&
        candidate <= maxTokens
      ) {
        recovered = Math.round(candidate);
        break;
      }
    }
    if (
      recovered === null &&
      typeof activeContextWindow?.lastUsedTokens === "number" &&
      Number.isFinite(activeContextWindow.lastUsedTokens) &&
      activeContextWindow.lastUsedTokens > 0 &&
      activeContextWindow.lastUsedTokens <= maxTokens
    ) {
      recovered = Math.round(activeContextWindow.lastUsedTokens);
    }
    usedTokens = recovered ?? maxTokens;
  }

  const remainingTokens =
    usedTokens !== null && maxTokens !== null
      ? Math.max(0, maxTokens - usedTokens)
      : maxTokens !== null
        ? maxTokens
        : null;
  const usedPercent =
    usedTokens !== null && maxTokens !== null && maxTokens > 0
      ? Math.min(100, (usedTokens / maxTokens) * 100)
      : null;
  const remainingPercent =
    usedPercent !== null ? Math.max(0, 100 - usedPercent) : maxTokens !== null ? 100 : null;

  return {
    usedTokens,
    maxTokens,
    remainingTokens,
    usedPercent,
    remainingPercent,
  };
}

/**
 * Re-syncs a previously derived live breakdown to updated real-time `usedTokens` / `maxTokens`
 * without dropping category attributions during streaming frames.
 */
export function resyncContextBreakdownToWindow(
  breakdown: SessionContextBreakdown,
  targetUsedTokens: number | null,
  targetMaxTokens: number | null,
): SessionContextBreakdown {
  if (targetUsedTokens === null || targetUsedTokens <= 0) {
    return breakdown;
  }
  const activeRows = breakdown.categories.filter((c) => c.group !== "free" && c.tokens > 0);
  if (activeRows.length === 0) {
    return breakdown;
  }
  const effectiveUsed =
    targetMaxTokens !== null && targetMaxTokens > 0
      ? Math.min(targetUsedTokens, targetMaxTokens)
      : targetUsedTokens;
  const remainingTokens =
    targetMaxTokens !== null && targetMaxTokens > 0
      ? Math.max(0, targetMaxTokens - effectiveUsed)
      : null;
  const usedPercent =
    targetMaxTokens !== null && targetMaxTokens > 0
      ? Math.min(100, (effectiveUsed / targetMaxTokens) * 100)
      : null;
  const remainingPercent =
    usedPercent !== null ? Math.max(0, 100 - usedPercent) : targetMaxTokens !== null ? 100 : null;
  const pctOfMax = (tokens: number): number | null =>
    targetMaxTokens !== null && targetMaxTokens > 0
      ? Number(((tokens / targetMaxTokens) * 100).toFixed(1))
      : null;

  // Anchor static configuration buckets (`system_prompt`, `skills`, `tools`, `mcp`, `memory`).
  // When occupancy GROWS without new transcript items (e.g. live multimodal images or
  // assistant tokens streaming in), also keep already-measured `tool_calls` anchored so
  // tool outputs are NEVER artificially inflated to absorb unrelated conversation/image growth;
  // attribute net growth to `messages` instead. When occupancy SHRINKS (e.g. compaction),
  // scale dynamic buckets (`tool_calls`, `messages`) down proportionally.
  const STATIC_KEYS = new Set(["system_prompt", "skills", "tools", "mcp", "memory"]);
  const prevActiveSum = activeRows.reduce((acc, c) => acc + c.tokens, 0);
  const staticSum = activeRows
    .filter((c) => STATIC_KEYS.has(c.key))
    .reduce((acc, c) => acc + c.tokens, 0);
  const dynamicRows = activeRows.filter((c) => !STATIC_KEYS.has(c.key));
  const hasMessagesRow = activeRows.some((c) => c.key === "messages");

  let nextTokensByKey: Map<string, number>;
  if (
    breakdown.source === "transcript-estimate" &&
    effectiveUsed >= prevActiveSum &&
    hasMessagesRow &&
    prevActiveSum > 0
  ) {
    nextTokensByKey = new Map();
    const growthDelta = effectiveUsed - prevActiveSum;
    for (const row of activeRows) {
      nextTokensByKey.set(row.key, row.key === "messages" ? row.tokens + growthDelta : row.tokens);
    }
  } else if (
    breakdown.source === "transcript-estimate" &&
    dynamicRows.length > 0 &&
    staticSum > 0 &&
    staticSum < effectiveUsed
  ) {
    nextTokensByKey = new Map();
    for (const row of activeRows) {
      if (STATIC_KEYS.has(row.key)) {
        nextTokensByKey.set(row.key, row.tokens);
      }
    }
    const dynamicBudget = Math.max(0, effectiveUsed - staticSum);
    const dynamicApportioned = apportionTokensLargestRemainder(
      dynamicRows.map((c) => c.tokens),
      dynamicBudget,
    );
    for (let i = 0; i < dynamicRows.length; i += 1) {
      nextTokensByKey.set(dynamicRows[i]!.key, dynamicApportioned[i] ?? 0);
    }
  } else {
    const apportioned = apportionTokensLargestRemainder(
      activeRows.map((c) => c.tokens),
      effectiveUsed,
    );
    nextTokensByKey = new Map();
    for (let i = 0; i < activeRows.length; i += 1) {
      nextTokensByKey.set(activeRows[i]!.key, apportioned[i] ?? 0);
    }
  }

  const nextActiveRows: ContextBreakdownCategory[] = activeRows
    .map((cat) => {
      const tokens = nextTokensByKey.get(cat.key) ?? 0;
      return {
        ...cat,
        tokens,
        percent: pctOfMax(tokens),
      };
    })
    .filter((cat) => cat.tokens > 0);

  const nextCategories: ContextBreakdownCategory[] =
    remainingTokens !== null
      ? [
          ...nextActiveRows,
          {
            key: "free",
            label: "free",
            tokens: remainingTokens,
            percent: pctOfMax(remainingTokens),
            group: "free",
            color: resolveBreakdownColor("free", nextActiveRows.length),
            estimated: false,
          },
        ]
      : nextActiveRows;

  // Preserve system vs native proportion from the original summary when rescaling.
  const prevTotal =
    breakdown.summary.systemTokens +
    breakdown.summary.nativeTokens +
    breakdown.summary.conversationTokens;
  let nextSummary: ContextBreakdownSummary;
  if (prevTotal > 0 && breakdown.source === "transcript-estimate") {
    const nextConversation =
      (nextTokensByKey.get("messages") ?? 0) + (nextTokensByKey.get("tool_calls") ?? 0);
    const nonConvBudget = Math.max(0, effectiveUsed - nextConversation);
    const prevNonConv = breakdown.summary.systemTokens + breakdown.summary.nativeTokens;
    if (prevNonConv > 0) {
      const [sysShare, natShare] = apportionTokensLargestRemainder(
        [breakdown.summary.systemTokens, breakdown.summary.nativeTokens],
        nonConvBudget,
      );
      nextSummary = {
        systemTokens: sysShare ?? 0,
        nativeTokens: natShare ?? 0,
        conversationTokens: nextConversation,
      };
    } else {
      nextSummary = {
        systemTokens: 0,
        nativeTokens: nonConvBudget,
        conversationTokens: nextConversation,
      };
    }
  } else {
    nextSummary = summarizeContextCategories(nextActiveRows);
  }

  return {
    ...breakdown,
    usedTokens: effectiveUsed,
    maxTokens: targetMaxTokens,
    remainingTokens,
    usedPercent,
    remainingPercent,
    summary: nextSummary,
    categories: nextCategories,
  };
}

/**
 * Derives an honest context breakdown from provider categories, active post-compaction
 * transcript items, or measured token splits without fabricating unreported categories.
 */
export function deriveSessionContextBreakdown(input: {
  readonly serverProjection?: SessionProjectionLike | null | undefined;
  readonly activeContextWindow?: ContextWindowSnapshot | null | undefined;
  readonly providerCategories?: readonly ContextBreakdownCategoryInput[] | undefined;
  readonly compactionCountOverride?: number | undefined;
}): SessionContextBreakdown {
  const { serverProjection = null, activeContextWindow = null, providerCategories } = input;

  const runs = serverProjection?.runs ?? [];
  const rolledBackRunIds = new Set<string>(
    runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const freshContextRunIds = new Set<string>(
    runs
      .filter((run) => run.status !== "rolled_back" && run.freshContext === true)
      .map((run) => run.id),
  );
  const lastFreshContextRunId = (() => {
    for (let i = runs.length - 1; i >= 0; i -= 1) {
      const run = runs[i]!;
      if (run.status !== "rolled_back" && run.freshContext === true) return run.id;
    }
    return null;
  })();

  const activeProviderThreadId = serverProjection?.thread?.activeProviderThreadId ?? null;
  const providerThreads = serverProjection?.providerThreads ?? [];
  const activeProviderDriver =
    activeProviderThreadId !== null
      ? (providerThreads.find((pt) => pt.id === activeProviderThreadId)?.driver ?? null)
      : (providerThreads.at(-1)?.driver ?? null);

  const rawTurnItems =
    serverProjection?.turnItems && serverProjection.turnItems.length > 0
      ? serverProjection.turnItems
      : (serverProjection?.visibleTurnItems ?? []).map((entry) => entry.item);

  const scopedTurnItems =
    activeProviderThreadId === null
      ? rawTurnItems
      : rawTurnItems.filter((item) => {
          if (item.type === "handoff") {
            const targetId = (item as { readonly toProviderThreadId?: string | null })
              .toProviderThreadId;
            return (
              targetId === activeProviderThreadId ||
              item.providerThreadId === activeProviderThreadId
            );
          }
          return (
            item.providerThreadId === null ||
            item.providerThreadId === undefined ||
            item.providerThreadId === activeProviderThreadId
          );
        });

  // 1. Count real compactions and locate active context window boundaries (compaction / handoff / freshContext).
  let explicitCompactions = 0;
  let lastCompletedCompactionIdx = -1;
  let lastHandoffToActiveIdx = -1;
  let firstItemIdxOfLastFreshContextRun = -1;
  for (let i = 0; i < scopedTurnItems.length; i += 1) {
    const item = scopedTurnItems[i]!;
    if (item.runId !== null && rolledBackRunIds.has(item.runId)) continue;
    if (item.type === "compaction" && item.status === "completed") {
      explicitCompactions += 1;
      lastCompletedCompactionIdx = i;
    }
    if (item.type === "handoff") {
      const targetId = (item as { readonly toProviderThreadId?: string | null }).toProviderThreadId;
      if (activeProviderThreadId === null || targetId === activeProviderThreadId) {
        lastHandoffToActiveIdx = i;
      }
    }
    if (
      lastFreshContextRunId !== null &&
      firstItemIdxOfLastFreshContextRun < 0 &&
      item.runId === lastFreshContextRunId
    ) {
      firstItemIdxOfLastFreshContextRun = i;
    }
  }

  // Only run sharp-drop heuristic for drivers that do NOT emit explicit compaction events,
  // strictly reading single-step `tokenUsage.usedTokens` (never cumulative `turnTokenUsage.inputTokens`)
  // within the active provider thread and resetting across provider switches or `freshContext` runs.
  let detectedDrops = 0;
  if (activeProviderDriver === null || !EXPLICIT_COMPACTION_DRIVERS.has(activeProviderDriver)) {
    let prevTurnUsed = 0;
    let prevProviderThreadId: string | null = null;
    for (const turn of serverProjection?.providerTurns ?? []) {
      if (isDroppedProviderTurn(turn)) continue;
      if (activeProviderThreadId !== null && turn.providerThreadId !== activeProviderThreadId) {
        continue;
      }
      const turnRunId = (turn as { readonly runId?: string | null }).runId ?? null;
      if (turnRunId !== null && rolledBackRunIds.has(turnRunId)) continue;
      if (
        (prevProviderThreadId !== null && turn.providerThreadId !== prevProviderThreadId) ||
        (turnRunId !== null && freshContextRunIds.has(turnRunId))
      ) {
        prevTurnUsed = 0;
      }
      prevProviderThreadId = turn.providerThreadId;
      const used = nonNegInt(turn.tokenUsage?.usedTokens);
      if (used <= 0) continue;
      if (prevTurnUsed > 0 && used < prevTurnUsed * 0.72 && prevTurnUsed - used > 30_000) {
        detectedDrops += 1;
      }
      prevTurnUsed = used;
    }
  }

  const serverSummary = serverProjection?.contextBreakdownSummary;
  const latestLocalBoundaryOrdinal = (() => {
    let maxOrd = -1;
    if (lastCompletedCompactionIdx >= 0) {
      maxOrd = Math.max(maxOrd, scopedTurnItems[lastCompletedCompactionIdx]?.ordinal ?? -1);
    }
    if (lastHandoffToActiveIdx >= 0) {
      maxOrd = Math.max(maxOrd, scopedTurnItems[lastHandoffToActiveIdx]?.ordinal ?? -1);
    }
    if (firstItemIdxOfLastFreshContextRun >= 0) {
      maxOrd = Math.max(maxOrd, scopedTurnItems[firstItemIdxOfLastFreshContextRun]?.ordinal ?? -1);
    }
    return maxOrd;
  })();
  const serverSummaryUsable =
    serverSummary !== undefined &&
    (serverSummary.activeProviderThreadId === null ||
      activeProviderThreadId === null ||
      serverSummary.activeProviderThreadId === activeProviderThreadId) &&
    latestLocalBoundaryOrdinal <= serverSummary.lastIncludedOrdinal;

  const compactionCount =
    typeof input.compactionCountOverride === "number" &&
    Number.isFinite(input.compactionCountOverride)
      ? Math.max(0, Math.round(input.compactionCountOverride))
      : Math.max(
          explicitCompactions,
          detectedDrops,
          serverSummaryUsable ? serverSummary.compactionCount : 0,
        );

  // 2. Authoritative real-time window totals (DSH Magpie parity: single-window pressure, never cumulative overflow)
  const { usedTokens, maxTokens, remainingTokens, usedPercent, remainingPercent } =
    resolveLiveContextWindowTotals({
      activeContextWindow,
      serverProjection,
      rolledBackRunIds,
    });

  const pctOfMax = (tokens: number): number | null =>
    maxTokens !== null && maxTokens > 0 ? Number(((tokens / maxTokens) * 100).toFixed(1)) : null;

  const withRemainingRow = (
    activeRows: ContextBreakdownCategory[],
  ): readonly ContextBreakdownCategory[] => {
    if (remainingTokens === null) return activeRows;
    return [
      ...activeRows,
      {
        key: "free",
        label: "free",
        tokens: remainingTokens,
        percent: pctOfMax(remainingTokens),
        group: "free",
        color: resolveBreakdownColor("free", activeRows.length),
        estimated: false,
      },
    ];
  };

  // Path 1: Fine-grained provider-reported categories
  const reportedCategories = extractProviderContextCategories(
    activeContextWindow,
    providerCategories,
  )
    .map((cat, idx) => {
      const key = normalizeBreakdownCategoryKey(cat.key, cat.label, idx);
      return {
        ...cat,
        key,
        group: cat.group ?? classifyBreakdownGroup(key, cat.label),
      };
    })
    .filter((cat) => cat.key !== "free" && Number.isFinite(cat.tokens) && cat.tokens > 0);

  if (reportedCategories.length > 0) {
    const targetUsed =
      usedTokens !== null && usedTokens > 0
        ? usedTokens
        : Math.round(reportedCategories.reduce((acc, c) => acc + c.tokens, 0));
    const apportioned = apportionTokensLargestRemainder(
      reportedCategories.map((c) => c.tokens),
      targetUsed,
    );
    const activeRows: ContextBreakdownCategory[] = reportedCategories.map((cat, idx) => {
      const tokens = apportioned[idx] ?? 0;
      return {
        key: cat.key,
        label: cat.label,
        tokens,
        percent: pctOfMax(tokens),
        group: cat.group,
        color: resolveBreakdownColor(cat.key, idx, cat.color),
        estimated: cat.estimated === true,
      };
    });
    const categories = withRemainingRow(activeRows);
    return {
      usedTokens: usedTokens ?? targetUsed,
      maxTokens,
      remainingTokens,
      usedPercent,
      remainingPercent,
      compactionCount,
      source: "provider-categories",
      summary: summarizeContextCategories(activeRows),
      categories,
      items: [],
      activeWindowTurnCount: serverSummaryUsable ? serverSummary.activeWindowTurnCount : null,
      fullHistoryTurnCount: serverSummaryUsable ? serverSummary.fullHistoryTurnCount : null,
      hasFullHistorySummary: serverSummaryUsable,
    };
  }

  // Path 5: Empty / no measured used tokens yet
  if (usedTokens === null || usedTokens <= 0) {
    const categories = maxTokens !== null ? withRemainingRow([]) : [];
    return {
      usedTokens,
      maxTokens,
      remainingTokens,
      usedPercent,
      remainingPercent,
      compactionCount,
      source: "empty",
      summary: { systemTokens: 0, nativeTokens: 0, conversationTokens: 0 },
      categories,
      items: [],
      activeWindowTurnCount: serverSummaryUsable ? serverSummary.activeWindowTurnCount : null,
      fullHistoryTurnCount: serverSummaryUsable ? serverSummary.fullHistoryTurnCount : null,
      hasFullHistorySummary: serverSummaryUsable,
    };
  }

  // Path 2: Honest decomposition from full-history server summary + live post-boundary transcript items
  const sliceStartIdx = Math.max(
    lastCompletedCompactionIdx,
    lastHandoffToActiveIdx,
    firstItemIdxOfLastFreshContextRun,
  );
  const activeItems = sliceStartIdx >= 0 ? scopedTurnItems.slice(sliceStartIdx) : scopedTurnItems;
  const messageTextById = new Map<string, string>();
  for (const msg of serverProjection?.messages ?? []) {
    if (msg.id && typeof msg.text === "string" && msg.text.length > 0) {
      messageTextById.set(msg.id, msg.text);
    }
  }

  const BUCKET_META: ReadonlyArray<{
    readonly bucket: ContextBreakdownBucketKey;
    readonly group: ContextBreakdownGroup;
  }> = [
    { bucket: "system_prompt", group: "system" },
    { bucket: "skills", group: "system" },
    { bucket: "tools", group: "tools" },
    { bucket: "mcp", group: "tools" },
    { bucket: "memory", group: "system" },
    { bucket: "tool_calls", group: "conversation" },
    { bucket: "messages", group: "conversation" },
  ];

  const serverBucketExcess: Record<ContextBreakdownBucketKey, number> = {
    system_prompt: 0,
    skills: 0,
    tools: 0,
    mcp: 0,
    memory: 0,
    tool_calls: 0,
    messages: 0,
  };
  interface MutableLocalItem {
    readonly id: string;
    readonly bucket: ContextBreakdownBucketKey;
    label: string;
    path: string | null;
    badge: string | null;
    count: number;
    estimatedTokens: number;
  }
  const detailItemsById = new Map<string, MutableLocalItem>();
  const deleteDetailItemsByPrefix = (prefix: string): void => {
    for (const key of [...detailItemsById.keys()]) {
      if (key.startsWith(prefix)) {
        detailItemsById.delete(key);
      }
    }
  };
  const addDetailItem = (entry: {
    readonly id: string;
    readonly bucket: ContextBreakdownBucketKey;
    readonly label: string;
    readonly path?: string | null | undefined;
    readonly badge?: string | null | undefined;
    readonly tokens: number;
    readonly replace?: boolean | undefined;
    readonly count?: number | undefined;
  }): void => {
    if (entry.tokens <= 0) return;
    const existing = detailItemsById.get(entry.id);
    if (existing && entry.replace !== true) {
      existing.estimatedTokens += entry.tokens;
      existing.count += entry.count ?? 1;
      if (entry.path && !existing.path) existing.path = entry.path;
      if (entry.badge && !existing.badge) existing.badge = entry.badge;
      return;
    }
    detailItemsById.set(entry.id, {
      id: entry.id,
      bucket: entry.bucket,
      label: entry.label,
      path: entry.path ?? null,
      badge: entry.badge ?? null,
      count: entry.count ?? 1,
      estimatedTokens: entry.tokens,
    });
  };

  let activeWindowTurnCount = 0;
  let fullHistoryTurnCount = 0;
  if (serverSummaryUsable) {
    activeWindowTurnCount = serverSummary.activeWindowTurnCount;
    fullHistoryTurnCount = serverSummary.fullHistoryTurnCount;
    const serverItemSumByBucket: Record<ContextBreakdownBucketKey, number> = {
      system_prompt: 0,
      skills: 0,
      tools: 0,
      mcp: 0,
      memory: 0,
      tool_calls: 0,
      messages: 0,
    };
    for (const item of serverSummary.items) {
      if (item.estimatedTokens <= 0) continue;
      serverItemSumByBucket[item.bucket] += item.estimatedTokens;
      detailItemsById.set(item.id, {
        id: item.id,
        bucket: item.bucket,
        label: item.label,
        path: item.path ?? null,
        badge: item.badge ?? null,
        count: item.count ?? 1,
        estimatedTokens: item.estimatedTokens,
      });
    }
    for (const cat of serverSummary.categories) {
      const catTotal = Math.max(0, cat.estimatedTokens);
      serverBucketExcess[cat.bucket] = Math.max(0, catTotal - serverItemSumByBucket[cat.bucket]);
    }
  }

  const itemsToScan = serverSummaryUsable
    ? activeItems.filter(
        (item) =>
          item.ordinal > serverSummary.lastIncludedOrdinal ||
          (item.ordinal === serverSummary.lastIncludedOrdinal &&
            serverSummary.lastIncludedItemId !== null &&
            item.id !== serverSummary.lastIncludedItemId &&
            item.id.localeCompare(serverSummary.lastIncludedItemId) > 0),
      )
    : activeItems;

  const parseMcpName = (toolName: string): { server: string; tool: string } | null => {
    const trimmed = toolName.trim();
    if (!trimmed) return null;
    const unwrapped = trimmed.replace(/^run\s+/i, "");
    if (unwrapped.startsWith("mcp__")) {
      const rest = unwrapped.slice(5);
      const sep = rest.indexOf("__");
      return sep > 0
        ? { server: rest.slice(0, sep), tool: rest.slice(sep + 2) || unwrapped }
        : { server: rest || "mcp", tool: unwrapped };
    }
    if (/^mcp_prismux_/i.test(unwrapped)) {
      const tool = unwrapped.slice("mcp_prismux_".length);
      return { server: "prismux", tool: tool || unwrapped };
    }
    const dotIdx = unwrapped.indexOf(".");
    if (dotIdx > 0 && dotIdx < unwrapped.length - 1 && !unwrapped.includes(" ")) {
      const prefix = unwrapped.slice(0, dotIdx);
      const rest = unwrapped.slice(dotIdx + 1);
      if (
        (prefix.toLowerCase() === "prismux" || prefix.toLowerCase().startsWith("prismux-")) &&
        /^[a-z0-9_.-]+$/i.test(rest)
      ) {
        return { server: prefix.toLowerCase(), tool: rest };
      }
    }
    if (unwrapped.startsWith("prismux_")) return { server: "prismux", tool: unwrapped };
    const colonIdx = unwrapped.indexOf(":");
    if (colonIdx > 0 && colonIdx < unwrapped.length - 1 && !unwrapped.includes(" ")) {
      const prefix = unwrapped.slice(0, colonIdx);
      if (
        /^[a-z0-9._-]+$/i.test(prefix) &&
        !["http", "https", "file"].includes(prefix.toLowerCase())
      ) {
        return { server: prefix, tool: unwrapped.slice(colonIdx + 1) };
      }
    }
    return null;
  };
  const extractSkillCall = (toolName: string, toolInput: unknown): string | null => {
    const lower = toolName.trim().toLowerCase();
    if (
      lower === "skill" ||
      lower === "load_skill" ||
      lower === "use_skill" ||
      lower === "invoke_skill"
    ) {
      if (toolInput && typeof toolInput === "object") {
        const rec = toolInput as Record<string, unknown>;
        const name =
          (typeof rec.skill === "string" && rec.skill.trim()) ||
          (typeof rec.name === "string" && rec.name.trim()) ||
          (typeof rec.skillName === "string" && rec.skillName.trim());
        if (name) return name;
      }
      return "skill";
    }
    if (toolInput && typeof toolInput === "object") {
      const rec = toolInput as Record<string, unknown>;
      const pathVal =
        (typeof rec.file_path === "string" && rec.file_path) ||
        (typeof rec.path === "string" && rec.path) ||
        (typeof rec.AbsolutePath === "string" && rec.AbsolutePath) ||
        "";
      if (/(?:^|[\\/])skill\.md$/i.test(pathVal)) {
        const parts = pathVal.replaceAll("\\", "/").split("/").filter(Boolean);
        return parts.length >= 2 ? parts[parts.length - 2]! : "SKILL.md";
      }
    }
    return null;
  };

  let omittedToolResultCount = 0;
  const seenMessageIds = new Set<string>();

  for (const item of itemsToScan) {
    if (item.runId !== null && rolledBackRunIds.has(item.runId)) continue;
    const raw = item as unknown as Record<string, unknown>;
    switch (item.type) {
      case "user_message": {
        activeWindowTurnCount += 1;
        fullHistoryTurnCount += 1;
        // Prior-turn reasoning chains do not remain in subsequent prompt windows.
        detailItemsById.delete("messages:reasoning");
        const messageId = typeof raw.messageId === "string" ? raw.messageId : null;
        const inlineText = typeof raw.text === "string" && raw.text.length > 0 ? raw.text : "";
        const resolvedText =
          inlineText || (messageId ? (messageTextById.get(messageId) ?? "") : "");
        if (messageId && resolvedText.length > 0) seenMessageIds.add(messageId);
        let tokens = resolvedText.length > 0 ? estimateContextTextTokens(resolvedText) : 0;
        if (Array.isArray(raw.attachments) && raw.attachments.length > 0) {
          tokens += raw.attachments.length * ATTACHMENT_TOKEN_ALLOWANCE;
        }
        addDetailItem({
          id: "messages:user",
          bucket: "messages",
          label: "User messages",
          badge: "user",
          tokens,
        });
        break;
      }
      case "assistant_message": {
        const messageId = typeof raw.messageId === "string" ? raw.messageId : null;
        const inlineText = typeof raw.text === "string" && raw.text.length > 0 ? raw.text : "";
        const resolvedText =
          inlineText || (messageId ? (messageTextById.get(messageId) ?? "") : "");
        if (messageId && resolvedText.length > 0) seenMessageIds.add(messageId);
        const tokens = resolvedText.length > 0 ? estimateContextTextTokens(resolvedText) : 0;
        addDetailItem({
          id: "messages:assistant",
          bucket: "messages",
          label: "Assistant replies",
          badge: "assistant",
          tokens,
        });
        break;
      }
      case "context_injection": {
        let injectedEst = 0;
        if (
          typeof raw.estimatedTokens === "number" &&
          Number.isFinite(raw.estimatedTokens) &&
          raw.estimatedTokens > 0
        ) {
          injectedEst = Math.round(raw.estimatedTokens);
        } else {
          if (typeof raw.content === "string" && raw.content.length > 0) {
            injectedEst += estimateContextTextTokens(raw.content);
          }
          if (injectedEst === 0) {
            if (Array.isArray(raw.sections) && raw.sections.length > 0) {
              injectedEst += estimateUnknownPayloadTokens(raw.sections, 32_000);
            }
            if (Array.isArray(raw.entries) && raw.entries.length > 0) {
              injectedEst += estimateUnknownPayloadTokens(raw.entries, 32_000);
            }
            if (Array.isArray(raw.files) && raw.files.length > 0) {
              injectedEst += estimateUnknownPayloadTokens(raw.files, 16_000);
            }
          }
          if (raw.contentOmitted === true && injectedEst < 240) {
            injectedEst = 240;
          }
        }
        if (injectedEst <= 0) break;
        const sourceKind = typeof raw.sourceKind === "string" ? raw.sourceKind : "other";
        const label =
          typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : sourceKind;
        const lowerLabel = label.toLowerCase();
        const isMemory =
          sourceKind === "memory" ||
          lowerLabel.includes("memory") ||
          lowerLabel.includes("记忆") ||
          (typeof raw.content === "string" &&
            (raw.content.includes("<memories") || raw.content.includes("<memory-delta")));
        // Static harness/configuration injections always supersede previous snapshots (DSH Magpie parity).
        const replace = true;

        if (isMemory) {
          addDetailItem({
            id: `memory:${lowerLabel}`,
            bucket: "memory",
            label,
            badge: "sqlite-memory",
            tokens: injectedEst,
            replace,
          });
        } else if (sourceKind === "mcp") {
          deleteDetailItemsByPrefix("mcp:server:");
          deleteDetailItemsByPrefix("mcp:catalog:");
          const entries = Array.isArray(raw.entries) ? raw.entries : [];
          const validServers: Array<{ readonly name: string; readonly weight: number }> = [];
          for (const entry of entries) {
            if (!entry || typeof entry !== "object") continue;
            const rec = entry as Record<string, unknown>;
            const serverName =
              typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "";
            if (!serverName) continue;
            const explicitEst =
              typeof rec.estimatedTokens === "number" &&
              Number.isFinite(rec.estimatedTokens) &&
              rec.estimatedTokens > 0
                ? Math.round(rec.estimatedTokens)
                : 0;
            const desc = typeof rec.description === "string" ? rec.description : "";
            const toolCountMatch = /(\d+)\s+tools?\b/i.exec(desc);
            const weight =
              explicitEst > 0
                ? explicitEst
                : toolCountMatch
                  ? Math.max(1, Number.parseInt(toolCountMatch[1]!, 10))
                  : Math.max(
                      1,
                      estimateContextTextTokens(desc ? `${serverName}: ${desc}` : serverName),
                    );
            validServers.push({ name: serverName, weight });
          }
          if (validServers.length > 0) {
            const totalWeight = validServers.reduce((sum, entry) => sum + entry.weight, 0);
            let distributed = 0;
            for (let idx = 0; idx < validServers.length; idx += 1) {
              const server = validServers[idx]!;
              const share =
                idx === validServers.length - 1
                  ? Math.max(1, injectedEst - distributed)
                  : Math.max(
                      1,
                      Math.round((injectedEst * server.weight) / Math.max(1, totalWeight)),
                    );
              distributed += share;
              addDetailItem({
                id: `mcp:server:${server.name.toLowerCase()}`,
                bucket: "mcp",
                label: server.name,
                badge: "mcp",
                tokens: share,
                replace,
              });
            }
          } else {
            addDetailItem({
              id: `mcp:catalog:${lowerLabel}`,
              bucket: "mcp",
              label,
              badge: "mcp",
              tokens: injectedEst,
              replace,
            });
          }
        } else if (sourceKind === "tool-definitions") {
          const entryCount = Array.isArray(raw.entries) ? raw.entries.length : 0;
          addDetailItem({
            id: "tools:definitions",
            bucket: "tools",
            label: entryCount > 0 ? `Tool definitions (${entryCount})` : label,
            badge: "schema",
            tokens: injectedEst,
            replace,
            count: Math.max(1, entryCount),
          });
        } else if (sourceKind === "skill-catalog") {
          const entryCount = Array.isArray(raw.entries) ? raw.entries.length : 0;
          addDetailItem({
            id: "skills:catalog",
            bucket: "skills",
            label: entryCount > 0 ? `Skill catalog (${entryCount})` : "Skill catalog",
            badge: "skills",
            tokens: injectedEst,
            replace,
            count: Math.max(1, entryCount),
          });
        } else if (sourceKind === "agent-instructions") {
          const files = Array.isArray(raw.files)
            ? (raw.files as ReadonlyArray<Record<string, unknown>>).filter(
                (f) =>
                  f.action !== "remove" && typeof f.path === "string" && f.path.trim().length > 0,
              )
            : [];
          if (files.length > 0) {
            const perFile = Math.max(1, Math.round(injectedEst / files.length));
            for (const f of files) {
              const p = String(f.path).trim();
              const base = p.replaceAll("\\", "/").split("/").at(-1) ?? p;
              addDetailItem({
                id: `memory:file:${p.toLowerCase()}`,
                bucket: "memory",
                label: base,
                path: p,
                badge: typeof f.scope === "string" ? f.scope : "rules",
                tokens: perFile,
                replace,
              });
            }
          } else {
            addDetailItem({
              id: `memory:instructions:${lowerLabel}`,
              bucket: "memory",
              label,
              path: typeof raw.sourcePath === "string" ? raw.sourcePath : null,
              badge: "rules",
              tokens: injectedEst,
              replace,
            });
          }
        } else {
          deleteDetailItemsByPrefix(`system_prompt:${sourceKind}:`);
          if (sourceKind === "runtime-context" && Array.isArray(raw.sections)) {
            const sections = raw.sections as ReadonlyArray<Record<string, unknown>>;
            const prismuxSec = sections.find(
              (s) =>
                s.name === "prismux-instructions" &&
                typeof s.text === "string" &&
                s.text.trim().length > 0,
            );
            if (prismuxSec) {
              const prismuxEst = Math.min(
                injectedEst,
                estimateContextTextTokens(String(prismuxSec.text)),
              );
              const nativeEst = Math.max(0, injectedEst - prismuxEst);
              if (prismuxEst > 0) {
                addDetailItem({
                  id: "system_prompt:prismux-instructions:runtime",
                  bucket: "system_prompt",
                  label: "prismux-instructions",
                  badge: "prismux",
                  tokens: prismuxEst,
                  replace,
                });
              }
              if (nativeEst > 0) {
                addDetailItem({
                  id: `system_prompt:${sourceKind}:${lowerLabel}`,
                  bucket: "system_prompt",
                  label,
                  path: typeof raw.sourcePath === "string" ? raw.sourcePath : null,
                  badge: "runtime",
                  tokens: nativeEst,
                  replace,
                });
              }
              break;
            }
          }
          addDetailItem({
            id: `system_prompt:${sourceKind}:${lowerLabel}`,
            bucket: "system_prompt",
            label,
            path: typeof raw.sourcePath === "string" ? raw.sourcePath : null,
            badge: sourceKind === "prismux-instructions" ? "prismux" : "system",
            tokens: injectedEst,
            replace,
          });
        }
        break;
      }
      case "proposed_plan": {
        const tokens =
          typeof raw.markdown === "string" ? estimateContextTextTokens(raw.markdown) : 0;
        addDetailItem({
          id: "messages:plans",
          bucket: "messages",
          label: "Plans & checklists",
          badge: "plan",
          tokens,
        });
        break;
      }
      case "todo_list": {
        let tokens =
          typeof raw.explanation === "string" ? estimateContextTextTokens(raw.explanation) : 0;
        if (Array.isArray(raw.steps)) tokens += estimateUnknownPayloadTokens(raw.steps, 4_000);
        addDetailItem({
          id: "messages:plans",
          bucket: "messages",
          label: "Plans & checklists",
          badge: "plan",
          tokens,
        });
        break;
      }
      case "compaction":
      case "handoff": {
        const tokens = typeof raw.summary === "string" ? estimateContextTextTokens(raw.summary) : 0;
        addDetailItem({
          id: "messages:compaction-summary",
          bucket: "messages",
          label: item.type === "compaction" ? "Compaction summary" : "Handoff summary",
          badge: item.type,
          tokens,
        });
        break;
      }
      // Deliberately omit `system_notice` and `notification`: short UI/host notices are NOT
      // real LLM system prompts and previously caused misleading "系统 8" entries.
      case "system_notice":
      case "notification":
        break;
      case "reasoning": {
        const tokens = typeof raw.text === "string" ? estimateContextTextTokens(raw.text) : 0;
        addDetailItem({
          id: "messages:reasoning",
          bucket: "messages",
          label: "Reasoning",
          badge: "thinking",
          tokens,
        });
        break;
      }
      case "command_execution": {
        if (
          isSyntheticHostToolItem({
            id: item.id,
            type: item.type,
            input: raw.input,
            title: raw.title,
          })
        ) {
          break;
        }
        let tokens = typeof raw.input === "string" ? estimateContextTextTokens(raw.input) : 0;
        if (typeof raw.output === "string" && raw.output.length > 0) {
          tokens += estimateContextTextTokens(raw.output);
        } else if (raw.outputOmitted === true) {
          omittedToolResultCount += 1;
        }
        addDetailItem({
          id: "tool_calls:cmd",
          bucket: "tool_calls",
          label: "Shell commands",
          badge: "command",
          tokens,
        });
        break;
      }
      case "file_change": {
        const fileName =
          typeof raw.fileName === "string" && raw.fileName.trim()
            ? raw.fileName.trim()
            : "file_change";
        let tokens = estimateContextTextTokens(fileName);
        if (typeof raw.diffStr === "string" && raw.diffStr.length > 0) {
          tokens += estimateContextTextTokens(raw.diffStr);
        } else if (typeof raw.oldStr === "string" || typeof raw.newStr === "string") {
          if (typeof raw.oldStr === "string") tokens += estimateContextTextTokens(raw.oldStr);
          if (typeof raw.newStr === "string") tokens += estimateContextTextTokens(raw.newStr);
        } else if (Array.isArray(raw.changes) && raw.changes.length > 0) {
          tokens += estimateUnknownPayloadTokens(raw.changes, 12_000);
        }
        const base = fileName.replaceAll("\\", "/").split("/").at(-1) ?? fileName;
        addDetailItem({
          id: `tool_calls:edit:${fileName.toLowerCase()}`,
          bucket: "tool_calls",
          label: base,
          path: fileName,
          badge: "edit",
          tokens,
        });
        break;
      }
      case "file_search": {
        let tokens = typeof raw.pattern === "string" ? estimateContextTextTokens(raw.pattern) : 0;
        if (raw.results !== undefined) tokens += estimateUnknownPayloadTokens(raw.results, 12_000);
        addDetailItem({
          id: "tool_calls:file_search",
          bucket: "tool_calls",
          label: "File search",
          badge: "search",
          tokens,
        });
        break;
      }
      case "web_search": {
        let tokens = 0;
        if (raw.patterns !== undefined) tokens += estimateUnknownPayloadTokens(raw.patterns, 4_000);
        if (raw.results !== undefined) tokens += estimateUnknownPayloadTokens(raw.results, 12_000);
        addDetailItem({
          id: "tool_calls:web_search",
          bucket: "tool_calls",
          label: "Web search",
          badge: "web",
          tokens,
        });
        break;
      }
      case "dynamic_tool": {
        const toolName =
          typeof raw.toolName === "string" && raw.toolName.trim() ? raw.toolName.trim() : "tool";
        let tokens = estimateContextTextTokens(toolName);
        if (raw.input !== undefined) tokens += estimateUnknownPayloadTokens(raw.input, 8_000);
        if (raw.output !== undefined && raw.output !== null && raw.output !== "") {
          tokens += estimateUnknownPayloadTokens(raw.output, 16_000);
        } else if (raw.outputOmitted === true) {
          omittedToolResultCount += 1;
        }
        const skillName = extractSkillCall(toolName, raw.input);
        if (skillName !== null) {
          addDetailItem({
            id: `tool_calls:skill:${skillName.toLowerCase()}`,
            bucket: "tool_calls",
            label: skillName,
            badge: "skills",
            tokens,
          });
          break;
        }
        const mcpInfo = parseMcpName(toolName);
        if (mcpInfo !== null) {
          addDetailItem({
            id: `tool_calls:mcp:${mcpInfo.server.toLowerCase()}:${mcpInfo.tool.toLowerCase()}`,
            bucket: "tool_calls",
            label: `${mcpInfo.server} · ${mcpInfo.tool}`,
            badge: "mcp",
            tokens,
          });
          break;
        }
        addDetailItem({
          id: `tool_calls:dynamic:${toolName.toLowerCase()}`,
          bucket: "tool_calls",
          label: toolName,
          badge: "tool",
          tokens,
        });
        break;
      }
      case "subagent": {
        let tokens = 0;
        if (typeof raw.prompt === "string" && raw.prompt.length > 0) {
          tokens += estimateContextTextTokens(raw.prompt);
        } else if (raw.promptOmitted === true) {
          omittedToolResultCount += 1;
        }
        if (typeof raw.result === "string" && raw.result.length > 0) {
          tokens += estimateContextTextTokens(raw.result);
        } else if (raw.resultOmitted === true) {
          omittedToolResultCount += 1;
        }
        const title = (typeof raw.title === "string" && raw.title.trim()) || "Subagent";
        addDetailItem({
          id: `tool_calls:subagent:${title.toLowerCase()}`,
          bucket: "tool_calls",
          label: title,
          badge: "subagent",
          tokens,
        });
        break;
      }
      default:
        break;
    }
  }

  // Include projection.messages not already counted via turnItems ONLY when no server summary,
  // no compaction/handoff/freshContext boundary, and single provider thread.
  if (!serverSummaryUsable && sliceStartIdx < 0 && providerThreads.length <= 1) {
    for (const msg of serverProjection?.messages ?? []) {
      if (msg.runId !== null && msg.runId !== undefined && rolledBackRunIds.has(msg.runId)) {
        continue;
      }
      if (msg.id && seenMessageIds.has(msg.id)) continue;
      if (typeof msg.text === "string" && msg.text.length > 0) {
        const tokens = estimateContextTextTokens(msg.text);
        addDetailItem({
          id: msg.role === "user" ? "messages:user" : "messages:assistant",
          bucket: "messages",
          label: msg.role === "user" ? "User messages" : "Assistant replies",
          badge: msg.role === "user" ? "user" : "assistant",
          tokens,
        });
      }
    }
  }

  // Mirror server-side static MCP schema inference when a provider (e.g. Antigravity / Pi / Codex)
  // did not emit an explicit `context_injection(sourceKind: "mcp")` frame, yet real MCP tool calls
  // (e.g. `prismux.prismux_invoke`, `mcp__prismux__*`) were observed in the active window.
  const hasExplicitMcpSchema =
    serverBucketExcess.mcp > 0 ||
    [...detailItemsById.values()].some(
      (entry) => entry.bucket === "mcp" && entry.estimatedTokens > 0,
    );
  if (!hasExplicitMcpSchema) {
    const observedToolsByServer = new Map<string, Set<string>>();
    for (const entry of detailItemsById.values()) {
      if (entry.bucket !== "tool_calls" || !entry.id.startsWith("tool_calls:mcp:")) continue;
      const rest = entry.id.slice("tool_calls:mcp:".length);
      const sepIdx = rest.indexOf(":");
      const serverName = (sepIdx > 0 ? rest.slice(0, sepIdx) : rest).trim();
      const toolName = (sepIdx > 0 ? rest.slice(sepIdx + 1) : entry.label).trim();
      if (!serverName) continue;
      let tools = observedToolsByServer.get(serverName);
      if (!tools) {
        tools = new Set();
        observedToolsByServer.set(serverName, tools);
      }
      tools.add(toolName || "tool");
    }
    for (const [serverName, tools] of observedToolsByServer.entries()) {
      const lower = serverName.toLowerCase();
      const safeCount = Math.max(1, tools.size);
      const estTokens =
        lower === "prismux" || lower.startsWith("prismux-")
          ? Math.min(3_600, Math.max(1_500, safeCount * 200))
          : Math.min(3_200, Math.max(360, safeCount * 180));
      addDetailItem({
        id: `mcp:server:${lower}`,
        bucket: "mcp",
        label: serverName,
        badge: "mcp",
        tokens: estTokens,
        replace: true,
        count: safeCount,
      });
    }
  }

  // Single source of truth: derive bucket totals directly from `detailItemsById` (+ any un-itemized
  // server summary tail) so replace-latest updates can never double-accumulate across turns.
  const bucketEst: Record<ContextBreakdownBucketKey, number> = {
    system_prompt: serverBucketExcess.system_prompt,
    skills: serverBucketExcess.skills,
    tools: serverBucketExcess.tools,
    mcp: serverBucketExcess.mcp,
    memory: serverBucketExcess.memory,
    tool_calls: serverBucketExcess.tool_calls,
    messages: serverBucketExcess.messages,
  };
  for (const item of detailItemsById.values()) {
    if (item.estimatedTokens > 0) {
      bucketEst[item.bucket] += item.estimatedTokens;
    }
  }

  const observedBeforeOmitted =
    bucketEst.system_prompt +
    bucketEst.skills +
    bucketEst.tools +
    bucketEst.mcp +
    bucketEst.memory +
    bucketEst.tool_calls +
    bucketEst.messages;

  // Account conservatively for wire-omitted live tool results not covered by serverSummary.
  if (omittedToolResultCount > 0) {
    const remainingBudget = Math.max(0, usedTokens - observedBeforeOmitted);
    const conservativePerOmitted = Math.min(
      900,
      Math.max(220, Math.round(remainingBudget / (omittedToolResultCount * 3))),
    );
    const omittedTokens = omittedToolResultCount * conservativePerOmitted;
    bucketEst.tool_calls += omittedTokens;
  }

  const transcriptTotal =
    bucketEst.system_prompt +
    bucketEst.skills +
    bucketEst.tools +
    bucketEst.mcp +
    bucketEst.memory +
    bucketEst.tool_calls +
    bucketEst.messages;

  if (transcriptTotal > 0) {
    // Distinguish two fundamentally different under-estimated cases when `transcriptTotal < usedTokens`:
    // A) Opaque headless/ACP subprocess (`isOpaqueSingleMessageFallback`): Prismux observed zero
    //    system/tool/MCP/skill/memory items and only a tiny user prompt (< 100 est. tokens vs huge
    //    `usedTokens`). Do NOT dump the opaque native harness window into `messages` (Issue #33).
    // B) Observable structured transcript (Prismux/DSH/Claude/Codex with `serverSummary` or any
    //    observed system/tool/MCP/skill/memory item or substantive messages): NEVER multiply
    //    static `tools` definitions to absorb unexposed multimodal images or conversation history;
    //    keep measured non-message buckets at their real sizes (plus modest missing baseline fills)
    //    and attribute the remaining gap honestly to `messages`.
    if (transcriptTotal < usedTokens) {
      const hasObservedNonMessageContext =
        serverSummaryUsable ||
        bucketEst.system_prompt > 0 ||
        bucketEst.skills > 0 ||
        bucketEst.tools > 0 ||
        bucketEst.mcp > 0 ||
        bucketEst.memory > 0 ||
        bucketEst.tool_calls > 0;
      const isOpaqueSingleMessageFallback =
        !hasObservedNonMessageContext &&
        bucketEst.messages < 100 &&
        transcriptTotal < usedTokens * 0.1;

      let remainingGap = usedTokens - transcriptTotal;
      if (transcriptTotal < usedTokens * 0.78) {
        const hasObservedExplicitSystemPrompt = [...detailItemsById.keys()].some(
          (id) =>
            id.startsWith("system_prompt:system-prompt:") ||
            id.startsWith("system_prompt:prismux-instructions:"),
        );
        const hasObservedToolDefinitions = detailItemsById.has("tools:definitions");

        if (!hasObservedExplicitSystemPrompt && remainingGap > 0) {
          const basePromptFill = Math.min(
            remainingGap,
            Math.min(2_000, Math.max(900, Math.round(remainingGap * 0.15))),
          );
          bucketEst.system_prompt += basePromptFill;
          remainingGap -= basePromptFill;
        }
        if (!hasObservedToolDefinitions && remainingGap > 0) {
          const maxToolSchemaFill = activeWindowTurnCount <= 2 ? 6_500 : 4_500;
          const toolSchemaFill = Math.min(remainingGap, maxToolSchemaFill);
          bucketEst.tools += toolSchemaFill;
          remainingGap -= toolSchemaFill;
        }
      }
      if (!isOpaqueSingleMessageFallback && remainingGap > 0) {
        bucketEst.messages += remainingGap;
      }
    }

    const rawBuckets: Array<{
      readonly key: string;
      readonly label: string;
      readonly group: ContextBreakdownGroup;
      readonly weight: number;
    }> = [];

    for (const meta of BUCKET_META) {
      const weight = bucketEst[meta.bucket];
      if (weight > 0) {
        rawBuckets.push({
          key: meta.bucket,
          label: meta.bucket,
          group: meta.group,
          weight,
        });
      }
    }

    const apportioned = apportionTokensLargestRemainder(
      rawBuckets.map((b) => b.weight),
      usedTokens,
    );
    const apportionedByKey = new Map<string, number>();
    const activeRows: ContextBreakdownCategory[] = rawBuckets
      .map((bucket, idx) => {
        const tokens = apportioned[idx] ?? 0;
        apportionedByKey.set(bucket.key, tokens);
        return {
          key: bucket.key,
          label: bucket.label,
          tokens,
          percent: pctOfMax(tokens),
          group: bucket.group,
          color: resolveBreakdownColor(bucket.key, idx),
          estimated: true,
        };
      })
      .filter((row) => row.tokens > 0);

    // Scale detail items proportionally per bucket so item totals never contradict bucket totals.
    const scaledItems: ContextBreakdownDetailItem[] = [];
    for (const meta of BUCKET_META) {
      const bucketTarget = apportionedByKey.get(meta.bucket) ?? 0;
      if (bucketTarget <= 0) continue;
      const bucketRawItems = [...detailItemsById.values()]
        .filter((entry) => entry.bucket === meta.bucket && entry.estimatedTokens > 0)
        .toSorted((a, b) => b.estimatedTokens - a.estimatedTokens || a.id.localeCompare(b.id));
      if (bucketRawItems.length === 0) continue;
      const rawItemSum = bucketRawItems.reduce((acc, entry) => acc + entry.estimatedTokens, 0);
      const scaleTarget =
        transcriptTotal > usedTokens ? bucketTarget : Math.min(bucketTarget, rawItemSum);
      const scaled = apportionTokensLargestRemainder(
        bucketRawItems.map((entry) => entry.estimatedTokens),
        scaleTarget,
      );
      const color = resolveBreakdownColor(meta.bucket, 0);
      for (let i = 0; i < bucketRawItems.length; i += 1) {
        const entry = bucketRawItems[i]!;
        const itemTokens = scaled[i] ?? 0;
        if (itemTokens <= 0) continue;
        scaledItems.push({
          id: entry.id,
          bucket: entry.bucket,
          label: entry.label,
          ...(entry.path !== null ? { path: entry.path } : {}),
          ...(entry.badge !== null ? { badge: entry.badge } : {}),
          ...(entry.count > 1 ? { count: entry.count } : {}),
          tokens: itemTokens,
          percent: pctOfMax(itemTokens),
          color,
        });
      }
    }
    scaledItems.sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id));

    const categories = withRemainingRow(activeRows);
    return {
      usedTokens,
      maxTokens,
      remainingTokens,
      usedPercent,
      remainingPercent,
      compactionCount,
      source: "transcript-estimate",
      summary: summarizeTranscriptOriginBreakdown(apportionedByKey, detailItemsById),
      categories,
      items: scaledItems.slice(0, 40),
      activeWindowTurnCount: activeWindowTurnCount > 0 ? activeWindowTurnCount : null,
      fullHistoryTurnCount: fullHistoryTurnCount > 0 ? fullHistoryTurnCount : null,
      hasFullHistorySummary: serverSummaryUsable,
    };
  }

  // Path 3: Honest provider-reported input / cached / output token split when no transcript items exist
  const cachedInput = nonNegInt(
    activeContextWindow?.lastCachedInputTokens ?? activeContextWindow?.cachedInputTokens,
  );
  const rawInput = nonNegInt(
    activeContextWindow?.lastInputTokens ?? activeContextWindow?.inputTokens,
  );
  const uncachedInput = Math.max(0, rawInput - cachedInput);
  const outputTokens = nonNegInt(
    activeContextWindow?.lastOutputTokens ?? activeContextWindow?.outputTokens,
  );
  const usageBuckets: Array<{
    readonly key: string;
    readonly label: string;
    readonly group: ContextBreakdownGroup;
    readonly weight: number;
  }> = [];
  if (cachedInput > 0) {
    usageBuckets.push({
      key: "cached_context",
      label: "cached_context",
      group: "system",
      weight: cachedInput,
    });
  }
  if (uncachedInput > 0) {
    usageBuckets.push({
      key: "uncached_input",
      label: "uncached_input",
      group: "conversation",
      weight: uncachedInput,
    });
  }
  if (outputTokens > 0) {
    usageBuckets.push({
      key: "output",
      label: "output",
      group: "conversation",
      weight: outputTokens,
    });
  }

  if (usageBuckets.length >= 2) {
    const apportioned = apportionTokensLargestRemainder(
      usageBuckets.map((b) => b.weight),
      usedTokens,
    );
    const activeRows: ContextBreakdownCategory[] = usageBuckets
      .map((bucket, idx) => ({
        key: bucket.key,
        label: bucket.label,
        tokens: apportioned[idx] ?? 0,
        percent: pctOfMax(apportioned[idx] ?? 0),
        group: bucket.group,
        color: resolveBreakdownColor(bucket.key, idx),
        estimated: false,
      }))
      .filter((row) => row.tokens > 0);
    const categories = withRemainingRow(activeRows);
    return {
      usedTokens,
      maxTokens,
      remainingTokens,
      usedPercent,
      remainingPercent,
      compactionCount,
      source: "usage-split",
      summary: summarizeContextCategories(activeRows),
      categories,
      items: [],
      activeWindowTurnCount: serverSummaryUsable ? serverSummary.activeWindowTurnCount : null,
      fullHistoryTurnCount: serverSummaryUsable ? serverSummary.fullHistoryTurnCount : null,
      hasFullHistorySummary: serverSummaryUsable,
    };
  }

  // Path 4: Bare usedTokens only (no transcript items and no input/cached/output split)
  const usedRow: ContextBreakdownCategory = {
    key: "used",
    label: "used",
    tokens: usedTokens,
    percent: pctOfMax(usedTokens),
    group: "conversation",
    color: resolveBreakdownColor("used", 0),
    estimated: false,
  };
  const activeRows = [usedRow];
  return {
    usedTokens,
    maxTokens,
    remainingTokens,
    usedPercent,
    remainingPercent,
    compactionCount,
    source: "total-only",
    summary: summarizeContextCategories(activeRows),
    categories: withRemainingRow(activeRows),
    items: [],
    activeWindowTurnCount: serverSummaryUsable ? serverSummary.activeWindowTurnCount : null,
    fullHistoryTurnCount: serverSummaryUsable ? serverSummary.fullHistoryTurnCount : null,
    hasFullHistorySummary: serverSummaryUsable,
  };
}

const NATIVE_SUBAGENT_TOOL_NAMES = new Set<string>([
  "task",
  "agent",
  "invoke_subagent",
  "start_subagent",
  "subagent",
  "subagent_fork",
  "spawn_agent",
  "spawn_subagent",
  "delegate_task",
]);

interface ExtractedChildThreadUsage {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly hasCacheSplit: boolean;
  readonly tokensByModel: ReadonlyMap<string, number>;
  readonly nativeSessionIds: readonly string[];
}

function isDroppedProviderTurn(turn: OrchestrationV2ProviderTurn): boolean {
  return (turn as { readonly promptDropped?: unknown }).promptDropped === true;
}

function extractChildThreadUsage(child: SubagentThreadTelemetryInput): ExtractedChildThreadUsage {
  const projection = child.projection;
  const nativeSessionIds: string[] = [];
  for (const providerThread of projection?.providerThreads ?? []) {
    const nativeId = providerThread.nativeThreadRef?.nativeId?.trim();
    if (nativeId && !nativeSessionIds.includes(nativeId)) {
      nativeSessionIds.push(nativeId);
    }
  }

  const fallbackModelRaw =
    child.model?.trim() || projection?.thread?.modelSelection?.model?.trim() || null;
  const fallbackModel =
    fallbackModelRaw && fallbackModelRaw !== "unknown"
      ? unwrapUsageModelSlug(fallbackModelRaw)
      : null;

  const tokensByModel = new Map<string, number>();
  let uncachedInputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let nestedOtherTokens = 0;
  let hasCacheSplit = false;

  for (const turn of projection?.providerTurns ?? []) {
    if (isDroppedProviderTurn(turn)) continue;
    const extracted = extractTurnUsageDetail(turn);
    if (extracted.otherUsageTokens > 0) {
      nestedOtherTokens += extracted.otherUsageTokens;
    }
    if (!extracted.hasMeasuredTokens) continue;
    uncachedInputTokens += extracted.uncachedInputTokens;
    cachedInputTokens += extracted.cachedInputTokens;
    cacheCreationTokens += extracted.cacheCreationTokens;
    outputTokens += extracted.outputTokens;
    totalTokens += extracted.totalTokens;
    if (
      extracted.uncachedInputTokens > 0 ||
      extracted.cachedInputTokens > 0 ||
      extracted.cacheCreationTokens > 0
    ) {
      hasCacheSplit = true;
    }
    const primaryModelRaw = extracted.reportedModels[0] ?? fallbackModel;
    const primaryModel = primaryModelRaw ? unwrapUsageModelSlug(primaryModelRaw) : null;
    if (primaryModel && primaryModel !== "unknown") {
      tokensByModel.set(
        primaryModel,
        (tokensByModel.get(primaryModel) ?? 0) + extracted.totalTokens,
      );
    }
  }

  // Fallback for ACP subagents that reported `usage_update` on `providerThread.contextUsage`
  // without emitting a separate child `providerTurn`.
  if (totalTokens === 0) {
    let bestDirectionalTotal = 0;
    let bestDirectionalSplit: {
      readonly uncached: number;
      readonly cached: number;
      readonly output: number;
    } | null = null;
    let bestUsedOnly = 0;
    for (const providerThread of projection?.providerThreads ?? []) {
      const ctx = providerThread.contextUsage;
      if (!ctx) continue;
      const rawInput = nonNegInt(ctx.inputTokens);
      const rawCached = nonNegInt(ctx.cachedInputTokens);
      const rawOutput = nonNegInt(ctx.outputTokens);
      if (rawInput + rawCached + rawOutput > 0) {
        const split = splitPromptInputTokens(rawInput, rawCached, 0);
        const dirTotal = split.uncached + split.cached + rawOutput;
        if (dirTotal > bestDirectionalTotal) {
          bestDirectionalTotal = dirTotal;
          bestDirectionalSplit = {
            uncached: split.uncached,
            cached: split.cached,
            output: rawOutput,
          };
        }
      } else {
        bestUsedOnly = Math.max(bestUsedOnly, nonNegInt(ctx.usedTokens));
      }
    }
    if (bestDirectionalSplit !== null && bestDirectionalTotal > 0) {
      uncachedInputTokens = bestDirectionalSplit.uncached;
      cachedInputTokens = bestDirectionalSplit.cached;
      outputTokens = bestDirectionalSplit.output;
      totalTokens = bestDirectionalTotal;
      hasCacheSplit = bestDirectionalSplit.uncached + bestDirectionalSplit.cached > 0;
      if (fallbackModel && fallbackModel !== "unknown") {
        tokensByModel.set(
          fallbackModel,
          (tokensByModel.get(fallbackModel) ?? 0) + bestDirectionalTotal,
        );
      }
    } else if (bestUsedOnly > 0) {
      totalTokens = bestUsedOnly;
      if (fallbackModel && fallbackModel !== "unknown") {
        tokensByModel.set(fallbackModel, (tokensByModel.get(fallbackModel) ?? 0) + bestUsedOnly);
      }
    }
  }

  return {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    totalTokens: totalTokens + nestedOtherTokens,
    hasCacheSplit,
    tokensByModel,
    nativeSessionIds,
  };
}

/**
 * Derives complete active-session telemetry directly from the active thread's
 * server projection, context window, and local timing tracker.
 * Strictly zero cross-thread or global leakage.
 */
export function deriveSessionTelemetryDetail(
  input: DeriveSessionTelemetryDetailInput,
): SessionTelemetryDetailSnapshot {
  const {
    threadId,
    serverProjection,
    activeContextWindow,
    providerStatuses,
    activeProvider,
    activeModel,
    turnTimingsById,
    activeLiveTps,
    activeLiveTtftMs,
    descendantThreads = [],
  } = input;
  const now = input.now ?? Date.now();

  const runs = serverProjection?.runs ?? [];
  const activeRuns = runs.filter((run) => run.status !== "rolled_back");
  const rolledBackRunIds = new Set(
    runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const turns = (serverProjection?.providerTurns ?? []).filter(
    (turn) => !isDroppedProviderTurn(turn),
  );
  const rawTurnItems =
    serverProjection?.turnItems && serverProjection.turnItems.length > 0
      ? serverProjection.turnItems
      : (serverProjection?.visibleTurnItems ?? []).map((entry) => entry.item);
  const nodes = serverProjection?.nodes ?? [];
  const subagents = (serverProjection?.subagents ?? []).filter(
    (sub) => sub.runId === null || !rolledBackRunIds.has(sub.runId),
  );

  // Index descendant child threads by threadId (deduplicating and excluding self).
  const descendantByThreadId = new Map<string, SubagentThreadTelemetryInput>();
  for (const child of descendantThreads) {
    const childId = child.threadId?.trim();
    if (!childId || childId === threadId || descendantByThreadId.has(childId)) continue;
    descendantByThreadId.set(childId, child);
  }
  const childUsageByThreadId = new Map<string, ExtractedChildThreadUsage>();
  for (const [childId, child] of descendantByThreadId) {
    childUsageByThreadId.set(childId, extractChildThreadUsage(child));
  }

  // 1. Turns / rounds count
  let userMessageCount = 0;
  for (const msg of serverProjection?.messages ?? []) {
    if (msg.role === "user") userMessageCount += 1;
  }
  if (userMessageCount === 0) {
    for (const item of rawTurnItems) {
      if (item.type === "user_message") userMessageCount += 1;
    }
  }
  const rounds = activeRuns.length > 0 ? activeRuns.length : userMessageCount;

  // 2. Steps & tool call durations
  let stepItemCount = 0;
  const toolIntervals: Array<[number, number]> = [];
  const coveredToolNodeIds = new Set<string>();
  const coveredSubagentIds = new Set<string>();

  for (const item of rawTurnItems) {
    if (item.runId !== null && rolledBackRunIds.has(item.runId)) continue;
    if (!NON_STEP_TURN_ITEM_TYPES.has(item.type)) {
      stepItemCount += 1;
    }
    if (item.deferredWork && item.deferredWork.itemCount > 0) {
      stepItemCount += item.deferredWork.itemCount;
    }
    if (TOOL_TURN_ITEM_TYPES.has(item.type)) {
      const startMs = parseTelemetryTimestampMs(item.startedAt);
      const endMs = parseTelemetryTimestampMs(item.completedAt);
      if (startMs !== null && endMs !== null && endMs > startMs) {
        toolIntervals.push([startMs, endMs]);
        if (item.nodeId) coveredToolNodeIds.add(item.nodeId);
        if (item.type === "subagent") coveredSubagentIds.add(item.subagentId);
      }
    }
  }

  let nonRootNodeCount = 0;
  for (const node of nodes) {
    if (node.runId !== null && rolledBackRunIds.has(node.runId)) continue;
    if (node.kind !== "root_turn" && node.kind !== "system") {
      nonRootNodeCount += 1;
    }
    if (
      (node.kind === "tool_call" || node.kind === "subagent") &&
      !coveredToolNodeIds.has(node.id)
    ) {
      const startMs = parseTelemetryTimestampMs(node.startedAt);
      const endMs = parseTelemetryTimestampMs(node.completedAt);
      if (startMs !== null && endMs !== null && endMs > startMs) {
        toolIntervals.push([startMs, endMs]);
        coveredToolNodeIds.add(node.id);
      }
    }
  }

  // Deduplicate subagents across projection.subagents, recursive descendant threads,
  // untracked subagent turnItems, and native turnTokenUsage.otherUsage.
  let workflowExtraDurationMs = 0;
  let workflowToolCalls = 0;
  let subagentCount = 0;
  let nativeWorkflowTokens = 0;
  let nativeChildProjectionTokens = 0;
  let unmeasuredNativeSubagentCount = 0;
  let appOwnedSubagentTokens = 0;
  let descendantOnlySubagentTokens = 0;
  let subagentUncached = 0;
  let subagentCached = 0;
  let subagentCacheCreate = 0;
  let subagentOutput = 0;

  const subagentChildThreadIds: string[] = [];
  const measuredSubagentChildThreadIds: string[] = [];
  const subagentNativeSessionIds: string[] = [];
  const unmeasuredSubagentMatchIds: string[] = [];
  const unmeasuredNativeSubagentMatchIds: string[] = [];
  const seenChildThreads = new Set<string>();
  const seenSubagentIds = new Set<string>();
  const seenNativeTaskIds = new Set<string>();
  const runsWithTrackedSubagents = new Set<string>();
  const consumedDescendantThreadIds = new Set<string>();
  const subagentTokensByModel = new Map<string, number>();

  const registerChildThreadId = (childId: string | null | undefined) => {
    const trimmed = childId?.trim();
    if (!trimmed || trimmed === threadId || seenChildThreads.has(trimmed)) return;
    seenChildThreads.add(trimmed);
    subagentChildThreadIds.push(trimmed);
  };

  const registerNativeSessionIds = (ids: readonly string[]) => {
    for (const nativeId of ids) {
      if (nativeId && !subagentNativeSessionIds.includes(nativeId)) {
        subagentNativeSessionIds.push(nativeId);
      }
    }
  };

  const registerUnmeasuredMatchId = (
    id: string,
    origin: "provider_native" | "app_owned" | "descendant",
  ) => {
    if (!id) return;
    const bucket =
      origin === "provider_native" ? unmeasuredNativeSubagentMatchIds : unmeasuredSubagentMatchIds;
    if (!bucket.includes(id)) {
      bucket.push(id);
    }
  };

  const absorbDescendantUsage = (
    childId: string,
    origin: "provider_native" | "app_owned" | "descendant",
  ): number => {
    if (consumedDescendantThreadIds.has(childId)) return 0;
    const usage = childUsageByThreadId.get(childId);
    if (!usage) {
      registerUnmeasuredMatchId(childId, origin);
      return 0;
    }
    consumedDescendantThreadIds.add(childId);
    registerNativeSessionIds(usage.nativeSessionIds);
    if (usage.totalTokens > 0) {
      if (!measuredSubagentChildThreadIds.includes(childId)) {
        measuredSubagentChildThreadIds.push(childId);
      }
      if (usage.hasCacheSplit) {
        subagentUncached += usage.uncachedInputTokens;
        subagentCached += usage.cachedInputTokens;
        subagentCacheCreate += usage.cacheCreationTokens;
      }
      subagentOutput += usage.outputTokens;
      for (const [modelId, modelTokens] of usage.tokensByModel) {
        subagentTokensByModel.set(modelId, (subagentTokensByModel.get(modelId) ?? 0) + modelTokens);
      }
      if (origin === "provider_native") {
        nativeChildProjectionTokens += usage.totalTokens;
      }
      return usage.totalTokens;
    }
    registerUnmeasuredMatchId(childId, origin);
    for (const nativeId of usage.nativeSessionIds) {
      registerUnmeasuredMatchId(nativeId, origin);
    }
    return 0;
  };

  for (const sub of subagents) {
    seenSubagentIds.add(sub.id);
    if (sub.nativeTaskRef?.nativeId) {
      seenNativeTaskIds.add(sub.nativeTaskRef.nativeId);
    }
    if (sub.runId !== null) {
      runsWithTrackedSubagents.add(sub.runId);
    }
    const workflowAgents = sub.workflow?.agents ?? [];
    subagentCount += workflowAgents.length > 0 ? workflowAgents.length : 1;

    registerChildThreadId(sub.childThreadId);
    const linkedChildIds: string[] = [];
    if (sub.childThreadId) linkedChildIds.push(sub.childThreadId);
    for (const agent of workflowAgents) {
      registerChildThreadId(agent.childThreadId);
      if (agent.childThreadId && !linkedChildIds.includes(agent.childThreadId)) {
        linkedChildIds.push(agent.childThreadId);
      }
    }

    let subChildMeasuredTokens = 0;
    for (const linkedChildId of linkedChildIds) {
      subChildMeasuredTokens += absorbDescendantUsage(
        linkedChildId,
        sub.origin === "provider_native" ? "provider_native" : "app_owned",
      );
    }

    const wfTokens =
      nonNegInt(sub.workflow?.totalTokens) ||
      workflowAgents.reduce((acc, agent) => acc + nonNegInt(agent.totalTokens), 0);
    if (sub.origin === "provider_native") {
      nativeWorkflowTokens += wfTokens;
      if (subChildMeasuredTokens === 0) {
        unmeasuredNativeSubagentCount += 1;
      }
    } else {
      appOwnedSubagentTokens += Math.max(wfTokens, subChildMeasuredTokens);
    }

    if (sub.workflow?.toolCalls) {
      workflowToolCalls += nonNegInt(sub.workflow.toolCalls);
    }

    if (!coveredSubagentIds.has(sub.id) && !coveredToolNodeIds.has(sub.id)) {
      const startMs = parseTelemetryTimestampMs(sub.startedAt);
      const endMs = parseTelemetryTimestampMs(sub.completedAt);
      if (startMs !== null && endMs !== null && endMs > startMs) {
        toolIntervals.push([startMs, endMs]);
      } else if (sub.workflow?.durationMs && sub.workflow.durationMs > 0) {
        workflowExtraDurationMs += nonNegInt(sub.workflow.durationMs);
      }
    }
  }

  // Source 2: Descendant child threads (Swarm / MCP / server / provider / ACP child threads)
  // not already represented in `serverProjection.subagents`.
  for (const [childId] of descendantByThreadId) {
    if (seenChildThreads.has(childId)) continue;
    registerChildThreadId(childId);
    subagentCount += 1;
    descendantOnlySubagentTokens += absorbDescendantUsage(childId, "descendant");
  }

  // Source 3: Untracked native subagent turnItems (e.g. when `serverProjection.subagents` is partial/empty).
  for (const item of rawTurnItems) {
    if (item.runId !== null && rolledBackRunIds.has(item.runId)) continue;
    if (item.type === "subagent") {
      const itemSubId = item.subagentId;
      const itemChildId = item.childThreadId;
      const itemNativeId = item.nativeItemRef?.nativeId;
      if (
        (itemSubId && seenSubagentIds.has(itemSubId)) ||
        (itemChildId && seenChildThreads.has(itemChildId)) ||
        (itemNativeId && seenNativeTaskIds.has(itemNativeId))
      ) {
        continue;
      }
      if (itemSubId) seenSubagentIds.add(itemSubId);
      if (itemNativeId) seenNativeTaskIds.add(itemNativeId);
      if (itemChildId) {
        registerChildThreadId(itemChildId);
        descendantOnlySubagentTokens += absorbDescendantUsage(itemChildId, "descendant");
      }
      subagentCount += 1;
      continue;
    }
    if (item.type === "dynamic_tool") {
      const rawToolName = (item as { readonly toolName?: unknown }).toolName;
      const toolName = typeof rawToolName === "string" ? rawToolName.trim().toLowerCase() : "";
      if (!NATIVE_SUBAGENT_TOOL_NAMES.has(toolName)) continue;
      const itemNativeId = item.nativeItemRef?.nativeId;
      if (itemNativeId && seenNativeTaskIds.has(itemNativeId)) continue;
      if (item.runId !== null && runsWithTrackedSubagents.has(item.runId)) continue;
      if (itemNativeId) seenNativeTaskIds.add(itemNativeId);
      subagentCount += 1;
    }
  }

  const mergedToolIntervals = mergeTimeIntervals(toolIntervals);
  const rawToolDurationMs = sumIntervalMs(mergedToolIntervals) + workflowExtraDurationMs;
  const toolCallDurationMs = rawToolDurationMs > 0 ? rawToolDurationMs : null;

  // 3. Per-turn tokens, timings, TTFT, TPS, multi-model distribution, and native subagent usage
  let samples = 0;
  let totalUncached = 0;
  let totalCached = 0;
  let totalCacheCreate = 0;
  let totalOutput = 0;
  let totalReasoning = 0;
  let sessionTotalTokens = 0;
  let otherUsageTotal = 0;
  let turnsWithSubagents = 0;

  let ttftSum = 0;
  let ttftSampleCount = 0;
  let timedOutputSum = 0;
  let timedGenMsSum = 0;
  let tpsSum = 0;
  let tpsSampleCount = 0;
  let latestRequestTps: number | null = null;

  const turnIntervals: Array<[number, number]> = [];
  let turnExtraModelDurationMs = 0;
  const tokensByModel = new Map<string, number>();
  const distinctSampledModels: string[] = [];
  let latestSampledModelId: string | null = null;

  const recordSampledModel = (modelId: string | null | undefined, updateLatest = true) => {
    const cleaned = modelId ? unwrapUsageModelSlug(modelId) : "";
    if (!cleaned || cleaned === "unknown") return;
    if (!distinctSampledModels.includes(cleaned)) {
      distinctSampledModels.push(cleaned);
    }
    if (updateLatest) {
      latestSampledModelId = cleaned;
    }
  };

  for (const turn of turns) {
    const extracted = extractTurnUsageDetail(turn);
    const observed = turnTimingsById?.get(turn.id);
    const startedMs = parseTelemetryTimestampMs(turn.startedAt) ?? observed?.turnStartedAt ?? null;
    const completedMs = parseTelemetryTimestampMs(turn.completedAt);
    const wallDurationMs =
      startedMs !== null && completedMs !== null && completedMs >= startedMs
        ? completedMs - startedMs
        : null;
    // Exclude overlapping tool execution intervals when falling back to turn wall clock.
    const toolOverlapForTurnMs =
      startedMs !== null && completedMs !== null && completedMs > startedMs
        ? overlapDurationMs([[startedMs, completedMs]], mergedToolIntervals)
        : 0;
    const netWallDurationMs =
      wallDurationMs !== null && toolOverlapForTurnMs > 0 && wallDurationMs > toolOverlapForTurnMs
        ? wallDurationMs - toolOverlapForTurnMs
        : wallDurationMs;
    const durationMs =
      (extracted.modelDurationMs !== null && extracted.modelDurationMs > 0
        ? extracted.modelDurationMs
        : null) ?? netWallDurationMs;
    const observedTtftMs =
      startedMs !== null &&
      observed?.firstTokenAt !== null &&
      observed?.firstTokenAt !== undefined &&
      observed.firstTokenAt >= startedMs
        ? observed.firstTokenAt - startedMs
        : null;
    const clampedDurationBound =
      wallDurationMs !== null && extracted.modelDurationMs !== null
        ? Math.min(wallDurationMs, extracted.modelDurationMs)
        : (wallDurationMs ?? extracted.modelDurationMs);
    // Prefer authoritative server-reported TTFT over noisy client WS receive timestamps,
    // and enforce physical invariant `ttftMs <= durationMs`.
    const ttftMs = clampTtftToDuration(extracted.ttftMs ?? observedTtftMs, clampedDurationBound);

    if (startedMs !== null && completedMs !== null && completedMs > startedMs) {
      turnIntervals.push([startedMs, completedMs]);
    } else if (extracted.modelDurationMs !== null && extracted.modelDurationMs > 0) {
      turnExtraModelDurationMs += extracted.modelDurationMs;
    }

    if (extracted.hasSubagents) {
      turnsWithSubagents += 1;
      otherUsageTotal += extracted.otherUsageTokens;
    }

    const hasSample =
      extracted.hasMeasuredTokens ||
      durationMs !== null ||
      ttftMs !== null ||
      extracted.decodeMs !== null;
    if (hasSample) {
      samples += 1;
    }

    if (ttftMs !== null) {
      ttftSum += ttftMs;
      ttftSampleCount += 1;
    }

    if (extracted.hasMeasuredTokens) {
      totalUncached += extracted.uncachedInputTokens;
      totalCached += extracted.cachedInputTokens;
      totalCacheCreate += extracted.cacheCreationTokens;
      totalOutput += extracted.outputTokens;
      totalReasoning += extracted.reasoningTokens;
      sessionTotalTokens += extracted.totalTokens;

      const primaryModelRaw = extracted.reportedModels[0] ?? activeModel?.trim() ?? null;
      const primaryModel = primaryModelRaw ? unwrapUsageModelSlug(primaryModelRaw) : null;
      if (primaryModel && primaryModel !== "unknown") {
        tokensByModel.set(
          primaryModel,
          (tokensByModel.get(primaryModel) ?? 0) + extracted.totalTokens,
        );
      }
      for (const m of extracted.reportedModels) {
        recordSampledModel(m);
      }
      if (extracted.reportedModels.length === 0 && primaryModel) {
        recordSampledModel(primaryModel);
      }
    } else if (extracted.reportedModels.length > 0) {
      for (const m of extracted.reportedModels) {
        recordSampledModel(m);
      }
    }

    if (turn.status !== "running" && turn.status !== "pending" && extracted.outputTokens > 0) {
      const latestStepTps =
        extracted.latestStepOutputTokens !== null && extracted.latestStepDecodeMs !== null
          ? computeOutputTps(
              extracted.latestStepOutputTokens,
              null,
              null,
              extracted.latestStepDecodeMs,
            )
          : null;
      const hasAuthoritativeModelTiming =
        extracted.decodeMs !== null ||
        (extracted.modelDurationMs !== null && extracted.modelDurationMs > 0);
      const tpsOutputTokens =
        extracted.decodeMs !== null
          ? (extracted.decodedOutputTokens ?? extracted.outputTokens)
          : extracted.outputTokens;
      const effectiveGenMs = hasAuthoritativeModelTiming
        ? resolveEffectiveDecodeDurationMs(
            tpsOutputTokens,
            extracted.modelDurationMs,
            extracted.ttftMs,
            extracted.decodeMs,
            {
              allowDurationFallback:
                extracted.modelDurationMs !== null && extracted.modelDurationMs > 0,
            },
          )
        : null;
      if (effectiveGenMs !== null) {
        const turnTps = tpsOutputTokens / (effectiveGenMs / 1_000);
        if (Number.isFinite(turnTps) && turnTps > 0) {
          latestRequestTps = latestStepTps ?? turnTps;
          tpsSum += turnTps;
          tpsSampleCount += 1;
          timedOutputSum += tpsOutputTokens;
          timedGenMsSum += effectiveGenMs;
        }
      } else if (latestStepTps !== null) {
        latestRequestTps = latestStepTps;
      }
    } else if (turn.status === "running" || turn.status === "pending") {
      const latestStepTps =
        extracted.latestStepOutputTokens !== null && extracted.latestStepDecodeMs !== null
          ? computeOutputTps(
              extracted.latestStepOutputTokens,
              null,
              null,
              extracted.latestStepDecodeMs,
            )
          : null;
      if (extracted.outputTokens > 0 && extracted.decodeMs !== null) {
        const pairedLiveOutput = extracted.decodedOutputTokens ?? extracted.outputTokens;
        const liveGenMs = resolveEffectiveDecodeDurationMs(
          pairedLiveOutput,
          extracted.modelDurationMs,
          extracted.ttftMs,
          extracted.decodeMs,
          { allowDurationFallback: false },
        );
        if (liveGenMs !== null) {
          const liveTurnTps = pairedLiveOutput / (liveGenMs / 1_000);
          if (Number.isFinite(liveTurnTps) && liveTurnTps > 0) {
            latestRequestTps = latestStepTps ?? liveTurnTps;
            tpsSum += liveTurnTps;
            tpsSampleCount += 1;
            timedOutputSum += pairedLiveOutput;
            timedGenMsSum += liveGenMs;
          }
        } else if (latestStepTps !== null) {
          latestRequestTps = latestStepTps;
        }
      } else if (latestStepTps !== null) {
        latestRequestTps = latestStepTps;
      }
    }
  }

  // Fallback to activeContextWindow when providerTurns haven't emitted per-turn tokens yet
  if (sessionTotalTokens === 0 && activeContextWindow) {
    const cached = nonNegInt(
      activeContextWindow.lastCachedInputTokens ?? activeContextWindow.cachedInputTokens,
    );
    const cacheCreate = nonNegInt(
      activeContextWindow.lastCacheCreationTokens ?? activeContextWindow.cacheCreationTokens,
    );
    const rawInput = nonNegInt(
      activeContextWindow.lastInputTokens ?? activeContextWindow.inputTokens,
    );
    const split = splitPromptInputTokens(rawInput, cached, cacheCreate);
    const output = nonNegInt(
      activeContextWindow.lastOutputTokens ?? activeContextWindow.outputTokens,
    );
    const reasoning = Math.min(
      output,
      nonNegInt(
        activeContextWindow.lastReasoningOutputTokens ?? activeContextWindow.reasoningOutputTokens,
      ),
    );
    const fallbackTotal = Math.max(
      nonNegInt(activeContextWindow.totalProcessedTokens),
      nonNegInt(activeContextWindow.usedTokens),
      split.uncached + split.cached + split.cacheCreate + output,
    );
    if (fallbackTotal > 0) {
      totalUncached = split.uncached;
      totalCached = split.cached;
      totalCacheCreate = split.cacheCreate;
      totalOutput = output;
      totalReasoning = reasoning;
      sessionTotalTokens = fallbackTotal;
      if (samples === 0) samples = 1;
      if (activeModel && activeModel.trim() && activeModel.trim() !== "unknown") {
        const cleanedActiveModel = unwrapUsageModelSlug(activeModel);
        tokensByModel.set(cleanedActiveModel, fallbackTotal);
        recordSampledModel(cleanedActiveModel);
      }
    }
    if (latestRequestTps === null && output > 0 && activeContextWindow.durationMs) {
      const ctxTps = computeOutputTps(output, activeContextWindow.durationMs, null);
      if (ctxTps !== null) {
        latestRequestTps = ctxTps;
        tpsSum += ctxTps;
        tpsSampleCount += 1;
      }
    }
  }

  // Merge subagent model tokens into multi-model distribution (without overwriting root's latestSampledModelId).
  for (const [subModelId, subModelTokens] of subagentTokensByModel) {
    if (subModelTokens <= 0) continue;
    tokensByModel.set(subModelId, (tokensByModel.get(subModelId) ?? 0) + subModelTokens);
    recordSampledModel(subModelId, false);
  }
  // When native subagents report an explicit model and usage arrived via `otherUsage`
  // (no child projection turns), attribute that native `otherUsage` to the native subagent's model.
  const unmeasuredNativeOtherTokens =
    unmeasuredNativeSubagentCount > 0
      ? otherUsageTotal
      : Math.max(0, otherUsageTotal - nativeChildProjectionTokens);
  let nativeOtherUsageAttributedModel: string | null = null;
  if (unmeasuredNativeOtherTokens > 0) {
    const explicitNativeModels: string[] = [];
    for (const sub of subagents) {
      if (sub.origin !== "provider_native") continue;
      if (sub.childThreadId && measuredSubagentChildThreadIds.includes(sub.childThreadId)) continue;
      const cleaned = sub.model ? unwrapUsageModelSlug(sub.model) : "";
      if (cleaned && cleaned !== "unknown" && !explicitNativeModels.includes(cleaned)) {
        explicitNativeModels.push(cleaned);
      }
    }
    if (explicitNativeModels.length === 1) {
      const nativeModel = explicitNativeModels[0]!;
      nativeOtherUsageAttributedModel = nativeModel;
      tokensByModel.set(
        nativeModel,
        (tokensByModel.get(nativeModel) ?? 0) + unmeasuredNativeOtherTokens,
      );
      recordSampledModel(nativeModel, false);
    }
  }

  if (typeof activeLiveTps === "number" && Number.isFinite(activeLiveTps) && activeLiveTps > 0) {
    latestRequestTps = activeLiveTps;
  }

  // Model call duration = merged turn wall time minus overlapping merged tool intervals
  const mergedTurnIntervals = mergeTimeIntervals(turnIntervals);
  const totalTurnWallMs = sumIntervalMs(mergedTurnIntervals);
  let modelCallDurationMs: number | null = null;
  if (totalTurnWallMs > 0) {
    const toolOverlapInsideTurns = overlapDurationMs(mergedTurnIntervals, mergedToolIntervals);
    const netModelMs = totalTurnWallMs - toolOverlapInsideTurns;
    modelCallDurationMs =
      (netModelMs > 0 ? netModelMs : totalTurnWallMs) + turnExtraModelDurationMs;
  } else if (turnExtraModelDurationMs > 0) {
    modelCallDurationMs = Math.round(turnExtraModelDurationMs);
  } else if (activeContextWindow?.durationMs && activeContextWindow.durationMs > 0) {
    modelCallDurationMs = nonNegInt(activeContextWindow.durationMs);
  }

  if (
    ttftSampleCount === 0 &&
    typeof activeLiveTtftMs === "number" &&
    Number.isFinite(activeLiveTtftMs) &&
    activeLiveTtftMs >= 0
  ) {
    const hasInFlightTurn = turns.some(
      (turn) => turn.status === "running" || turn.status === "pending",
    );
    const effectiveActiveTtft = hasInFlightTurn
      ? activeLiveTtftMs
      : (clampTtftToDuration(activeLiveTtftMs, modelCallDurationMs) ?? activeLiveTtftMs);
    ttftSum = effectiveActiveTtft;
    ttftSampleCount = 1;
  }

  const effectiveSubagentCount = subagentCount > 0 ? subagentCount : turnsWithSubagents;
  const nativeOtherUsageBaseline = Math.max(otherUsageTotal, nativeWorkflowTokens);
  const effectiveNativeSubagentTokens =
    unmeasuredNativeSubagentCount > 0
      ? nativeOtherUsageBaseline + nativeChildProjectionTokens
      : Math.max(nativeOtherUsageBaseline, nativeChildProjectionTokens);
  const subagentTotalTokens =
    effectiveNativeSubagentTokens + appOwnedSubagentTokens + descendantOnlySubagentTokens;

  const steps = Math.max(
    stepItemCount + workflowToolCalls,
    nonRootNodeCount,
    activeContextWindow?.toolUses ? nonNegInt(activeContextWindow.toolUses) : 0,
    samples > 0 && rounds > 0 ? samples : 0,
  );

  const sessionTps =
    timedOutputSum > 0 && timedGenMsSum > 0
      ? timedOutputSum / (timedGenMsSum / 1_000)
      : tpsSampleCount > 0
        ? tpsSum / tpsSampleCount
        : latestRequestTps;

  const avgTtftMs = ttftSampleCount > 0 ? ttftSum / ttftSampleCount : null;
  const textOutputTokens = Math.max(0, totalOutput - totalReasoning);
  const effectiveUncachedInput = totalUncached + totalCacheCreate;
  const cacheHitRate = computeCacheHitRate(
    totalUncached + subagentUncached,
    totalCached + subagentCached,
    totalCacheCreate + subagentCacheCreate,
  );
  const modelDistribution = buildModelDistribution(tokensByModel, providerStatuses, activeProvider);

  const latestSampledModelDisplayName = latestSampledModelId
    ? resolveModelDisplayName(latestSampledModelId, providerStatuses, activeProvider)
    : null;

  const contextBreakdown = deriveSessionContextBreakdown({
    serverProjection,
    activeContextWindow,
    providerCategories: input.contextBreakdownCategories,
  });

  const activeProviderThreadId = serverProjection?.thread?.activeProviderThreadId ?? null;
  const projectionTurnItems =
    serverProjection?.turnItems ??
    serverProjection?.visibleTurnItems?.map((entry) => entry.item) ??
    [];
  let latestCompletedCompactionId: string | null = null;
  for (let index = projectionTurnItems.length - 1; index >= 0; index -= 1) {
    const item = projectionTurnItems[index];
    if (
      item &&
      item.type === "compaction" &&
      item.status === "completed" &&
      (activeProviderThreadId === null ||
        item.providerThreadId == null ||
        item.providerThreadId === activeProviderThreadId)
    ) {
      latestCompletedCompactionId = String(item.id);
      break;
    }
  }
  const latestCompletedCompactionKey =
    latestCompletedCompactionId !== null
      ? `${threadId}:${latestCompletedCompactionId}`
      : contextBreakdown.compactionCount > 0
        ? `${threadId}:count:${contextBreakdown.compactionCount}`
        : null;
  const hasPostCompactionContextReset =
    latestCompletedCompactionKey !== null && activeContextWindow === null;

  return {
    threadId,
    rounds,
    steps,
    samples,
    modelCallDurationMs,
    toolCallDurationMs,
    avgTtftMs,
    ttftSampleCount,
    sessionTps,
    latestRequestTps,
    textOutputTokens,
    reasoningOutputTokens: totalReasoning,
    uncachedInputTokens: effectiveUncachedInput,
    cachedInputTokens: totalCached,
    cacheCreationTokens: totalCacheCreate,
    outputTokens: totalOutput,
    sessionTotalTokens,
    cacheHitRate,
    subagentCount: effectiveSubagentCount,
    subagentTotalTokens,
    subagentChildThreadIds,
    measuredSubagentChildThreadIds,
    subagentNativeSessionIds,
    unmeasuredSubagentMatchIds,
    unmeasuredNativeSubagentMatchIds,
    nativeOtherUsageTokens: nativeOtherUsageBaseline,
    nativeOtherUsageAttributedModel,
    subagentUncachedInputTokens: subagentUncached,
    subagentCachedInputTokens: subagentCached,
    subagentCacheCreationTokens: subagentCacheCreate,
    subagentOutputTokens: subagentOutput,
    aggregatedTaskTotalTokens: sessionTotalTokens + subagentTotalTokens,
    modelDistribution,
    distinctSampledModels,
    latestSampledModelId,
    latestSampledModelDisplayName,
    compactionCount: contextBreakdown.compactionCount,
    latestCompletedCompactionKey,
    hasPostCompactionContextReset,
    contextBreakdown,
    updatedAt: now,
  };
}

function localDayKeyFromMs(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function resolveGlobalTodayAndMonthTokens(input: {
  readonly mergedUsage?: Pick<MergedUsage, "totalTokens" | "daily"> | null | undefined;
  readonly todayDay?: string | null | undefined;
  readonly callLogs?: readonly UsageCallLogRecord[] | undefined;
}): { readonly todayTokens: number; readonly monthTokens: number } {
  const todayDay = input.todayDay?.trim() || localDayKeyFromMs(Date.now());
  const monthPrefix = todayDay.slice(0, 7);

  let todayFromMerged = 0;
  let monthFromMerged = 0;
  const daily = input.mergedUsage?.daily;
  if (Array.isArray(daily) && daily.length > 0) {
    for (const bucket of daily) {
      if (bucket.day === todayDay) {
        todayFromMerged += nonNegInt(bucket.totalTokens);
      }
      if (bucket.day.startsWith(monthPrefix)) {
        monthFromMerged += nonNegInt(bucket.totalTokens);
      }
    }
  } else if (input.mergedUsage && input.mergedUsage.totalTokens > 0) {
    monthFromMerged = nonNegInt(input.mergedUsage.totalTokens);
  }

  let todayFromLiveLogs = 0;
  let monthFromLiveLogs = 0;
  if (input.callLogs && input.callLogs.length > 0) {
    for (const log of input.callLogs) {
      if (log.source !== "live") continue;
      const logDay = localDayKeyFromMs(log.timestamp);
      if (logDay === todayDay) {
        todayFromLiveLogs += nonNegInt(log.totalTokens);
      }
      if (logDay.startsWith(monthPrefix)) {
        monthFromLiveLogs += nonNegInt(log.totalTokens);
      }
    }
  }

  const todayTokens = todayFromMerged > 0 ? todayFromMerged : todayFromLiveLogs;
  const monthTokens = Math.max(
    monthFromMerged > 0 ? monthFromMerged : monthFromLiveLogs,
    todayTokens,
  );
  return { todayTokens, monthTokens };
}

/**
 * Active-session telemetry display for the 3 composer triggers/popovers.
 * Strictly thread-scoped; `mergedUsage` is ONLY for Popover 2 global Today/Month cards.
 */
export function resolveSessionTelemetryDisplay(
  input: SessionTelemetryDisplayInput,
): ResolvedTelemetryDisplay {
  const {
    detail = null,
    live = null,
    contextWindow = null,
    callLogs = [],
    mergedUsage = null,
    todayDay = null,
    providerStatuses,
    selectedModelId = null,
    selectedProvider = null,
  } = input;

  const threadId = input.threadId ?? detail?.threadId ?? live?.threadId ?? null;

  // Strictly thread-scoped call logs (never pull other threads into active session!)
  const threadLogs = threadId !== null ? callLogs.filter((log) => log.threadId === threadId) : [];

  // Aggregate thread-scoped logs in chronological/recency order
  let logTotalTokens = 0;
  let logUncached = 0;
  let logCached = 0;
  let logCacheCreate = 0;
  let logOutput = 0;
  let logReasoning = 0;
  let logDurationSum = 0;
  let logTtftSum = 0;
  let logTtftCount = 0;
  let logTimedOutput = 0;
  let logTimedGenMs = 0;
  let logTpsSum = 0;
  let logTpsCount = 0;
  let logLatestTps: number | null = null;
  let logLatestModelId: string | null = null;
  const logTokensByModel = new Map<string, number>();
  const logDistinctModels: string[] = [];

  for (const log of threadLogs) {
    logTotalTokens += nonNegInt(log.totalTokens);
    logUncached += nonNegInt(log.inputTokens);
    logCached += nonNegInt(log.cachedInputTokens);
    logCacheCreate += nonNegInt(log.cacheCreationTokens);
    logOutput += nonNegInt(log.outputTokens);
    logReasoning += Math.min(nonNegInt(log.outputTokens), nonNegInt(log.reasoningTokens));
    if (log.durationMs !== null && log.durationMs > 0) {
      logDurationSum += log.durationMs;
    }
    const clampedLogTtftMs = clampTtftToDuration(log.ttftMs, log.durationMs);
    if (clampedLogTtftMs !== null && Number.isFinite(clampedLogTtftMs) && clampedLogTtftMs >= 0) {
      logTtftSum += clampedLogTtftMs;
      logTtftCount += 1;
    }
    if (log.tps !== null && Number.isFinite(log.tps) && log.tps > 0) {
      if (logLatestTps === null) logLatestTps = log.tps;
      logTpsSum += log.tps;
      logTpsCount += 1;
      if (log.outputTokens > 0) {
        const genMs = (log.outputTokens / log.tps) * 1_000;
        if (Number.isFinite(genMs) && genMs > 0) {
          logTimedOutput += log.outputTokens;
          logTimedGenMs += genMs;
        }
      }
    }
    const modelTrimmed = unwrapUsageModelSlug(log.model);
    if (modelTrimmed && modelTrimmed !== "unknown") {
      if (logLatestModelId === null) logLatestModelId = modelTrimmed;
      if (!logDistinctModels.includes(modelTrimmed)) {
        logDistinctModels.push(modelTrimmed);
      }
      logTokensByModel.set(
        modelTrimmed,
        (logTokensByModel.get(modelTrimmed) ?? 0) + nonNegInt(log.totalTokens),
      );
    }
  }

  // Child-thread logs for subagents belonging to THIS session that did NOT already supply
  // measured tokens via hydrated child thread projections. Keep non-native (`app_owned`/
  // `descendant`) child logs separate from `provider_native` child logs so native subagents
  // already reported via parent `otherUsage` reconcile via `Math.max` instead of double counting.
  let fallbackNonNativeLogTokens = 0;
  let fallbackNativeLogTokens = 0;
  let fallbackChildLogUncached = 0;
  let fallbackChildLogCached = 0;
  let fallbackChildLogCacheCreate = 0;
  const fallbackNonNativeLogTokensByModel = new Map<string, number>();
  const fallbackNativeLogTokensByModel = new Map<string, number>();
  const hasExplicitUnmeasuredIds =
    detail?.unmeasuredSubagentMatchIds !== undefined ||
    detail?.unmeasuredNativeSubagentMatchIds !== undefined;
  const unmeasuredNonNativeSet = new Set(
    hasExplicitUnmeasuredIds
      ? (detail?.unmeasuredSubagentMatchIds ?? [])
      : [...(detail?.subagentChildThreadIds ?? []), ...(detail?.subagentNativeSessionIds ?? [])],
  );
  const unmeasuredNativeSet = new Set(
    hasExplicitUnmeasuredIds
      ? (detail?.unmeasuredNativeSubagentMatchIds ?? []).filter(
          (id) => !unmeasuredNonNativeSet.has(id),
        )
      : [],
  );
  if (unmeasuredNonNativeSet.size > 0 || unmeasuredNativeSet.size > 0) {
    for (const log of callLogs) {
      if (!log.threadId) continue;
      const isNonNative = unmeasuredNonNativeSet.has(log.threadId);
      const isNative = !isNonNative && unmeasuredNativeSet.has(log.threadId);
      if (!isNonNative && !isNative) continue;
      const logTok = nonNegInt(log.totalTokens);
      fallbackChildLogUncached += nonNegInt(log.inputTokens);
      fallbackChildLogCached += nonNegInt(log.cachedInputTokens);
      fallbackChildLogCacheCreate += nonNegInt(log.cacheCreationTokens);
      const childModel = unwrapUsageModelSlug(log.model);
      if (isNonNative) {
        fallbackNonNativeLogTokens += logTok;
        if (childModel && childModel !== "unknown" && logTok > 0) {
          fallbackNonNativeLogTokensByModel.set(
            childModel,
            (fallbackNonNativeLogTokensByModel.get(childModel) ?? 0) + logTok,
          );
        }
      } else {
        fallbackNativeLogTokens += logTok;
        if (childModel && childModel !== "unknown" && logTok > 0) {
          fallbackNativeLogTokensByModel.set(
            childModel,
            (fallbackNativeLogTokensByModel.get(childModel) ?? 0) + logTok,
          );
        }
      }
    }
  }
  const nativeOtherBaseline = nonNegInt(detail?.nativeOtherUsageTokens);
  const extraNativeLogTokens = Math.max(0, fallbackNativeLogTokens - nativeOtherBaseline);
  const fallbackChildLogTokensByModel = new Map<string, number>(fallbackNonNativeLogTokensByModel);
  if (fallbackNativeLogTokensByModel.size > 0) {
    const alreadyAttributedModel = detail?.nativeOtherUsageAttributedModel ?? null;
    if (alreadyAttributedModel === null) {
      // `otherUsage` had no model attribution in `detail.modelDistribution`, so disk callLogs
      // provide the first model attribution for these native subagent tokens without doubling.
      for (const [childModel, childTokens] of fallbackNativeLogTokensByModel) {
        fallbackChildLogTokensByModel.set(
          childModel,
          (fallbackChildLogTokensByModel.get(childModel) ?? 0) + childTokens,
        );
      }
    } else if (extraNativeLogTokens > 0) {
      // `alreadyAttributedModel` already received `nativeOtherBaseline`; add only any net excess.
      let remainingExtra = extraNativeLogTokens;
      for (const [childModel, childTokens] of fallbackNativeLogTokensByModel) {
        if (remainingExtra <= 0) break;
        const credit = Math.min(childTokens, remainingExtra);
        fallbackChildLogTokensByModel.set(
          childModel,
          (fallbackChildLogTokensByModel.get(childModel) ?? 0) + credit,
        );
        remainingExtra -= credit;
      }
    }
  }

  // Context window occupancy (DSH Magpie parity: real-time active window pressure, never cumulative overflow)
  const resolvedWindow = resolveLiveContextWindowTotals({
    activeContextWindow: contextWindow,
  });
  const contextUsedTokens = resolvedWindow.usedTokens;
  const contextMaxTokens = resolvedWindow.maxTokens;
  const clampedLiveContextPercent =
    typeof live?.contextPercent === "number" && Number.isFinite(live.contextPercent)
      ? Math.max(0, Math.min(100, live.contextPercent))
      : null;
  // After a completed compaction without post-compaction token counts (`activeContextWindow === null`),
  // never resurrect stale pre-compaction `live.contextPercent` from the telemetry store.
  const contextPercent =
    resolvedWindow.usedPercent ??
    (detail?.hasPostCompactionContextReset === true ? null : clampedLiveContextPercent);

  // Choose authoritative current-session token source (detail > threadLogs > live > contextWindow).
  // Authoritative `detail` (derived from `serverProjection.providerTurns`) MUST NOT be overridden
  // by stale or duplicated `threadLogs`.
  const useDetailTokens = (detail?.sessionTotalTokens ?? 0) > 0;
  const contextWindowFallbackTotal = contextWindow
    ? Math.max(nonNegInt(contextWindow.totalProcessedTokens), nonNegInt(contextWindow.usedTokens))
    : 0;

  let uncachedInputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let reasoningOutputTokens = 0;
  let sessionTotalTokens = 0;
  let cacheHitRate: number | null = null;

  if (useDetailTokens && detail) {
    uncachedInputTokens = detail.uncachedInputTokens;
    cachedInputTokens = detail.cachedInputTokens;
    outputTokens = detail.outputTokens;
    reasoningOutputTokens = detail.reasoningOutputTokens;
    sessionTotalTokens = detail.sessionTotalTokens;
    if (fallbackChildLogUncached + fallbackChildLogCached + fallbackChildLogCacheCreate > 0) {
      const rootRawUncached = Math.max(0, detail.uncachedInputTokens - detail.cacheCreationTokens);
      cacheHitRate = computeCacheHitRate(
        rootRawUncached + (detail.subagentUncachedInputTokens ?? 0) + fallbackChildLogUncached,
        detail.cachedInputTokens + (detail.subagentCachedInputTokens ?? 0) + fallbackChildLogCached,
        detail.cacheCreationTokens +
          (detail.subagentCacheCreationTokens ?? 0) +
          fallbackChildLogCacheCreate,
      );
    } else {
      cacheHitRate = detail.cacheHitRate;
    }
  } else if (logTotalTokens > 0) {
    uncachedInputTokens = logUncached + logCacheCreate;
    cachedInputTokens = logCached;
    outputTokens = logOutput;
    reasoningOutputTokens = logReasoning;
    sessionTotalTokens = logTotalTokens;
    cacheHitRate = computeCacheHitRate(
      logUncached + fallbackChildLogUncached,
      logCached + fallbackChildLogCached,
      logCacheCreate + fallbackChildLogCacheCreate,
    );
  } else if (live && Math.max(live.sessionTotalTokens, live.totalTokens) > 0) {
    uncachedInputTokens = live.inputTokens + live.cacheCreationTokens;
    cachedInputTokens = live.cachedInputTokens;
    outputTokens = live.outputTokens;
    reasoningOutputTokens = Math.min(live.outputTokens, nonNegInt(live.reasoningTokens));
    sessionTotalTokens = Math.max(live.sessionTotalTokens, live.totalTokens);
    cacheHitRate =
      live.cacheHitRate ??
      computeCacheHitRate(live.inputTokens, live.cachedInputTokens, live.cacheCreationTokens);
  } else if (contextWindowFallbackTotal > 0 && contextWindow) {
    const cached = nonNegInt(
      contextWindow.lastCachedInputTokens ?? contextWindow.cachedInputTokens,
    );
    const cacheCreate = nonNegInt(
      contextWindow.lastCacheCreationTokens ?? contextWindow.cacheCreationTokens,
    );
    const rawInput = nonNegInt(contextWindow.lastInputTokens ?? contextWindow.inputTokens);
    const split = splitPromptInputTokens(rawInput, cached, cacheCreate);
    const output = nonNegInt(contextWindow.lastOutputTokens ?? contextWindow.outputTokens);
    const reasoning = Math.min(
      output,
      nonNegInt(contextWindow.lastReasoningOutputTokens ?? contextWindow.reasoningOutputTokens),
    );
    uncachedInputTokens = split.uncached + split.cacheCreate;
    cachedInputTokens = split.cached;
    outputTokens = output;
    reasoningOutputTokens = reasoning;
    sessionTotalTokens = contextWindowFallbackTotal;
    cacheHitRate = computeCacheHitRate(split.uncached, split.cached, split.cacheCreate);
  }

  const textOutputTokens = Math.max(0, outputTokens - reasoningOutputTokens);

  // Speed (TPS) & TTFT — strictly active-session scoped
  const logAvgTtftMs = logTtftCount > 0 ? logTtftSum / logTtftCount : null;
  const avgTtftMs = detail?.avgTtftMs ?? logAvgTtftMs ?? live?.ttftMs ?? null;

  const logSessionTps =
    logTimedOutput > 0 && logTimedGenMs > 0
      ? logTimedOutput / (logTimedGenMs / 1_000)
      : logTpsCount > 0
        ? logTpsSum / logTpsCount
        : null;
  const latestRequestTps =
    (live?.active ? live.tps : null) ??
    detail?.latestRequestTps ??
    live?.tps ??
    logLatestTps ??
    null;
  const sessionTps = detail?.sessionTps ?? logSessionTps ?? latestRequestTps;
  const triggerTps = live?.active
    ? (live.tps ?? latestRequestTps ?? sessionTps)
    : (latestRequestTps ?? sessionTps);

  // Rounds, steps, samples, durations
  const samples = Math.max(
    detail?.samples ?? 0,
    threadLogs.length,
    sessionTotalTokens > 0 && (detail?.samples ?? 0) === 0 && threadLogs.length === 0 ? 1 : 0,
  );
  const rounds =
    detail && detail.rounds > 0 ? detail.rounds : samples > 0 ? Math.max(1, threadLogs.length) : 0;
  const steps = detail && detail.steps > 0 ? detail.steps : samples;
  const modelCallDurationMs =
    detail?.modelCallDurationMs ?? (logDurationSum > 0 ? logDurationSum : null);
  const toolCallDurationMs = detail?.toolCallDurationMs ?? null;

  // Subagents & aggregated task tokens
  const subagentCount = detail?.subagentCount ?? 0;
  const subagentTotalTokens = hasExplicitUnmeasuredIds
    ? (detail?.subagentTotalTokens ?? 0) + fallbackNonNativeLogTokens + extraNativeLogTokens
    : Math.max(detail?.subagentTotalTokens ?? 0, fallbackNonNativeLogTokens);
  const aggregatedTaskTotalTokens = sessionTotalTokens + subagentTotalTokens;

  // Multi-model distribution (strictly current session + participating subagent models)
  let modelDistribution: readonly SessionModelDistributionEntry[] = [];
  if (detail && detail.modelDistribution.length > 0) {
    if (fallbackChildLogTokensByModel.size > 0) {
      const mergedModelTokens = new Map<string, number>();
      for (const entry of detail.modelDistribution) {
        mergedModelTokens.set(entry.modelId, entry.totalTokens);
      }
      for (const [childModel, childTokens] of fallbackChildLogTokensByModel) {
        mergedModelTokens.set(childModel, (mergedModelTokens.get(childModel) ?? 0) + childTokens);
      }
      modelDistribution = buildModelDistribution(
        mergedModelTokens,
        providerStatuses,
        live?.provider ?? selectedProvider,
      );
    } else {
      modelDistribution = detail.modelDistribution;
    }
  } else if (logTokensByModel.size > 0 || fallbackChildLogTokensByModel.size > 0) {
    const mergedLogModelTokens = new Map<string, number>(logTokensByModel);
    for (const [childModel, childTokens] of fallbackChildLogTokensByModel) {
      mergedLogModelTokens.set(
        childModel,
        (mergedLogModelTokens.get(childModel) ?? 0) + childTokens,
      );
    }
    modelDistribution = buildModelDistribution(
      mergedLogModelTokens,
      providerStatuses,
      live?.provider ?? selectedProvider,
    );
  } else if (sessionTotalTokens > 0) {
    const fallbackModelId =
      live?.model?.trim() && live.model.trim() !== "unknown"
        ? live.model.trim()
        : selectedModelId?.trim() || null;
    if (fallbackModelId) {
      modelDistribution = buildModelDistribution(
        new Map([[fallbackModelId, sessionTotalTokens]]),
        providerStatuses,
        live?.provider ?? selectedProvider,
      );
    }
  }

  const distinctSampledModelSet = new Set<string>();
  for (const m of detail?.distinctSampledModels ?? []) distinctSampledModelSet.add(m);
  for (const m of logDistinctModels) distinctSampledModelSet.add(m);
  for (const entry of modelDistribution) distinctSampledModelSet.add(entry.modelId);

  const sampledRawModelId =
    detail?.latestSampledModelId ??
    logLatestModelId ??
    (live?.model && live.model !== "unknown" ? unwrapUsageModelSlug(live.model) : null);
  const cleanedSelectedModelId = selectedModelId?.trim()
    ? unwrapUsageModelSlug(selectedModelId.trim())
    : null;
  const primaryEntrypointId = sampledRawModelId ?? cleanedSelectedModelId;
  const sampledModelDisplayName =
    detail?.latestSampledModelDisplayName ??
    (primaryEntrypointId
      ? resolveModelDisplayName(
          primaryEntrypointId,
          providerStatuses,
          live?.provider ?? selectedProvider,
        )
      : null);

  // Global Today / This Month reference ONLY for Popover 2 bottom section
  const { todayTokens: globalTodayTokens, monthTokens: globalMonthTokens } =
    resolveGlobalTodayAndMonthTokens({
      mergedUsage,
      todayDay,
      callLogs,
    });

  const detailBreakdownMatchesWindow =
    detail?.contextBreakdown !== undefined &&
    detail.contextBreakdown.usedTokens === contextUsedTokens &&
    detail.contextBreakdown.maxTokens === contextMaxTokens;
  const detailHasLiveCategories =
    detail?.contextBreakdown !== undefined &&
    (detail.contextBreakdown.source === "transcript-estimate" ||
      detail.contextBreakdown.source === "provider-categories") &&
    contextUsedTokens !== null &&
    contextUsedTokens > 0;
  const contextBreakdown = detailBreakdownMatchesWindow
    ? detail.contextBreakdown
    : detailHasLiveCategories
      ? resyncContextBreakdownToWindow(detail.contextBreakdown, contextUsedTokens, contextMaxTokens)
      : deriveSessionContextBreakdown({
          activeContextWindow: contextWindow,
          compactionCountOverride: detail?.compactionCount,
        });

  return {
    tps: triggerTps,
    tpsScope: triggerTps !== null ? "session" : "none",
    ttftMs: avgTtftMs,
    totalTokens: sessionTotalTokens,
    tokensScope: sessionTotalTokens > 0 ? "session" : "none",
    cacheHitRate,
    contextPercent,
    contextUsedTokens,
    contextMaxTokens,
    contextTone: resolveContextRingTone(contextPercent),
    contextBarTone: resolveContextBarTone(contextPercent),
    active: live?.active === true,

    rounds,
    steps,
    samples,
    modelCallDurationMs,
    toolCallDurationMs,
    avgTtftMs,
    sessionTps,
    latestRequestTps,
    textOutputTokens,
    reasoningOutputTokens,

    uncachedInputTokens,
    cachedInputTokens,
    outputTokens,
    aggregatedTaskTotalTokens,
    subagentCount,
    subagentTotalTokens,
    modelDistribution,
    globalTodayTokens,
    globalMonthTokens,

    sampledModelDisplayName,
    primaryEntrypointId,
    distinctSampledModelCount: distinctSampledModelSet.size,
    hasMultipleSampledModels: distinctSampledModelSet.size >= 2,
    compactionCount: contextBreakdown.compactionCount,
    latestCompletedCompactionKey: detail?.latestCompletedCompactionKey ?? null,
    contextBreakdown,
  };
}

// ── Per-thread detail external store (bridges ChatView -> inline ChatComposer strip) ──

const publishedSessionDetails = new Map<string, SessionTelemetryDetailSnapshot>();
const sessionDetailOwners = new Map<string, number>();
const sessionDetailListeners = new Set<() => void>();

function notifySessionDetailListeners(): void {
  for (const listener of sessionDetailListeners) {
    listener();
  }
}

export function retainSessionTelemetryDetailOwner(threadId: string | null | undefined): () => void {
  if (!threadId) return () => {};
  sessionDetailOwners.set(threadId, (sessionDetailOwners.get(threadId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const nextCount = (sessionDetailOwners.get(threadId) ?? 1) - 1;
    if (nextCount > 0) {
      sessionDetailOwners.set(threadId, nextCount);
      return;
    }
    sessionDetailOwners.delete(threadId);
    if (publishedSessionDetails.delete(threadId)) {
      notifySessionDetailListeners();
    }
  };
}

export function publishSessionTelemetryDetail(
  threadId: string | null | undefined,
  detail: SessionTelemetryDetailSnapshot | null,
): void {
  if (!threadId) return;
  if (detail === null) {
    if (!publishedSessionDetails.has(threadId)) return;
    publishedSessionDetails.delete(threadId);
    notifySessionDetailListeners();
    return;
  }
  // Refresh LRU order (delete + re-insert moves entry to MRU tail) and enforce 50-entry cap (L10).
  if (publishedSessionDetails.has(threadId)) {
    publishedSessionDetails.delete(threadId);
  }
  publishedSessionDetails.set(threadId, detail);
  while (publishedSessionDetails.size > MAX_PUBLISHED_SESSION_DETAILS) {
    const oldestKey = publishedSessionDetails.keys().next().value;
    if (oldestKey === undefined) break;
    publishedSessionDetails.delete(oldestKey);
  }
  notifySessionDetailListeners();
}

export function deleteSessionTelemetryDetail(threadId: string | null | undefined): void {
  publishSessionTelemetryDetail(threadId, null);
}

export function getPublishedSessionDetailCount(): number {
  return publishedSessionDetails.size;
}

export function getSessionTelemetryDetail(
  threadId: string | null | undefined,
): SessionTelemetryDetailSnapshot | null {
  if (!threadId) return null;
  return publishedSessionDetails.get(threadId) ?? null;
}

export function clearSessionTelemetryDetails(): void {
  sessionDetailOwners.clear();
  if (publishedSessionDetails.size === 0) return;
  publishedSessionDetails.clear();
  notifySessionDetailListeners();
}

function subscribeSessionDetails(listener: () => void): () => void {
  sessionDetailListeners.add(listener);
  return () => {
    sessionDetailListeners.delete(listener);
  };
}

export function useSessionTelemetryDetail(
  threadId: string | null | undefined,
): SessionTelemetryDetailSnapshot | null {
  return useSyncExternalStore(
    subscribeSessionDetails,
    () => (threadId ? (publishedSessionDetails.get(threadId) ?? null) : null),
    () => null,
  );
}
