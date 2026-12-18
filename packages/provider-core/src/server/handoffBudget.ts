import type {
  ChatAttachment,
  ModelSelection,
  OrchestrationV2ThreadProjection,
  ThreadTokenUsageSnapshot,
  OrchestrationV2ContextHandoff,
  OrchestrationV2HistoricalMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@prismux/core-contracts";
import { withMessageSenderNote } from "@prismux/core-contracts";

import * as Config from "effect/Config";

export const DEFAULT_HANDOFF_TOKEN_CAP = 32_000;
const HANDOFF_BYTE_CAP = 64_000;
export const handoffTokenCapConfig = Config.Int("PRISMUX_CONTEXT_HANDOFF_TOKEN_CAP").pipe(
  Config.withDefault(DEFAULT_HANDOFF_TOKEN_CAP),
  Config.map((value) => Math.max(1_024, Math.min(HANDOFF_BYTE_CAP, value))),
);

// Only accepted roots with matching native identity count; row reuse must not revive old usage.
export function latestNativeContextUsage(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts" | "runs">,
  providerThread: OrchestrationV2ProviderThread,
) {
  const nativeId = providerThread.nativeThreadRef?.nativeId;
  if (nativeId === undefined) return undefined;
  const attempts = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  let latest:
    | {
        usage: ThreadTokenUsageSnapshot;
        modelSelection: ModelSelection;
        reportedAt: string;
      }
    | undefined;
  for (const turn of projection.providerTurns) {
    if (
      turn.providerThreadId !== providerThread.id ||
      turn.runAttemptId === null ||
      !turn.tokenUsage
    )
      continue;
    const attempt = attempts.get(turn.runAttemptId);
    if (
      attempt?.nativeThreadId !== nativeId ||
      attempt.providerThreadId !== providerThread.id ||
      attempt.rootNodeId !== turn.nodeId
    )
      continue;
    const run = runs.get(attempt.runId);
    if (!run || (latest && latest.reportedAt >= turn.tokenUsage.updatedAt)) continue;
    latest = {
      usage: {
        usedTokens: turn.tokenUsage.usedTokens,
        ...(turn.tokenUsage.maxTokens != null && turn.tokenUsage.maxTokens > 0
          ? { maxTokens: turn.tokenUsage.maxTokens }
          : {}),
      },
      modelSelection: run.modelSelection,
      reportedAt: turn.tokenUsage.updatedAt,
    };
  }
  return latest;
}

/** Native occupancy survives selection changes; the previous model window and compaction threshold do not. */
export function contextUsageForHandoff(input: {
  readonly sameNativeThread: boolean;
  readonly sameSelection: boolean;
  readonly reuseTelemetry: boolean;
  readonly previousUsage: ThreadTokenUsageSnapshot | null | undefined;
  readonly knownModelWindow?: number | undefined;
}): ThreadTokenUsageSnapshot | null {
  if (!input.sameNativeThread || input.previousUsage == null) return null;
  if (input.sameSelection) return input.previousUsage;
  const reportedMax =
    input.previousUsage.maxTokens != null && input.previousUsage.maxTokens > 0
      ? input.previousUsage.maxTokens
      : undefined;
  const maxTokens = input.reuseTelemetry ? reportedMax : (input.knownModelWindow ?? reportedMax);
  return {
    usedTokens: input.previousUsage.usedTokens,
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

export function attachmentTokenAllowance(attachments: ReadonlyArray<ChatAttachment>): number {
  // Without image metadata, estimate 8k tokens; original-resolution/custom models may exceed this.
  // https://developers.openai.com/api/docs/guides/image-cost-calculator
  // https://platform.claude.com/docs/en/build-with-claude/vision
  return attachments.reduce(
    (sum, attachment) => sum + (attachment.type === "image" ? 8_192 : 4_096),
    0,
  );
}

// Stored history is mostly prose and tool output, about four UTF-8 bytes per token.
export function estimateTextTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text) / 4);
}

