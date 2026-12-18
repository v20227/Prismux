import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";
import { worktreeSetupAgentStarted } from "@prismux/client-runtime/worktree-setup";
import { resolveUserMessagePresentation } from "@prismux/client-runtime/user-message";
import {
  isLiveSubagentTurnItem,
  waitingOnSubagentsLabel,
} from "@prismux/client-runtime/state/subagentRuntime";
import * as Equal from "effect/Equal";
import { shallow } from "zustand/vanilla/shallow";
import { claudeResumeCompactionAge } from "@prismux/core-shared/claudeCompaction";
import {
  IDLE_COMPACTING_LABELS,
  IDLE_COMPACTION_TITLES,
} from "@prismux/client-runtime/user-message";
import type { HandoffTimelineRun } from "@prismux/client-runtime/handoff";
import { renderCodexDirectivesForCopy } from "~/markdown/markdownText";
import { commandProgramName } from "@prismux/client-runtime/work-log/command-label";
import {
  commandlessCommandLabel,
  genericCommandStatusLabel,
  liveActivityToolStatus,
  normalizeCompactToolLabel,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupAction,
  toolGroupSummaryKind,
  contextCompactionTokenCounts,
  workEntriesViewedImagePaths,
  type ToolGroupSummaryKind,
  liveThoughtLine,
  workEntryHiddenByToolCallVisibility,
} from "@prismux/client-runtime/work-log/presentation";
import {
  deriveRevertTurnCountByUserMessageId,
  isStreamingMessageTextUpdate,
  isStreamingTurnItemTextUpdate,
  timelineEntryIsPersistentResourceCard,
  workEntryDisplayIndicatesToolFailure,
  workEntryIndicatesToolSuccess,
  workEntryIndicatesToolNeutralStatus,
  workLogEntryIsToolLike,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import {
  type ChatMessage,
  type ProposedPlan,
  type ThreadShell,
  type TurnDiffSummary,
} from "../../types";
import {
  idleCompactionOf,
  isCompactionCommandMessage,
  isOrchestrationV2WorkActive,
  type MessageId,
  type OrchestrationV2IdleCompaction,
  type WorktreeSetupSnapshot,
  type OrchestrationV2ProjectedTurnItem,
  type RunAttemptId,
  type RuntimeRequestId,
  RunId,
  type ThreadId,
  type TurnItemId,
} from "@prismux/core-contracts";
import type { ThreadRunSummary } from "@prismux/client-runtime/state/shell";
import type {
  CollapsedAssistantReplyMode,
  ToolCallVisibility,
  WorkStepsCollapseTiming,
  WorkStepsDisplay,
} from "@prismux/core-contracts/settings";
import {
  DEFAULT_COLLAPSED_ASSISTANT_REPLY_MODE,
  DEFAULT_WORK_STEPS_COLLAPSE_TIMING,
} from "@prismux/core-contracts/settings";
import {
  classifyPrimaryStepGroupActivity,
  dedupeSkillLoadWorkEntries,
  formatDshStepGroupSummary,
  formatDshTurnFoldLabel,
  isContextInjectionWorkEntry,
  resolveTurnFoldExpanded,
  resolveWorkStepsPolicy,
  shouldGroupWorkStepsForTurn,
  shouldKeepIntermediateAssistantRepliesVisible,
  shouldProcessGroupDefaultOpen,
  stripShellCommandWrapper,
  type DshActivityCategory,
  type WorkStepsPresentationPolicy,
} from "./dshWorkSteps.logic";
import {
  formatPrismuxMcpToolDisplayName,
  resolvePrismuxMcpToolDefinition,
} from "@prismux/core-shared/prismuxMcpToolPresentation";
import { compactDynamicToolOutput } from "@prismux/core-shared/toolOutput";
import {
  htmlRenderReferencesEqual,
  type HtmlRenderReference,
} from "@prismux/core-shared/htmlRender";
import { mcpAppReferencesEqual, type McpAppReference } from "@prismux/core-shared/mcpApp";
import { formatDuration } from "@prismux/core-shared/orchestrationTimingCopy";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { m, type MessageResolver } from "../../i18n/messages";
import { collectToolFilePaths } from "@prismux/core-shared/toolActivity";
import {
  dynamicToolTitle,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@prismux/core-shared/toolActivityCopy";
import { isHostPath } from "@prismux/core-shared/path";
import { isPlanExecutionPromptText } from "../../proposedPlan";

const WALKTHROUGH_FILE_PATH_RE = /(?:^|[\\/])(?:[^\\/]+\.)?walkthrough\.md$/i;

function readNonEmptyStringProp(
  record: Record<string, unknown> | null | undefined,
  keys: ReadonlyArray<string>,
): string | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function stripUnifiedDiffToMarkdown(diffText: string): string {
  const lines = diffText.split(/\r?\n/u);
  const hasDiffHeader = lines.some(
    (line) => line.startsWith("@@ ") || line.startsWith("+++ ") || line.startsWith("--- "),
  );
  if (!hasDiffHeader) return diffText.trim();
  const contentLines: string[] = [];
  for (const line of lines) {
    if (
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("@@ ") ||
      line.startsWith("\\ No newline") ||
      line.startsWith("-")
    ) {
      continue;
    }
    if (line.startsWith("+")) {
      contentLines.push(line.slice(1));
    } else if (line.startsWith(" ")) {
      contentLines.push(line.slice(1));
    } else {
      contentLines.push(line);
    }
  }
  return contentLines.join("\n").trim();
}

function extractWalkthroughMarkdownFromWorkEntry(entry: WorkLogEntry): string | null {
  const item = entry.structuredPayload ?? entry.projectedItem?.item;
  if (item?.type === "file_change") {
    const matches =
      WALKTHROUGH_FILE_PATH_RE.test(item.fileName.trim()) ||
      (item.changes ?? []).some((change) => WALKTHROUGH_FILE_PATH_RE.test(change.path.trim()));
    if (!matches) return null;
    if (item.newStr && item.newStr.trim().length > 0) return item.newStr.trim();
    if (item.diffStr && item.diffStr.trim().length > 0) {
      const cleaned = stripUnifiedDiffToMarkdown(item.diffStr);
      return cleaned.length > 0 ? cleaned : null;
    }
    return null;
  }
  if (item?.type === "dynamic_tool") {
    const inputRecord =
      item.input !== null && typeof item.input === "object" && !Array.isArray(item.input)
        ? (item.input as Record<string, unknown>)
        : null;
    const targetPath = readNonEmptyStringProp(inputRecord, [
      "Path",
      "path",
      "TargetFile",
      "target_file",
      "file_path",
      "filePath",
    ]);
    if (!targetPath || !WALKTHROUGH_FILE_PATH_RE.test(targetPath)) return null;
    return readNonEmptyStringProp(inputRecord, [
      "Content",
      "content",
      "CodeContent",
      "code_content",
      "markdown",
    ]);
  }
  const toolData = workEntryToolDataRecord(entry);
  const rawInput =
    toolData?.rawInput && typeof toolData.rawInput === "object" && !Array.isArray(toolData.rawInput)
      ? (toolData.rawInput as Record<string, unknown>)
      : toolData;
  const targetPath = readNonEmptyStringProp(rawInput, [
    "Path",
    "path",
    "TargetFile",
    "target_file",
    "file_path",
    "filePath",
  ]);
  if (!targetPath || !WALKTHROUGH_FILE_PATH_RE.test(targetPath)) return null;
  return readNonEmptyStringProp(rawInput, [
    "Content",
    "content",
    "CodeContent",
    "code_content",
    "markdown",
  ]);
}

export function timelineEntryRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message") {
    return entry.message.role === "assistant" ? (entry.message.runId ?? null) : null;
  }
  if (entry.kind === "proposed-plan") {
    return entry.proposedPlan.runId;
  }
  if (entry.kind === "html-render" || entry.kind === "mcp-app" || entry.kind === "sent-message") {
    return entry.runId;
  }
  return entry.kind === "work" ? (entry.entry.runId ?? null) : null;
}

function workEntryIsActiveTurnActivity(entry: WorkLogEntry): boolean {
  return (
    entry.toolLifecycleStatus === "inProgress" ||
    (entry.toolLifecycleStatus === undefined &&
      (entry.sourceActivityKind === "task.progress" || workLogEntryIsToolLike(entry)))
  );
}

function isReasoningWorkEntry(entry: WorkLogEntry): boolean {
  return (
    entry.itemType === "reasoning" ||
    (entry.tone === "thinking" && entry.sourceActivityKind !== "task.progress")
  );
}

function singleToolCallLabel(entry: WorkLogEntry, resolve: MessageResolver): string {
  if (entry.itemType === "reasoning") {
    return entry.detail?.trim().replace(/\s+/g, " ") || resolve(msg("Thought"));
  }
  const toolPresentation = resolveWorkEntryToolPresentation(entry, "completed", resolve);
  if (toolPresentation) return toolPresentation.displayName;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool"
      ? dynamicToolTitle(item.toolName, item.input, item.title, resolve)
      : null;
  if (title) return title;
  if (entry.itemType === "web_search") return entry.toolTitle ?? resolve(msg("Web search"));
  return workEntryDisplayLabel(entry, undefined, resolve);
}

function workEntryToolDataRecord(entry: WorkLogEntry): Record<string, unknown> | undefined {
  return entry.toolData !== null &&
    typeof entry.toolData === "object" &&
    !Array.isArray(entry.toolData)
    ? (entry.toolData as Record<string, unknown>)
    : undefined;
}

function workEntryReadRawPaths(entry: WorkLogEntry): readonly string[] {
  const fromChanged = entry.changedFiles ?? [];
  if (fromChanged.length > 0) return fromChanged;
  const structured = entry.structuredPayload;
  if (structured?.type === "dynamic_tool") {
    const structuredPaths = collectToolFilePaths({ input: structured.input });
    if (structuredPaths.length > 0) return structuredPaths;
  }
  return collectToolFilePaths(workEntryToolDataRecord(entry));
}

