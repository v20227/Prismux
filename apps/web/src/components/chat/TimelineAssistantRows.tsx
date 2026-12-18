import { shouldPreserveAssistantLineBreaks } from "@prismux/core-shared/assistantInsights";
import { MessageId, type RunId, type TurnItemId } from "@prismux/core-contracts";
import { canForkProjectedAssistantItem } from "@prismux/client-runtime/state/thread-workflows";
import { agentWorkingDirectories } from "@prismux/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { memo, use, useState } from "react";
import { type ChatMessage, type TurnDiffSummary } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { GitForkIcon, ReplyIcon } from "lucide-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { WalkthroughCard } from "./WalkthroughCard";
import {
  extractWalkthroughMarkdownFromText,
  sanitizeAssistantMessageForProposedPlanDisplay,
} from "../../proposedPlan";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { checkpointFileTotals } from "@prismux/client-runtime/state/thread-checkpoints";
import {
  ChangedFilesCard,
  resolveChangedFilesCardCollapsed,
  type ChangedFilesGroup,
} from "./ChangedFilesTree";
import {
  changedFileTotals,
  turnChanges,
  turnHasChanges,
} from "@prismux/client-runtime/state/thread-repositories";
import { useFileContextMenuHandler } from "../../fileContextMenu";
import {
  readResponseSubagents,
  useAssistantMessageText,
  useProject,
  useQuietThreadShell,
} from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { TurnUsagePill } from "./TurnUsagePopover";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { vcsEnvironment } from "../../state/vcs";