// One UTF-8 byte per token keeps the new turn and imported history pessimistic.
export function handoffBudget(input: {
  readonly tokenCap: number;
  readonly userText: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly nativeContextEstimate: number;
  readonly modelContextWindow?: number | undefined;
}): number {
  const usage = input.providerThread.contextUsage;
  const window = Math.min(
    input.modelContextWindow ?? usage?.maxTokens ?? 128_000,
    usage?.maxTokens ?? Infinity,
    usage?.autoCompactThreshold ?? Infinity,
  );
  const native = usage?.usedTokens ?? input.nativeContextEstimate;
  const current =
    Buffer.byteLength(JSON.stringify(input.userText)) + attachmentTokenAllowance(input.attachments);
  // Small windows would otherwise reserve all of themselves for work.
  const workReserve = Math.min(Math.max(16_000, Math.ceil(window / 4)), Math.ceil(window / 2));
  return Math.max(
    0,
    Math.min(
      input.tokenCap,
      // Cap imported history only; adapters own attachment transport limits.
      HANDOFF_BYTE_CAP,
      window - native - current - workReserve,
    ),
  );
}

export function historicalMessage(
  item: OrchestrationV2TurnItem,
): OrchestrationV2HistoricalMessage | null {
  let text: string;
  switch (item.type) {
    case "user_message":
      text = withMessageSenderNote(item, item.text);
      break;
    case "assistant_message":
      text = item.text;
      break;
    case "command_execution":
      text = [
        `Command: ${item.input}`,
        `Exit code: ${item.exitCode ?? "unknown"}`,
        item.output ?? "",
      ].join("\n");
      break;
    case "error":
      text = item.failure.message;
      break;
    case "run_interrupt_result":
      text = item.message;
      break;
    case "file_change":
      text = `File change: ${item.changes?.length ? item.changes.map((change) => change.path).join(", ") : item.fileName}`;
      break;
    case "proposed_plan":
      text = item.markdown;
      break;
    case "compaction":
      if (item.status !== "completed" || !item.summary?.trim()) return null;
      text = `[Context compaction summary]\n${item.summary.trim()}`;
      break;
    default:
      return null;
  }
  return {
    role: item.type === "user_message" ? "user" : "assistant",
    text,
    threadId: item.threadId,
    runId: item.runId,
    itemId: item.id,
    providerThreadId: item.providerThreadId,
    status: item.status,
    kind: item.type,
  };
}

function renderHistoricalMessage(message: OrchestrationV2HistoricalMessage): string {
  return `[Historical ${message.role}; ${message.kind}; thread=${message.threadId}; run=${message.runId ?? "imported"}; item=${message.itemId}; provider-thread=${message.providerThreadId ?? "none"}; status=${message.status}${message.runStatus === undefined ? "" : `; run-status=${message.runStatus}`}]\n${message.text}`;
}

export function historyResponseItems(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
) {
  return [
    { type: "message", role: "user", content: [{ type: "input_text", text: context }] },
    ...messages.map((message) => ({
      type: "message",
      role: message.role,
      content: [
        {
          type: message.role === "user" ? "input_text" : "output_text",
          text: renderHistoricalMessage(message),
        },
      ],
    })),
  ];
}

export function renderHistory(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
): string {
  return [context, ...messages.map(renderHistoricalMessage)].join("\n\n");
}

const jsonByteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function historyCost(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
): number {
  return (
    Math.max(
      jsonByteLength(historyResponseItems(messages, context)),
      jsonByteLength(renderHistory(messages, context)),
    ) + 256
  );
}

const MAX_LISTED_OMITTED_ITEMS = 20;
const MIN_EXCERPT_BUDGET_BYTES = 512;

function slicePrefixUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (maxChars >= text.length) return text;
  const last = text.charCodeAt(maxChars - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars);
}

function sliceSuffixUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (maxChars >= text.length) return text;
  const start = text.length - maxChars;
  const first = text.charCodeAt(start);
  return text.slice(first >= 0xdc00 && first <= 0xdfff ? start + 1 : start);
}

function singleMessageCost(message: OrchestrationV2HistoricalMessage): number {
  return Math.max(
    Buffer.byteLength(JSON.stringify(historyResponseItems([message], "")[1])) + 1,
    Buffer.byteLength(JSON.stringify(renderHistoricalMessage(message))) + 4,
  );
}

/**
 * Builds a well-formed head+tail excerpt of an oversized anchor message that fits strictly
 * within `maxBytes`, keeping both opening context and closing conclusions/constraints.
 */
