import {
  toLiveTurnTimingFields,
  type TurnStepTimingSummary,
} from "@prismux/provider-core/server/turnStepTiming";
import * as DateTime from "effect/DateTime";

// Claude token accounting and auto-compaction thresholds, extracted from
// ClaudeAdapterV2.ts (pure functions; no SDK, process, or service dependencies).

export interface ClaudeCacheCreation {
  readonly ephemeral_1h_input_tokens: number;
  readonly ephemeral_5m_input_tokens: number;
}

export function claudePromptCacheTtlMs(
  cacheCreation: ClaudeCacheCreation | null | undefined,
): number | undefined {
  if (!cacheCreation) return undefined;
  if (cacheCreation.ephemeral_1h_input_tokens > 0) return 60 * 60_000;
  if (cacheCreation.ephemeral_5m_input_tokens > 0) return 5 * 60_000;
  return undefined;
}

export const CLAUDE_AUTO_COMPACT_RESERVE_TOKENS = 33_000;

export function isClaudeEnvTruthy(value: string | undefined): boolean {
  return value !== undefined && ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

export function claudeAutoCompactThreshold(autoCompactWindow: string, maxTokens: number | null) {
  const windowTokens = Number(autoCompactWindow);
  return windowTokens > 0 && (maxTokens === null || windowTokens < maxTokens)
    ? { autoCompactThreshold: windowTokens - CLAUDE_AUTO_COMPACT_RESERVE_TOKENS }
    : {};
}

export function optionalClaudeUsageTokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

export function claudeMessageInputTokens(usage: {
  readonly input_tokens?: number | null | undefined;
  readonly cache_creation_input_tokens?: number | null | undefined;
  readonly cache_read_input_tokens?: number | null | undefined;
}): number {
  return (
    (optionalClaudeUsageTokenCount(usage.input_tokens) ?? 0) +
    (optionalClaudeUsageTokenCount(usage.cache_creation_input_tokens) ?? 0) +
    (optionalClaudeUsageTokenCount(usage.cache_read_input_tokens) ?? 0)
  );
}

export function claudeThinkingOutputTokens(
  usage: {
    readonly output_tokens_details?:
      | {
          readonly thinking_tokens?: number | null | undefined;
          readonly reasoning_tokens?: number | null | undefined;
        }
      | null
      | undefined;
    readonly thinking_tokens?: number | null | undefined;
    readonly reasoning_tokens?: number | null | undefined;
  },
  outputTokens: number,
): number {
  const details = usage.output_tokens_details;
  const raw =
    optionalClaudeUsageTokenCount(details?.thinking_tokens) ??
    optionalClaudeUsageTokenCount(details?.reasoning_tokens) ??
    optionalClaudeUsageTokenCount(usage.thinking_tokens) ??
    optionalClaudeUsageTokenCount(usage.reasoning_tokens) ??
    0;
  return Math.min(outputTokens, raw);
}

export interface ClaudeCumulativeTurnTotals {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
}

export function claudeProviderTurnTokenUsage(
  usage: {
    readonly input_tokens?: number | null | undefined;
    readonly cache_creation_input_tokens?: number | null | undefined;
    readonly cache_read_input_tokens?: number | null | undefined;
    readonly cache_creation?: ClaudeCacheCreation | null | undefined;
    readonly output_tokens?: number | null | undefined;
    readonly output_tokens_details?:
      | {
          readonly thinking_tokens?: number | null | undefined;
          readonly reasoning_tokens?: number | null | undefined;
        }
      | null
      | undefined;
    readonly thinking_tokens?: number | null | undefined;
    readonly reasoning_tokens?: number | null | undefined;
  },
  maxTokens: number | null,
  updatedAt: string,
  autoCompactWindow = "",
  requestedAt?: DateTime.Utc,
  timing?: TurnStepTimingSummary,
  cumulativeTotals?: ClaudeCumulativeTurnTotals,
) {
  const stepInputTokens = claudeMessageInputTokens(usage);
  const stepOutputTokens = optionalClaudeUsageTokenCount(usage.output_tokens) ?? 0;
  const stepCachedInputTokens = optionalClaudeUsageTokenCount(usage.cache_read_input_tokens) ?? 0;
  const stepCacheCreationTokens =
    optionalClaudeUsageTokenCount(usage.cache_creation_input_tokens) ?? 0;
  const stepReasoningOutputTokens = claudeThinkingOutputTokens(usage, stepOutputTokens);
  const inputTokens = cumulativeTotals?.inputTokens ?? stepInputTokens;
  const outputTokens = cumulativeTotals?.outputTokens ?? stepOutputTokens;
  const cachedInputTokens = cumulativeTotals?.cachedInputTokens ?? stepCachedInputTokens;
  const cacheCreationTokens = cumulativeTotals?.cacheCreationTokens ?? stepCacheCreationTokens;
  const reasoningOutputTokens =
    cumulativeTotals?.reasoningOutputTokens ?? stepReasoningOutputTokens;
  const promptCacheTtlMs = claudePromptCacheTtlMs(usage.cache_creation);
  // The cache lifetime starts with the request, not when its response ends.
  const promptCacheExpiresAt =
    promptCacheTtlMs === undefined || requestedAt === undefined
      ? undefined
      : DateTime.formatIso(DateTime.add(requestedAt, { milliseconds: promptCacheTtlMs }));
  return {
    // Always single-step context window footprint (Invariant 2), while token totals match cumulative stepTiming (Invariant 3).
    usedTokens: stepInputTokens + stepOutputTokens,
    maxTokens,
    inputTokens,
    cachedInputTokens,
    ...(cacheCreationTokens > 0 ? { cacheCreationTokens } : {}),
    outputTokens,
    reasoningOutputTokens,
    ...(timing === undefined ? {} : toLiveTurnTimingFields(timing)),
    ...(promptCacheTtlMs === undefined ? {} : { promptCacheTtlMs }),
    ...claudeAutoCompactThreshold(autoCompactWindow, maxTokens),
    ...(promptCacheExpiresAt === undefined ? {} : { promptCacheExpiresAt }),
    updatedAt,
  };
}

export type ClaudeMessageUsage = Parameters<typeof claudeProviderTurnTokenUsage>[0];

export function mergeClaudeStreamUsage(
  current: ClaudeMessageUsage,
  delta: {
    readonly input_tokens?: number | null | undefined;
    readonly cache_creation_input_tokens?: number | null | undefined;
    readonly cache_read_input_tokens?: number | null | undefined;
    readonly output_tokens?: number | null | undefined;
    readonly output_tokens_details?:
      | {
          readonly thinking_tokens?: number | null | undefined;
          readonly reasoning_tokens?: number | null | undefined;
        }
      | null
      | undefined;
    readonly thinking_tokens?: number | null | undefined;
    readonly reasoning_tokens?: number | null | undefined;
  },
): ClaudeMessageUsage {
  const mergedThinking =
    optionalClaudeUsageTokenCount(delta.output_tokens_details?.thinking_tokens) ??
    optionalClaudeUsageTokenCount(current.output_tokens_details?.thinking_tokens);
  const mergedReasoning =
    optionalClaudeUsageTokenCount(delta.output_tokens_details?.reasoning_tokens) ??
    optionalClaudeUsageTokenCount(current.output_tokens_details?.reasoning_tokens);
  return {
    ...current,
    input_tokens:
      optionalClaudeUsageTokenCount(delta.input_tokens) ??
      optionalClaudeUsageTokenCount(current.input_tokens) ??
      0,
    cache_creation_input_tokens:
      optionalClaudeUsageTokenCount(delta.cache_creation_input_tokens) ??
      optionalClaudeUsageTokenCount(current.cache_creation_input_tokens) ??
      null,
    cache_read_input_tokens:
      optionalClaudeUsageTokenCount(delta.cache_read_input_tokens) ??
      optionalClaudeUsageTokenCount(current.cache_read_input_tokens) ??
      null,
    output_tokens:
      optionalClaudeUsageTokenCount(delta.output_tokens) ??
      optionalClaudeUsageTokenCount(current.output_tokens) ??
      0,
    ...(mergedThinking !== undefined || mergedReasoning !== undefined
      ? {
          output_tokens_details: {
            ...(mergedThinking === undefined ? {} : { thinking_tokens: mergedThinking }),
            ...(mergedReasoning === undefined ? {} : { reasoning_tokens: mergedReasoning }),
          },
        }
      : {}),
  };
}