const NO_VCS_STATUS = Atom.make(AsyncResult.initial());

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const { isWorking } = use(TimelineRowActivityCtx);
  const gt = useGT();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const hasRawProposedPlanTag = /<\/?proposed_plan\b/iu.test(text);
  const sanitizedText = sanitizeAssistantMessageForProposedPlanDisplay(text, {
    hasProposedPlanCard:
      (hasRawProposedPlanTag || row.attachedProposedPlan !== undefined) && !row.message.streaming,
    streaming: Boolean(row.message.streaming),
  });
  const messageText =
    sanitizedText ||
    (row.message.streaming ||
    row.suppressEmptyResponse ||
    hasRawProposedPlanTag ||
    row.attachedProposedPlan !== undefined
      ? ""
      : gt("(empty response)"));

  const runId = row.projectedItem?.item.runId ?? row.assistantTurnDiffSummary?.runId ?? null;
  const matchedRun = runId ? ctx.runs.find((run) => run.id === runId) : undefined;
  const explicitWalkthrough = extractWalkthroughMarkdownFromText(text);
  const isPlanExecutionTurn =
    Boolean(matchedRun?.sourcePlanRef?.planId) || row.isPlanExecutionTurn === true;
  const walkthroughMarkdown = !row.message.streaming
    ? (row.attachedWalkthroughMarkdown ??
      explicitWalkthrough ??
      (isPlanExecutionTurn &&
      row.attachedProposedPlan === undefined &&
      (row.assistantTurnDiffSummary !== undefined || row.showAssistantMeta) &&
      sanitizedText.trim().length > 0
        ? sanitizedText.trim()
        : null))
    : null;
  const attachedPlan = row.attachedProposedPlan;
  const attachedPlanImplemented =
    attachedPlan !== undefined &&
    (attachedPlan.status === "completed" ||
      ctx.runs.some(
        (run) => run.status !== "rolled_back" && run.sourcePlanRef?.planId === attachedPlan.id,
      ));

  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5">
        <MessageAuthorHeading>Prismux</MessageAuthorHeading>
        {messageText ? (
          <div data-thread-find-text="true">
            <AssistantCitationSource
              messageId={row.message.id}
              {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
              itemKey={row.id}
              request={ctx.citationRequest}
              listRef={ctx.listRef}
            >
              <ChatMarkdown
                text={messageText}
                renderInsights
                cwd={ctx.markdownCwd}
                agentDirectories={() =>
                  ctx.threadRef && row.projectedItem
                    ? agentWorkingDirectories(readThreadTurnItems(ctx.threadRef), row.projectedItem)
                    : []
                }
                threadRef={ctx.threadRef ?? undefined}
                isStreaming={Boolean(row.message.streaming)}
                lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
                skills={ctx.skills}
                headingLevelOffset={MESSAGE_HEADING_LEVEL}
                onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                onRunShellCommand={ctx.onRunShellCommand}
                onImageExpand={ctx.onImageExpand}
              />
            </AssistantCitationSource>
          </div>
        ) : null}
        {attachedPlan !== undefined ? (
          <div className="mt-[var(--gap-artifact)]">
            <ProposedPlanCard
              planId={attachedPlan.id}
              planMarkdown={attachedPlan.planMarkdown}
              environmentId={ctx.activeThreadEnvironmentId}
              threadRef={ctx.threadRef ?? undefined}
              cwd={ctx.markdownCwd}
              workspaceRoot={ctx.workspaceRoot}
              findActive={ctx.findActive}
              isImplemented={attachedPlanImplemented}
              isExecuting={ctx.executingPlanId === attachedPlan.id}
              isWorking={isWorking}
              canExecute={ctx.canOperateThread}
              onExecutePlan={
                ctx.onExecuteProposedPlan
                  ? () =>
                      ctx.onExecuteProposedPlan?.({
                        id: attachedPlan.id,
                        status: attachedPlan.status,
                        planMarkdown: attachedPlan.planMarkdown,
                      })
                  : undefined
              }
              onOpenInSidebar={
                ctx.onOpenProposedPlanInSidebar
                  ? () =>
                      ctx.onOpenProposedPlanInSidebar?.({
                        id: attachedPlan.id,
                        planMarkdown: attachedPlan.planMarkdown,
                      })
                  : undefined
              }
            />
          </div>
        ) : null}
        {walkthroughMarkdown !== null ? (
          <div className="mt-[var(--gap-artifact)]">
            <WalkthroughCard
              markdown={walkthroughMarkdown}
              onOpenInSidebar={
                ctx.onOpenWalkthroughInSidebar
                  ? () =>
                      ctx.onOpenWalkthroughInSidebar?.({
                        title: gt("Walkthrough"),
                        markdown: walkthroughMarkdown,
                      })
                  : undefined
              }
            />
          </div>
        ) : null}
        {ctx.onOpenTurnDiff ? (
          <AssistantChangedFilesSection
            turnSummary={row.assistantTurnDiffSummary}
            routeThreadKey={ctx.routeThreadKey}
            resolvedTheme={ctx.resolvedTheme}
            onOpenTurnDiff={ctx.onOpenTurnDiff}
          />
        ) : null}
        {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-[var(--gap-attached)] flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {row.showAssistantMeta ? (
          <AssistantMessageMeta
            className="mt-[var(--gap-attached)]"
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
          />
        ) : null}
      </div>
    </>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>Prismux</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
                () => setBusy(false),
              );
            }}
            aria-label={gt("Fork from this response")}
            className="pmx-action-icon-btn"
          />
        }
      >
        <GitForkIcon className={cn("size-3.5", busy && "animate-pulse")} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Fork from this response</T>
      </TooltipPopup>
    </Tooltip>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();
  const runId = projectedItem?.item.runId ?? message.runId ?? null;
  const turnUsage = !message.streaming && runId ? ctx.turnUsageByRunId?.get(runId) : undefined;
  const keepVisible = alwaysVisible || turnUsage !== undefined;

  return (
    <div
      data-message-actions="assistant"
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200",
        keepVisible
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <div className="pmx-message-actions">
        <AssistantCopyButton
          message={message}
          showCopyButton={showCopyButton}
          streaming={copyStreaming}
        />
        {projectedItem?.item.type === "assistant_message" ? (
          <AssistantForkButton projectedItem={projectedItem} />
        ) : null}
        {!message.streaming && projectedItem ? (
          <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
        ) : null}
      </div>
      {turnUsage ? <TurnUsagePill usage={turnUsage} locale={ctx.locale} /> : null}
      {!message.streaming && (
        <Tooltip>
          <TooltipTrigger render={<p className="text-muted-foreground text-xs tabular-nums" />}>
            {formatDayAwareTimestamp(
              message.updatedAt,
              ctx.timestampFormat,
              undefined,
              undefined,
              m,
            )}
          </TooltipTrigger>
          <TooltipPopup>
            {formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
          </TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = () => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={reply}
            aria-label={gt("Reply to this response")}
            className="pmx-action-icon-btn"
          />
        }
      >
        <ReplyIcon className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Reply to this response</T>
      </TooltipPopup>
    </Tooltip>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return (
    <MessageCopyButton
      text={assistantCopyState.text ?? ""}
      variant="ghost"
      className="pmx-action-icon-btn"
    />
  );
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { isWorking } = use(TimelineRowActivityCtx);
  const { proposedPlan } = row;
  const isImplemented =
    proposedPlan.status === "completed" ||
    ctx.runs.some((run) => {
      const maybeRun = run as {
        readonly status?: string;
        readonly sourcePlanRef?: { readonly planId?: string };
      };
      return (
        maybeRun.status !== "rolled_back" && maybeRun.sourcePlanRef?.planId === proposedPlan.id
      );
    });

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planId={proposedPlan.id}
        planMarkdown={proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        isImplemented={isImplemented}
        isExecuting={ctx.executingPlanId === proposedPlan.id}
        isWorking={isWorking}
        canExecute={ctx.canOperateThread}
        onExecutePlan={
          ctx.onExecuteProposedPlan
            ? () =>
                ctx.onExecuteProposedPlan?.({
                  id: proposedPlan.id,
                  status: proposedPlan.status,
                  planMarkdown: proposedPlan.planMarkdown,
                })
            : undefined
        }
        onOpenInSidebar={
          ctx.onOpenProposedPlanInSidebar
            ? () =>
                ctx.onOpenProposedPlanInSidebar?.({
                  id: proposedPlan.id,
                  planMarkdown: proposedPlan.planMarkdown,
                })
            : undefined
        }
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="min-w-0 px-1">
      <HtmlRenderFrame
        key={row.htmlRender.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        htmlRender={row.htmlRender}
        threadRef={ctx.threadRef ?? undefined}
        onFullscreenChange={onFullscreenChange}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}

/** Subscribes directly to the UI state store for expand/collapse state,
 *  so toggling re-renders only this component — not the entire list. */
const AssistantChangedFilesSection = memo(function AssistantChangedFilesSection({
  turnSummary,
  routeThreadKey,
  resolvedTheme,
  onOpenTurnDiff,
}: {
  turnSummary: TurnDiffSummary | undefined;
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  displayThreadKey?: string;
  onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}) {
  if (!turnSummary) return null;
  const checkpointFiles = turnSummary.files;
  if (!turnHasChanges(turnSummary)) return null;

  return (
    <AssistantChangedFilesSectionInner
      turnSummary={turnSummary}
      checkpointFiles={checkpointFiles}
      routeThreadKey={routeThreadKey}
      resolvedTheme={resolvedTheme}
      onOpenTurnDiff={onOpenTurnDiff}
    />
  );
});

function AssistantChangedFilesSectionInner({
  turnSummary,
  checkpointFiles,
  routeThreadKey,
  resolvedTheme,
  onOpenTurnDiff,
}: {
  turnSummary: TurnDiffSummary;
  checkpointFiles: TurnDiffSummary["files"];
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  displayThreadKey?: string;
  onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}) {
  const ctx = use(TimelineRowCtx);
  const activity = use(TimelineRowActivityCtx);
  const gt = useGT();
  const persistedExpanded = useUiStateStore(
    (store) => store.threadChangedFilesExpandedById[routeThreadKey]?.[turnSummary.runId],
  );
  const setExpanded = useUiStateStore((store) => store.setThreadChangedFilesExpanded);
  const allDirectoriesExpanded = persistedExpanded ?? false;

  const isLatestRun = activity.latestRunId === null || activity.latestRunId === turnSummary.runId;
  const [manualCardToggle, setManualCardToggle] = useState<{
    readonly isLatestRun: boolean;
    readonly collapsed: boolean;
  } | null>(null);
  const cardCollapsed = resolveChangedFilesCardCollapsed({
    isLatestRun,
    manualToggle: manualCardToggle,
  });

  const thread = useQuietThreadShell(ctx.threadRef);
  const activeProject = useProject(
    thread && thread.projectId
      ? { environmentId: thread.environmentId, projectId: thread.projectId }
      : null,
  );
  const onFileContextMenu = useFileContextMenuHandler(ctx.activeThreadEnvironmentId);
  const repositoryRoot = useAtomValue(
    ctx.workspaceRoot
      ? vcsEnvironment.status({
          environmentId: ctx.activeThreadEnvironmentId,
          input: { cwd: ctx.workspaceRoot },
        })
      : NO_VCS_STATUS,
    (status) => AsyncResult.getOrElse(status, () => null)?.workingTree.rootPath,
  );
  const repositories = turnSummary.repositories;
  const rootGroupName = activeProject?.title ?? gt("Project folder");
  const groups: ReadonlyArray<ChangedFilesGroup> | undefined =
    repositories === undefined
      ? undefined
      : [
          ...(checkpointFiles.length === 0
            ? []
            : [
                {
                  key: ".",
                  name: rootGroupName,
                  files: checkpointFiles,
                  totals: checkpointFileTotals(turnSummary),
                  relativePath: "",
                },
              ]),
          ...repositories.map((repository) => ({
            key: repository.scopeId,
            name: repository.name,
            files: repository.files,
            totals: changedFileTotals(repository),
            relativePath: repository.relativePath,
            ...(repository.baselineMissing
              ? { note: gt("This turn's changes in this repository cannot be listed.") }
              : {}),
          })),
        ];
  const repositoryCwdByGroupKey = new Map(
    repositories?.map((repository) => [repository.scopeId as string, repository.cwd]),
  );

  return (
    <div className="mt-[var(--gap-artifact)]">
      <ChangedFilesCard
        runId={turnSummary.runId}
        files={checkpointFiles}
        totals={turnChanges(turnSummary).totals}
        groups={groups}
        allDirectoriesExpanded={allDirectoriesExpanded}
        cardCollapsed={cardCollapsed}
        resolvedTheme={resolvedTheme}
        onToggleCardCollapsed={() =>
          setManualCardToggle({
            isLatestRun,
            collapsed: !cardCollapsed,
          })
        }
        onToggleAllDirectories={() =>
          setExpanded(routeThreadKey, turnSummary.runId, !allDirectoriesExpanded)
        }
        onOpenTurnDiff={onOpenTurnDiff}
        onFileContextMenu={(filePath, event, group) => {
          const repositoryCwd = group && repositoryCwdByGroupKey.get(group.key);
          onFileContextMenu(
            repositoryCwd === undefined
              ? {
                  environmentId: ctx.activeThreadEnvironmentId,
                  filePath,
                  workspaceRoot: ctx.workspaceRoot,
                  repositoryRoot:
                    repositoryRoot ??
                    (thread?.worktreePath == null
                      ? activeProject?.repositoryIdentity?.rootPath
                      : undefined),
                }
              : {
                  environmentId: ctx.activeThreadEnvironmentId,
                  filePath,
                  workspaceRoot: repositoryCwd,
                },
            event,
          );
        }}
      />
    </div>
  );
}