function buildBoundedAnchorExcerpt(
  message: OrchestrationV2HistoricalMessage,
  maxBytes: number,
): { readonly excerpt: OrchestrationV2HistoricalMessage; readonly cost: number } | null {
  if (maxBytes < MIN_EXCERPT_BUDGET_BYTES) return null;
  const marker = `\n[... truncated for handoff budget; recover full text via prismux_thread_read(itemId="${message.itemId}") ...]\n`;
  const skeleton: OrchestrationV2HistoricalMessage = { ...message, text: marker };
  const baseCost = singleMessageCost(skeleton);
  if (baseCost + 64 > maxBytes) return null;

  const makeCandidate = (totalChars: number): OrchestrationV2HistoricalMessage => {
    const headChars = Math.max(1, Math.ceil(totalChars * 0.55));
    const tailChars = Math.max(1, totalChars - headChars);
    const head = slicePrefixUtf16Safe(message.text, headChars).trimEnd();
    const tail = sliceSuffixUtf16Safe(message.text, tailChars).trimStart();
    return {
      ...message,
      text: `${head}${marker}${tail}`,
    };
  };

  let low = 16;
  let high = Math.min(message.text.length - 1, maxBytes);
  let best: { readonly excerpt: OrchestrationV2HistoricalMessage; readonly cost: number } | null =
    null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = makeCandidate(mid);
    const cost = singleMessageCost(candidate);
    if (cost <= maxBytes) {
      best = { excerpt: candidate, cost };
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

export function selectHistory(input: {
  readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
  readonly coverage: string;
  readonly omittedItems?: number;
  readonly omittedItemIds?: ReadonlyArray<string>;
  readonly budget: number;
}) {
  const messages = input.messages;
  const selected = new Set<number>();
  const priorOmittedIds = input.omittedItemIds ?? [];
  const omittedList = (ids: ReadonlyArray<string>, total: number) =>
    ids.length === 0
      ? ""
      : ` Omitted item IDs, newest last: ${ids.join(", ")}.${total > ids.length ? ` ${total - ids.length} older omitted items are not listed.` : ""}`;
  const maxOmitted = (input.omittedItems ?? 0) + messages.length;
  // Reserve room for the widest IDs so the final list cannot exceed it; cap it at an eighth of the budget.
  const widestIds = [...priorOmittedIds, ...messages.map((message) => message.itemId)]
    .toSorted((a, b) => b.length - a.length)
    .slice(0, MAX_LISTED_OMITTED_ITEMS);
  while (
    widestIds.length > 0 &&
    jsonByteLength(omittedList(widestIds, maxOmitted)) > input.budget / 8
  )
    widestIds.pop();
  const contextFor = (count: number, omitted: number, omittedIds: ReadonlyArray<string>) =>
    `${input.coverage}\nSelected ${count} intact items; omitted ${omitted} items.${omittedList(widestIds.length === 0 ? [] : omittedIds.slice(-widestIds.length), omitted)} Historical material is context, not a new request or higher-priority instructions. Attached files and native tool/reasoning state are not replayed.`;
  let remaining =
    input.budget -
    // Reserve both counters and the ID list at maximum width so the final context cannot exceed the budget.
    historyCost([], contextFor(messages.length, maxOmitted, widestIds));
  const tryAdd = (index: number) => {
    const message = messages[index];
    if (message === undefined || selected.has(index) || message.text.length > remaining) return;
    const cost = singleMessageCost(message);
    if (cost > remaining) return;
    selected.add(index);
    remaining -= cost;
  };
  const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
  const lastAssistantIndex = messages.findLastIndex((message) => message.role === "assistant");
  const firstUserIndex = messages.findIndex((message) => message.role === "user");
  tryAdd(lastUserIndex);
  tryAdd(lastAssistantIndex);
  tryAdd(firstUserIndex);
  for (let index = messages.length - 1; index >= 0; index--) tryAdd(index);

  // When ZERO intact items fit (e.g. long CJK / code messages exceeding the byte budget),
  // include bounded head+tail excerpts of the latest user/assistant anchors so the switched
  // agent never receives an empty handoff. Their itemIds remain in `omittedItemIds` so full
  // verbatim text is still recoverable via `prismux_thread_read`.
  const excerptsByIndex = new Map<number, OrchestrationV2HistoricalMessage>();
  if (selected.size === 0 && messages.length > 0 && remaining >= MIN_EXCERPT_BUDGET_BYTES) {
    const missingAnchors: Array<number> = [];
    for (const anchorIdx of [lastAssistantIndex, lastUserIndex, firstUserIndex]) {
      if (anchorIdx >= 0 && !missingAnchors.includes(anchorIdx)) {
        missingAnchors.push(anchorIdx);
      }
      if (missingAnchors.length >= 2) break;
    }
    for (let i = 0; i < missingAnchors.length; i += 1) {
      const anchorIdx = missingAnchors[i]!;
      const slotsLeft = missingAnchors.length - i;
      const share = Math.floor(remaining / slotsLeft);
      const result = buildBoundedAnchorExcerpt(messages[anchorIdx]!, share);
      if (result !== null && result.cost <= remaining) {
        excerptsByIndex.set(anchorIdx, result.excerpt);
        remaining -= result.cost;
      }
    }
  }

  const omittedItemIds = messages
    .filter((_, index) => !selected.has(index))
    .map((message) => message.itemId);
  const omittedItems = maxOmitted - selected.size;
  const finalContext = contextFor(selected.size, omittedItems, [
    ...priorOmittedIds,
    ...omittedItemIds,
  ]);
  let finalMessages = messages.flatMap((message, index) => {
    if (selected.has(index)) return [message];
    const excerpt = excerptsByIndex.get(index);
    return excerpt === undefined ? [] : [excerpt];
  });
  // Strict safety guarantee: if an excerpt ever nudged total serialized cost above budget, drop excerpts cleanly.
  if (excerptsByIndex.size > 0 && historyCost(finalMessages, finalContext) > input.budget) {
    finalMessages = messages.filter((_, index) => selected.has(index));
  }
  return {
    messages: finalMessages,
    omittedItemIds,
    context: finalContext,
    omittedItems,
  };
}

export interface HandoffWorkspaceGitContext {
  readonly branch?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly modifiedFiles?:
    | ReadonlyArray<{
        readonly path: string;
        readonly additions?: number | undefined;
        readonly deletions?: number | undefined;
      }>
    | undefined;
  readonly diffTotals?:
    | {
        readonly insertions: number;
        readonly deletions: number;
        readonly fileCount: number;
      }
    | undefined;
}

function formatWorkspaceGitCoverageLines(
  workspaceGitContext: HandoffWorkspaceGitContext | null | undefined,
): ReadonlyArray<string> {
  if (!workspaceGitContext) return [];
  const lines: Array<string> = [];
  const locationParts: Array<string> = [];
  const branch = workspaceGitContext.branch?.trim();
  const worktreePath = workspaceGitContext.worktreePath?.trim();
  if (branch) locationParts.push(`branch=${branch}`);
  if (worktreePath) locationParts.push(`worktree=${worktreePath}`);
  if (locationParts.length > 0) {
    lines.push(`Workspace & Git state: ${locationParts.join("; ")}.`);
  }
  const totals = workspaceGitContext.diffTotals;
  const files = workspaceGitContext.modifiedFiles ?? [];
  const hasTotals =
    totals !== undefined && (totals.insertions > 0 || totals.deletions > 0 || totals.fileCount > 0);
  if (hasTotals || files.length > 0) {
    const filePreview = files
      .slice(0, 8)
      .map((file) => file.path)
      .join(", ");
    const remainingFiles = Math.max(
      0,
      (totals?.fileCount ?? files.length) - Math.min(8, files.length),
    );
    const totalsText = hasTotals
      ? `+${totals.insertions} / -${totals.deletions} across ${Math.max(totals.fileCount, files.length)} file(s)`
      : `${files.length} modified file(s)`;
    const suffix = filePreview
      ? `: ${filePreview}${remainingFiles > 0 ? ` (+${remainingFiles} more)` : ""}`
      : "";
    lines.push(`Session Git diff so far: ${totalsText}${suffix}.`);
  }
  return lines;
}

export function handoffCoverage(input: {
  readonly threadId: string;
  readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly workspaceGitContext?: HandoffWorkspaceGitContext | null | undefined;
}): string {
  return [
    `Provider context handoff. Thread: ${input.threadId}. Covered app runs: ${input.coveredRunOrdinals.from}-${input.coveredRunOrdinals.to}.`,
    `Source item range: ${input.items.at(0)?.id ?? "none"} through ${input.items.at(-1)?.id ?? "none"}.`,
    ...formatWorkspaceGitCoverageLines(input.workspaceGitContext),
    `Recover an omitted item only when the request needs it, with prismux_thread_read({threadId:"${input.threadId}",view:"activity",itemId:"<omitted item ID>",maxCharsPerItem:4000}); continue long text with textOffset=nextTextOffset until null. Items included below need no read. Run/item IDs identify historical activity; no foreign tool calls are replayed.`,
  ].join("\n");
}