function workEntryReadPaths(entry: WorkLogEntry, workspaceRoot: string | undefined): string[] {
  return workEntryReadRawPaths(entry).map((filePath) =>
    formatWorkspaceRelativePath(filePath, workspaceRoot),
  );
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function workEntryDisplayLabel(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  resolve: MessageResolver = m,
) {
  if (entry.itemType === "system_notice") return entry.label;
  if (entry.itemType === "reasoning" || entry.tone === "thinking") {
    const thought = entry.detail?.trim().replace(/\s+/g, " ");
    return thought || entry.label;
  }
  const toolPresentation = resolveWorkEntryToolPresentation(entry, undefined, resolve);
  if (toolPresentation) return toolPresentation.displayName;
  if (entry.command?.trim()) return stripShellCommandWrapper(entry.command).displayCommand;
  const commandless = commandlessCommandLabel(
    entry,
    liveActivityToolStatus(entry.toolLifecycleStatus, false),
    resolve,
  );
  if (commandless) return commandless;
  const action = toolGroupAction(entry);
  if (action === "code-search" || action === "search") {
    const searchLabel =
      entry.itemType === "file_search"
        ? entry.label
        : formatSearchToolLabel(workEntryToolDataRecord(entry), resolve);
    if (searchLabel) return searchLabel;
  }
  const readPaths = action === "read" ? workEntryReadPaths(entry, workspaceRoot) : [];
  if (action === "read" && readPaths[0]) {
    return formatReadToolLabel(readPaths[0], readPaths.length - 1, resolve);
  }
  const providerRetry =
    entry.projectedItem?.item.type === "error" && entry.projectedItem.item.retry !== undefined;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool"
      ? dynamicToolTitle(item.toolName, item.input, item.title, resolve)
      : null;
  if (title) return title;
  const compactDetail = entry.detail?.trim();
  const detailIsSearchOutput =
    (action === "code-search" || action === "search") && /[\r\n]/.test(compactDetail ?? "");
  if (compactDetail && !providerRetry && action !== "read" && !detailIsSearchOutput) {
    return compactDetail;
  }
  const [firstPath] = entry.changedFiles ?? [];
  if (firstPath) {
    const path = formatWorkspaceRelativePath(firstPath, workspaceRoot);
    return entry.changedFiles!.length === 1
      ? path
      : resolve(
          msg("{count, plural, one {{path} +{count} more} other {{path} +{count} more}}", {
            path,
            count: entry.changedFiles!.length - 1,
          }),
        );
  }
  if (action === "read" && !entry.viewedImagePath) {
    return resolve(msg("Read file"));
  }
  const heading = formatPrismuxMcpToolDisplayName(
    normalizeCompactToolLabel(entry.toolTitle || entry.label),
  );
  return `${heading.charAt(0).toUpperCase()}${heading.slice(1)}`;
}

export function threadReadTargetId(entry: Pick<WorkLogEntry, "structuredPayload">) {
  const item = entry.structuredPayload;
  if (item?.type !== "dynamic_tool") return null;
  if (resolvePrismuxMcpToolDefinition(item.toolName)?.summaryAction !== "thread-read") return null;
  const input = item.input;
  const threadId =
    input !== null && typeof input === "object" && "threadId" in input ? input.threadId : null;
  return typeof threadId === "string" && threadId.trim().length > 0 ? threadId.trim() : null;
}

export function threadReadTargetTitle(
  shell: Pick<ThreadShell, "title" | "archivedAt" | "deletedAt"> | null,
) {
  if (!shell || shell.archivedAt !== null || shell.deletedAt !== null) return null;
  return shell.title.trim() || null;
}

export function workEntryReadOutput(
  entry: Pick<
    WorkLogEntry,
    "changedFiles" | "detail" | "viewedImagePath" | "structuredPayload" | "toolData"
  >,
  workspaceRoot: string | undefined,
): string | null {
  const paths = [
    ...new Set(
      workEntryReadRawPaths(entry as WorkLogEntry)
        .map((path) => {
          const trimmed = path.trim().replaceAll("\\", "/");
          if (!workspaceRoot || isHostPath(trimmed)) {
            return trimmed;
          }
          const root = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
          const relative = trimmed.replace(/^\.\//, "").replace(/^\/+/, "");
          return `${root}/${relative}`;
        })
        .filter((path) => path.length > 0),
    ),
  ];
  if (paths.length > 0) {
    return paths.join("\n");
  }
  return null;
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function liveWorkEntryLabel(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  active: boolean,
  resolve: MessageResolver = m,
) {
  const status = liveActivityToolStatus(entry.toolLifecycleStatus, active);
  if (entry.itemType === "reasoning") {
    return (
      entry.detail?.trim().replace(/\s+/g, " ") ||
      (status === "inProgress" ? resolve(msg("Thinking")) : resolve(msg("Thought")))
    );
  }
  const toolPresentation = resolveWorkEntryToolPresentation(
    { ...entry, toolLifecycleStatus: status },
    undefined,
    resolve,
  );
  if (toolPresentation) return toolPresentation.displayName;
  const command = entry.command?.trim();
  if (command) {
    const program = commandProgramName(command);
    if (program == null) {
      return genericCommandStatusLabel(status, resolve);
    }
    return resolve(
      status === "inProgress"
        ? msg("Running {program}", { program })
        : status === "failed"
          ? msg("Failed {program}", { program })
          : status === "declined"
            ? msg("Declined {program}", { program })
            : status === "stopped"
              ? msg("Stopped {program}", { program })
              : msg("Ran {program}", { program }),
    );
  }
  return (
    commandlessCommandLabel(entry, status, resolve) ??
    workEntryDisplayLabel(entry, workspaceRoot, resolve)
  );
}

export function workEntryIsVisibleInGroup(
  entry: WorkLogEntry,
  expandedToolGroupEntry = false,
): boolean {
  if (isContextInjectionWorkEntry(entry)) {
    return true;
  }
  if (
    entry.itemType === "subagent" ||
    entry.itemType === "notification" ||
    entry.itemType === "handoff" ||
    entry.itemType === "system_notice" ||
    entry.itemType === "todo_list" ||
    entry.sourceActivityKind === "context-compaction"
  ) {
    return true;
  }
  if (entry.itemType === "reasoning") {
    return Boolean(entry.detail?.trim());
  }
  if (
    entry.tone === "thinking" &&
    entry.sourceActivityKind !== "task.progress" &&
    Boolean(entry.detail?.trim())
  ) {
    return true;
  }
  return (
    (expandedToolGroupEntry &&
      (entry.toolLifecycleStatus === "inProgress" ||
        entry.sourceActivityKind === "task.progress")) ||
    entry.toolLifecycleStatus === "stopped" ||
    !workEntryIndicatesToolNeutralStatus(entry)
  );
}
const TIMELINE_MINIMAP_ITEM_SPACING = 8;
export const TIMELINE_MINIMAP_MIN_ITEMS = 2;
export const TIMELINE_MINIMAP_TARGET_OFFSET = 24;
// Relative to the timeline, not the viewport, so an open terminal shrinks the rail and
// endpoint previews (centered on their strip) still fit above and below it.
const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = "max(4rem, calc(100% - 14.75rem))";
const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48;

export interface WorkGroupScrollAnchor {
  readonly entryId: string;
  readonly offset: number;
}

export function resolveWorkGroupScrollIndex(
  entries: ReadonlyArray<{ readonly id: string }>,
  anchor: WorkGroupScrollAnchor | undefined,
): { index: number; viewOffset: number } | undefined {
  if (!anchor) return undefined;
  const index = entries.findIndex((entry) => entry.id === anchor.entryId);
  return index < 0 ? undefined : { index, viewOffset: -anchor.offset };
}

export function shouldFollowWorkGroupAppend(
  previous: ReadonlyArray<{ readonly id: string }>,
  entries: ReadonlyArray<{ readonly id: string }>,
  distanceFromEnd: number,
): boolean {
  return (
    previous.length > 0 &&
    entries.length > previous.length &&
    distanceFromEnd <= 1 &&
    previous.every((entry, index) => entry.id === entries[index]?.id)
  );
}

interface TimelineEndState {
  readonly isAtEnd?: boolean;
  readonly isNearEnd?: boolean;
  readonly contentLength?: number;
  readonly scroll?: number;
  readonly scrollLength?: number;
}

// Streaming can briefly unset isAtEnd; re-arm near the content bottom.
const TIMELINE_FOLLOW_REARM_THRESHOLD_PX = 40;

export function resolveTimelineIsAtEnd(state: TimelineEndState | undefined): boolean | undefined {
  if (!state) {
    return undefined;
  }
  const { contentLength, scroll, scrollLength } = state;
  if (contentLength === undefined || scroll === undefined || scrollLength === undefined) {
    return state.isAtEnd;
  }
  // LegendList double-subtracts the composer inset, so its isAtEnd is only a fallback.
  return contentLength - scroll - scrollLength <= TIMELINE_FOLLOW_REARM_THRESHOLD_PX;
}

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING);
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`;
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) {
    return 0;
  }
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100;
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  readonly itemCount: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) {
    return null;
  }
  if (input.itemCount === 1) {
    return 0;
  }

  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight));
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))));
}

/** Recheck the rendered buffer: LegendList's unbuffered range can lag during scrolling. */
export function resolveTimelineMinimapVisibleRange(state: {
  readonly startBuffered: number | null | undefined;
  readonly endBuffered: number | null | undefined;
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}) {
  let start: number | null = null;
  let end: number | null = null;
  if (state.startBuffered == null || state.endBuffered == null || state.startBuffered < 0) {
    return { start, end };
  }
  const bottom = state.scroll + state.scrollLength;
  for (let index = state.startBuffered; index <= state.endBuffered; index += 1) {
    const top = state.positionAtIndex(index);
    const height = state.sizeAtIndex(index);
    if (
      top != null &&
      Number.isFinite(top) &&
      top < bottom &&
      top + Math.max(1, height != null && Number.isFinite(height) ? height : 1) > state.scroll
    ) {
      start ??= index;
      end = index;
    }
  }
  return { start, end };
}

/** A turn spans its user message up to the next one, so a long reply keeps its strip lit. */
export function isTimelineMinimapTurnVisible(
  turnStartRowIndex: number,
  nextTurnStartRowIndex: number | undefined,
  visibleStart: number | null | undefined,
  visibleEnd: number | null | undefined,
): boolean {
  return (
    visibleStart != null &&
    visibleEnd != null &&
    turnStartRowIndex <= visibleEnd &&
    (nextTurnStartRowIndex === undefined || nextTurnStartRowIndex > visibleStart)
  );
}

export function resolveTimelineMinimapCurrentIndex(input: {
  readonly visibleStart: number | null | undefined;
  readonly visibleEnd: number | null | undefined;
  readonly rowIndices: ReadonlyArray<number>;
}): number | null {
  if (input.visibleStart == null || input.visibleEnd == null) {
    return null;
  }
  let precedingIndex: number | null = null;
  for (const [index, rowIndex] of input.rowIndices.entries()) {
    if (rowIndex >= input.visibleStart) {
      // Prefer the first visible user message, otherwise the turn being read.
      return rowIndex <= input.visibleEnd ? index : precedingIndex;
    }
    precedingIndex = index;
  }
  return precedingIndex;
}

function resolveTimelineSideGutter(viewportWidth: number, contentWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0 || !Number.isFinite(contentWidth)) {
    return 0;
  }
  return Math.max(0, (viewportWidth - Math.min(viewportWidth, contentWidth)) / 2);
}

export function resolveTimelineMinimapHasPersistentGutter(
  viewportWidth: number,
  contentWidth: number,
): boolean {
  return (
    resolveTimelineSideGutter(viewportWidth, contentWidth) >= TIMELINE_MINIMAP_PERSISTENT_GUTTER
  );
}

const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 12;
const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;

export function resolveTimelineMinimapHitStripWidth(
  viewportWidth: number,
  contentWidth: number,
): number {
  const sideGutter = resolveTimelineSideGutter(viewportWidth, contentWidth);
  return Math.max(
    0,
    Math.min(
      TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH,
      Math.floor(sideGutter) - TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    ),
  );
}

const TIMELINE_MINIMAP_NAVIGATION_REACH = 14;

export function resolveTimelineMinimapNavigationInteractive(collapsedWidth: number): boolean {
  return collapsedWidth >= TIMELINE_MINIMAP_NAVIGATION_REACH;
}

function computeElapsedMs(startIso: string, endIso: string): number | null {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function maxIsoTimestamp(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (!Number.isFinite(aMs)) return b;
  if (!Number.isFinite(bMs)) return a;
  return bMs > aMs ? b : a;
}

export type TimelineLatestRun = Pick<
  ThreadRunSummary,
  "runId" | "status" | "startedAt" | "completedAt" | "turnEnded"
>;

const LIVE_ACTIVITY_ROW_ID = "live-activity-row";

export type TimelineSemanticGap =
  | "none"
  | "compact"
  | "attached"
  | "thinking"
  | "artifact"
  | "intra-turn"
  | "turn";

export type MessagesTimelineRow = MessagesTimelineRowContent & {
  readonly continuesWorkLog?: boolean;
  readonly semanticTrailingGap?: TimelineSemanticGap;
};

type MessagesTimelineRowContent =
  | {
      kind: "worktree-setup";
      id: string;
      createdAt: string | null;
      snapshot: WorktreeSetupSnapshot;
      embedded: boolean;
    }
  | {
      kind: "work";
      id: string;
      createdAt: string;
      groupedEntries: WorkLogEntry[];
      isExpandedToolGroup: boolean;
      inTurnFold?: boolean;
      displayLabel?: string;
      isLive?: boolean;
      autoExpandReasoning?: boolean;
      autoExpandDetails?: boolean;
    }
  | {
      kind: "work-live";
      id: string;
      createdAt: string;
      entry: WorkLogEntry;
      groupedEntries: WorkLogEntry[];
      groupId: string;
      expanded: boolean;
      active: boolean;
      inTurnFold?: boolean;
      thought?: WorkLogEntry;
      liveProcessDetail?: boolean;
      dshMode?: WorkStepsDisplay;
    }
  | {
      kind: "working";
      id: string;
      createdAt: string | null;
      /** A running compaction owns the working row, so its divider appears only once it ends. */
      compacting?: true;
      /** DSH bottom RunningStatus displays a crisp 0.5px divider directly above when steps exist above it. */
      showDividerAbove?: boolean;
      /** Uses DSH bottom RunningStatus styling & dynamic accent binding when true. */
      dshStyle?: boolean;
    }
  | {
      kind: "thinking";
      id: string;
      createdAt: string | null;
      /** Replaces "Thinking" while the run has done nothing since launching children that still run. */
      label?: string;
      groupId?: string;
      expanded?: boolean;
    }
  | {
      kind: "work-toggle";
      id: string;
      createdAt: string;
      runId?: RunId | null;
      groupId: string;
      hiddenCount: number;
      expanded: boolean;
      inTurnFold?: boolean;
      summary: string;
      summaryKind: ToolGroupSummaryKind;
      dshPrimaryCategory?: DshActivityCategory;
      toolSurface?: WorkLogEntry["toolSurface"];
      toolIcon?: WorkLogEntry["toolIcon"];
      hasFailure: boolean;
    }
  | {
      /** Images the agent opened in the tool group above, kept visible while the group is collapsed. */
      kind: "viewed-images";
      id: string;
      createdAt: string;
      paths: ReadonlyArray<string>;
    }
  | {
      kind: "turn-fold";
      deferredWorkItemIds?: ReadonlyArray<string>;
      id: string;
      createdAt: string;
      runId: RunId;
      label: string;
      labelPrefix?: string;
      durationNumber?: string | null;
      expanded: boolean;
    }
  | {
      kind: "attempt-fold";
      deferredWorkItemIds?: ReadonlyArray<string>;
      id: string;
      createdAt: string;
      runId: RunId;
      attemptId: RunAttemptId;
      label: string;
      expanded: boolean;
    }
  | {
      kind: "context-compaction";
      id: string;
      createdAt: string;
      label: string;
      tokenCounts: ReturnType<typeof contextCompactionTokenCounts>;
      active: boolean;
      /** Replaces "Context compacted" when Prismux compacted without being asked. */
      title?: string;
      /** The compaction finished, so `title` names it. */
      compacted?: true;
      failed?: true;
      /** The provider's reason, when a failed compaction gave one. */
      failure?: string;
    }
  | {
      kind: "message";
      id: string;
      createdAt: string;
      message: ChatMessage;
      projectedItem?: OrchestrationV2ProjectedTurnItem;
      showAssistantMeta: boolean;
      suppressEmptyResponse?: boolean;
      showAssistantCopyButton: boolean;
      assistantCopyStreaming: boolean;
      assistantTurnDiffSummary?: TurnDiffSummary | undefined;
      /** Plan card anchored to the end of this assistant turn (below prose, matching AGY Desktop). */
      attachedProposedPlan?: ProposedPlan | undefined;
      /** Walkthrough artifact markdown captured from `walkthrough.md` tool writes in this turn. */
      attachedWalkthroughMarkdown?: string | undefined;
      /** True when this turn was triggered by executing a proposed plan (`Proceed`). */
      isPlanExecutionTurn?: boolean | undefined;
      revertTurnCount?: number | undefined;
      /** Another of your messages follows directly, so the two sit closer together. */
      groupedWithNext?: boolean;
      /** Another of your messages sits directly above, so the joined corners tighten. */
      groupedWithPrevious?: boolean;
      /** Set when the message above is a steer too, so the label shows once. */
      continuesSteer?: boolean;
    }
  | {
      kind: "assistant-meta";
      projectedItem?: OrchestrationV2ProjectedTurnItem;
      id: string;
      createdAt: string;
      message: ChatMessage;
      showAssistantCopyButton: boolean;
      assistantCopyStreaming: boolean;
    }
  | {
      kind: "event";
      id: string;
      createdAt: string;
      projectedItem: OrchestrationV2ProjectedTurnItem;
      subagents?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
      resourceSummary?: boolean;
    }
  | {
      kind: "proposed-plan";
      id: string;
      createdAt: string;
      proposedPlan: ProposedPlan;
    }
  | {
      kind: "html-render";
      id: string;
      createdAt: string;
      htmlRender: HtmlRenderReference;
    }
  | {
      kind: "sent-message";
      id: string;
      createdAt: string;
      text: string;
    }
  | {
      kind: "mcp-app";
      id: string;
      createdAt: string;
      sourceThreadId: ThreadId;
      itemId: TurnItemId;
      revision: string;
      mcpApp: McpAppReference;
    };

export interface StableMessagesTimelineRowsState {
  byId: Map<string, MessagesTimelineRow>;
  result: MessagesTimelineRow[];
}

function workGroupId(timelineEntryId: string): string {
  return `work-group:${timelineEntryId}`;
}

function expandedWorkGroupRow(
  groupId: string,
  createdAt: string,
  groupedEntries: WorkLogEntry[],
  isLive?: boolean,
  inTurnFold?: boolean,
): Extract<MessagesTimelineRow, { kind: "work" }> {
  return {
    kind: "work",
    id: `${groupId}:details`,
    createdAt,
    groupedEntries,
    isExpandedToolGroup: true,
    ...(isLive ? { isLive: true } : {}),
    ...(inTurnFold ? { inTurnFold: true } : {}),
  };
}

function viewedImagesRows(
  groupId: string,
  createdAt: string,
  groupedEntries: ReadonlyArray<WorkLogEntry>,
): Array<Extract<MessagesTimelineRow, { kind: "viewed-images" }>> {
  const paths = workEntriesViewedImagePaths(groupedEntries);
  return paths.length === 0
    ? []
    : [{ kind: "viewed-images", id: `${groupId}:viewed-images`, createdAt, paths }];
}

export function resolveAssistantMessageCopyState({
  text,
  showCopyButton,
  streaming,
}: {
  text: string | null;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const hasText = text !== null && text.trim().length > 0;
  const visible = showCopyButton && hasText && !streaming;
  return {
    text: hasText ? (visible ? renderCodexDirectivesForCopy(text) : text) : null,
    visible,
  };
}

function deriveTerminalAssistantMessageIds(timelineEntries: ReadonlyArray<TimelineEntry>) {
  const lastAssistantMessageIdByResponseKey = new Map<string, string>();
  let nullTurnResponseIndex = 0;

  for (const timelineEntry of timelineEntries) {
    if (timelineEntry.kind !== "message") {
      continue;
    }
    const { message } = timelineEntry;
    if (message.role === "user") {
      nullTurnResponseIndex += 1;
      continue;
    }
    if (message.role !== "assistant") {
      continue;
    }

    const responseKey = message.runId
      ? `turn:${message.runId}`
      : `unkeyed:${nullTurnResponseIndex}`;
    lastAssistantMessageIdByResponseKey.set(responseKey, message.id);
  }

  return new Set(lastAssistantMessageIdByResponseKey.values());
}

interface TurnFold {
  runId: RunId;
  parentRunId: RunId;
  anchorEntryId: string;
  createdAt: string;
  hiddenEntryIds: ReadonlySet<string>;
  /** Every entry in the segment, including the cards a fold never hides. */
  entryIds: ReadonlySet<string>;
  label: string;
  labelPrefix?: string;
  durationNumber?: string | null;
  isBottomCompletedTurn: boolean;
}

interface SupersededAttemptFold {
  readonly deferredWorkItemIds: ReadonlyArray<string>;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly anchorEntryId: string;
  readonly createdAt: string;
  readonly hiddenEntryIds: ReadonlySet<string>;
}

// Only an explicit final phase proves a reply cut short by steering was an answer.
function retainedAssistantReplyEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlySet<string> {
  const replyEntryIds = new Set<string>();
  const lastOutputByAttemptId = new Map<RunAttemptId, TimelineEntry>();
  for (const entry of timelineEntries) {
    if (
      entry.kind === "message" &&
      entry.projectedItem?.item.type === "assistant_message" &&
      entry.projectedItem.item.phase === "final_answer"
    )
      replyEntryIds.add(entry.id);

    if (
      entry.attempt?.status !== "superseded" ||
      (entry.kind === "message" && entry.message.role === "user") ||
      (entry.kind === "work" &&
        (entry.entry.itemType === "system_notice" || entry.entry.itemType === "notification")) ||
      (entry.kind !== "message" && entry.kind !== "work")
    ) {
      continue;
    }
    const previous = lastOutputByAttemptId.get(entry.attempt.id);
    const deferredEnd =
      previous?.kind === "work"
        ? previous.entry.projectedItem?.item.deferredWork?.lastOrdinal
        : undefined;
    const ordinal =
      entry.kind === "work"
        ? entry.entry.projectedItem?.item.ordinal
        : entry.kind === "message"
          ? entry.projectedItem?.item.ordinal
          : undefined;
    if (deferredEnd !== undefined && ordinal !== undefined && deferredEnd > ordinal) continue;
    lastOutputByAttemptId.set(entry.attempt.id, entry);
  }
  for (const entry of lastOutputByAttemptId.values()) {
    const item = entry.kind === "message" ? entry.projectedItem?.item : undefined;
    const supersededAt = entry.attempt?.completedAt ?? null;
    if (
      entry.kind === "message" &&
      !entry.message.streaming &&
      item?.type === "assistant_message" &&
      item.phase === undefined &&
      item.status === "completed" &&
      item.completedAt !== null &&
      supersededAt !== null &&
      DateTime.isLessThan(item.completedAt, supersededAt)
    ) {
      replyEntryIds.add(entry.id);
    }
  }
  return replyEntryIds;
}

function deriveSupersededAttemptFolds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  unfoldedRunIds: ReadonlySet<RunId>,
  liveSubagentEntryIds: ReadonlySet<string>,
  retainedReplyEntryIds: ReadonlySet<string>,
): ReadonlyMap<string, SupersededAttemptFold> {
  const retainedAttemptIds = new Set(
    timelineEntries.flatMap((entry) =>
      entry.attempt !== undefined && retainedReplyEntryIds.has(entry.id) ? [entry.attempt.id] : [],
    ),
  );
  const entriesByAttemptId = new Map<RunAttemptId, TimelineEntry[]>();
  for (const entry of timelineEntries) {
    if (
      entry.attempt?.status !== "superseded" ||
      retainedAttemptIds.has(entry.attempt.id) ||
      unfoldedRunIds.has(entry.attempt.runId) ||
      (entry.kind === "message" && entry.message.role === "user") ||
      (entry.kind === "event" && entry.projectedItem.item.type === "handoff") ||
      entry.kind === "html-render" ||
      entry.kind === "mcp-app" ||
      entry.kind === "sent-message" ||
      timelineEntryIsPersistentResourceCard(entry) ||
      liveSubagentEntryIds.has(entry.id) ||
      (entry.kind === "work" && entry.entry.itemType === "system_notice")
    ) {
      continue;
    }
    const entries = entriesByAttemptId.get(entry.attempt.id) ?? [];
    entries.push(entry);
    entriesByAttemptId.set(entry.attempt.id, entries);
  }

  const foldsByAnchorEntryId = new Map<string, SupersededAttemptFold>();
  for (const entries of entriesByAttemptId.values()) {
    const firstEntry = entries[0];
    const attempt = firstEntry?.attempt;
    if (firstEntry === undefined || attempt === undefined) continue;
    foldsByAnchorEntryId.set(firstEntry.id, {
      deferredWorkItemIds: entries.flatMap((entry) =>
        entry.kind === "work" && entry.entry.projectedItem?.item.deferredWork
          ? [String(entry.entry.projectedItem.sourceItemId)]
          : [],
      ),
      runId: attempt.runId,
      attemptId: attempt.id,
      anchorEntryId: firstEntry.id,
      createdAt: firstEntry.createdAt,
      hiddenEntryIds: new Set(entries.map((entry) => entry.id)),
    });
  }
  return foldsByAnchorEntryId;
}

// After send, the previous turn stays active until the server creates its replacement.
function deriveUnsettledRunId(
  latestRun: TimelineLatestRun | null,
  runningRunId: RunId | null = null,
): RunId | null {
  if (runningRunId !== null) return runningRunId;
  if (!latestRun) {
    return null;
  }
  const isSettled =
    latestRun.completedAt !== null &&
    latestRun.status !== "running" &&
    latestRun.status !== "starting" &&
    latestRun.status !== "waiting";
  return isSettled ? null : latestRun.runId;
}

// Children can outlive their launching turn; keep cards visible while the footer counts them.
function liveSubagentCardEntryIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const visible = new Set<string>();
  let batch: Array<Extract<TimelineEntry, { kind: "event" }>> = [];
  const flush = () => {
    if (batch.length === 0) return;
    if (batch.some((entry) => isLiveSubagentTurnItem(entry.projectedItem.item))) {
      for (const entry of batch) visible.add(entry.id);
    }
    batch = [];
  };
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") {
      flush();
      continue;
    }
    const item = entry.projectedItem.item;
    const previous = batch.at(-1)?.projectedItem.item;
    if (
      previous !== undefined &&
      (previous.runId !== item.runId || previous.providerTurnId !== item.providerTurnId)
    ) {
      flush();
    }
    batch.push(entry);
  }
  flush();
  return visible;
}

function mapItemStatusToLifecycle(status: string | undefined): WorkLogEntry["toolLifecycleStatus"] {
  if (status === "pending" || status === "running" || status === "waiting") return "inProgress";
  if (status === "failed") return "failed";
  if (status === "cancelled" || status === "interrupted") return "stopped";
  return "completed";
}

/**
 * In DSH work-steps mode, converts `event` subagent/handoff (and defensive `context_injection`)
 * items into `work` entries so EVERY non-response process item converges inside a single
 * ProcessGroup drawer and TurnFold without leaking outer cards (Blueprint §2.3 & §3 Leak 2/3).
 */
function convergeTimelineEntriesForDsh(
  entries: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver = m,
): ReadonlyArray<TimelineEntry> {
  return entries.map((entry): TimelineEntry => {
    if (entry.kind !== "event") return entry;
    const item = entry.projectedItem.item;
    const itemTypeStr = (item as { readonly type?: unknown }).type;
    if (item.type === "subagent") {
      const detailText = item.result ?? item.progress ?? undefined;
      const lifecycle = mapItemStatusToLifecycle(item.status);
      return {
        id: entry.id,
        kind: "work",
        createdAt: entry.createdAt,
        ...(entry.attempt !== undefined ? { attempt: entry.attempt } : {}),
        entry: {
          id: entry.id,
          createdAt: entry.createdAt,
          runId: item.runId,
          label: item.title ?? item.prompt ?? resolve(msg("Subagent")),
          ...(detailText !== undefined ? { detail: detailText } : {}),
          tone: item.status === "failed" ? "error" : "tool",
          itemType: "subagent",
          ...(lifecycle !== undefined ? { toolLifecycleStatus: lifecycle } : {}),
          structuredPayload: item,
          projectedItem: entry.projectedItem,
        },
      };
    }
    if (item.type === "handoff") {
      const lifecycle = mapItemStatusToLifecycle(item.status);
      return {
        id: entry.id,
        kind: "work",
        createdAt: entry.createdAt,
        ...(entry.attempt !== undefined ? { attempt: entry.attempt } : {}),
        entry: {
          id: entry.id,
          createdAt: entry.createdAt,
          runId: item.runId,
          label: resolve(msg("Handoff")),
          tone: item.status === "failed" ? "error" : "info",
          itemType: "handoff",
          ...(lifecycle !== undefined ? { toolLifecycleStatus: lifecycle } : {}),
          structuredPayload: item,
          projectedItem: entry.projectedItem,
        },
      };
    }
    if (itemTypeStr === "context_injection") {
      const rec = item as unknown as Record<string, unknown>;
      const label =
        typeof rec.label === "string" && rec.label.trim().length > 0
          ? rec.label.trim()
          : typeof rec.sourcePath === "string" && rec.sourcePath.trim().length > 0
            ? rec.sourcePath.trim()
            : resolve(msg("Context injection"));
      const detailText = typeof rec.content === "string" ? rec.content : undefined;
      const lifecycle = mapItemStatusToLifecycle(
        typeof rec.status === "string" ? rec.status : "completed",
      );
      return {
        id: entry.id,
        kind: "work",
        createdAt: entry.createdAt,
        ...(entry.attempt !== undefined ? { attempt: entry.attempt } : {}),
        entry: {
          id: entry.id,
          createdAt: entry.createdAt,
          runId: item.runId,
          label,
          ...(detailText !== undefined ? { detail: detailText } : {}),
          tone: "info",
          sourceActivityKind: "context_injection",
          ...(lifecycle !== undefined ? { toolLifecycleStatus: lifecycle } : {}),
          structuredPayload: item,
          projectedItem: entry.projectedItem,
        },
      };
    }
    return entry;
  });
}

function timelineEntryFoldRunId(
  entry: TimelineEntry,
  runlessKey: RunId | null,
  dshMode = false,
): RunId | null {
  if (!dshMode && entry.kind === "work" && entry.entry.itemType === "system_notice") return null;
  if (entry.kind === "message" && entry.message.role === "assistant") {
    return entry.message.runId ?? runlessKey;
  }
  if (entry.kind === "work") {
    return entry.entry.runId ?? runlessKey;
  }
  if (
    entry.kind === "event" &&
    (timelineEntryIsPersistentResourceCard(entry) || entry.projectedItem.item.type === "subagent")
  ) {
    return entry.projectedItem.item.runId ?? runlessKey;
  }
  return null;
}

function timelineEntryIsSteer(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "user" &&
    (entry.message.inputIntent === "steer" ||
      entry.message.inputIntent === "promoted_queued_to_steer")
  );
}

export function timelineEntryStartsResponse(
  entry: TimelineEntry,
  options?: { readonly dshMode?: boolean },
): boolean {
  if (options?.dshMode) {
    return (
      entry.kind === "message" && entry.message.role === "user" && !timelineEntryIsSteer(entry)
    );
  }
  return (
    (entry.kind === "message" && entry.message.role === "user" && !timelineEntryIsSteer(entry)) ||
    (entry.kind === "work" && entry.entry.itemType === "notification")
  );
}

function timelineEntryEnd(entry: TimelineEntry): string {
  return entry.kind === "message" ? entry.message.updatedAt : entry.createdAt;
}

function timelineEntryIsCompaction(entry: TimelineEntry): boolean {
  return entry.kind === "work" && entry.entry.sourceActivityKind === "context-compaction";
}

function responseBoundaryRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message") return entry.message.runId ?? null;
  if (entry.kind === "work") return entry.entry.runId ?? null;
  return null;
}

// Group promptless restarts under the initiating prompt until settled.
function lastResponseBoundaryIndex(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  dshMode = false,
): number {
  return timelineEntries.findLastIndex((entry) =>
    timelineEntryStartsResponse(entry, dshMode ? { dshMode: true } : undefined),
  );
}

function deriveActiveVisualResponseRunIds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  unsettledRunId: RunId | null;
  isWorking: boolean;
  dshMode?: boolean;
}): ReadonlySet<RunId> {
  const runIds = new Set<RunId>();
  if (input.unsettledRunId === null) {
    return runIds;
  }

  runIds.add(input.unsettledRunId);
  if (!input.isWorking) {
    return runIds;
  }

  const latestResponseBoundaryIndex = lastResponseBoundaryIndex(
    input.timelineEntries,
    input.dshMode === true,
  );
  for (
    let index = latestResponseBoundaryIndex + 1;
    index < input.timelineEntries.length;
    index += 1
  ) {
    const runId = timelineEntryRunId(input.timelineEntries[index]!);
    if (runId !== null) {
      runIds.add(runId);
    }
  }
  return runIds;
}

function timelineEntryFailedItem(entry: TimelineEntry) {
  const item =
    entry.kind === "event"
      ? entry.projectedItem.item
      : entry.kind === "work"
        ? entry.entry.projectedItem?.item
        : null;
  return item?.type === "error" && item.status === "failed" && item.parentItemId === null
    ? item
    : null;
}

function failedTimelineRunIds(
  entries: ReadonlyArray<TimelineEntry>,
  latestRun: TimelineLatestRun | null,
) {
  const failed = new Set<RunId>();
  if (latestRun?.status === "failed") failed.add(latestRun.runId);
  for (const entry of entries) {
    const runId = timelineEntryFailedItem(entry)?.runId;
    if (runId) failed.add(runId);
  }
  return failed;
}

/** Usage-limit pauses keep their tool groups; any other failure itemizes the run's work. */
function itemizedFailedRunIds(
  entries: ReadonlyArray<TimelineEntry>,
  failedRunIds: ReadonlySet<RunId>,
) {
  const usageLimited = new Set<RunId>();
  const otherFailures = new Set<RunId>();
  for (const entry of entries) {
    const item = timelineEntryFailedItem(entry);
    if (item?.runId) {
      (item.failure.class === "usage_limit" ? usageLimited : otherFailures).add(item.runId);
    }
  }
  return new Set(
    [...failedRunIds].filter((runId) => !usageLimited.has(runId) || otherFailures.has(runId)),
  );
}

function deriveTurnFolds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  terminalAssistantMessageIds: ReadonlySet<string>;
  latestRun: TimelineLatestRun | null;
  unfoldedRunIds: ReadonlySet<RunId>;
  runlessWorkActive: boolean;
  liveSubagentEntryIds: ReadonlySet<string>;
  retainedAssistantReplyEntryIds: ReadonlySet<string>;
  keepIntermediateAssistantReplies?: boolean;
  useDshLabels?: boolean;
  locale?: string | undefined;
  resolve: MessageResolver;
}): {
  readonly foldsByAnchorEntryId: ReadonlyMap<string, TurnFold>;
  readonly bottomCompletedTurnRunId: RunId | null;
} {
  const dshMode = input.useDshLabels === true;
  const interruptedRunIds = new Set<RunId>();
  const promptIndexByRunId = new Map<RunId, number>();
  for (const [index, entry] of input.timelineEntries.entries()) {
    if (timelineEntryStartsResponse(entry, dshMode ? { dshMode: true } : undefined)) {
      const runId = responseBoundaryRunId(entry);
      if (runId !== null && !promptIndexByRunId.has(runId)) promptIndexByRunId.set(runId, index);
    }
    if (
      entry.kind === "event" &&
      entry.projectedItem.item.runId !== null &&
      (entry.projectedItem.item.type === "run_interrupt_request" ||
        entry.projectedItem.item.type === "run_interrupt_result")
    ) {
      interruptedRunIds.add(entry.projectedItem.item.runId);
    }
  }

  interface TurnGroup {
    entries: Array<TimelineEntry>;
    terminalEntry: Extract<TimelineEntry, { kind: "message" }> | null;
    hasStreamingMessage: boolean;
    // Entry timestamps omit startup and can collapse steered turns to an instant.
    startBoundary: string | null;
    anchorEntryId: string;
    /**
     * Each steer after the turn has produced output starts a new segment at
     * this index into `entries`, so the steer sits between the work it split.
     */
    steerSegments: Array<{ startIndex: number; steer: TimelineEntry }>;
  }
  const groupsByRunId = new Map<RunId, TurnGroup>();
  const runlessFailedKeys = new Set<RunId>();

  // Key runless responses per prompt to prevent V2 runs unfolding imported turns.
  let runlessKey: RunId | null = null;
  let responseKey: RunId | null = null;
  let lastResponseRunId: RunId | null = null;
  let pendingBoundary: { createdAt: string; anchorEntryId: string } | null = null;
  for (const [index, entry] of input.timelineEntries.entries()) {
    if (timelineEntryStartsResponse(entry, dshMode ? { dshMode: true } : undefined)) {
      const nextEntry = input.timelineEntries[index + 1];
      pendingBoundary = nextEntry
        ? { createdAt: entry.createdAt, anchorEntryId: nextEntry.id }
        : null;
      const boundaryRunId = responseBoundaryRunId(entry);
      runlessKey = boundaryRunId == null ? RunId.make(`runless:${entry.id}`) : null;
      responseKey = boundaryRunId ?? runlessKey;
      lastResponseRunId = null;
      continue;
    }
    if (entry.kind === "message" && timelineEntryIsSteer(entry)) {
      const steerRunId = entry.message.runId ?? responseKey;
      const group = steerRunId === null ? undefined : groupsByRunId.get(steerRunId);
      if (group !== undefined && group.entries.length > 0) {
        // Back-to-back steers split once, after the last of them.
        if (group.steerSegments.at(-1)?.startIndex === group.entries.length) {
          group.steerSegments.pop();
        }
        group.steerSegments.push({ startIndex: group.entries.length, steer: entry });
      }
      continue;
    }
    const ownRunId = timelineEntryFoldRunId(entry, runlessKey, dshMode);
    if (!ownRunId) {
      continue;
    }
    // Resumed subagents keep their position and fold with their original turn.
    const runId =
      responseKey !== null && (promptIndexByRunId.get(ownRunId) ?? -1) > index
        ? responseKey
        : ownRunId;
    lastResponseRunId = runId;
    if (runId === runlessKey && timelineEntryFailedItem(entry) !== null) {
      runlessFailedKeys.add(runId);
    }
    let group = groupsByRunId.get(runId);
    if (!group) {
      group = {
        entries: [],
        terminalEntry: null,
        hasStreamingMessage: false,
        startBoundary: pendingBoundary?.createdAt ?? null,
        anchorEntryId: pendingBoundary?.anchorEntryId ?? entry.id,
        steerSegments: [],
      };
      pendingBoundary = null;
      groupsByRunId.set(runId, group);
    }
    group.entries.push(entry);
    if (entry.kind === "message") {
      if (input.terminalAssistantMessageIds.has(entry.message.id)) {
        group.terminalEntry = entry;
      }
      if (entry.message.streaming) {
        group.hasStreamingMessage = true;
      }
    }
  }

  const lastGroup = lastResponseRunId ? groupsByRunId.get(lastResponseRunId) : undefined;
  const bottomCompletedTurnRunId =
    lastResponseRunId !== null &&
    lastGroup !== undefined &&
    !lastGroup.hasStreamingMessage &&
    !input.unfoldedRunIds.has(lastResponseRunId) &&
    !interruptedRunIds.has(lastResponseRunId) &&
    !runlessFailedKeys.has(lastResponseRunId) &&
    !(input.runlessWorkActive && lastResponseRunId === runlessKey)
      ? lastResponseRunId
      : null;

  const foldsByAnchorEntryId = new Map<string, TurnFold>();
  for (const [runId, group] of groupsByRunId) {
    if (
      input.unfoldedRunIds.has(runId) ||
      interruptedRunIds.has(runId) ||
      runlessFailedKeys.has(runId) ||
      (input.runlessWorkActive && runId === runlessKey)
    ) {
      continue;
    }
    if (group.hasStreamingMessage) {
      continue;
    }
    const hiddenEntryIds = new Set<string>();
    const terminalEntryIndex = group.terminalEntry
      ? group.entries.findIndex((entry) => entry.id === group.terminalEntry?.id)
      : group.entries.length;
    // Folded dividers lose their place in the turn, so only the latest stays visible.
    const visibleCompactionId = group.entries.findLast(timelineEntryIsCompaction)?.id;
    for (const [index, entry] of group.entries.entries()) {
      if (entry.id === group.terminalEntry?.id) {
        continue;
      }
      const isCompaction = timelineEntryIsCompaction(entry);
      const isFoldableTrailingActivity =
        entry.kind === "work" &&
        (dshMode ||
          (entry.entry.toolLifecycleStatus !== "inProgress" &&
            !workEntryDisplayIndicatesToolFailure(entry.entry)));
      if (!isCompaction && index > terminalEntryIndex && !isFoldableTrailingActivity) {
        continue;
      }
      if (
        (!dshMode && entry.id === visibleCompactionId) ||
        timelineEntryIsPersistentResourceCard(entry) ||
        (!dshMode && input.liveSubagentEntryIds.has(entry.id)) ||
        input.retainedAssistantReplyEntryIds.has(entry.id)
      ) {
        continue;
      }
      if (
        input.keepIntermediateAssistantReplies === true &&
        entry.kind === "message" &&
        entry.message.role === "assistant" &&
        entry.message.text.trim().length > 0
      ) {
        continue;
      }
      if (!dshMode && entry.kind === "work" && entry.entry.itemType === "notification") continue;
      if (!dshMode && entry.kind === "work" && entry.entry.questionAnswer !== undefined) continue;
      hiddenEntryIds.add(entry.id);
    }
    if (hiddenEntryIds.size === 0) {
      continue;
    }
    const hidesNonCompactionWork = (entries: ReadonlyArray<TimelineEntry>) =>
      dshMode
        ? entries.some((entry) => hiddenEntryIds.has(entry.id))
        : entries.some(
            (entry) => hiddenEntryIds.has(entry.id) && !timelineEntryIsCompaction(entry),
          );
    if (!hidesNonCompactionWork(group.entries)) {
      continue;
    }

    const firstEntry = group.entries[0];
    const lastEntry = group.entries.at(-1);
    if (!firstEntry || !lastEntry) {
      continue;
    }

    const isLatestInterruptedTurn =
      input.latestRun?.runId === runId && input.latestRun.status === "interrupted";
    // A turn cut short by a steer leaves trailing work entries behind its
    // terminal message — take whichever ended last. Late subagent / handoff / notification
    // entries appearing after the terminal assistant reply (whether raw `event` or DSH-converged
    // `work`) happen after the turn settled (sometimes hours later on reconnect/model switch)
    // and must NEVER inflate the turn's elapsed duration.
    const latePostTerminalIds = new Set(
      group.entries.flatMap((entry, index) => {
        if (index <= terminalEntryIndex) return [];
        const isPostTerminalEvent =
          entry.kind === "event" &&
          (entry.projectedItem.item.type === "subagent" ||
            entry.projectedItem.item.type === "handoff" ||
            entry.projectedItem.item.type === "notification");
        const isPostTerminalDshWork =
          entry.kind === "work" &&
          (entry.entry.itemType === "subagent" ||
            entry.entry.itemType === "handoff" ||
            entry.entry.itemType === "notification" ||
            entry.entry.projectedItem?.item.type === "subagent" ||
            entry.entry.projectedItem?.item.type === "handoff" ||
            entry.entry.projectedItem?.item.type === "notification");
        return isPostTerminalEvent || isPostTerminalDshWork ? [entry.id] : [];
      }),
    );
    const nonHandoffStartEntry =
      group.entries.find((entry) => {
        if (entry.kind === "event" && entry.projectedItem.item.type === "handoff") return false;
        if (
          entry.kind === "work" &&
          (entry.entry.itemType === "handoff" || entry.entry.projectedItem?.item.type === "handoff")
        ) {
          return false;
        }
        return true;
      }) ?? firstEntry;
    const lastTurnEntry =
      group.entries.findLast((entry) => !latePostTerminalIds.has(entry.id)) ?? lastEntry;
    const lastEntryEnd = timelineEntryEnd(lastTurnEntry);
    const elapsedMs =
      input.latestRun?.runId === runId && input.latestRun.startedAt && input.latestRun.completedAt
        ? computeElapsedMs(input.latestRun.startedAt, input.latestRun.completedAt)
        : computeElapsedMs(
            group.startBoundary ?? nonHandoffStartEntry.createdAt,
            maxIsoTimestamp(group.terminalEntry?.message.updatedAt ?? null, lastEntryEnd) ??
              lastEntryEnd,
          );
    const { resolve } = input;
    let label: string;
    let labelPrefix: string | undefined;
    let durationNumber: string | null | undefined;
    if (input.useDshLabels) {
      const formatted = formatDshTurnFoldLabel({
        elapsedMs,
        status: isLatestInterruptedTurn ? "interrupted" : "completed",
        locale: input.locale,
      });
      label = formatted.fullText;
      labelPrefix = formatted.prefix;
      durationNumber = formatted.durationNumber;
    } else {
      const duration = elapsedMs !== null ? formatDuration(elapsedMs, resolve) : null;
      label = isLatestInterruptedTurn
        ? duration
          ? resolve(msg("You stopped after {duration}", { duration }))
          : resolve(msg("You stopped this response"))
        : duration
          ? resolve(msg("Worked for {duration}", { duration }))
          : resolve(msg("Worked"));
    }

    const isBottomCompletedTurn = runId === bottomCompletedTurnRunId;
    // The top row keeps the whole turn's time, steers included. Work after a
    // steer folds under its own row below that steer, keyed apart from the run
    // so each segment opens on its own.
    const segmentHiddenIds = (entries: ReadonlyArray<TimelineEntry>) =>
      new Set(entries.flatMap((entry) => (hiddenEntryIds.has(entry.id) ? [entry.id] : [])));
    const firstSegment = group.entries.slice(0, group.steerSegments[0]?.startIndex);
    foldsByAnchorEntryId.set(group.anchorEntryId, {
      runId,
      parentRunId: runId,
      anchorEntryId: group.anchorEntryId,
      createdAt: group.startBoundary ?? firstEntry.createdAt,
      hiddenEntryIds: segmentHiddenIds(firstSegment),
      entryIds: new Set(firstSegment.map((entry) => entry.id)),
      label,
      ...(labelPrefix !== undefined ? { labelPrefix } : {}),
      ...(durationNumber !== undefined ? { durationNumber } : {}),
      isBottomCompletedTurn,
    });
    for (const [index, { startIndex, steer }] of group.steerSegments.entries()) {
      const entries = group.entries.slice(startIndex, group.steerSegments[index + 1]?.startIndex);
      const anchorEntry = entries[0];
      if (anchorEntry === undefined || !hidesNonCompactionWork(entries)) continue;
      const segmentMs = computeElapsedMs(
        steer.createdAt,
        entries
          .filter((entry) => !latePostTerminalIds.has(entry.id))
          .map(timelineEntryEnd)
          .reduce<string | null>(maxIsoTimestamp, null) ?? steer.createdAt,
      );
      const segmentFormatted = input.useDshLabels
        ? formatDshTurnFoldLabel({
            elapsedMs: segmentMs,
            status: "completed",
            locale: input.locale,
          })
        : null;
      foldsByAnchorEntryId.set(anchorEntry.id, {
        runId: RunId.make(`${runId}:steer:${steer.id}`),
        parentRunId: runId,
        anchorEntryId: anchorEntry.id,
        createdAt: steer.createdAt,
        hiddenEntryIds: segmentHiddenIds(entries),
        entryIds: new Set(entries.map((entry) => entry.id)),
        label: segmentFormatted
          ? segmentFormatted.fullText
          : segmentMs !== null
            ? resolve(
                msg("Continued for {duration}", { duration: formatDuration(segmentMs, resolve) }),
              )
            : resolve(msg("Continued")),
        ...(segmentFormatted
          ? {
              labelPrefix: segmentFormatted.prefix,
              durationNumber: segmentFormatted.durationNumber,
            }
          : {}),
        isBottomCompletedTurn,
      });
    }
  }
  return { foldsByAnchorEntryId, bottomCompletedTurnRunId };
}

function isInTurnFoldWorkRow(row: MessagesTimelineRow): boolean {
  return (
    (row.kind === "work" || row.kind === "work-toggle" || row.kind === "work-live") &&
    row.inTurnFold === true
  );
}

/**
 * In DSH work-steps mode, when an expanded TurnFold contains work entries (such as a post-reply
 * context handoff or settled background step) whose raw timeline position fell after the turn's
 * terminal assistant message, hoist those `inTurnFold` rows immediately above the terminal
 * assistant message so all steps render coherently under the TurnFold header and never dangle
 * underneath the response body and action bar.
 */
export function hoistExpandedTurnFoldWorkAboveTerminalAssistant(
  rows: ReadonlyArray<MessagesTimelineRow>,
): MessagesTimelineRow[] {
  if (rows.length < 2) return [...rows];
  const output: MessagesTimelineRow[] = [];
  let i = 0;

  while (i < rows.length) {
    const row = rows[i]!;
    if (row.kind === "message" && row.message.role === "assistant" && row.showAssistantMeta) {
      // Look ahead for trailing inTurnFold work rows (or trailing handoff work groups) belonging to this turn
      const hoisted: MessagesTimelineRow[] = [];
      let j = i + 1;
      while (j < rows.length) {
        const next = rows[j]!;
        if (next.kind === "message" || next.kind === "turn-fold" || next.kind === "attempt-fold") {
          break;
        }
        if (isInTurnFoldWorkRow(next)) {
          hoisted.push(next);
          j += 1;
          continue;
        }
        // Also catch a trailing non-inTurnFold handoff-only work/work-toggle dangling right under a completed reply
        const followingWork = rows[j + 1];
        if (
          next.kind === "work-toggle" &&
          followingWork?.kind === "work" &&
          followingWork.groupedEntries.every(
            (e) => e.itemType === "handoff" || e.projectedItem?.item.type === "handoff",
          )
        ) {
          hoisted.push({ ...next, inTurnFold: true }, { ...followingWork, inTurnFold: true });
          j += 2;
          continue;
        }
        if (
          next.kind === "work" &&
          next.groupedEntries.length > 0 &&
          next.groupedEntries.every(
            (e) => e.itemType === "handoff" || e.projectedItem?.item.type === "handoff",
          )
        ) {
          hoisted.push({ ...next, inTurnFold: true });
          j += 1;
          continue;
        }
        break;
      }

      if (hoisted.length > 0) {
        output.push(...hoisted, row);
        i = j;
        continue;
      }
    }

    output.push(row);
    i += 1;
  }

  return output;
}

function attachTrailingToolGroupsToAssistant(
  rows: ReadonlyArray<MessagesTimelineRow>,
): MessagesTimelineRow[] {
  const messageRowsWithoutMeta = new Set<string>();
  const metaRowsAfterIndex = new Map<
    number,
    Extract<MessagesTimelineRow, { kind: "assistant-meta" }>
  >();

  for (const [messageIndex, row] of rows.entries()) {
    const runId = row.kind === "message" ? (row.message.runId ?? null) : null;
    if (
      row.kind !== "message" ||
      row.message.role !== "assistant" ||
      !row.showAssistantMeta ||
      runId === null
    ) {
      continue;
    }

    let lastTrailingWorkIndex = -1;
    let hasTrailingToolGroup = false;
    for (let index = messageIndex + 1; index < rows.length; index += 1) {
      const candidate = rows[index];
      if (!candidate || candidate.kind === "message") {
        break;
      }
      if (candidate.kind === "work-toggle" && candidate.runId === runId) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }
      if (
        candidate.kind === "event" &&
        candidate.resourceSummary &&
        candidate.projectedItem.item.runId === runId
      ) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }
      if (
        candidate.kind === "work" &&
        candidate.groupedEntries.some((entry) => entry.runId === runId)
      ) {
        if (
          !candidate.isExpandedToolGroup &&
          candidate.groupedEntries.some(
            (entry) =>
              workLogEntryIsToolLike(entry) ||
              (entry.projectedItem?.item.type === "error" &&
                entry.projectedItem.item.status === "failed"),
          )
        ) {
          hasTrailingToolGroup = true;
        }
        if (hasTrailingToolGroup) {
          lastTrailingWorkIndex = index;
        }
      }
    }

    if (lastTrailingWorkIndex < 0) {
      continue;
    }

    messageRowsWithoutMeta.add(row.id);
    metaRowsAfterIndex.set(lastTrailingWorkIndex, {
      kind: "assistant-meta",
      id: `assistant-meta:${row.message.id}`,
      ...(row.projectedItem === undefined ? {} : { projectedItem: row.projectedItem }),
      createdAt: rows[lastTrailingWorkIndex]?.createdAt ?? row.message.updatedAt,
      message: row.message,
      showAssistantCopyButton: row.showAssistantCopyButton,
      assistantCopyStreaming: row.assistantCopyStreaming,
    });
  }

  const result: MessagesTimelineRow[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && messageRowsWithoutMeta.has(row.id)) {
      result.push({ ...row, showAssistantMeta: false, showAssistantCopyButton: false });
    } else {
      result.push(row);
    }
    const metaRow = metaRowsAfterIndex.get(index);
    if (metaRow) {
      result.push(metaRow);
    }
  }
  return result;
}

// Hide delegation rows only when task ids identify durable child cards; prompts can repeat.
function withoutSubagentDelegationRows(entries: ReadonlyArray<TimelineEntry>) {
  const childrenByRun = new Map<RunId, Set<string>>();
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") continue;
    const item = entry.projectedItem.item;
    if (item.origin !== "app_owned" || item.runId === null) continue;
    const children = childrenByRun.get(item.runId) ?? new Set<string>();
    children.add(item.subagentId);
    childrenByRun.set(item.runId, children);
  }
  return entries.filter((entry) => {
    if (entry.kind !== "work" || workEntryDisplayIndicatesToolFailure(entry.entry)) return true;
    const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
    if (
      item?.type !== "dynamic_tool" ||
      item.runId === null ||
      (item.status !== "running" && item.status !== "completed") ||
      resolvePrismuxMcpToolDefinition(item.toolName)?.summaryAction !== "delegate"
    )
      return true;
    const output = compactDynamicToolOutput(item.output);
    if (output?.isError) return true;
    if (output?.taskId !== undefined) {
      return !childrenByRun.get(item.runId)?.has(output.taskId);
    }
    return true;
  });
}

const supersededReasoningEntries = new WeakMap<TimelineEntry, TimelineEntry>();

function settleSupersededReasoning(entries: ReadonlyArray<TimelineEntry>) {
  return entries.map((entry, index) => {
    if (
      index === entries.length - 1 ||
      entry.kind !== "work" ||
      entry.entry.itemType !== "reasoning" ||
      entry.entry.toolLifecycleStatus !== "inProgress"
    ) {
      return entry;
    }
    let settled = supersededReasoningEntries.get(entry);
    if (!settled) {
      settled = { ...entry, entry: { ...entry.entry, toolLifecycleStatus: "completed" } };
      supersededReasoningEntries.set(entry, settled);
    }
    return settled;
  });
}

function workShownAsFinalAnswerOnly(
  entry: TimelineEntry,
  pendingApprovalRequestIds: ReadonlySet<RuntimeRequestId> | undefined,
): boolean {
  if (entry.kind === "event") return entry.projectedItem.item.type !== "subagent";
  if (entry.kind !== "work") return true;
  const work = entry.entry;
  const item = work.projectedItem?.item;
  return (
    (item?.type === "approval_request" &&
      pendingApprovalRequestIds?.has(item.requestId) === true) ||
    work.questionAnswer !== undefined ||
    timelineEntryIsCompaction(entry) ||
    timelineEntryStartsResponse(entry) ||
    work.tone === "error" ||
    work.sourceActivityKind === "runtime.error" ||
    (work.itemType === "error" && work.toolLifecycleStatus !== "completed")
  );
}

function deriveInFlightSteerAnswerIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const ids = new Set<string>();
  let awaitingReply = false;
  let candidate: string | null = null;
  for (const entry of entries) {
    if (entry.kind === "work" && entry.entry.itemType === "reasoning") continue;
    const reply = entry.kind === "message" && entry.message.role === "assistant" ? entry : null;
    if (candidate !== null && reply !== null) ids.add(candidate);
    candidate = null;
    if (timelineEntryIsSteer(entry)) {
      awaitingReply = true;
    } else if (entry.kind === "message" && entry.message.role === "user") {
      awaitingReply = false;
    } else if (reply !== null && awaitingReply) {
      candidate = reply.message.id;
      awaitingReply = false;
    }
  }
  return ids;
}

export function liveAnswerPreview(entries: ReadonlyArray<TimelineEntry>): string | null {
  const boundary = lastResponseBoundaryIndex(entries);
  for (let index = entries.length - 1; index > boundary; index -= 1) {
    const entry = entries[index]!;
    const text =
      entry.kind === "message" && entry.message.role === "assistant"
        ? entry.message.text
        : entry.kind === "work" && entry.entry.itemType === "reasoning"
          ? (entry.entry.detail ?? "")
          : "";
    const line = liveThoughtLine(text);
    if (line !== "") return line;
  }
  return null;
}

/** Reads entries before tool visibility filters them, so hidden newer parent work still counts. */
function runningSubagentsAtRunTail(entries: ReadonlyArray<TimelineEntry>, runId: RunId): number {
  let running = 0;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind !== "event") break;
    const { item } = entry.projectedItem;
    if (item.type !== "subagent" || item.runId !== runId) break;
    if (isLiveSubagentTurnItem(item)) running += 1;
  }
  return running;
}

function timelineRowEntries(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "toolCallVisibility"
    | "revealedMessageId"
    | "isWorking"
    | "latestRun"
    | "runningRunId"
    | "pendingApprovalRequestIds"
  >,
) {
  const visibility = input.toolCallVisibility ?? "showAll";
  const entries = input.timelineEntries;
  let shown = entries;
  if (visibility === "zen") {
    const answering = input.isWorking && input.latestRun?.turnEnded !== true;
    const answeringRunId = answering
      ? deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null)
      : null;
    const answeringFrom = answering ? lastResponseBoundaryIndex(entries) + 1 : entries.length;
    const terminalIds = deriveTerminalAssistantMessageIds(entries);
    const steerAnswerIds = deriveInFlightSteerAnswerIds(entries);
    const retainedReplyIds = retainedAssistantReplyEntryIds(entries);
    shown = entries.filter((entry, index) => {
      if (entry.kind !== "message") {
        return workShownAsFinalAnswerOnly(entry, input.pendingApprovalRequestIds);
      }
      const { message } = entry;
      return (
        message.role !== "assistant" ||
        message.id === input.revealedMessageId ||
        steerAnswerIds.has(message.id) ||
        retainedReplyIds.has(entry.id) ||
        (terminalIds.has(message.id) &&
          index < answeringFrom &&
          (answeringRunId === null || message.runId !== answeringRunId))
      );
    });
  } else if (visibility !== "showAll") {
    shown = entries.filter(
      (entry) =>
        entry.kind !== "work" || !workEntryHiddenByToolCallVisibility(entry.entry, visibility),
    );
  }
  return withoutSubagentDelegationRows(settleSupersededReasoning(shown));
}

function deriveTimelineTurnFolds(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "latestRun"
    | "isWorking"
    | "runlessWorkActive"
    | "runningRunId"
    | "toolCallVisibility"
    | "revealedMessageId"
    | "workStepsDisplay"
    | "collapsedAssistantReplyMode"
    | "locale"
  >,
) {
  if (input.toolCallVisibility === "zen") return new Map<string, TurnFold>();
  const dshPolicy =
    input.workStepsDisplay !== undefined ? resolveWorkStepsPolicy(input.workStepsDisplay) : null;
  if (dshPolicy !== null && !dshPolicy.foldCompletedTurns) {
    return new Map<string, TurnFold>();
  }
  const rawTimelineEntries = timelineRowEntries(input);
  const timelineEntries =
    dshPolicy !== null ? convergeTimelineEntriesForDsh(rawTimelineEntries, m) : rawTimelineEntries;
  const rawUnsettledRunId = deriveUnsettledRunId(
    input.latestRun ?? null,
    input.runningRunId ?? null,
  );
  const unsettledRunId =
    !input.isWorking && input.runningRunId == null && input.latestRun?.status === "completed"
      ? null
      : rawUnsettledRunId;
  const failedRunIds = failedTimelineRunIds(timelineEntries, input.latestRun ?? null);
  const activeVisualResponseRunIds = deriveActiveVisualResponseRunIds({
    timelineEntries,
    unsettledRunId,
    isWorking: input.isWorking,
    dshMode: dshPolicy !== null,
  });
  return deriveTurnFolds({
    timelineEntries,
    terminalAssistantMessageIds: deriveTerminalAssistantMessageIds(timelineEntries),
    latestRun: input.latestRun ?? null,
    unfoldedRunIds: new Set([...activeVisualResponseRunIds, ...failedRunIds]),
    runlessWorkActive: input.isWorking && input.runlessWorkActive === true,
    liveSubagentEntryIds:
      dshPolicy !== null ? new Set() : liveSubagentCardEntryIds(timelineEntries),
    retainedAssistantReplyEntryIds: retainedAssistantReplyEntryIds(timelineEntries),
    keepIntermediateAssistantReplies:
      input.collapsedAssistantReplyMode !== undefined
        ? shouldKeepIntermediateAssistantRepliesVisible(input.collapsedAssistantReplyMode)
        : false,
    useDshLabels: dshPolicy !== null,
    locale: input.locale,
    resolve: m,
  }).foldsByAnchorEntryId;
}

export function deriveMessagesTimelineRows(
  input: {
    timelineEntries: ReadonlyArray<TimelineEntry>;
    pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId>;
    latestRun?: TimelineLatestRun | null;
    runningRunId?: RunId | null;
    expandedRunIds?: ReadonlySet<RunId>;
    collapsedRunIds?: ReadonlySet<RunId>;
    expandedAttemptIds?: ReadonlySet<RunAttemptId>;
    expandedWorkGroupIds?: ReadonlySet<string>;
    collapsedWorkGroupIds?: ReadonlySet<string>;
    isWorking: boolean;
    /** Native subagent work has no app run; runless entries form the live response. */
    runlessWorkActive?: boolean;
    activeTurnStartedAt?: string | null;
    turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
    supportsConversationRollback: boolean;
    threadStartCheckpointAvailable?: boolean;
    availableRevertTurnCounts?: ReadonlySet<number> | undefined;
    worktreeSetup?: WorktreeSetupSnapshot | null;
    toolCallVisibility?: ToolCallVisibility;
    revealedMessageId?: MessageId | null;
    workStepsDisplay?: WorkStepsDisplay;
    workStepsCollapseTiming?: WorkStepsCollapseTiming;
    collapsedAssistantReplyMode?: CollapsedAssistantReplyMode;
    locale?: string;
  },
  resolve: MessageResolver = m,
): MessagesTimelineRow[] {
  const dshPolicy: WorkStepsPresentationPolicy | null =
    input.workStepsDisplay !== undefined ? resolveWorkStepsPolicy(input.workStepsDisplay) : null;
  const collapseTiming: WorkStepsCollapseTiming =
    input.workStepsCollapseTiming ?? DEFAULT_WORK_STEPS_COLLAPSE_TIMING;
  const keepIntermediateAssistantReplies =
    input.collapsedAssistantReplyMode !== undefined
      ? shouldKeepIntermediateAssistantRepliesVisible(input.collapsedAssistantReplyMode)
      : dshPolicy !== null
        ? shouldKeepIntermediateAssistantRepliesVisible(DEFAULT_COLLAPSED_ASSISTANT_REPLY_MODE)
        : false;
  const rawTimelineEntries = timelineRowEntries(input);
  const timelineEntries =
    dshPolicy !== null
      ? convergeTimelineEntriesForDsh(rawTimelineEntries, resolve)
      : rawTimelineEntries;
  const embeddedResultRunIds = new Set<RunId>();
  for (const entry of timelineEntries) {
    if ((entry.kind === "html-render" || entry.kind === "mcp-app") && entry.runId !== null) {
      embeddedResultRunIds.add(entry.runId);
    }
  }
  const isPendingApproval = (entry: WorkLogEntry) => {
    const item = entry.projectedItem?.item;
    return (
      item?.type === "approval_request" &&
      input.pendingApprovalRequestIds?.has(item.requestId) === true
    );
  };
  const isDshExcludedFromProcessGroup = (entry: WorkLogEntry) =>
    isReasoningWorkEntry(entry) ||
    isPendingApproval(entry) ||
    (entry.itemType === "user_input_request" &&
      entry.questionAnswer === undefined &&
      entry.toolLifecycleStatus === "inProgress") ||
    (entry.itemType === "error" && entry.toolLifecycleStatus === "failed") ||
    entry.sourceActivityKind === "runtime.error";
  const turnDiffSummaryByAssistantMessageId = new Map<MessageId, TurnDiffSummary>();
  for (const summary of input.turnDiffSummaries) {
    if (summary.assistantMessageId) {
      turnDiffSummaryByAssistantMessageId.set(summary.assistantMessageId, summary);
    }
  }
  const rawUnsettledRunId = deriveUnsettledRunId(
    input.latestRun ?? null,
    input.runningRunId ?? null,
  );
  const unsettledRunId =
    !input.isWorking && input.runningRunId == null && input.latestRun?.status === "completed"
      ? null
      : rawUnsettledRunId;
  const revertTurnCountByUserMessageId = input.supportsConversationRollback
    ? deriveRevertTurnCountByUserMessageId({
        timelineEntries: input.timelineEntries,
        checkpoints: input.turnDiffSummaries,
        threadStartCheckpointAvailable: input.threadStartCheckpointAvailable === true,
        unsettledRunId,
        availableRevertTurnCounts: input.availableRevertTurnCounts,
      })
    : new Map<MessageId, number>();
  const nextRows: MessagesTimelineRow[] = [];
  const terminalAssistantMessageIds = deriveTerminalAssistantMessageIds(timelineEntries);
  const terminalAssistantMessageIdByRunId = new Map<RunId, string>();
  const walkthroughMarkdownByRunId = new Map<RunId, string>();
  const planExecutionRunIds = new Set<RunId>();
  for (const entry of timelineEntries) {
    if (entry.kind === "message") {
      const msgRunId = entry.projectedItem?.item.runId ?? entry.message.runId ?? null;
      if (
        entry.message.role === "assistant" &&
        msgRunId !== null &&
        terminalAssistantMessageIds.has(entry.message.id)
      ) {
        terminalAssistantMessageIdByRunId.set(msgRunId, entry.message.id);
      } else if (
        entry.message.role === "user" &&
        msgRunId !== null &&
        isPlanExecutionPromptText(entry.message.text)
      ) {
        planExecutionRunIds.add(msgRunId);
      }
      continue;
    }
    if (entry.kind === "work") {
      const workRunId = entry.entry.runId ?? entry.entry.projectedItem?.item.runId ?? null;
      if (workRunId !== null) {
        const extractedWalkthrough = extractWalkthroughMarkdownFromWorkEntry(entry.entry);
        if (extractedWalkthrough !== null) {
          walkthroughMarkdownByRunId.set(workRunId, extractedWalkthrough);
        }
      }
    }
  }
  const attachedProposedPlanByMessageId = new Map<string, ProposedPlan>();
  const attachedProposedPlanEntryIds = new Set<string>();
  for (const entry of timelineEntries) {
    if (entry.kind !== "proposed-plan") continue;
    const planRunId = entry.proposedPlan.runId;
    if (planRunId === null) continue;
    const terminalMessageId = terminalAssistantMessageIdByRunId.get(planRunId);
    if (terminalMessageId !== undefined) {
      attachedProposedPlanByMessageId.set(terminalMessageId, entry.proposedPlan);
      attachedProposedPlanEntryIds.add(entry.id);
    }
  }
  const failedRunIds = failedTimelineRunIds(timelineEntries, input.latestRun ?? null);
  const itemizedRunIds = itemizedFailedRunIds(timelineEntries, failedRunIds);
  const liveSubagentEntryIds =
    dshPolicy !== null ? new Set<string>() : liveSubagentCardEntryIds(timelineEntries);
  const retainedAssistantReplyIds = retainedAssistantReplyEntryIds(timelineEntries);
  const supersededFoldsByAnchorEntryId = deriveSupersededAttemptFolds(
    timelineEntries,
    failedRunIds,
    liveSubagentEntryIds,
    retainedAssistantReplyIds,
  );
  const supersededWorkItemIds = new Set(
    [...supersededFoldsByAnchorEntryId.values()].flatMap((fold) => fold.deferredWorkItemIds),
  );
  const activeVisualResponseRunIds = deriveActiveVisualResponseRunIds({
    timelineEntries: timelineEntries,
    unsettledRunId,
    isWorking: input.isWorking,
    dshMode: dshPolicy !== null,
  });
  const runlessWorkActive = input.isWorking && input.runlessWorkActive === true;
  const derivedTurnFolds =
    input.toolCallVisibility === "zen"
      ? { foldsByAnchorEntryId: new Map<string, TurnFold>(), bottomCompletedTurnRunId: null }
      : deriveTurnFolds({
          timelineEntries: timelineEntries,
          terminalAssistantMessageIds,
          latestRun: input.latestRun ?? null,
          unfoldedRunIds: new Set([...activeVisualResponseRunIds, ...failedRunIds]),
          runlessWorkActive,
          liveSubagentEntryIds,
          retainedAssistantReplyEntryIds: retainedAssistantReplyIds,
          keepIntermediateAssistantReplies,
          useDshLabels: dshPolicy !== null,
          locale: input.locale,
          resolve,
        });
  const foldsByAnchorEntryId =
    dshPolicy !== null && !dshPolicy.foldCompletedTurns
      ? new Map<string, TurnFold>()
      : derivedTurnFolds.foldsByAnchorEntryId;
  const bottomCompletedTurnRunId = derivedTurnFolds.bottomCompletedTurnRunId;
  const isTurnFoldExpanded = (fold: TurnFold) =>
    resolveTurnFoldExpanded({
      runId: fold.runId,
      isBottomCompletedTurn: fold.isBottomCompletedTurn,
      collapseTiming,
      defaultTurnFoldOpen: dshPolicy?.defaultTurnFoldOpen,
      expandedRunIds: input.expandedRunIds,
      collapsedRunIds: input.collapsedRunIds,
    });
  const timelineEntryById = new Map(timelineEntries.map((entry) => [entry.id, entry]));
  const collapsedEntryIds = new Set<string>();
  const collapsedFoldMemberIds = new Set<string>();
  const expandedTurnFoldEntryIds = new Set<string>();
  for (const fold of foldsByAnchorEntryId.values()) {
    if (!isTurnFoldExpanded(fold)) {
      for (const entryId of fold.hiddenEntryIds) {
        collapsedEntryIds.add(entryId);
      }
      for (const entryId of fold.entryIds) {
        collapsedFoldMemberIds.add(entryId);
      }
    } else {
      for (const entryId of fold.entryIds) {
        expandedTurnFoldEntryIds.add(entryId);
      }
    }
  }
  const collapsedSupersededEntryIds = new Set<string>();
  for (const fold of supersededFoldsByAnchorEntryId.values()) {
    if (!input.expandedAttemptIds?.has(fold.attemptId)) {
      for (const entryId of fold.hiddenEntryIds) {
        collapsedSupersededEntryIds.add(entryId);
      }
    }
  }
  if (input.pendingApprovalRequestIds?.size) {
    for (const entry of timelineEntries) {
      if (entry.kind === "work" && isPendingApproval(entry.entry)) {
        collapsedEntryIds.delete(entry.id);
        collapsedSupersededEntryIds.delete(entry.id);
      }
    }
  }
  const runIdIsActiveResponse = (runId: RunId | null | undefined) =>
    runId == null ? runlessWorkActive : activeVisualResponseRunIds.has(runId);
  const workEntryIsInActiveRun = (entry: WorkLogEntry) =>
    input.isWorking &&
    entry.toolLifecycleStatus === "inProgress" &&
    (entry.runId == null ? runlessWorkActive : entry.runId === unsettledRunId);
  const shouldGroupStepsForRun = (runId: RunId | null | undefined): boolean => {
    if (dshPolicy === null) return true;
    const isActiveTurn = runIdIsActiveResponse(runId);
    const isBottomCompletedTurn =
      bottomCompletedTurnRunId !== null &&
      (runId === bottomCompletedTurnRunId ||
        (runId == null && bottomCompletedTurnRunId.startsWith("runless:")));
    return shouldGroupWorkStepsForTurn(dshPolicy, {
      isActiveTurn,
      isBottomCompletedTurn,
      collapseTiming,
    });
  };
  const isWorkGroupExpanded = (
    groupId: string,
    options: { readonly isActiveTurn: boolean; readonly isBottomCompletedTurn: boolean },
  ): boolean => {
    const defaultOpen = shouldProcessGroupDefaultOpen(dshPolicy, {
      isActiveTurn: options.isActiveTurn,
      isBottomCompletedTurn: options.isBottomCompletedTurn,
      collapseTiming,
    });
    if (defaultOpen) {
      return !(input.collapsedWorkGroupIds?.has(groupId) ?? false);
    }
    return input.expandedWorkGroupIds?.has(groupId) ?? false;
  };
  const groupActiveTail = shouldGroupStepsForRun(unsettledRunId);

  const activeTurnHeaderIndex = input.isWorking
    ? lastResponseBoundaryIndex(timelineEntries, dshPolicy !== null) + 1
    : timelineEntries.length;

  const activeToolEntries: Array<Extract<TimelineEntry, { kind: "work" }>> = [];
  if (groupActiveTail && input.isWorking && (unsettledRunId !== null || runlessWorkActive)) {
    let tailAttemptId: string | null | undefined;
    for (let index = timelineEntries.length - 1; index >= activeTurnHeaderIndex; index -= 1) {
      const entry = timelineEntries[index]!;
      const breaksActiveGroup =
        entry.kind !== "work" ||
        !runIdIsActiveResponse(entry.entry.runId) ||
        collapsedEntryIds.has(entry.id) ||
        collapsedSupersededEntryIds.has(entry.id) ||
        foldsByAnchorEntryId.has(entry.id) ||
        supersededFoldsByAnchorEntryId.has(entry.id) ||
        (dshPolicy !== null
          ? isDshExcludedFromProcessGroup(entry.entry)
          : entry.entry.tone === "error" ||
            entry.entry.sourceActivityKind === "runtime.error" ||
            entry.entry.itemType === "system_notice" ||
            entry.entry.itemType === "notification" ||
            entry.entry.itemType === "todo_list" ||
            entry.entry.questionAnswer !== undefined ||
            isPendingApproval(entry.entry) ||
            entry.entry.sourceActivityKind === "context-compaction");
      if (breaksActiveGroup) {
        break;
      }
      if (tailAttemptId === undefined) {
        tailAttemptId = entry.attempt?.id ?? null;
      } else if ((entry.attempt?.id ?? null) !== tailAttemptId) {
        break;
      }
      activeToolEntries.push(entry);
    }
  }
  activeToolEntries.reverse();
  const visibleActiveToolEntries = activeToolEntries.filter((entry) =>
    workEntryIsVisibleInGroup(entry.entry, true),
  );
  const convergedActiveWorkEntries =
    dshPolicy !== null
      ? dedupeSkillLoadWorkEntries(visibleActiveToolEntries.map((entry) => entry.entry))
      : visibleActiveToolEntries.map((entry) => entry.entry);
  const activeWorkAnchor = activeToolEntries[0];
  const latestVisibleToolEntry = visibleActiveToolEntries.at(-1);
  const latestRunningToolEntry = visibleActiveToolEntries.findLast((entry) =>
    workEntryIsActiveTurnActivity(entry.entry),
  );
  const latestToolKeepsActivityLive =
    latestRunningToolEntry !== undefined ||
    (latestVisibleToolEntry !== undefined &&
      (dshPolicy !== null || workEntryIndicatesToolSuccess(latestVisibleToolEntry.entry)) &&
      !input.pendingApprovalRequestIds?.size);
  const latestToolFailed =
    dshPolicy === null &&
    latestRunningToolEntry === undefined &&
    latestVisibleToolEntry !== undefined &&
    latestVisibleToolEntry.entry.toolLifecycleStatus !== "declined" &&
    workEntryDisplayIndicatesToolFailure(latestVisibleToolEntry.entry);

  const latestThoughtEntry = visibleActiveToolEntries.findLast(
    (entry) => entry.entry.itemType === "reasoning" && (entry.entry.detail?.trim() ?? "") !== "",
  );
  const activeWorkPlacementEntryId = latestVisibleToolEntry?.id;
  const activeWorkRow =
    activeWorkAnchor && latestVisibleToolEntry && !latestToolFailed
      ? (() => {
          const groupId = workGroupId(activeWorkAnchor.id);
          return {
            kind: "work-live" as const,
            id: latestToolKeepsActivityLive
              ? LIVE_ACTIVITY_ROW_ID
              : `work-live:${activeWorkAnchor.id}`,
            createdAt: activeWorkAnchor.createdAt,
            entry: (latestRunningToolEntry ?? latestVisibleToolEntry).entry,
            groupedEntries: convergedActiveWorkEntries,
            groupId,
            expanded: isWorkGroupExpanded(groupId, {
              isActiveTurn: true,
              isBottomCompletedTurn: false,
            }),
            active: latestToolKeepsActivityLive,
            ...(latestThoughtEntry && dshPolicy === null
              ? { thought: latestThoughtEntry.entry }
              : {}),
            ...(dshPolicy !== null
              ? { liveProcessDetail: dshPolicy.liveProcessDetail, dshMode: dshPolicy.mode }
              : {}),
          };
        })()
      : null;
  const activeWorkEntryIds = new Set(
    activeWorkRow !== null || latestToolFailed ? activeToolEntries.map((entry) => entry.id) : [],
  );
  // A bare `/compact` turn is the compaction itself: one compaction row stands in for its prompt
  // and working indicator, from the moment the turn starts. Likewise an answered "compact before
  // continuing?" question folds into the compaction it asked for.
  const compactionRuns = new Map<RunId, OrchestrationV2IdleCompaction | undefined>();
  const compactedRunIds = new Set<RunId>();
  const pendingResumeCompactionAgeByRunId = new Map<RunId, string>();
  const resumeCompactionAgeByEntryId = new Map<string, string>();
  for (const entry of timelineEntries) {
    if (
      entry.kind === "message" &&
      entry.message.runId !== null &&
      isCompactionCommandMessage(entry.message)
    ) {
      compactionRuns.set(entry.message.runId, idleCompactionOf(entry.message));
    } else if (entry.kind === "work" && entry.entry.runId) {
      if (timelineEntryIsCompaction(entry)) {
        compactedRunIds.add(entry.entry.runId);
        const age = pendingResumeCompactionAgeByRunId.get(entry.entry.runId);
        if (age !== undefined) {
          resumeCompactionAgeByEntryId.set(entry.id, age);
          pendingResumeCompactionAgeByRunId.delete(entry.entry.runId);
        }
      }
      const age = entry.entry.questionAnswer
        ? claudeResumeCompactionAge(entry.entry.questionAnswer)
        : null;
      if (age !== null) pendingResumeCompactionAgeByRunId.set(entry.entry.runId, age);
    }
  }
  const compactionTitle = (runId: RunId | null | undefined, entryId: string) => {
    if (runId == null) return undefined;
    const reason = compactionRuns.get(runId);
    if (reason !== undefined) return resolve(IDLE_COMPACTION_TITLES[reason]);
    const age = resumeCompactionAgeByEntryId.get(entryId);
    return age ? resolve(msg("Context compacted after {age} idle", { age })) : undefined;
  };
  const activeCompactionEntry = timelineEntries.find(
    (entry): entry is Extract<TimelineEntry, { kind: "work" }> =>
      timelineEntryIsCompaction(entry) &&
      entry.kind === "work" &&
      workEntryIsInActiveRun(entry.entry),
  );
  const activeRunIsCompaction =
    input.isWorking && unsettledRunId !== null && compactionRuns.has(unsettledRunId);
  // The item can finish before its run settles; only other work should keep activity visible.
  const compactionRunFinished =
    activeRunIsCompaction &&
    compactedRunIds.has(unsettledRunId) &&
    activeCompactionEntry === undefined;
  const compactionOnlyRunFinished =
    compactionRunFinished &&
    !timelineEntries.some(
      (entry) =>
        timelineEntryRunId(entry) === unsettledRunId &&
        !timelineEntryIsCompaction(entry) &&
        !(entry.kind === "message" && isCompactionCommandMessage(entry.message)),
    );
  const runningCompactionRunId =
    activeRunIsCompaction && !compactionRunFinished ? unsettledRunId : null;
  // Compacting on return holds back the message the user just sent, so the working row says why
  // it is waiting. Any other compaction shows only its live divider, never both.
  const compactsOnReturn =
    runningCompactionRunId !== null && compactionRuns.get(runningCompactionRunId) === "onReturn";
  // The question is answered mid-turn, so the row times this compaction, not the turn.
  const resumeCompactionEntry =
    activeCompactionEntry?.entry.runId != null &&
    resumeCompactionAgeByEntryId.has(activeCompactionEntry.id)
      ? activeCompactionEntry
      : undefined;
  const activeCompactionRunId = compactsOnReturn
    ? runningCompactionRunId
    : (resumeCompactionEntry?.entry.runId ?? null);
  const endedRunId = input.latestRun?.turnEnded === true ? input.latestRun.runId : null;
  const zenAnswerLanded =
    input.toolCallVisibility === "zen" &&
    endedRunId !== null &&
    timelineEntries.findLastIndex((entry) => timelineEntryRunId(entry) === endedRunId) >=
      activeTurnHeaderIndex;
  const appendWorkingRow = (options?: { readonly showDividerAbove?: boolean }) => {
    if (compactionOnlyRunFinished || zenAnswerLanded) return;
    if (runningCompactionRunId !== null && activeCompactionRunId === null) return;
    nextRows.push({
      kind: "working",
      id: "working-indicator-row",
      createdAt:
        (compactsOnReturn ? undefined : resumeCompactionEntry?.entry.createdAt) ??
        input.activeTurnStartedAt ??
        null,
      ...(activeCompactionRunId !== null ? { compacting: true as const } : {}),
      ...(dshPolicy !== null ? { dshStyle: true } : {}),
      ...(options?.showDividerAbove ? { showDividerAbove: true } : {}),
    });
  };
  let hasActivityRow = false;
  const hasActiveCompaction =
    activeCompactionEntry !== undefined || (activeRunIsCompaction && !compactionRunFinished);
  const appendActiveWorkRows = () => {
    if (activeWorkRow === null) return;
    nextRows.push(activeWorkRow);
    hasActivityRow ||= activeWorkRow.active;
    if (activeWorkRow.expanded) {
      nextRows.push(
        expandedWorkGroupRow(
          activeWorkRow.groupId,
          activeWorkRow.createdAt,
          activeWorkRow.groupedEntries,
          activeWorkRow.active,
        ),
      );
    }
    nextRows.push(
      ...viewedImagesRows(
        activeWorkRow.groupId,
        activeWorkRow.createdAt,
        activeWorkRow.groupedEntries,
      ),
    );
  };

  for (let index = 0; index < timelineEntries.length; index += 1) {
    const timelineEntry = timelineEntries[index];
    if (!timelineEntry) {
      continue;
    }

    if (dshPolicy === null && input.isWorking && index === activeTurnHeaderIndex) {
      appendWorkingRow();
    }

    if (timelineEntry.id === activeWorkPlacementEntryId) {
      appendActiveWorkRows();
    }

    // A stopped compaction's own divider already says it stopped.
    if (
      timelineEntry.kind === "event" &&
      (timelineEntry.projectedItem.item.type === "run_interrupt_request" ||
        (timelineEntry.projectedItem.item.type === "run_interrupt_result" &&
          timelineEntry.projectedItem.item.runId !== null &&
          compactionRuns.has(timelineEntry.projectedItem.item.runId) &&
          compactedRunIds.has(timelineEntry.projectedItem.item.runId)))
    ) {
      continue;
    }

    const turnFold = foldsByAnchorEntryId.get(timelineEntry.id);
    if (turnFold) {
      const deferredWorkItemIds = [...turnFold.entryIds].flatMap((entryId) => {
        const entry = timelineEntryById.get(entryId);
        return entry?.kind === "work" &&
          entry.entry.projectedItem?.item.deferredWork &&
          !supersededWorkItemIds.has(String(entry.entry.projectedItem.sourceItemId))
          ? [String(entry.entry.projectedItem.sourceItemId)]
          : [];
      });
      nextRows.push({
        kind: "turn-fold",
        id: `turn-fold:${turnFold.runId}`,
        ...(deferredWorkItemIds.length > 0 ? { deferredWorkItemIds } : {}),
        createdAt: turnFold.createdAt,
        runId: turnFold.runId,
        label: turnFold.label,
        ...(turnFold.labelPrefix !== undefined ? { labelPrefix: turnFold.labelPrefix } : {}),
        ...(turnFold.durationNumber !== undefined
          ? { durationNumber: turnFold.durationNumber }
          : {}),
        expanded: isTurnFoldExpanded(turnFold),
      });
    }

    if (collapsedEntryIds.has(timelineEntry.id)) {
      continue;
    }

    const supersededFold = supersededFoldsByAnchorEntryId.get(timelineEntry.id);
    if (supersededFold) {
      nextRows.push({
        kind: "attempt-fold",
        deferredWorkItemIds: supersededFold.deferredWorkItemIds,
        id: `attempt-fold:${supersededFold.attemptId}`,
        createdAt: supersededFold.createdAt,
        runId: supersededFold.runId,
        attemptId: supersededFold.attemptId,
        label: resolve(msg("Superseded attempt")),
        expanded: input.expandedAttemptIds?.has(supersededFold.attemptId) ?? false,
      });
    }

    if (collapsedSupersededEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (activeWorkEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (
      timelineEntry.kind === "work" &&
      timelineEntry.entry.sourceActivityKind === "context-compaction" &&
      (dshPolicy === null ||
        (timelineEntry.entry.runId != null && compactionRuns.has(timelineEntry.entry.runId)))
    ) {
      const active = workEntryIsInActiveRun(timelineEntry.entry);
      if (
        active &&
        activeCompactionRunId !== null &&
        timelineEntry.entry.runId === activeCompactionRunId
      )
        continue;
      const compaction = timelineEntry.entry.structuredPayload;
      const compactionRunId = timelineEntry.entry.runId;
      const title = compactionTitle(compactionRunId, timelineEntry.id);
      const reason = compactionRunId == null ? undefined : compactionRuns.get(compactionRunId);
      const failed = compaction?.type === "compaction" && compaction.status === "failed";
      const failure = failed ? compaction.summary?.trim() || undefined : undefined;
      const compacted =
        !(active && reason) &&
        compaction?.type === "compaction" &&
        compaction.status !== "failed" &&
        compaction.status !== "cancelled" &&
        compaction.status !== "interrupted" &&
        !isOrchestrationV2WorkActive(compaction.status);
      nextRows.push({
        kind: "context-compaction",
        id: timelineEntry.id,
        ...(title ? { title } : {}),
        ...(compacted ? { compacted: true } : {}),
        ...(failed ? { failed: true } : {}),
        ...(failure ? { failure } : {}),
        createdAt: timelineEntry.createdAt,
        label:
          active && reason ? resolve(IDLE_COMPACTING_LABELS[reason]) : timelineEntry.entry.label,
        tokenCounts:
          compaction?.type === "compaction" ? contextCompactionTokenCounts(compaction) : null,
        active,
      });
      continue;
    }

    if (
      timelineEntry.kind === "work" &&
      timelineEntry.entry.runId != null &&
      compactedRunIds.has(timelineEntry.entry.runId) &&
      timelineEntry.entry.questionAnswer !== undefined &&
      claudeResumeCompactionAge(timelineEntry.entry.questionAnswer) !== null
    ) {
      continue;
    }

    if (timelineEntry.kind === "work") {
      const entryInTurnFold = expandedTurnFoldEntryIds.has(timelineEntry.id);
      const isReasoning = isReasoningWorkEntry(timelineEntry.entry);
      const mustStandOutsideGroup =
        dshPolicy !== null
          ? isDshExcludedFromProcessGroup(timelineEntry.entry)
          : isPendingApproval(timelineEntry.entry) ||
            (timelineEntry.entry.runId != null && itemizedRunIds.has(timelineEntry.entry.runId)) ||
            (timelineEntry.entry.itemType === "error" &&
              timelineEntry.entry.toolLifecycleStatus === "failed") ||
            timelineEntry.entry.tone === "error" ||
            timelineEntry.entry.sourceActivityKind === "runtime.error" ||
            timelineEntry.entry.itemType === "system_notice" ||
            timelineEntry.entry.itemType === "notification" ||
            timelineEntry.entry.itemType === "todo_list" ||
            timelineEntry.entry.questionAnswer !== undefined;
      if (mustStandOutsideGroup) {
        const isLiveEntry = isReasoning && workEntryIsInActiveRun(timelineEntry.entry);
        if (!isReasoning || workEntryIsVisibleInGroup(timelineEntry.entry, isLiveEntry)) {
          if (isReasoning && (isLiveEntry || runIdIsActiveResponse(timelineEntry.entry.runId))) {
            hasActivityRow = true;
          }
          nextRows.push({
            kind: "work",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            groupedEntries: [timelineEntry.entry],
            isExpandedToolGroup: false,
            ...(entryInTurnFold ? { inTurnFold: true } : {}),
            ...(isLiveEntry ? { isLive: true } : {}),
            ...(dshPolicy?.defaultExpandLongItems
              ? {
                  autoExpandDetails: true,
                  ...(isReasoning ? { autoExpandReasoning: true } : {}),
                }
              : {}),
          });
        }
        continue;
      }
      if (!shouldGroupStepsForRun(timelineEntry.entry.runId)) {
        const isLiveEntry = workEntryIsInActiveRun(timelineEntry.entry);
        if (workEntryIsVisibleInGroup(timelineEntry.entry, true)) {
          if (isLiveEntry || runIdIsActiveResponse(timelineEntry.entry.runId)) {
            hasActivityRow = true;
          }
          nextRows.push({
            kind: "work",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            groupedEntries: [timelineEntry.entry],
            isExpandedToolGroup: false,
            ...(entryInTurnFold ? { inTurnFold: true } : {}),
            ...(isLiveEntry ? { isLive: true } : {}),
            ...(dshPolicy?.defaultExpandLongItems
              ? {
                  autoExpandDetails: true,
                  ...(isReasoning ? { autoExpandReasoning: true } : {}),
                }
              : {}),
          });
          nextRows.push(
            ...viewedImagesRows(workGroupId(timelineEntry.id), timelineEntry.createdAt, [
              timelineEntry.entry,
            ]),
          );
        }
        continue;
      }
      const groupedEntries = [timelineEntry.entry];
      let cursor = index + 1;
      while (cursor < timelineEntries.length) {
        const nextEntry = timelineEntries[cursor];
        const breaksGroup =
          !nextEntry ||
          nextEntry.kind !== "work" ||
          activeWorkEntryIds.has(nextEntry.id) ||
          collapsedEntryIds.has(nextEntry.id) ||
          collapsedSupersededEntryIds.has(nextEntry.id) ||
          foldsByAnchorEntryId.has(nextEntry.id) ||
          supersededFoldsByAnchorEntryId.has(nextEntry.id) ||
          (nextEntry.entry.runId ?? null) !== (timelineEntry.entry.runId ?? null) ||
          nextEntry.attempt?.id !== timelineEntry.attempt?.id ||
          (dshPolicy !== null
            ? isDshExcludedFromProcessGroup(nextEntry.entry) ||
              (nextEntry.entry.sourceActivityKind === "context-compaction" &&
                nextEntry.entry.runId != null &&
                compactionRuns.has(nextEntry.entry.runId))
            : nextEntry.entry.sourceActivityKind === "context-compaction" ||
              (nextEntry.entry.itemType === "error" &&
                nextEntry.entry.toolLifecycleStatus === "failed") ||
              nextEntry.entry.tone === "error" ||
              nextEntry.entry.sourceActivityKind === "runtime.error" ||
              nextEntry.entry.itemType === "system_notice" ||
              nextEntry.entry.itemType === "notification" ||
              nextEntry.entry.itemType === "todo_list" ||
              nextEntry.entry.questionAnswer !== undefined ||
              isPendingApproval(nextEntry.entry));
        if (breaksGroup) {
          break;
        }
        groupedEntries.push(nextEntry.entry);
        cursor += 1;
      }
      const rawVisibleGroupedEntries = groupedEntries.filter((entry) =>
        workEntryIsVisibleInGroup(entry, workEntryIsInActiveRun(entry)),
      );
      const visibleGroupedEntries =
        dshPolicy !== null
          ? dedupeSkillLoadWorkEntries(rawVisibleGroupedEntries)
          : rawVisibleGroupedEntries;
      if (visibleGroupedEntries.length > 0) {
        const activeInProgressToolEntries = visibleGroupedEntries.filter(workEntryIsInActiveRun);
        const groupRunId = timelineEntry.entry.runId ?? null;
        const groupIsBottomCompleted =
          bottomCompletedTurnRunId !== null &&
          (groupRunId === bottomCompletedTurnRunId ||
            (groupRunId === null && bottomCompletedTurnRunId.startsWith("runless:")));
        if (activeInProgressToolEntries.length > 0) {
          const groupId = workGroupId(timelineEntry.id);
          const expanded = isWorkGroupExpanded(groupId, {
            isActiveTurn: true,
            isBottomCompletedTurn: false,
          });
          const latestActiveToolEntry = activeInProgressToolEntries.at(-1)!;
          nextRows.push({
            kind: "work-live",
            id: `work-live:${timelineEntry.id}`,
            createdAt: timelineEntry.createdAt,
            entry: latestActiveToolEntry,
            groupedEntries: visibleGroupedEntries,
            groupId,
            expanded,
            active: true,
            ...(entryInTurnFold ? { inTurnFold: true } : {}),
            ...(dshPolicy !== null
              ? { liveProcessDetail: dshPolicy.liveProcessDetail, dshMode: dshPolicy.mode }
              : {}),
          });
          hasActivityRow = true;
          if (expanded) {
            nextRows.push(
              expandedWorkGroupRow(
                groupId,
                timelineEntry.createdAt,
                visibleGroupedEntries,
                true,
                entryInTurnFold,
              ),
            );
          }
        } else if (
          dshPolicy === null &&
          visibleGroupedEntries.length === 1 &&
          workLogEntryIsToolLike(visibleGroupedEntries[0]!)
        ) {
          const singleEntry = visibleGroupedEntries[0]!;
          nextRows.push({
            kind: "work",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            groupedEntries: visibleGroupedEntries,
            isExpandedToolGroup: false,
            ...(entryInTurnFold ? { inTurnFold: true } : {}),
            displayLabel:
              toolGroupAction(singleEntry) === "edit"
                ? summarizeToolGroup(visibleGroupedEntries, resolve).summary
                : singleToolCallLabel(singleEntry, resolve),
          });
        } else {
          const groupId = workGroupId(timelineEntry.id);
          const expanded = isWorkGroupExpanded(groupId, {
            isActiveTurn: runIdIsActiveResponse(groupRunId),
            isBottomCompletedTurn: groupIsBottomCompleted,
          });
          const summaryKind = toolGroupSummaryKind(visibleGroupedEntries);
          const dshPrimaryCategory =
            dshPolicy !== null
              ? classifyPrimaryStepGroupActivity(visibleGroupedEntries)
              : undefined;
          const primarySourceEntry = visibleGroupedEntries.find(
            (entry) => entry.toolSource !== undefined,
          );
          const primarySourceKey = primarySourceEntry?.toolSource?.key;
          const primarySourceIcon = primarySourceKey
            ? (visibleGroupedEntries.find(
                (entry) =>
                  entry.toolSource?.key === primarySourceKey && entry.toolIcon !== undefined,
              )?.toolIcon ?? primarySourceEntry?.toolSource?.icon)
            : undefined;
          const groupToolSurface =
            primarySourceEntry?.toolSurface ??
            visibleGroupedEntries.findLast((entry) => entry.toolSurface !== undefined)?.toolSurface;
          const groupToolIcon =
            primarySourceIcon ??
            visibleGroupedEntries.findLast((entry) => entry.toolIcon !== undefined)?.toolIcon;
          const latestToolEntry = visibleGroupedEntries.findLast(workLogEntryIsToolLike);
          const singleEntry =
            visibleGroupedEntries.length === 1 ? (visibleGroupedEntries[0] ?? null) : null;
          const summary =
            dshPolicy !== null
              ? formatDshStepGroupSummary(visibleGroupedEntries, input.locale)
              : singleEntry !== null && !workLogEntryIsToolLike(singleEntry)
                ? singleEntry.label
                : summarizeToolGroup(visibleGroupedEntries, resolve).summary;
          nextRows.push({
            kind: "work-toggle",
            id: `work-toggle:${timelineEntry.id}`,
            createdAt: timelineEntry.createdAt,
            runId: groupRunId,
            groupId,
            hiddenCount: visibleGroupedEntries.length,
            expanded,
            ...(entryInTurnFold ? { inTurnFold: true } : {}),
            summary,
            summaryKind,
            ...(dshPrimaryCategory !== undefined ? { dshPrimaryCategory } : {}),
            ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),
            ...(groupToolIcon ? { toolIcon: groupToolIcon } : {}),
            hasFailure:
              latestToolEntry !== undefined &&
              workEntryDisplayIndicatesToolFailure(latestToolEntry),
          });
          if (expanded) {
            nextRows.push(
              expandedWorkGroupRow(
                groupId,
                timelineEntry.createdAt,
                visibleGroupedEntries,
                undefined,
                entryInTurnFold,
              ),
            );
          }
        }
        nextRows.push(
          ...viewedImagesRows(
            workGroupId(timelineEntry.id),
            timelineEntry.createdAt,
            visibleGroupedEntries,
          ),
        );
      }
      index = cursor - 1;
      continue;
    }

    if (timelineEntry.kind === "proposed-plan") {
      if (attachedProposedPlanEntryIds.has(timelineEntry.id)) {
        continue;
      }
      nextRows.push({
        kind: "proposed-plan",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        proposedPlan: timelineEntry.proposedPlan,
      });
      continue;
    }

    if (timelineEntry.kind === "html-render") {
      nextRows.push({
        kind: "html-render",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        htmlRender: timelineEntry.htmlRender,
      });
      continue;
    }

    if (timelineEntry.kind === "sent-message") {
      nextRows.push({
        kind: "sent-message",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        text: timelineEntry.text,
      });
      continue;
    }

    if (timelineEntry.kind === "mcp-app") {
      nextRows.push({
        kind: "mcp-app",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        sourceThreadId: timelineEntry.sourceThreadId,
        itemId: timelineEntry.itemId,
        revision: timelineEntry.revision,
        mcpApp: timelineEntry.mcpApp,
      });
      continue;
    }

    if (timelineEntry.kind === "event") {
      const previous = nextRows.at(-1);
      if (
        timelineEntry.projectedItem.item.type === "subagent" &&
        previous?.kind === "event" &&
        previous.projectedItem.item.type === "subagent" &&
        previous.projectedItem.item.runId === timelineEntry.projectedItem.item.runId &&
        previous.projectedItem.item.providerTurnId ===
          timelineEntry.projectedItem.item.providerTurnId
      ) {
        nextRows[nextRows.length - 1] = {
          ...previous,
          subagents: [
            ...(previous.subagents ?? [previous.projectedItem]),
            timelineEntry.projectedItem,
          ],
        };
        continue;
      }
      nextRows.push({
        kind: "event",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        projectedItem: timelineEntry.projectedItem,
      });
      continue;
    }

    const compactionRunId = timelineEntry.message.runId;
    const compactionRun =
      compactionRunId !== null && isCompactionCommandMessage(timelineEntry.message);
    if (compactionRun) {
      if (!compactedRunIds.has(compactionRunId) && compactionRunId !== activeCompactionRunId) {
        const pending = compactionRunId === runningCompactionRunId;
        const reason = compactionRuns.get(compactionRunId);
        nextRows.push({
          kind: "context-compaction",
          id: `compaction:${compactionRunId}`,
          createdAt: timelineEntry.createdAt,
          label: pending
            ? reason
              ? resolve(IDLE_COMPACTING_LABELS[reason])
              : resolve(msg("Compacting context"))
            : resolve(msg("Context compaction")),
          tokenCounts: null,
          active: pending,
        });
      }
      continue;
    }

    const assistantResponseStillInProgress =
      timelineEntry.message.role === "assistant" &&
      runIdIsActiveResponse(timelineEntry.message.runId);

    const showAssistantMeta =
      timelineEntry.message.role === "assistant" &&
      terminalAssistantMessageIds.has(timelineEntry.message.id) &&
      !assistantResponseStillInProgress;

    const assistantRunId =
      timelineEntry.message.role === "assistant"
        ? (timelineEntry.projectedItem?.item.runId ?? timelineEntry.message.runId ?? null)
        : null;
    const isTerminalAssistantMessage =
      timelineEntry.message.role === "assistant" &&
      terminalAssistantMessageIds.has(timelineEntry.message.id);
    const attachedProposedPlan = isTerminalAssistantMessage
      ? attachedProposedPlanByMessageId.get(timelineEntry.message.id)
      : undefined;
    const attachedWalkthroughMarkdown =
      isTerminalAssistantMessage && assistantRunId !== null
        ? walkthroughMarkdownByRunId.get(assistantRunId)
        : undefined;
    const isPlanExecutionTurn =
      isTerminalAssistantMessage &&
      assistantRunId !== null &&
      planExecutionRunIds.has(assistantRunId);

    nextRows.push({
      kind: "message",
      id: timelineEntry.id,
      createdAt: timelineEntry.createdAt,
      message: timelineEntry.message,
      ...(timelineEntry.projectedItem === undefined
        ? {}
        : { projectedItem: timelineEntry.projectedItem }),
      showAssistantMeta,
      suppressEmptyResponse:
        timelineEntry.message.role === "assistant" &&
        timelineEntry.message.runId != null &&
        embeddedResultRunIds.has(timelineEntry.message.runId),
      showAssistantCopyButton: showAssistantMeta,
      assistantCopyStreaming: timelineEntry.message.streaming || assistantResponseStillInProgress,
      assistantTurnDiffSummary:
        timelineEntry.message.role === "assistant"
          ? turnDiffSummaryByAssistantMessageId.get(timelineEntry.message.id)
          : undefined,
      ...(attachedProposedPlan !== undefined ? { attachedProposedPlan } : {}),
      ...(attachedWalkthroughMarkdown !== undefined ? { attachedWalkthroughMarkdown } : {}),
      ...(isPlanExecutionTurn ? { isPlanExecutionTurn: true } : {}),
      revertTurnCount:
        timelineEntry.message.role === "user"
          ? revertTurnCountByUserMessageId.get(timelineEntry.message.id)
          : undefined,
    });
  }

  const setupHandedOff =
    input.worktreeSetup !== null &&
    input.worktreeSetup !== undefined &&
    worktreeSetupAgentStarted(input.worktreeSetup) &&
    input.latestRun?.startedAt != null;
  const setupOwnsWorkingSlot =
    !setupHandedOff &&
    (input.worktreeSetup?.phase === "running" || input.worktreeSetup?.phase === "done");
  if (input.worktreeSetup && (!setupHandedOff || input.worktreeSetup.phase !== "running")) {
    const setupRow = {
      kind: "worktree-setup",
      id: WORKTREE_SETUP_ROW_ID,
      createdAt: input.worktreeSetup.startedAt,
      snapshot: input.worktreeSetup,
      embedded: setupHandedOff,
    } as const;
    const firstUserRowIndex = nextRows.findIndex(
      (row) => row.kind === "message" && row.message.role === "user",
    );
    const workingRowIndex = setupOwnsWorkingSlot
      ? nextRows.findIndex((row) => row.kind === "working")
      : -1;
    if (workingRowIndex >= 0) {
      nextRows.splice(workingRowIndex + 1, 0, setupRow);
    } else {
      const insertAt = firstUserRowIndex >= 0 ? firstUserRowIndex + 1 : nextRows.length;
      nextRows.splice(
        insertAt,
        0,
        ...(setupOwnsWorkingSlot
          ? [
              {
                kind: "working",
                id: "working-indicator-row",
                createdAt: input.worktreeSetup.startedAt,
              } as const,
              setupRow,
            ]
          : [setupRow]),
      );
    }
  }

  const hasWorkingRow = nextRows.some((row) => row.kind === "working");
  if (
    dshPolicy === null &&
    input.isWorking &&
    !hasWorkingRow &&
    activeTurnHeaderIndex === timelineEntries.length
  ) {
    appendWorkingRow();
  }
  if (
    dshPolicy === null &&
    input.isWorking &&
    input.latestRun?.turnEnded !== true &&
    !setupOwnsWorkingSlot &&
    !hasActiveCompaction &&
    !compactionOnlyRunFinished &&
    (latestToolFailed || (!hasActivityRow && !input.pendingApprovalRequestIds?.size))
  ) {
    const failedGroupAnchor = latestToolFailed ? activeWorkAnchor : undefined;
    if (failedGroupAnchor) {
      const groupId = workGroupId(failedGroupAnchor.id);
      const expanded = input.expandedWorkGroupIds?.has(groupId) ?? false;
      const groupedEntries = visibleActiveToolEntries.map((entry) => entry.entry);
      nextRows.push({
        kind: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: input.activeTurnStartedAt ?? null,
        groupId,
        expanded,
      });
      if (expanded) {
        nextRows.push(expandedWorkGroupRow(groupId, failedGroupAnchor.createdAt, groupedEntries));
      }
      nextRows.push(...viewedImagesRows(groupId, failedGroupAnchor.createdAt, groupedEntries));
    } else {
      const waitingOn =
        unsettledRunId === null
          ? 0
          : runningSubagentsAtRunTail(input.timelineEntries, unsettledRunId);
      nextRows.push({
        kind: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: input.activeTurnStartedAt ?? null,
        ...(waitingOn > 0 ? { label: waitingOnSubagentsLabel(waitingOn, resolve) } : {}),
      });
    }
  }
  if (dshPolicy !== null && input.isWorking && !hasWorkingRow && !setupOwnsWorkingSlot) {
    const lastUserRowIdx = nextRows.findLastIndex(
      (row) => row.kind === "message" && row.message.role === "user",
    );
    const hasStepAboveInActiveTurn = nextRows
      .slice(lastUserRowIdx + 1)
      .some(
        (row) =>
          row.kind === "work-live" ||
          row.kind === "work" ||
          row.kind === "work-toggle" ||
          row.kind === "thinking" ||
          row.kind === "message" ||
          row.kind === "event",
      );
    appendWorkingRow({ showDividerAbove: hasStepAboveInActiveTurn });
  }

  const hoistedRows =
    dshPolicy !== null ? hoistExpandedTurnFoldWorkAboveTerminalAssistant(nextRows) : nextRows;

  const result = attachTrailingToolGroupsToAssistant(
    attachCreatedThreadSummaries(hoistedRows, timelineEntries, collapsedFoldMemberIds),
  );
  return result.map((row, index) => {
    if (timelineRowIsWorkLog(row) && timelineRowIsWorkLog(result[index + 1])) {
      return { ...row, continuesWorkLog: true };
    }
    if (!timelineRowIsOwnUserMessage(row)) return row;
    const previous = result[index - 1];
    const groupedWithNext = timelineRowIsOwnUserMessage(result[index + 1]);
    const groupedWithPrevious = timelineRowIsOwnUserMessage(previous);
    const continuesSteer =
      groupedWithPrevious && messageIsSteer(row.message) && messageIsSteer(previous.message);
    if (!groupedWithNext && !groupedWithPrevious) return row;
    return { ...row, groupedWithNext, groupedWithPrevious, continuesSteer };
  });
}

function isTimelineArtifactRow(row: MessagesTimelineRow | undefined): boolean {
  if (row === undefined) return false;
  return (
    row.kind === "proposed-plan" ||
    row.kind === "html-render" ||
    row.kind === "mcp-app" ||
    row.kind === "worktree-setup" ||
    row.kind === "viewed-images" ||
    row.kind === "attempt-fold"
  );
}

function isTimelineThinkingOrStepsRow(row: MessagesTimelineRow | undefined): boolean {
  if (row === undefined) return false;
  return (
    row.kind === "thinking" ||
    row.kind === "turn-fold" ||
    row.kind === "work" ||
    row.kind === "work-toggle" ||
    row.kind === "work-live" ||
    row.kind === "working"
  );
}

function isTimelineAssistantProseRow(row: MessagesTimelineRow | undefined): boolean {
  if (row === undefined) return false;
  return (
    (row.kind === "message" && row.message.role === "assistant") || row.kind === "sent-message"
  );
}

function isTimelineNewUserTurnRow(row: MessagesTimelineRow | undefined): boolean {
  return (
    row !== undefined &&
    row.kind === "message" &&
    row.message.role === "user" &&
    row.groupedWithPrevious !== true
  );
}

/**
 * Assigns two-tier semantic trailing spacing to every virtualized timeline row:
 * - Cross-turn boundary (end of one turn -> next user turn): 40px (`turn`)
 * - Intra-turn user prompt -> assistant response: 16px (`intra-turn`)
 * - Prose <-> bordered artifact/plan/app card: 14px (`artifact`)
 * - Thinking/work-steps disclosure <-> assistant prose: 8px (`thinking`)
 * - Attached elements (prose -> detached action bar, grouped user messages): 6px (`attached`)
 * - Contiguous work-log entries: 0px (`none`)
 */
export function assignTimelineSemanticGaps(
  rows: ReadonlyArray<MessagesTimelineRow>,
): MessagesTimelineRow[] {
  if (rows.length === 0) return [];
  return rows.map((row, index) => {
    const next = rows[index + 1];
    const gap = resolveSemanticTrailingGap(row, next);
    if (row.semanticTrailingGap === gap) return row;
    return { ...row, semanticTrailingGap: gap };
  });
}

export function resolveSemanticTrailingGap(
  row: MessagesTimelineRow,
  next: MessagesTimelineRow | undefined,
): TimelineSemanticGap {
  if (next === undefined) {
    return "none";
  }

  // Grouped consecutive messages sent by the user stay tightly attached (6px).
  if (row.kind === "message" && row.message.role === "user" && row.groupedWithNext) {
    return "attached";
  }

  // Distinct Q&A turn boundary: give generous 40px breathing room before the next user turn.
  if (isTimelineNewUserTurnRow(next)) {
    return "turn";
  }

  // Contiguous work-log rows collapse to 0px so step groups stack seamlessly.
  if (row.continuesWorkLog) {
    return "none";
  }

  // User prompt -> same-turn assistant response / steps / cards.
  if (row.kind === "message" && row.message.role === "user") {
    return "intra-turn";
  }

  // Detached assistant action/meta bar directly attached beneath its assistant body (6px).
  if (next.kind === "assistant-meta") {
    return "attached";
  }

  // Bordered generated cards (plans, HTML renders, MCP apps, worktree setup, viewed images) <-> prose/meta (14px).
  if (isTimelineArtifactRow(row) || isTimelineArtifactRow(next)) {
    return "artifact";
  }

  // Thinking fold / work-steps block <-> assistant prose (8px).
  if (
    (isTimelineThinkingOrStepsRow(row) && isTimelineAssistantProseRow(next)) ||
    (isTimelineAssistantProseRow(row) && isTimelineThinkingOrStepsRow(next))
  ) {
    return "thinking";
  }

  // Consecutive thinking/turn-fold headers leading into expanded work items.
  if (row.kind === "turn-fold" && "inTurnFold" in next && next.inTurnFold === true) {
    return "compact";
  }

  if (isTimelineThinkingOrStepsRow(row) || isTimelineThinkingOrStepsRow(next)) {
    return "thinking";
  }

  return "thinking";
}

function timelineRowIsOwnUserMessage(
  row: MessagesTimelineRow | undefined,
): row is Extract<MessagesTimelineRow, { kind: "message" }> {
  return (
    row?.kind === "message" &&
    row.message.role === "user" &&
    resolveUserMessagePresentation(row.message).attribution === null
  );
}

function messageIsSteer(message: ChatMessage): boolean {
  return message.inputIntent === "steer" || message.inputIntent === "promoted_queued_to_steer";
}

function timelineRowIsWorkLog(row: MessagesTimelineRow | undefined): boolean {
  return (
    row !== undefined &&
    (row.kind === "work" ||
      row.kind === "work-toggle" ||
      row.kind === "work-live" ||
      row.kind === "thinking")
  );
}

function attachCreatedThreadSummaries(
  rows: MessagesTimelineRow[],
  timelineEntries: ReadonlyArray<TimelineEntry>,
  collapsedFoldMemberIds: ReadonlySet<string>,
): MessagesTimelineRow[] {
  const terminalIndexes = new Map<RunId, number>();
  const createdByRun = new Map<RunId, Array<Extract<MessagesTimelineRow, { kind: "event" }>>>();
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && row.showAssistantMeta && row.message.runId) {
      terminalIndexes.set(row.message.runId, index);
    }
  }
  for (const entry of timelineEntries) {
    const projectedItem =
      entry.kind === "work"
        ? entry.entry.projectedItem
        : entry.kind === "event"
          ? entry.projectedItem
          : undefined;
    if (projectedItem?.item.type === "thread_created" && projectedItem.item.runId) {
      const runId = projectedItem.item.runId;
      const entries = createdByRun.get(runId) ?? [];
      entries.push({ kind: "event", id: entry.id, createdAt: entry.createdAt, projectedItem });
      createdByRun.set(runId, entries);
    }
  }
  return rows.flatMap((row, index): MessagesTimelineRow[] => {
    if (row.kind === "event" && row.projectedItem.item.type === "thread_created") {
      const runId = row.projectedItem.item.runId;
      const terminalIndex = runId === null ? undefined : terminalIndexes.get(runId);
      if (
        terminalIndex !== undefined &&
        (collapsedFoldMemberIds.has(row.id) || index > terminalIndex)
      )
        return [];
    }
    if (row.kind === "message" && row.showAssistantMeta && row.message.runId) {
      return [
        row,
        ...(createdByRun.get(row.message.runId) ?? []).map((entry) => ({
          ...entry,
          id: `summary:${entry.id}`,
          resourceSummary: true,
        })),
      ];
    }
    return [row];
  });
}

const WORKTREE_SETUP_ROW_ID = "worktree-setup-row";

export type MessagesTimelineRowsInput = Parameters<typeof deriveMessagesTimelineRows>[0];

interface MessagesTimelineRowsProjection {
  readonly input: MessagesTimelineRowsInput;
  readonly rows: MessagesTimelineRow[];
}

/**
 * Runless (imported V1) turns and work after a steer fold under synthetic
 * keys, so the entry's own run id is not enough to open them.
 */
export function timelineTurnFoldRunIdsByEntryId(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "latestRun"
    | "isWorking"
    | "runlessWorkActive"
    | "runningRunId"
    | "toolCallVisibility"
    | "revealedMessageId"
    | "workStepsDisplay"
    | "collapsedAssistantReplyMode"
    | "locale"
  >,
): ReadonlyMap<string, RunId> {
  const byEntryId = new Map<string, RunId>();
  for (const fold of deriveTimelineTurnFolds(input).values()) {
    for (const entryId of fold.hiddenEntryIds) byEntryId.set(entryId, fold.runId);
  }
  return byEntryId;
}

function sameCheckpointSummaries(
  previous: MessagesTimelineRowsInput["turnDiffSummaries"],
  next: MessagesTimelineRowsInput["turnDiffSummaries"],
): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (const [index, summary] of previous.entries()) {
    if (!shallow(summary, next[index])) return false;
  }
  return true;
}

function replaceStreamingMessageRows(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection,
): MessagesTimelineRow[] | null {
  const {
    timelineEntries: previousEntries,
    latestRun: previousRun,
    turnDiffSummaries: previousCheckpoints,
    expandedRunIds: previousExpandedRuns,
    collapsedRunIds: previousCollapsedRuns,
    expandedAttemptIds: previousExpandedAttempts,
    expandedWorkGroupIds: previousExpandedGroups,
    collapsedWorkGroupIds: previousCollapsedGroups,
    pendingApprovalRequestIds: previousPendingApprovalRequestIds,
    availableRevertTurnCounts: previousAvailableRevertTurnCounts,
    ...previousContext
  } = previous.input;
  const {
    timelineEntries,
    latestRun,
    turnDiffSummaries,
    expandedRunIds,
    collapsedRunIds,
    expandedAttemptIds,
    expandedWorkGroupIds,
    collapsedWorkGroupIds,
    pendingApprovalRequestIds,
    availableRevertTurnCounts,
    ...context
  } = input;
  // Shell/checkpoint selectors rebuild summaries per event; compare contents.
  if (
    timelineEntries.length !== previousEntries.length ||
    !shallow(previousContext, context) ||
    !shallow(previousRun, latestRun) ||
    !shallow(previousExpandedRuns, expandedRunIds) ||
    !shallow(previousCollapsedRuns, collapsedRunIds) ||
    !shallow(previousExpandedAttempts, expandedAttemptIds) ||
    !shallow(previousExpandedGroups, expandedWorkGroupIds) ||
    !shallow(previousCollapsedGroups, collapsedWorkGroupIds) ||
    !shallow(previousPendingApprovalRequestIds, pendingApprovalRequestIds) ||
    !shallow(previousAvailableRevertTurnCounts, availableRevertTurnCounts) ||
    !sameCheckpointSummaries(previousCheckpoints, turnDiffSummaries)
  ) {
    return null;
  }
  const replacements = new Map<ChatMessage, Extract<TimelineEntry, { kind: "message" }>>();
  const thoughts = new Map<string, WorkLogEntry>();
  const plans = new Map<string, ProposedPlan>();
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const entry = timelineEntries[index]!;
    const previousEntry = previousEntries[index]!;
    if (entry === previousEntry) continue;
    if (
      entry.kind !== previousEntry.kind ||
      entry.id !== previousEntry.id ||
      entry.createdAt !== previousEntry.createdAt ||
      entry.attempt !== previousEntry.attempt
    ) {
      return null;
    }
    if (entry.kind === "work" && previousEntry.kind === "work") {
      if (!isStreamingThoughtUpdate(previousEntry.entry, entry.entry)) return null;
      thoughts.set(entry.id, entry.entry);
      continue;
    }
    if (entry.kind === "proposed-plan" && previousEntry.kind === "proposed-plan") {
      const { planMarkdown: _before, updatedAt: _beforeAt, ...before } = previousEntry.proposedPlan;
      const { planMarkdown: _after, updatedAt: _afterAt, ...after } = entry.proposedPlan;
      if (!shallow(before, after)) return null;
      plans.set(entry.id, entry.proposedPlan);
      continue;
    }
    if (entry.kind !== "message" || previousEntry.kind !== "message") return null;
    if (
      entry.projectedItem !== previousEntry.projectedItem &&
      (entry.projectedItem === undefined ||
        previousEntry.projectedItem === undefined ||
        !isStreamingTurnItemTextUpdate(previousEntry.projectedItem, entry.projectedItem))
    ) {
      return null;
    }
    if (
      entry.message === previousEntry.message &&
      entry.projectedItem === previousEntry.projectedItem
    )
      continue;
    if (!isStreamingMessageTextUpdate(previousEntry.message, entry.message)) return null;
    replacements.set(previousEntry.message, entry);
  }
  if (replacements.size === 0 && thoughts.size === 0 && plans.size === 0) return previous.rows;
  // Rows settle superseded thinking after tool visibility filtering, which these entries
  // have not seen; the fast path keeps item status, so the row's settled status still holds.
  const patchedThoughts = new Map<WorkLogEntry, WorkLogEntry>();
  const patchThought = (entry: WorkLogEntry) => {
    const thought = thoughts.get(entry.id);
    if (!thought) return entry;
    let patched = patchedThoughts.get(entry);
    if (!patched) {
      patched =
        entry.toolLifecycleStatus === thought.toolLifecycleStatus ||
        entry.toolLifecycleStatus === undefined
          ? thought
          : { ...thought, toolLifecycleStatus: entry.toolLifecycleStatus };
      patchedThoughts.set(entry, patched);
    }
    return patched;
  };
  const patchedGroups = new Map<WorkLogEntry[], WorkLogEntry[]>();
  const patchGroup = (group: WorkLogEntry[]) => {
    if (!group.some((entry) => thoughts.has(entry.id))) return group;
    const patched = patchedGroups.get(group) ?? group.map(patchThought);
    patchedGroups.set(group, patched);
    return patched;
  };
  const patchedLiveThoughtIds = new Set<string>();
  const rows = previous.rows.map((row): MessagesTimelineRow => {
    if (row.kind === "proposed-plan") {
      const proposedPlan = plans.get(row.id);
      return proposedPlan ? { ...row, proposedPlan } : row;
    }
    if (row.kind === "work-live") {
      const groupedEntries = patchGroup(row.groupedEntries);
      if (groupedEntries === row.groupedEntries) return row;
      for (const entry of groupedEntries) {
        if (thoughts.has(entry.id)) patchedLiveThoughtIds.add(entry.id);
      }
      return {
        ...row,
        entry: patchThought(row.entry),
        groupedEntries,
        ...(row.thought ? { thought: patchThought(row.thought) } : {}),
      };
    }
    if (row.kind === "work") {
      const groupedEntries = patchGroup(row.groupedEntries);
      if (groupedEntries === row.groupedEntries) return row;
      if (row.isLive) {
        for (const entry of groupedEntries) {
          if (thoughts.has(entry.id)) patchedLiveThoughtIds.add(entry.id);
        }
      }
      return { ...row, groupedEntries };
    }
    if (row.kind !== "message" && row.kind !== "assistant-meta") return row;
    const entry = replacements.get(row.message);
    return entry
      ? {
          ...row,
          message: entry.message,
          ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
        }
      : row;
  });
  // Only a live row holds thinking without deriving a label from its text. Settled
  // groups, folded turns, and work toggles summarize it, so they need the full rebuild.
  for (const id of thoughts.keys()) if (!patchedLiveThoughtIds.has(id)) return null;
  return rows;
}

/**
 * Rows read a thought's text only through its blankness (visibility, the live
 * thought line) and through labels that live rows do not store.
 */
function isStreamingThoughtUpdate(previous: WorkLogEntry, next: WorkLogEntry): boolean {
  if (
    previous.itemType !== "reasoning" ||
    previous.projectedItem === undefined ||
    next.projectedItem === undefined ||
    !isStreamingTurnItemTextUpdate(previous.projectedItem, next.projectedItem) ||
    Boolean(previous.detail?.trim()) !== Boolean(next.detail?.trim())
  ) {
    return false;
  }
  const {
    detail: _before,
    structuredPayload: _beforeItem,
    projectedItem: _beforeRow,
    ...rest
  } = previous;
  const {
    detail: _after,
    structuredPayload: _afterItem,
    projectedItem: _afterRow,
    ...nextRest
  } = next;
  return shallow(rest, nextRest);
}

export function deriveMessagesTimelineRowsWithState(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection | null = null,
  resolve: MessageResolver = m,
): MessagesTimelineRowsProjection {
  return {
    input,
    rows:
      (previous === null ? null : replaceStreamingMessageRows(input, previous)) ??
      deriveMessagesTimelineRows(input, resolve),
  };
}

export function computeStableMessagesTimelineRows(
  rows: MessagesTimelineRow[],
  previous: StableMessagesTimelineRowsState,
): StableMessagesTimelineRowsState {
  const next = new Map<string, MessagesTimelineRow>();
  let anyChanged = rows.length !== previous.byId.size;

  const result = rows.map((row, index) => {
    const prevRow = previous.byId.get(row.id);
    const nextRow = prevRow && isRowUnchanged(prevRow, row) ? prevRow : row;
    next.set(row.id, nextRow);
    if (!anyChanged && previous.result[index] !== nextRow) {
      anyChanged = true;
    }
    return nextRow;
  });

  return anyChanged ? { byId: next, result } : previous;
}

function isRowUnchanged(a: MessagesTimelineRow, b: MessagesTimelineRow): boolean {
  if (a.kind !== b.kind || a.id !== b.id) return false;

  switch (a.kind) {
    case "working":
      return (
        a.createdAt === (b as typeof a).createdAt &&
        a.compacting === (b as typeof a).compacting &&
        a.showDividerAbove === (b as typeof a).showDividerAbove &&
        a.dshStyle === (b as typeof a).dshStyle
      );
    case "thinking": {
      const bt = b as typeof a;
      return (
        a.createdAt === bt.createdAt &&
        a.groupId === bt.groupId &&
        a.expanded === bt.expanded &&
        a.label === bt.label
      );
    }
    case "worktree-setup":
      return a.snapshot === (b as typeof a).snapshot;

    case "assistant-meta": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.projectedItem === bm.projectedItem &&
        a.message === bm.message &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming
      );
    }

    case "attempt-fold":
    case "turn-fold": {
      const bf = b as typeof a;
      const anchors = a.deferredWorkItemIds ?? [];
      const nextAnchors = bf.deferredWorkItemIds ?? [];
      return (
        a.createdAt === bf.createdAt &&
        a.label === bf.label &&
        a.expanded === bf.expanded &&
        (a.kind === "turn-fold" && bf.kind === "turn-fold"
          ? a.labelPrefix === bf.labelPrefix && a.durationNumber === bf.durationNumber
          : true) &&
        anchors.length === nextAnchors.length &&
        anchors.every((id, index) => id === nextAnchors[index])
      );
    }

    case "context-compaction": {
      const bc = b as typeof a;
      return (
        a.createdAt === bc.createdAt &&
        a.label === bc.label &&
        a.active === bc.active &&
        a.title === bc.title &&
        a.failed === bc.failed &&
        a.failure === bc.failure
      );
    }

    case "proposed-plan":
      return a.proposedPlan === (b as typeof a).proposedPlan;

    case "viewed-images": {
      const bv = b as typeof a;
      return (
        a.createdAt === bv.createdAt &&
        a.paths.length === bv.paths.length &&
        a.paths.every((path, index) => path === bv.paths[index])
      );
    }

    case "html-render": {
      // Tool updates rebuild entries; preserve frames for unchanged pages.
      const bh = b as typeof a;
      return a.createdAt === bh.createdAt && htmlRenderReferencesEqual(a.htmlRender, bh.htmlRender);
    }

    case "sent-message": {
      const bs = b as typeof a;
      return a.createdAt === bs.createdAt && a.text === bs.text;
    }

    case "mcp-app": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.revision === bm.revision &&
        mcpAppReferencesEqual(a.mcpApp, bm.mcpApp)
      );
    }

    case "event":
      return (
        a.projectedItem === (b as typeof a).projectedItem &&
        a.resourceSummary === (b as typeof a).resourceSummary &&
        Equal.equals(a.subagents, (b as typeof a).subagents)
      );

    case "work": {
      const bw = b as typeof a;
      return (
        a.isExpandedToolGroup === bw.isExpandedToolGroup &&
        a.inTurnFold === bw.inTurnFold &&
        a.displayLabel === bw.displayLabel &&
        a.isLive === bw.isLive &&
        a.autoExpandReasoning === bw.autoExpandReasoning &&
        a.autoExpandDetails === bw.autoExpandDetails &&
        Equal.equals(a.groupedEntries, bw.groupedEntries)
      );
    }

    case "work-live": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.groupId === bw.groupId &&
        a.expanded === bw.expanded &&
        a.active === bw.active &&
        a.inTurnFold === bw.inTurnFold &&
        a.liveProcessDetail === bw.liveProcessDetail &&
        a.dshMode === bw.dshMode &&
        Equal.equals(a.entry, bw.entry) &&
        Equal.equals(a.groupedEntries, bw.groupedEntries)
      );
    }

    case "work-toggle": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.runId === bw.runId &&
        a.groupId === bw.groupId &&
        a.hiddenCount === bw.hiddenCount &&
        a.expanded === bw.expanded &&
        a.inTurnFold === bw.inTurnFold &&
        a.summary === bw.summary &&
        a.summaryKind === bw.summaryKind &&
        a.dshPrimaryCategory === bw.dshPrimaryCategory &&
        a.toolSurface === bw.toolSurface &&
        Equal.equals(a.toolIcon, bw.toolIcon) &&
        a.hasFailure === bw.hasFailure
      );
    }

    case "message": {
      const bm = b as typeof a;
      return (
        a.message === bm.message &&
        a.projectedItem === bm.projectedItem &&
        a.showAssistantMeta === bm.showAssistantMeta &&
        a.suppressEmptyResponse === bm.suppressEmptyResponse &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming &&
        a.assistantTurnDiffSummary === bm.assistantTurnDiffSummary &&
        a.attachedProposedPlan === bm.attachedProposedPlan &&
        a.attachedWalkthroughMarkdown === bm.attachedWalkthroughMarkdown &&
        a.isPlanExecutionTurn === bm.isPlanExecutionTurn &&
        a.revertTurnCount === bm.revertTurnCount &&
        a.groupedWithNext === bm.groupedWithNext &&
        a.groupedWithPrevious === bm.groupedWithPrevious &&
        a.continuesSteer === bm.continuesSteer
      );
    }
  }
}

export function handoffRunsSignature(runs: ReadonlyArray<HandoffTimelineRun>): string {
  return runs
    .map(
      (run) =>
        `${run.id}\0${run.providerInstanceId}\0${run.ordinal}\0${run.modelSelection.instanceId}\0${run.modelSelection.model}\0${run.status ?? ""}\0${run.sourcePlanRef?.planId ?? ""}`,
    )
    .join("\n");
}

// Expanded-id sets can be rebuilt during render; comparing them by content keeps
// the render-time state update in useIncrementalTimelineRows from repeating forever.
export function sameRowsInput(
  left: MessagesTimelineRowsInput,
  right: MessagesTimelineRowsInput,
): boolean {
  for (const key of Object.keys(right) as Array<keyof MessagesTimelineRowsInput>) {
    const previous = left[key];
    const next = right[key];
    if (Object.is(previous, next)) continue;
    if (previous instanceof Set && next instanceof Set && shallow(previous, next)) continue;
    return false;
  }
  return Object.keys(left).length === Object.keys(right).length;
}
