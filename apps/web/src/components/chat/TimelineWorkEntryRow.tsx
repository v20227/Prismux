import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";
import {
  getQuestionAnswerPreview,
  getQuestionAnswerText,
  getQuestionTextPreview,
  hasQuestionAnswer,
} from "@prismux/client-runtime/work-log/user-input";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  ThreadId,
} from "@prismux/core-contracts";
import { scopeThreadRef } from "@prismux/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { notificationChildThreadId } from "@prismux/client-runtime/state/thread-execution";
import {
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  toolGroupAction,
  workEntryViewedImagePath,
} from "@prismux/client-runtime/work-log/presentation";
import { prismuxToolResultIndicatesFailure } from "@prismux/client-runtime/prismuxToolSummary";
import { formatPrismuxMcpToolDisplayName } from "@prismux/core-shared/prismuxMcpToolPresentation";
import {
  isJsonToolText,
  toolCallLines,
  turnItemDetailRevision,
  turnItemHasDetail,
  turnItemNeedsDetailFetch,
  turnItemOutputImages,
  turnItemOutputText,
} from "@prismux/client-runtime/work-log/item-detail";
import { formatDiffCount } from "@prismux/client-runtime/diff-count";
import { claudeSkillInvocation, isJavaScriptReplTool } from "@prismux/core-shared/toolActivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  memo,
  Suspense,
  use,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  workEntryDisplayIndicatesToolFailure,
  workEntrySignalsSevereFailure,
  workLogEntryIsToolLike,
} from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { ChatMarkdownAssetImage } from "./ChatMarkdownMedia";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { workGroupImageGallery } from "./markdownImageGallery";
import { McpSignInAction } from "./McpSignInAction";
import * as DateTime from "effect/DateTime";
import {
  AtomIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CopyIcon,
  FileDiffIcon,
  FileTextIcon,
  LanguagesIcon,
  Loader2Icon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useAssetUrls } from "../../assets/assetUrls";
import { useClientSettings } from "../../hooks/useSettings";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { observeResize } from "../../lib/observeResize";
import { resolveDiffThemeName } from "../../lib/diffThemeNames";
import { getLazySyntaxHighlighterPromise as getSyntaxHighlighterPromise } from "../../lib/lazySyntaxHighlighting";
import { useThreadShell } from "../../state/entities";
import { useTurnItemDetail } from "../../state/queries";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import {
  threadReadTargetId,
  threadReadTargetTitle,
  workEntryDisplayLabel,
  workEntryReadOutput,
} from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "~/i18n/messages";
import { LocalizedErrorCard } from "../../prismux/LocalizedErrorCard";
import {
  readLastActiveReasoningTranslationProvider,
  shouldSkipReasoningTranslation,
  useReasoningTranslation,
} from "../../prismux/reasoningTranslation";

function resumeReasoningTranslationProvider(
  provider: NonNullable<ReturnType<typeof readLastActiveReasoningTranslationProvider>>,
): void {
  void import("../../hooks/useSettings")
    .then((mod) =>
      mod.persistClientSettingsPatch?.({
        reasoningTranslationProvider: provider,
      }),
    )
    .catch(() => undefined);
}
import {
  ReasoningTranslationBody,
  type ReasoningDisplayFormat,
} from "../../prismux/ReasoningTranslationBody";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { useOpenLink } from "../../browser/useOpenLink";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { AgyTodoChecklist } from "./AgyTodoChecklist";
import {
  extractTodoChecklistFromTurnItem,
  extractTodoChecklistFromWorkEntry,
} from "./AgyTodoChecklist.logic";
import { CommandOutputPanel, useCommandOutputStreaming } from "./CommandOutputPanel";
import { DshSearchBlock, DshWebBlock } from "./DshSearchBlocks";
import {
  isSearchTurnItem,
  isSearchWorkEntry,
  isWebTurnItem,
  isWebWorkEntry,
  normalizeSearchWorkEntry,
  normalizeWebWorkEntry,
} from "./DshSearchBlocks.logic";
import { SubagentNotificationLink } from "./V2LifecycleRow";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  useInitialOutputReady,
  type TimelineRow,
  type TimelineWorkEntry,
  type TurnItemSource,
} from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import {
  isWideToolActivityIcon,
  toolIconAcceptsTint,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  workEntryRawCommand,
  buildToolCallExpandedBody,
  workEntryIconName,
} from "./TimelineWorkEntryRow.logic";
import {
  extractContextInjectionData,
  extractReadLineRangeLabel,
  extractReasoningSummaryLine,
  extractSkillStepData,
  extractWorkStepCollapsedPreview,
  formatFileChangeAction,
  formatWorkStepElapsedMs,
  getWorkStepCardCopy,
  localizeWorkStepLabel,
  parseCompactDiffPreview,
  resolveWorkEntryElapsedMs,
  splitDisplayFilePath,
  splitWorkStepAccentLead,
  stripShellCommandWrapper,
  type FileChangeActionKind,
} from "./dshWorkSteps.logic";
import { ContextInjectionRow } from "./ContextInjectionRow";
import { SkillStepRow } from "./SkillStepRow";
import { SubagentStepRow } from "./SubagentStepRow";
import { DshDisclosureLeadingSlot, SmoothDisclosure } from "./TimelineDisclosurePrimitives";

export { DshDisclosureLeadingSlot, SmoothDisclosure };
import type { ToolCallDiffTarget } from "../../diffPanelStore";

const FROSTED_STEP_CARD_CLASS =
  "pmx-step-card mt-1 mb-1 ml-1 overflow-hidden rounded-xl text-foreground shadow-xs";

const REASONING_FORMAT_TOOLTIPS = {
  switchToPlain: msg("Switch to plain text mode", {
    $context: "reasoning display format tooltip",
  }),
  switchToMarkdown: msg("Switch back to rich Markdown mode", {
    $context: "reasoning display format tooltip",
  }),
} as const;

function getInlineStepCopy(locale: string | undefined) {
  const zh = !locale || locale.toLowerCase().startsWith("zh");
  return {
    plainTextMode: zh ? "文本模式" : "Plain text",
    markdownMode: zh ? "富文本" : "Markdown",
    copy: zh ? "复制" : "Copy",
    copied: zh ? "已复制" : "Copied",
    runCommand: zh ? "运行命令" : "Run command",
    exitCode: (code: number) => (zh ? `退出码 ${code}` : `Exit ${code}`),
    reasoningLive: zh ? "正在思考" : "Thinking",
    reasoningDone: zh ? "思考" : "Thought",
  };
}

const STEP_MONO_CLASS =
  "font-mono text-(length:--font-size-code,var(--text-2xs)) leading-relaxed whitespace-pre-wrap break-words select-text";

const DEFAULT_OUTPUT_PREVIEW_LINES = 20;
const DEFAULT_DIFF_PREVIEW_LINES = 24;
const COMMAND_OUTPUT_PREVIEW_LINES = 80;
const COMMAND_OUTPUT_TRUNCATE_THRESHOLD_LINES = 120;
const SYNTAX_HIGHLIGHT_MAX_CHARS = 12_000;
const SYNTAX_HIGHLIGHT_MAX_LINES = 250;

export function useThreadReadTarget(entry: TimelineWorkEntry, environmentId: EnvironmentId) {
  const rawThreadId = threadReadTargetId(entry);
  const threadId = rawThreadId === null ? null : ThreadId.make(rawThreadId);
  const shell = useThreadShell(threadId ? scopeThreadRef(environmentId, threadId) : null);
  const title = threadReadTargetTitle(shell);
  return threadId && title ? { threadId, title } : null;
}

const THREAD_READ_STATUSES = ["inProgress", "completed", "failed", "declined", "stopped"] as const;
type ThreadReadStatus = (typeof THREAD_READ_STATUSES)[number];

// The label arrives resolved (or still English), so its status is found by resolving each one.
function threadReadStatus(
  label: string,
  entry: TimelineWorkEntry,
  resolve: MessageResolver,
): ThreadReadStatus | null {
  const payload = entry.structuredPayload;
  if (payload?.type !== "dynamic_tool") return null;
  if (prismuxToolResultIndicatesFailure(payload.output)) return "failed";
  for (const resolver of [resolve, undefined]) {
    for (const status of THREAD_READ_STATUSES) {
      const presentation = resolveWorkEntryToolPresentation(
        { ...entry, toolLifecycleStatus: status },
        undefined,
        resolver,
      );
      if (presentation?.displayName === label) return status;
    }
  }
  return null;
}

export function threadReadLabel(
  label: string,
  entry: TimelineWorkEntry,
  target: ReturnType<typeof useThreadReadTarget>,
  resolve: MessageResolver,
) {
  const status = target && threadReadStatus(label, entry, resolve);
  if (!target || !status) return null;
  return {
    ...target,
    status,
    text: resolve(
      msg(
        "{status, select, inProgress {Reading thread “{title}”} completed {Read thread “{title}”} failed {Failed to read thread “{title}”} declined {Declined to read thread “{title}”} stopped {Stopped reading thread “{title}”} other {Reading thread “{title}”}}",
        { status, title: target.title },
      ),
    ),
  };
}

export function ThreadReadLabel({
  label,
  environmentId,
  linked,
}: {
  label: NonNullable<ReturnType<typeof threadReadLabel>>;
  environmentId: EnvironmentId;
  linked: boolean;
}) {
  const title = linked ? (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId, threadId: label.threadId }}
      className="min-w-0 truncate rounded-sm text-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
      onClick={stopRowToggle}
      onKeyDown={stopRowToggle}
    >
      {label.title}
    </Link>
  ) : (
    <span className="min-w-0 truncate">{label.title}</span>
  );
  return (
    <span className="flex min-w-0">
      {label.status === "completed" ? (
        <T>
          <span className="shrink-0">Read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "failed" ? (
        <T>
          <span className="shrink-0">Failed to read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "declined" ? (
        <T>
          <span className="shrink-0">Declined to read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "stopped" ? (
        <T>
          <span className="shrink-0">Stopped reading thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : (
        <T>
          <span className="shrink-0">Reading thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      )}
    </span>
  );
}

const stopRowToggle = (e: { stopPropagation: () => void }) => e.stopPropagation();

function useCopyTextButton() {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const copy = (text: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, 1500);
  };
  return { copied, copy };
}

function StepCopyButton({
  text,
  label,
  copiedLabel,
}: {
  readonly text: string;
  readonly label: string;
  readonly copiedLabel: string;
}) {
  const { copied, copy } = useCopyTextButton();
  return (
    <button
      type="button"
      data-copied={copied ? "true" : undefined}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        copy(text);
      }}
      aria-label={copied ? copiedLabel : label}
      className="pmx-step-copy-btn inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/50 bg-background/70 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 [[data-pmx-glass='1']_&]:border-foreground/15 [[data-pmx-glass='1']_&]:bg-card/65"
    >
      {copied ? (
        <CheckIcon aria-hidden="true" className="size-3 shrink-0" />
      ) : (
        <CopyIcon aria-hidden="true" className="size-3 shrink-0" />
      )}
      <span>{copied ? copiedLabel : label}</span>
    </button>
  );
}

const SyntaxTokens = memo(function SyntaxTokens({
  text,
  language,
}: {
  readonly text: string;
  readonly language: "json" | "typescript" | "html";
}) {
  const resolvedTheme = useRenderedAppearance();
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const themeName = resolveDiffThemeName(resolvedTheme);
  const rendered = useMemo(() => {
    const { tokens } = highlighter.codeToTokens(text, {
      lang: language,
      theme: themeName,
    });
    return tokens.flatMap((line, lineIndex) => [
      lineIndex > 0 ? "\n" : "",
      ...line.map((token) => (
        <span key={token.offset} style={{ color: token.color }}>
          {token.content}
        </span>
      )),
    ]);
  }, [highlighter, language, text, themeName]);
  return rendered;
});

const ExpandableCodeBlock = memo(function ExpandableCodeBlock({
  text,
  highlightJson = false,
  language,
  maxPreviewLines = DEFAULT_OUTPUT_PREVIEW_LINES,
  locale,
}: {
  readonly text: string;
  readonly highlightJson?: boolean;
  readonly language?: "json" | "typescript" | "html";
  readonly maxPreviewLines?: number;
  readonly locale?: string | undefined;
}) {
  const [showAll, setShowAll] = useState(false);
  const copy = getWorkStepCardCopy(locale);
  const { allLineCount, isLong, visibleText, visibleLineCount } = useMemo(() => {
    const lines = text.split(/\r?\n/u);
    const long = lines.length > maxPreviewLines;
    const shown = long && !showAll ? lines.slice(0, maxPreviewLines).join("\n") : text;
    return {
      allLineCount: lines.length,
      isLong: long,
      visibleText: shown,
      visibleLineCount: long && !showAll ? maxPreviewLines : lines.length,
    };
  }, [maxPreviewLines, showAll, text]);
  const deferredVisibleText = useDeferredValue(visibleText);
  const canHighlight =
    deferredVisibleText.length <= SYNTAX_HIGHLIGHT_MAX_CHARS &&
    visibleLineCount <= SYNTAX_HIGHLIGHT_MAX_LINES;
  const activeLanguage = useMemo(() => {
    if (!canHighlight) return undefined;
    if (language) return language;
    if (!isLong && highlightJson && isJsonToolText(deferredVisibleText)) return "json" as const;
    return undefined;
  }, [canHighlight, deferredVisibleText, highlightJson, isLong, language]);

  return (
    <div className="space-y-1.5">
      <pre className={cn("max-h-56 overflow-auto text-foreground/90", STEP_MONO_CLASS)}>
        {activeLanguage ? (
          <RenderErrorBoundary fallback={visibleText}>
            <Suspense fallback={visibleText}>
              <SyntaxTokens text={deferredVisibleText} language={activeLanguage} />
            </Suspense>
          </RenderErrorBoundary>
        ) : (
          visibleText
        )}
      </pre>
      {isLong ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setShowAll((prev) => !prev);
          }}
          className="cursor-pointer text-2xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
        >
          {showAll
            ? copy.showLessOutput
            : `${copy.showAllPrefix}${allLineCount}${copy.linesSuffix}`}
        </button>
      ) : null}
    </div>
  );
});

function fileChangeActionPillClass(kind: FileChangeActionKind): string {
  switch (kind) {
    case "add":
      return "border-success/35 bg-success/12 text-success-foreground";
    case "delete":
      return "border-destructive/35 bg-destructive/12 text-destructive";
    case "rename":
      return "border-warning/35 bg-warning/12 text-warning-foreground";
    case "edit":
      return "border-primary/35 bg-primary/14 text-primary";
  }
}

export function ReasoningTraceContent({
  entries,
  renderMode = "markdown",
  onToggleRenderMode,
  embedded = false,
  showQuickToggle = true,
}: {
  entries: ReadonlyArray<TimelineWorkEntry>;
  renderMode?: ReasoningDisplayFormat | undefined;
  onToggleRenderMode?: (() => void) | undefined;
  embedded?: boolean | undefined;
  showQuickToggle?: boolean | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const { isWorking, latestRunId } = use(TimelineRowActivityCtx);
  const isStreaming = (entry: TimelineWorkEntry) =>
    isWorking && entry.runId === latestRunId && entry.toolLifecycleStatus === "inProgress";
  const renderSettingsLink = ({
    target,
    label,
    className,
    dataSlot,
  }: {
    readonly target: "reasoning" | "waiver";
    readonly label: ReactNode;
    readonly className: string;
    readonly dataSlot: string;
  }) => (
    <Link
      to={target === "waiver" ? "/settings/providers" : "/settings/chat"}
      hash={target === "waiver" ? "subscription-risk-waiver" : "reasoning-translation"}
      data-slot={dataSlot}
      className={className}
      onClick={stopRowToggle}
    >
      {label}
    </Link>
  );
  return (
    <div
      data-reasoning-trace-content="true"
      data-render-mode={renderMode}
      className={cn(
        "flex min-w-0 flex-col text-xs leading-relaxed text-foreground/92 select-text",
        embedded ? "gap-0" : "gap-2.5",
      )}
    >
      {entries.map((entry) => {
        const streaming = isStreaming(entry);
        return (
          <ReasoningTranslationBody
            key={entry.id}
            text={entry.detail ?? ""}
            running={streaming}
            renderMode={renderMode}
            onToggleRenderMode={onToggleRenderMode}
            embedded={embedded}
            showQuickToggle={showQuickToggle}
            renderSettingsLink={renderSettingsLink}
            renderContent={(displayText) => (
              <ChatMarkdown
                className="text-foreground/92"
                text={displayText}
                cwd={ctx.markdownCwd}
                threadRef={ctx.threadRef ?? undefined}
                skills={ctx.skills}
                isStreaming={streaming}
                headingLevelOffset={MESSAGE_HEADING_LEVEL}
                onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                onImageExpand={ctx.onImageExpand}
                lineBreaks
              />
            )}
          />
        );
      })}
    </div>
  );
}

function DshReasoningWorkEntryRow({
  workEntry,
  expanded,
  isReasoningLive,
  settledReasoningPreview,
  reasoningTitleLabel,
  canExpandProjectedItem,
  detailsId,
  labelRef,
  toggleExpanded,
  handleRowKeyDown,
  stopRowToggle,
  locale,
}: {
  readonly workEntry: TimelineWorkEntry;
  readonly expanded: boolean;
  readonly isReasoningLive: boolean;
  readonly settledReasoningPreview: boolean;
  readonly reasoningTitleLabel: string;
  readonly canExpandProjectedItem: boolean;
  readonly detailsId: string;
  readonly labelRef: React.RefObject<HTMLSpanElement | null>;
  readonly toggleExpanded: () => void;
  readonly handleRowKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  readonly stopRowToggle: (e: { stopPropagation: () => void }) => void;
  readonly locale?: string | undefined;
}) {
  const [showRawText, setShowRawText] = useState(false);
  const { copied, copy: copyReasoning } = useCopyTextButton();
  const gt = useGT();
  const messages = useMessages();
  const inlineCopy = getInlineStepCopy(locale);
  const rawDetail = workEntry.detail ?? "";
  const renderMode: ReasoningDisplayFormat = showRawText ? "plain" : "markdown";
  const translationProvider = useClientSettings(
    (settings) => settings.reasoningTranslationProvider,
  );
  const previewTranslation = useReasoningTranslation({
    text: rawDetail,
    running: isReasoningLive,
    enabled: !expanded,
  });
  const isTranslationActive =
    translationProvider !== "off" && !shouldSkipReasoningTranslation(rawDetail);
  const canShowOffQuickTranslate =
    translationProvider === "off" && !shouldSkipReasoningTranslation(rawDetail);
  const lastActiveProvider = canShowOffQuickTranslate
    ? readLastActiveReasoningTranslationProvider()
    : null;
  const previewSourceText =
    previewTranslation.enabled && previewTranslation.translatedFragmentCount > 0
      ? previewTranslation.displayText
      : workEntry.detail;
  const reasoningSummaryLine = extractReasoningSummaryLine(previewSourceText, {
    live: isReasoningLive,
    settledReasoningPreview,
  });
  const accessibleLabel = reasoningSummaryLine
    ? `${reasoningTitleLabel} · ${reasoningSummaryLine}`
    : reasoningTitleLabel;

  const toggleRenderMode = () => {
    setShowRawText((prev) => !prev);
  };

  return (
    <div
      data-work-entry-id={workEntry.id}
      data-v2-item-type={workEntry.projectedItem?.item.type}
      data-v2-item-visibility={workEntry.projectedItem?.visibility}
      data-reasoning-row="true"
      data-reasoning-expanded={String(expanded)}
      data-reasoning-surface={expanded ? "card" : "pill"}
      data-state={isReasoningLive ? "running" : "ok"}
      data-preview={!expanded && Boolean(reasoningSummaryLine) ? "true" : undefined}
      onClick={canExpandProjectedItem ? toggleExpanded : undefined}
      className={cn(
        "flex w-full min-w-0 flex-col",
        expanded
          ? "pmx-step-card pmx-reasoning-card my-1 rounded-xl text-foreground shadow-xs"
          : "pmx-reasoning-pill rounded-md",
      )}
    >
      <div
        data-disclosure-header="true"
        data-open={expanded ? "true" : undefined}
        className={cn(
          "flex min-w-0 items-center gap-2",
          expanded
            ? "pmx-reasoning-header pmx-hairline-b sticky top-0 z-10 px-3 py-1.5"
            : "bg-transparent",
        )}
      >
        <div
          data-disclosure-row="true"
          data-expandable={canExpandProjectedItem ? "true" : undefined}
          role={canExpandProjectedItem ? "button" : undefined}
          tabIndex={canExpandProjectedItem ? 0 : undefined}
          aria-label={canExpandProjectedItem ? accessibleLabel : undefined}
          aria-expanded={canExpandProjectedItem ? expanded : undefined}
          aria-controls={canExpandProjectedItem ? detailsId : undefined}
          onKeyDown={canExpandProjectedItem ? handleRowKeyDown : undefined}
          className={cn(
            "group/disclosure-row relative flex h-6 min-w-0 flex-1 items-center overflow-hidden rounded-md text-left text-muted-foreground transition-colors duration-200 ease-out select-none hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 motion-reduce:transition-none",
            expanded && "text-foreground/90",
            canExpandProjectedItem && "cursor-pointer",
          )}
        >
          <DshDisclosureLeadingSlot
            icon={
              <AtomIcon aria-hidden="true" strokeWidth={1.8} className="block size-3.5 shrink-0" />
            }
            expandable={canExpandProjectedItem}
            expanded={expanded}
            groupScope="disclosure-row"
            iconClassName="mr-1.5"
            iconStyle={{ color: "var(--pmx-accent-text)" }}
            liveDot={false}
          />
          <span
            ref={labelRef}
            className="flex min-w-0 flex-1 items-center overflow-hidden text-xs leading-6"
          >
            <span
              data-reasoning-title="true"
              data-step-accent-lead="true"
              className="shrink-0 font-medium transition-opacity"
              style={{ color: "var(--pmx-accent-text)" }}
            >
              {reasoningTitleLabel}
            </span>
            {!expanded && reasoningSummaryLine ? (
              <>
                <span
                  aria-hidden="true"
                  data-reasoning-separator="true"
                  className="mx-2 size-0.5 shrink-0 rounded-full bg-muted-foreground/60 [[data-pmx-glass='1']_&]:bg-foreground/45"
                />
                <span
                  data-reasoning-summary-preview="true"
                  data-streaming={isReasoningLive ? "true" : undefined}
                  className={cn(
                    "min-w-0 flex-1 overflow-hidden whitespace-nowrap text-xs leading-5 text-muted-foreground/80",
                    isReasoningLive &&
                      "live-tool-shine [mask-image:linear-gradient(to_right,black_calc(100%-48px),transparent)]",
                  )}
                >
                  <span
                    className={cn(
                      "block",
                      isReasoningLive
                        ? "overflow-visible text-clip"
                        : "overflow-hidden text-ellipsis",
                    )}
                  >
                    {reasoningSummaryLine}
                  </span>
                </span>
              </>
            ) : null}
          </span>
        </div>

        {expanded && !isTranslationActive && rawDetail.trim().length > 0 ? (
          <div
            data-reasoning-header-actions="true"
            onClick={stopRowToggle}
            onKeyDown={stopRowToggle}
            className="flex shrink-0 flex-wrap items-center gap-1.5"
          >
            {canShowOffQuickTranslate ? (
              lastActiveProvider ? (
                <button
                  type="button"
                  data-slot="reasoning-translation-quick-toggle"
                  data-quick-toggle-mode="resume"
                  onClick={(event) => {
                    event.stopPropagation();
                    resumeReasoningTranslationProvider(lastActiveProvider);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-transparent px-1.5 py-0.5 text-2xs font-medium text-foreground/78 transition-colors duration-150 hover:border-border/55 hover:bg-background/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 motion-reduce:transition-none [[data-pmx-glass='1']_&]:hover:border-foreground/18 [[data-pmx-glass='1']_&]:hover:bg-foreground/8"
                >
                  <LanguagesIcon className="size-3 shrink-0 text-primary/85" aria-hidden="true" />
                  <span>{gt("Translate reasoning")}</span>
                </button>
              ) : (
                <Link
                  to="/settings/chat"
                  hash="reasoning-translation"
                  data-slot="reasoning-translation-quick-toggle"
                  onClick={stopRowToggle}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-transparent px-1.5 py-0.5 text-2xs font-medium text-foreground/78 transition-colors duration-150 hover:border-border/55 hover:bg-background/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 motion-reduce:transition-none [[data-pmx-glass='1']_&]:hover:border-foreground/18 [[data-pmx-glass='1']_&]:hover:bg-foreground/8"
                >
                  <LanguagesIcon className="size-3 shrink-0 text-primary/85" aria-hidden="true" />
                  <span>{gt("Reasoning translation")}</span>
                </Link>
              )
            ) : null}

            <Tooltip>
              <TooltipTrigger
                data-slot="reasoning-render-mode-toggle"
                render={
                  <button
                    type="button"
                    data-slot="reasoning-render-mode-toggle"
                    data-reasoning-raw-toggle="true"
                    data-render-mode={renderMode}
                    aria-pressed={showRawText}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleRenderMode();
                    }}
                    className="pmx-reasoning-control-btn inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-2xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 motion-reduce:transition-none"
                  >
                    {showRawText ? (
                      <BookOpenIcon className="size-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <FileTextIcon className="size-3 shrink-0" aria-hidden="true" />
                    )}
                    <span>{showRawText ? inlineCopy.markdownMode : inlineCopy.plainTextMode}</span>
                  </button>
                }
              />
              <TooltipPopup side="top">
                {messages(
                  showRawText
                    ? REASONING_FORMAT_TOOLTIPS.switchToMarkdown
                    : REASONING_FORMAT_TOOLTIPS.switchToPlain,
                )}
              </TooltipPopup>
            </Tooltip>

            <button
              type="button"
              data-slot="reasoning-copy"
              data-copied={copied ? "true" : undefined}
              aria-label={copied ? inlineCopy.copied : inlineCopy.copy}
              onClick={(event) => {
                event.stopPropagation();
                copyReasoning(rawDetail);
              }}
              className="pmx-step-copy-btn inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-transparent px-1.5 py-0.5 text-2xs font-medium text-foreground/78 transition-colors duration-150 hover:border-border/55 hover:bg-background/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 motion-reduce:transition-none [[data-pmx-glass='1']_&]:hover:border-foreground/18 [[data-pmx-glass='1']_&]:hover:bg-foreground/8"
            >
              {copied ? (
                <CheckIcon className="size-2.5 shrink-0 text-primary" aria-hidden="true" />
              ) : (
                <CopyIcon className="size-2.5 shrink-0" aria-hidden="true" />
              )}
              <span>{copied ? inlineCopy.copied : inlineCopy.copy}</span>
            </button>
          </div>
        ) : null}
      </div>
      <SmoothDisclosure
        open={expanded}
        id={detailsId}
        onClick={stopRowToggle}
        onPointerDown={stopRowToggle}
      >
        <div
          data-reasoning-body="true"
          className="pmx-reasoning-body min-w-0 text-foreground/92 select-text"
        >
          <ReasoningTraceContent
            entries={[workEntry]}
            renderMode={renderMode}
            onToggleRenderMode={toggleRenderMode}
            embedded
            showQuickToggle={isTranslationActive}
          />
        </div>
      </SmoothDisclosure>
    </div>
  );
}

interface ResolvedDetailItem {
  readonly item: OrchestrationV2TurnItem;
  readonly outputText: string | null;
  readonly outputImages: ReturnType<typeof turnItemOutputImages>;
  readonly pending: boolean;
  readonly error: string | null;
  readonly empty: boolean;
}

function useResolvedTurnItemDetail(
  projectedItem: OrchestrationV2ProjectedTurnItem,
  environmentId: EnvironmentId,
  source: TurnItemSource | undefined,
  skip = false,
): ResolvedDetailItem {
  const gt = useGT();
  const wireItem = projectedItem.item;
  const needsFileChangeDiffFetch =
    wireItem.type === "file_change" &&
    wireItem.diffStr === undefined &&
    wireItem.oldStr === undefined &&
    wireItem.newStr === undefined;
  const fetches = !skip && (turnItemNeedsDetailFetch(wireItem) || needsFileChangeDiffFetch);
  const detail = useTurnItemDetail(
    fetches
      ? {
          environmentId,
          threadId: projectedItem.sourceThreadId,
          itemId: projectedItem.sourceItemId,
          revision: turnItemDetailRevision(wireItem),
        }
      : null,
    source?.detail,
  );
  const fetchedItem = detail.data?.item;
  const item = fetchedItem?.type === wireItem.type ? fetchedItem : wireItem;
  return {
    item,
    outputText: turnItemOutputText(item),
    outputImages: turnItemOutputImages(item),
    pending: item === wireItem && detail.isPending,
    error:
      item !== wireItem
        ? null
        : detail.data?.item === null
          ? needsFileChangeDiffFetch
            ? null
            : gt("Output is no longer available.")
          : detail.error
            ? String(detail.error)
            : null,
    empty: fetches && item !== wireItem,
  };
}

function resolveWorkspaceBasename(
  cwd: string | null | undefined,
  workspaceRoot: string | undefined,
): string {
  const candidate = (cwd?.trim() || workspaceRoot?.trim() || "")
    .replaceAll("\\", "/")
    .replace(/\/+$/u, "");
  if (!candidate) return "~";
  const parts = candidate.split("/").filter(Boolean);
  return parts.at(-1) ?? "~";
}

const CommandExecutionDetailCard = memo(function CommandExecutionDetailCard({
  rawCommand,
  cwd,
  workspaceRoot,
  exitCode,
  isRunning,
  isFailed,
  streamsOutput,
  projectedItem,
  environmentId,
  source,
  outputText,
  pending,
  error,
  empty,
  onInitialOutputReady,
  locale,
}: {
  readonly rawCommand: string;
  readonly cwd?: string | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly exitCode?: number | undefined;
  readonly isRunning: boolean;
  readonly isFailed: boolean;
  readonly elapsedLabel?: string | null | undefined;
  readonly streamsOutput: boolean;
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem | undefined;
  readonly environmentId: EnvironmentId;
  readonly source?: TurnItemSource | undefined;
  readonly outputText: string | null;
  readonly pending: boolean;
  readonly error: string | null;
  readonly empty: boolean;
  readonly onInitialOutputReady?: (() => void) | undefined;
  readonly locale?: string | undefined;
}) {
  const [showRawCommand, setShowRawCommand] = useState(false);
  const [showAllOutput, setShowAllOutput] = useState(false);
  const { copied, copy: copyText } = useCopyTextButton();
  const copy = getWorkStepCardCopy(locale);
  const inlineCopy = getInlineStepCopy(locale);
  const stripped = useMemo(() => stripShellCommandWrapper(rawCommand), [rawCommand]);
  const commandForDisplay = stripped.displayCommand || rawCommand.trim();
  const commandLines = useMemo(() => commandForDisplay.split(/\r?\n/u), [commandForDisplay]);
  const outputPreview = useMemo(() => {
    if (!outputText) return null;
    const lines = outputText.split(/\r?\n/u);
    const isLong = lines.length > COMMAND_OUTPUT_TRUNCATE_THRESHOLD_LINES;
    return {
      totalLines: lines.length,
      isLong,
      visibleText:
        isLong && !showAllOutput
          ? lines.slice(0, COMMAND_OUTPUT_PREVIEW_LINES).join("\n")
          : outputText,
    };
  }, [outputText, showAllOutput]);
  const workspaceBasename = resolveWorkspaceBasename(cwd, workspaceRoot);
  const stateDotKind: "ongoing" | "error" | "done" = isRunning
    ? "ongoing"
    : isFailed || (exitCode !== undefined && exitCode !== 0)
      ? "error"
      : "done";
  const hasOutputArea = Boolean(
    (streamsOutput && projectedItem) || outputText || pending || error || empty,
  );

  return (
    <div
      data-v2-item-inspector="command_execution"
      data-step-detail-card="command_execution"
      className="pmx-step-card my-1 ml-1 overflow-hidden rounded-2xl text-foreground shadow-xs"
    >
      {/* 1:1 Fig 4 Header: StateDot gutter + workspaceBasename + `$` multiline + sticky accent copy */}
      <div
        data-command-card-header="true"
        className={cn(
          "pmx-command-header relative overflow-y-auto py-2.25 pr-3.5 pl-7.5 font-mono text-xs leading-4.5 text-foreground select-text",
          hasOutputArea && "pmx-hairline-b",
        )}
      >
        <span
          aria-hidden="true"
          data-state-dot={stateDotKind}
          className="pmx-command-dot-gutter pointer-events-none absolute inline-flex items-center justify-center"
        >
          {stateDotKind === "ongoing" ? (
            <Loader2Icon
              className="size-3.5 animate-spin motion-reduce:animate-none"
              style={{ color: "var(--pmx-accent-text)" }}
            />
          ) : (
            <span
              className="pmx-command-dot rounded-full"
              style={{
                backgroundColor: stateDotKind === "error" ? "var(--destructive)" : "var(--success)",
              }}
            />
          )}
        </span>

        <div className="sticky top-0 z-10 float-right ml-2 flex items-center gap-2 pl-2">
          {stripped.wasWrapped ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setShowRawCommand((prev) => !prev);
              }}
              className="cursor-pointer rounded px-1 text-2xs leading-4.5 font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            >
              {showRawCommand ? copy.hideRawCommand : copy.rawCommand}
            </button>
          ) : null}
          <button
            type="button"
            data-command-copy-button="true"
            onClick={(event) => {
              event.stopPropagation();
              copyText(showRawCommand ? stripped.rawCommand : commandForDisplay);
            }}
            aria-label={copied ? copy.copied : inlineCopy.copy}
            className="cursor-pointer rounded px-1 text-xs leading-4.5 font-medium transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            style={{ color: "var(--pmx-accent-text)" }}
          >
            {copied ? copy.copied : inlineCopy.copy}
          </button>
        </div>

        <div className="min-w-0 whitespace-pre-wrap break-words">
          {commandLines.map((line, index) => (
            <div
              // oxlint-disable-next-line react/no-array-index-key -- command lines are immutable per rendered snapshot
              key={index}
            >
              {index === 0 ? (
                <span
                  data-command-workspace="true"
                  className="mr-2 select-none text-muted-foreground"
                >
                  {workspaceBasename}
                </span>
              ) : (
                <span
                  data-command-continuation-prompt="true"
                  className="mr-2 select-none text-muted-foreground"
                >
                  $
                </span>
              )}
              <span>{line}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Optional raw shell wrapper disclosure */}
      <SmoothDisclosure open={showRawCommand && stripped.wasWrapped}>
        <div className="pmx-hairline-b px-7.5 py-2 font-mono text-2xs leading-4.25 text-muted-foreground">
          <div className="mb-0.5 text-3xs font-medium uppercase tracking-wide">
            {copy.rawInvocation}
          </div>
          <code className="block whitespace-pre-wrap break-words select-text">
            {stripped.rawCommand}
          </code>
        </div>
      </SmoothDisclosure>

      {/* 1:1 Fig 4 Output region (224px max-height monospace output, zero redundant metadata bars) */}
      {hasOutputArea ? (
        <div
          data-command-card-output="true"
          className="pmx-command-output overflow-auto py-3 pr-3.5 pl-7.5 font-mono text-2xs leading-4.5 whitespace-pre-wrap break-words text-foreground select-text"
        >
          {streamsOutput && projectedItem ? (
            <CommandOutputPanel
              onInitialOutputReady={onInitialOutputReady}
              environmentId={environmentId}
              threadId={projectedItem.sourceThreadId}
              itemId={projectedItem.sourceItemId}
              source={source?.commandOutput}
            />
          ) : outputPreview ? (
            <div className="space-y-1.5">
              <pre className="m-0 font-mono text-2xs leading-4.5 whitespace-pre-wrap break-words text-foreground">
                {outputPreview.visibleText}
              </pre>
              {outputPreview.isLong ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setShowAllOutput((prev) => !prev);
                  }}
                  className="cursor-pointer text-2xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                >
                  {showAllOutput
                    ? copy.showLessOutput
                    : `${copy.showAllPrefix}${outputPreview.totalLines}${copy.linesSuffix}`}
                </button>
              ) : null}
            </div>
          ) : pending ? (
            <div className="italic text-muted-foreground">{copy.loadingOutput}</div>
          ) : error ? (
            <LocalizedErrorCard error={error} compact />
          ) : empty ? (
            <div className="italic text-muted-foreground">{copy.noOutput}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

const FileChangeDetailCard = memo(function FileChangeDetailCard({
  item,
  projectedItem,
  workspaceRoot,
  onOpenToolDiff,
  locale,
}: {
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly workspaceRoot?: string | undefined;
  readonly onOpenToolDiff?: ((target: ToolCallDiffTarget) => void) | undefined;
  readonly locale?: string | undefined;
}) {
  const [showAllDiff, setShowAllDiff] = useState(false);
  const copy = getWorkStepCardCopy(locale);
  const relativePath = formatWorkspaceRelativePath(item.fileName, workspaceRoot);
  const primaryOperation = item.changes?.[0]?.operation;
  const action = formatFileChangeAction(primaryOperation, locale);
  const parsedDiff = useMemo(
    () =>
      parseCompactDiffPreview({
        diffStr: item.diffStr,
        oldStr: item.oldStr,
        newStr: item.newStr,
      }),
    [item.diffStr, item.newStr, item.oldStr],
  );
  const additions = item.additions ?? parsedDiff?.additions;
  const deletions = item.deletions ?? parsedDiff?.deletions;
  const visibleDiffLines =
    parsedDiff && !showAllDiff
      ? parsedDiff.lines.slice(0, DEFAULT_DIFF_PREVIEW_LINES)
      : (parsedDiff?.lines ?? []);
  const hasMoreDiffLines =
    parsedDiff !== null && parsedDiff.totalLines > DEFAULT_DIFF_PREVIEW_LINES;

  return (
    <div
      data-v2-item-inspector="file_change"
      data-step-detail-card="file_change"
      className={FROSTED_STEP_CARD_CLASS}
    >
      {/* File summary header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/45 bg-muted/40 px-3 py-2 [[data-pmx-glass='1']_&]:border-foreground/12 [[data-pmx-glass='1']_&]:bg-foreground/5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span
            className={cn(
              "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-2xs font-medium leading-none",
              fileChangeActionPillClass(action.kind),
            )}
          >
            {action.label}
          </span>
          <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
            {relativePath}
          </span>
          {additions !== undefined || deletions !== undefined ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs font-medium tabular-nums">
              <span className="text-diff-addition-foreground">
                +{formatDiffCount(additions ?? 0)}
              </span>
              <span className="text-diff-deletion-foreground">
                -{formatDiffCount(deletions ?? 0)}
              </span>
            </span>
          ) : null}
        </div>
        {onOpenToolDiff ? (
          <Button
            size="xs"
            variant="outline"
            className="shrink-0"
            onClick={(event) => {
              event.stopPropagation();
              onOpenToolDiff({
                threadId: projectedItem.sourceThreadId,
                itemId: projectedItem.sourceItemId,
                revision: turnItemDetailRevision(item),
              });
            }}
          >
            <FileDiffIcon aria-hidden="true" className="size-3" />
            <T>Open diff</T>
          </Button>
        ) : null}
      </div>

      {/* Multi-file change list (if >1 file) */}
      {item.changes !== undefined && item.changes.length > 1 ? (
        <ul className="space-y-1 border-b border-border/35 px-3 py-2 font-mono text-xs [[data-pmx-glass='1']_&]:border-foreground/10">
          {item.changes.map((change) => {
            const changeAction = formatFileChangeAction(change.operation, locale);
            return (
              <li
                key={JSON.stringify([change.operation, change.oldPath, change.path])}
                className="flex flex-wrap items-center gap-1.5 text-foreground/85"
              >
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center rounded border px-1 py-0.5 text-3xs font-medium leading-none",
                    fileChangeActionPillClass(changeAction.kind),
                  )}
                >
                  {changeAction.label}
                </span>
                <span className="min-w-0 truncate">
                  {change.oldPath
                    ? `${formatWorkspaceRelativePath(change.oldPath, workspaceRoot)} → `
                    : ""}
                  {formatWorkspaceRelativePath(change.path, workspaceRoot)}
                </span>
                {change.fileType || change.mimeType ? (
                  <span className="text-2xs text-muted-foreground">
                    ({[change.fileType, change.mimeType].filter(Boolean).join(", ")})
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {/* Inline diff/patch preview */}
      {item.status === "failed" && item.diffStr?.trim() ? (
        <div className="px-3 py-2">
          <LocalizedErrorCard error={item.diffStr} compact />
        </div>
      ) : parsedDiff ? (
        <div className="py-1.5">
          <div className="max-h-72 overflow-auto font-mono text-(length:--font-size-code,var(--text-2xs)) leading-relaxed select-text">
            {visibleDiffLines.map((line, idx) => (
              <div
                // oxlint-disable-next-line react/no-array-index-key -- parsed diff snapshot is immutable per item revision
                key={idx}
                className={cn(
                  "flex min-w-0 px-3 py-px",
                  line.kind === "add" && "bg-diff-addition/12 text-diff-addition-foreground",
                  line.kind === "del" && "bg-diff-deletion/12 text-diff-deletion-foreground",
                  line.kind === "hunk" &&
                    "bg-muted/45 font-medium text-primary [[data-pmx-glass='1']_&]:bg-foreground/5",
                  line.kind === "meta" && "italic text-muted-foreground",
                  line.kind === "context" && "text-foreground/85",
                )}
              >
                <span
                  aria-hidden="true"
                  className="mr-2 w-8 shrink-0 select-none text-right tabular-nums text-muted-foreground/70"
                >
                  {line.kind === "add"
                    ? (line.newLine ?? "")
                    : line.kind === "del"
                      ? (line.oldLine ?? "")
                      : line.kind === "context"
                        ? (line.newLine ?? line.oldLine ?? "")
                        : ""}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "mr-1.5 w-3 shrink-0 select-none font-semibold",
                    line.kind === "add" && "text-diff-addition-foreground",
                    line.kind === "del" && "text-diff-deletion-foreground",
                  )}
                >
                  {line.kind === "hunk" ? "" : line.prefix}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{line.text}</span>
              </div>
            ))}
          </div>
          {hasMoreDiffLines ? (
            <div className="border-t border-border/35 px-3 pt-1.5 [[data-pmx-glass='1']_&]:border-foreground/10">
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setShowAllDiff((prev) => !prev);
                }}
                className="cursor-pointer text-2xs font-medium text-primary hover:underline"
              >
                {showAllDiff
                  ? copy.showLessPreview
                  : `${copy.showAllPrefix}${parsedDiff.totalLines}${copy.diffLinesSuffix}`}
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="px-3 py-2 text-xs text-muted-foreground">
          {`${action.label} ${relativePath}${onOpenToolDiff ? copy.openDiffNote : ""}`}
        </div>
      )}
    </div>
  );
});

const FrostedV2StepInspector = memo(function FrostedV2StepInspector({
  projectedItem,
  environmentId,
  cwd,
  workspaceRoot,
  onOpenToolDiff,
  onImageExpand,
  source,
  onInitialOutputReady,
  elapsedLabel,
  isRunning,
  isFailed,
  locale,
  toolDataCwd,
}: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly onOpenToolDiff?: ((target: ToolCallDiffTarget) => void) | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly source?: TurnItemSource | undefined;
  readonly onInitialOutputReady?: (() => void) | undefined;
  readonly elapsedLabel: string | null;
  readonly isRunning: boolean;
  readonly isFailed: boolean;
  readonly locale?: string | undefined;
  readonly toolDataCwd?: string | null | undefined;
}) {
  const gt = useGT();
  const openLink = useOpenLink({ environmentId, threadId: projectedItem.sourceThreadId });
  const [reasoningRenderMode, setReasoningRenderMode] =
    useState<ReasoningDisplayFormat>("markdown");
  const copy = getWorkStepCardCopy(locale);
  const environmentStreamsOutput = useCommandOutputStreaming(environmentId);
  const streamsOutput =
    (source === undefined ? environmentStreamsOutput : source.commandOutput !== undefined) &&
    projectedItem.item.type === "command_execution";
  const detail = useResolvedTurnItemDetail(projectedItem, environmentId, source, streamsOutput);
  const { item } = detail;
  useInitialOutputReady(streamsOutput || detail.pending, onInitialOutputReady);

  if (item.type === "command_execution") {
    return (
      <CommandExecutionDetailCard
        rawCommand={item.input}
        cwd={toolDataCwd}
        workspaceRoot={workspaceRoot}
        exitCode={item.exitCode}
        isRunning={isRunning}
        isFailed={isFailed}
        elapsedLabel={elapsedLabel}
        streamsOutput={streamsOutput}
        projectedItem={projectedItem}
        environmentId={environmentId}
        source={source}
        outputText={detail.outputText}
        pending={detail.pending}
        error={detail.error}
        empty={detail.empty}
        onInitialOutputReady={onInitialOutputReady}
        locale={locale}
      />
    );
  }

  if (item.type === "file_change") {
    return (
      <FileChangeDetailCard
        item={item}
        projectedItem={projectedItem}
        workspaceRoot={workspaceRoot}
        onOpenToolDiff={onOpenToolDiff}
        locale={locale}
      />
    );
  }

  if (item.type === "file_search" || isSearchTurnItem(item)) {
    if (detail.pending && !detail.outputText && item.type === "dynamic_tool") {
      return (
        <div
          data-v2-item-inspector="file_search"
          data-step-detail-card="file_search"
          className={cn(FROSTED_STEP_CARD_CLASS, "px-3 py-2 text-xs italic text-muted-foreground")}
        >
          {copy.loadingOutput}
        </div>
      );
    }
    if (detail.error && !detail.outputText) {
      return (
        <div
          data-v2-item-inspector="file_search"
          data-step-detail-card="file_search"
          className={cn(FROSTED_STEP_CARD_CLASS, "px-3 py-2")}
        >
          <LocalizedErrorCard error={detail.error} compact />
        </div>
      );
    }
    return (
      <DshSearchBlock
        item={item}
        workspaceRoot={workspaceRoot}
        outputText={detail.outputText ?? undefined}
      />
    );
  }

  if (item.type === "web_search" || isWebTurnItem(item)) {
    if (detail.pending && !detail.outputText && item.type === "dynamic_tool") {
      return (
        <div
          data-v2-item-inspector="web_search"
          data-step-detail-card="web_search"
          className={cn(FROSTED_STEP_CARD_CLASS, "px-3 py-2 text-xs italic text-muted-foreground")}
        >
          {copy.loadingOutput}
        </div>
      );
    }
    if (detail.error && !detail.outputText) {
      return (
        <div
          data-v2-item-inspector="web_search"
          data-step-detail-card="web_search"
          className={cn(FROSTED_STEP_CARD_CLASS, "px-3 py-2")}
        >
          <LocalizedErrorCard error={detail.error} compact />
        </div>
      );
    }
    return (
      <DshWebBlock
        item={item}
        outputText={detail.outputText ?? undefined}
        onOpenLink={(url, event) => {
          void openLink(url, { event });
        }}
        renderMarkdown={(md) => (
          <ChatMarkdown
            text={md}
            cwd={cwd}
            threadRef={{ environmentId, threadId: projectedItem.sourceThreadId }}
            lineBreaks
          />
        )}
      />
    );
  }

  if (
    item.type === "todo_list" ||
    (item.type === "dynamic_tool" && extractTodoChecklistFromTurnItem(item) !== null)
  ) {
    return <AgyTodoChecklist variant="inline" turnItem={item} defaultOpen />;
  }

  if (item.type === "dynamic_tool") {
    const call = toolCallLines({ args: item.input });
    const hasInputSection = Boolean(call.args || call.argsText);
    const hasOutputSection = Boolean(
      detail.outputImages.length > 0 ||
      detail.outputText ||
      detail.pending ||
      detail.error ||
      detail.empty,
    );
    return (
      <div
        data-v2-item-inspector="dynamic_tool"
        data-step-detail-card="dynamic_tool"
        data-dsh-io-card="true"
        className={FROSTED_STEP_CARD_CLASS}
      >
        {item.toolName || elapsedLabel ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/45 bg-muted/35 px-4 py-1.5 text-2xs [[data-pmx-glass='1']_&]:border-foreground/12 [[data-pmx-glass='1']_&]:bg-foreground/5">
            {item.toolName ? (
              <span className="font-mono font-medium text-foreground/90">
                {formatPrismuxMcpToolDisplayName(item.toolName)}
              </span>
            ) : (
              <span />
            )}
            {elapsedLabel ? (
              <span className="font-mono tabular-nums text-muted-foreground">{elapsedLabel}</span>
            ) : null}
          </div>
        ) : null}

        {hasInputSection ? (
          <div
            data-dsh-io-section="in"
            className="pmx-dsh-io-grid items-baseline gap-x-3.5 overflow-y-auto px-4 py-3"
          >
            <span className="sticky top-0 self-start font-mono text-2xs font-medium uppercase tracking-wide text-muted-foreground/80 select-none">
              {copy.ioIn}
            </span>
            <div className="min-w-0 space-y-1.5 text-xs">
              {call.args ? (
                call.args.map(([key, value]) => (
                  <div key={key} className="space-y-0.5">
                    <span className="inline-block rounded bg-muted/60 px-1.5 py-0.5 font-mono text-2xs font-medium text-muted-foreground [[data-pmx-glass='1']_&]:bg-foreground/10">
                      {key}
                    </span>
                    <div className="pl-1">
                      {key === "html" ? (
                        <ExpandableCodeBlock text={value} language="html" locale={locale} />
                      ) : key === "code" && isJavaScriptReplTool(item.toolName) ? (
                        <ExpandableCodeBlock text={value} language="typescript" locale={locale} />
                      ) : isJsonToolText(value) ? (
                        <ExpandableCodeBlock text={value} language="json" locale={locale} />
                      ) : (
                        <span className={cn("text-foreground/90", STEP_MONO_CLASS)}>{value}</span>
                      )}
                    </div>
                  </div>
                ))
              ) : call.argsText ? (
                <ExpandableCodeBlock text={call.argsText} highlightJson locale={locale} />
              ) : null}
            </div>
          </div>
        ) : null}

        {hasInputSection && hasOutputSection ? (
          <div data-dsh-io-divider="true" aria-hidden="true" className="pmx-hairline-divider" />
        ) : null}

        {hasOutputSection ? (
          <div
            data-dsh-io-section="out"
            className="pmx-dsh-io-grid items-baseline gap-x-3.5 overflow-y-auto px-4 py-3"
          >
            <span className="sticky top-0 self-start font-mono text-2xs font-medium uppercase tracking-wide text-muted-foreground/80 select-none">
              {copy.ioOut}
            </span>
            <div className="min-w-0 space-y-2">
              {detail.outputImages.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {detail.outputImages.map((resource) => (
                    <ChatMarkdownAssetImage
                      key={resource.index}
                      environmentId={environmentId}
                      resource={resource}
                      alt={gt("Tool output image")}
                      maxHeightRem={16}
                      onImageExpand={onImageExpand}
                    />
                  ))}
                </div>
              ) : null}
              {detail.outputText ? (
                isFailed ? (
                  <LocalizedErrorCard error={detail.outputText} compact />
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-end">
                      <StepCopyButton
                        text={detail.outputText}
                        label={copy.copyResult}
                        copiedLabel={copy.copied}
                      />
                    </div>
                    <ExpandableCodeBlock text={detail.outputText} highlightJson locale={locale} />
                  </div>
                )
              ) : detail.pending ? (
                <div className="text-xs italic text-muted-foreground">{copy.loadingOutput}</div>
              ) : detail.error ? (
                <LocalizedErrorCard error={detail.error} compact />
              ) : detail.empty && detail.outputImages.length === 0 ? (
                <div className="text-xs italic text-muted-foreground">{copy.noOutput}</div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // Fallback for reasoning / approval_request / user_input_request / notification / system_notice / error
  let fallbackBody: ReactNode = null;
  if (item.type === "reasoning" && item.text) {
    fallbackBody = (
      <ReasoningTranslationBody
        text={item.text}
        running={isRunning}
        renderMode={reasoningRenderMode}
        onToggleRenderMode={() =>
          setReasoningRenderMode((prev) => (prev === "markdown" ? "plain" : "markdown"))
        }
        embedded
        showOffFormatControls
        showQuickToggle
        renderSettingsLink={({ target, label, className, dataSlot }) => (
          <Link
            to={target === "waiver" ? "/settings/providers" : "/settings/chat"}
            hash={target === "waiver" ? "subscription-risk-waiver" : "reasoning-translation"}
            data-slot={dataSlot}
            className={className}
            onClick={stopRowToggle}
          >
            {label}
          </Link>
        )}
        renderContent={(displayText) => (
          <ChatMarkdown
            className="text-foreground/92"
            text={displayText}
            cwd={cwd}
            threadRef={{ environmentId, threadId: projectedItem.sourceThreadId }}
            lineBreaks
          />
        )}
      />
    );
  } else if (item.type === "approval_request" && item.prompt) {
    fallbackBody = <ExpandableCodeBlock text={item.prompt} locale={locale} />;
  } else if (item.type === "user_input_request") {
    fallbackBody = (
      <ExpandableCodeBlock
        text={item.questions
          .map((q) => [q.question, ...q.options.map((opt) => `• ${opt.label}`)].join("\n"))
          .join("\n\n")}
        locale={locale}
      />
    );
  } else if (item.type === "notification" && item.detail) {
    fallbackBody = <ExpandableCodeBlock text={item.detail} locale={locale} />;
  } else if (item.type === "system_notice") {
    fallbackBody = <ExpandableCodeBlock text={item.message} locale={locale} />;
  } else if (item.type === "error") {
    fallbackBody = (
      <LocalizedErrorCard
        error={item.failure.message}
        errorClass={item.failure.class}
        errorCode={item.failure.code}
        variant={item.failure.class === "usage_limit" ? "warning" : "error"}
        compact
      />
    );
  }

  if (!fallbackBody) return null;
  return (
    <div
      data-v2-item-inspector={item.type}
      data-step-detail-card={item.type}
      className={cn(
        FROSTED_STEP_CARD_CLASS,
        item.type === "reasoning" ? "pmx-reasoning-card" : "px-3 py-2",
      )}
    >
      {fallbackBody}
    </div>
  );
});

const FrostedReadOutputCard = memo(function FrostedReadOutputCard({
  plainOutput,
  plainOutputFetches,
  projectedItem,
  environmentId,
  onImageExpand,
  source,
  onInitialOutputReady,
  locale,
}: {
  readonly plainOutput: string | null;
  readonly plainOutputFetches: boolean;
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem | undefined;
  readonly environmentId: EnvironmentId;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly source?: TurnItemSource | undefined;
  readonly onInitialOutputReady?: (() => void) | undefined;
  readonly locale?: string | undefined;
}) {
  const gt = useGT();
  const copy = getWorkStepCardCopy(locale);
  const detail = useResolvedTurnItemDetail(
    projectedItem ?? ({} as OrchestrationV2ProjectedTurnItem),
    environmentId,
    source,
    !plainOutputFetches || !projectedItem,
  );
  useInitialOutputReady(plainOutputFetches && detail.pending, onInitialOutputReady);

  return (
    <div data-step-detail-card="read" className={FROSTED_STEP_CARD_CLASS}>
      {plainOutput ? (
        <div className="flex items-start justify-between gap-2 border-b border-border/40 bg-muted/35 px-3 py-2 [[data-pmx-glass='1']_&]:border-foreground/10 [[data-pmx-glass='1']_&]:bg-foreground/5">
          <pre className={cn("min-w-0 flex-1 text-foreground/90", STEP_MONO_CLASS)}>
            {plainOutput}
          </pre>
          <StepCopyButton text={plainOutput} label={copy.copyPath} copiedLabel={copy.copied} />
        </div>
      ) : null}
      {plainOutputFetches && projectedItem ? (
        <div className="space-y-2 px-3 py-2">
          {detail.outputImages.map((resource) => (
            <ChatMarkdownAssetImage
              key={resource.index}
              environmentId={environmentId}
              resource={resource}
              alt={gt("Tool output image")}
              maxHeightRem={16}
              onImageExpand={onImageExpand}
            />
          ))}
          {detail.outputText ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span>{copy.contentPreview}</span>
                <StepCopyButton
                  text={detail.outputText}
                  label={copy.copyContent}
                  copiedLabel={copy.copied}
                />
              </div>
              <ExpandableCodeBlock text={detail.outputText} highlightJson locale={locale} />
            </div>
          ) : detail.pending ? (
            <div className="text-xs italic text-muted-foreground">{copy.loadingContent}</div>
          ) : detail.error ? (
            <LocalizedErrorCard error={detail.error} compact />
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

type WorkEntryRowProps = {
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
  displayLabel?: string | undefined;
  autoExpandReasoning?: boolean | undefined;
  autoExpandDetails?: boolean | undefined;
  onToggleEntry?: ((collapsed: boolean) => void) | undefined;
  onContentReady?: (() => void) | undefined;
};

export const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: WorkEntryRowProps) {
  const ctx = use(TimelineRowCtx);
  const contextInjection = extractContextInjectionData(props.workEntry);
  if (contextInjection) {
    return (
      <ContextInjectionRow
        workEntry={props.workEntry}
        data={contextInjection}
        autoExpandDetails={props.autoExpandDetails}
        onToggleEntry={props.onToggleEntry}
      />
    );
  }
  const skillStep = extractSkillStepData(props.workEntry);
  if (skillStep) {
    return (
      <SkillStepRow
        workEntry={props.workEntry}
        skill={skillStep}
        workspaceRoot={props.workspaceRoot}
        autoExpandDetails={props.autoExpandDetails}
        onToggleEntry={props.onToggleEntry}
      />
    );
  }
  const item = props.workEntry.projectedItem?.item ?? props.workEntry.structuredPayload;
  if (
    item?.type === "subagent" ||
    props.workEntry.itemType === "subagent" ||
    ((item?.type === "notification" || props.workEntry.itemType === "notification") &&
      ctx.workStepsPolicy !== undefined)
  ) {
    return (
      <SubagentStepRow
        workEntry={props.workEntry}
        autoExpandDetails={props.autoExpandDetails}
        onToggleEntry={props.onToggleEntry}
      />
    );
  }
  const childThreadId =
    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
  if (item?.type !== "notification" || childThreadId === undefined) {
    return <WorkEntryLogRow {...props} />;
  }
  return (
    <SubagentNotificationLink
      parentRef={scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId)}
      childThreadId={childThreadId}
      taskIds={item.source.kind === "delegated_task" ? item.source.taskIds : undefined}
      outcome={item.outcome}
      createdAt={props.workEntry.createdAt}
      timestampFormat={ctx.timestampFormat}
      onOpenThread={ctx.onOpenThread}
      fallback={<WorkEntryLogRow {...props} />}
    />
  );
});

export function ViewedImagesTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "viewed-images" }>;
}) {
  const { threadRef, workspaceRoot, onImageExpand } = use(TimelineRowCtx);
  if (!threadRef) return null;
  return (
    <div className="flex flex-wrap items-start gap-2 px-0.5" data-image-gallery>
      {row.paths.map((path) => {
        const image = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return image ? (
          <ChatMarkdownAssetImage
            key={path}
            environmentId={threadRef.environmentId}
            resource={image.resource}
            alt={image.alt}
            srcFragment={image.srcFragment}
            workspaceRoot={workspaceRoot}
            maxHeightRem={10}
            onImageExpand={onImageExpand}
          />
        ) : null;
      })}
    </div>
  );
}

const ERROR_CONTINUE_PROMPT = "请从上次中断的位置继续完成剩余内容，不要重复已完成部分。";

function WorkEntryLogRow(props: WorkEntryRowProps) {
  const {
    workEntry,
    workspaceRoot,
    displayLabel,
    autoExpandReasoning = false,
    autoExpandDetails = false,
  } = props;
  const detailsId = useId();
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const { threadRef, onImageExpand, timestampFormat } = ctx;
  const { retryableWorkspacePreparationRunIds, onRetryWorkspacePreparation } = ctx;
  const threadTarget = useThreadReadTarget(workEntry, ctx.activeThreadEnvironmentId);
  const openFallbackWebLink = useOpenLink(ctx.threadRef ?? undefined);
  const createdThread =
    workEntry.projectedItem?.item.type === "thread_created"
      ? workEntry.projectedItem.item
      : undefined;
  const notifiedSubagentThreadId =
    workEntry.projectedItem?.item.type === "notification"
      ? notificationChildThreadId(workEntry.projectedItem.item.source)
      : undefined;
  const groupView = use(WorkGroupViewCtx);
  const isReasoning = workEntry.itemType === "reasoning" || workEntry.tone === "thinking";
  const shouldAutoExpand = Boolean(
    autoExpandDetails ||
    ctx.workStepsPolicy?.defaultExpandLongItems ||
    (autoExpandReasoning && isReasoning),
  );
  const defaultExpanded =
    (groupView?.state.expandedEntries.has(workEntry.id) ?? false) || shouldAutoExpand;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [trackedAutoExpand, setTrackedAutoExpand] = useState(shouldAutoExpand);
  if (trackedAutoExpand !== shouldAutoExpand) {
    setTrackedAutoExpand(shouldAutoExpand);
    setExpanded(shouldAutoExpand);
  }
  const resetCount = ctx.turnDisclosureResetCount ?? 0;
  const [seenResetCount, setSeenResetCount] = useState(resetCount);
  if (seenResetCount !== resetCount) {
    setSeenResetCount(resetCount);
    if (expanded && !shouldAutoExpand) {
      setExpanded(false);
    }
  }
  const noticeMessage =
    workEntry.structuredPayload?.type === "system_notice"
      ? workEntry.structuredPayload.message
      : null;
  const labelRef = useRef<HTMLSpanElement>(null);
  const [noticeCutOff, setNoticeCutOff] = useState(false);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- only layout knows whether a notice fits its row
  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label || noticeMessage === null) return;
    const measure = () => setNoticeCutOff(label.scrollWidth > label.clientWidth);
    measure();
    return observeResize(label, measure);
  }, [noticeMessage]);
  const onInitialOutputReady = () => {
    if (groupView) groupView.onContentReady?.(workEntry.id);
    else props.onContentReady?.();
  };
  const toggleExpanded = () => {
    const next = !expanded;
    if (groupView) {
      groupView.onToggleEntry(!next, workEntry.id);
      if (next) groupView.state.expandedEntries.add(workEntry.id);
      else groupView.state.expandedEntries.delete(workEntry.id);
    } else {
      props.onToggleEntry?.(!next);
    }
    setExpanded(next);
  };
  const failureItem = workEntry.projectedItem?.item;
  const pendingApproval =
    failureItem?.type === "approval_request"
      ? ctx.pendingApprovals.get(failureItem.requestId)
      : undefined;
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;
  if (failureItem?.type === "error" && failureItem.status === "failed") {
    const warning = failureItem.failure.class === "usage_limit";
    const resetAt = failureItem.failure.resetAt;
    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const resetTime = resetAt
      ? `${formatUpcomingTimestamp(resetAt, timestampFormat, undefined, timeZone, m)} (${timeZone})`
      : null;
    const label = warning
      ? resetTime
        ? gt("Usage limit reached. Retry after {resetTime}.", { resetTime })
        : gt("Usage limit reached.")
      : localizeWorkStepLabel(workEntry.label, ctx.locale);
    const retryRunId =
      failureItem.runId !== null &&
      retryableWorkspacePreparationRunIds.has(failureItem.runId) &&
      failureItem.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE
        ? failureItem.runId
        : null;
    return (
      <WorkLogRow
        data-v2-item-type="error"
        data-v2-item-visibility={workEntry.projectedItem?.visibility}
        wrapLabel
        icon={
          <CircleAlertIcon
            className={cn("size-4", warning ? "text-warning" : "text-destructive")}
          />
        }
        label={
          <span
            className={cn("text-sm font-medium", warning ? "text-warning" : "text-destructive")}
          >
            {label}
          </span>
        }
        trailing={
          <TimelineRowTimestamp
            createdAt={workEntry.createdAt}
            timestampFormat={timestampFormat}
            alwaysVisible
          />
        }
      >
        <div
          className={cn(
            "ms-7 mt-1 mb-1 rounded-lg border px-3 py-2 shadow-xs",
            warning
              ? "border-warning/35 bg-warning/10 [[data-pmx-glass='1']_&]:border-warning/40 [[data-pmx-glass='1']_&]:bg-card/84"
              : "border-error/35 bg-error/8 [[data-pmx-glass='1']_&]:border-error/40 [[data-pmx-glass='1']_&]:bg-card/84",
          )}
        >
          <LocalizedErrorCard
            error={failureItem.failure.message}
            errorClass={failureItem.failure.class}
            errorCode={failureItem.failure.code}
            variant={warning ? "warning" : "error"}
            onContinue={
              ctx.onSendAppMessage ? () => ctx.onSendAppMessage?.(ERROR_CONTINUE_PROMPT) : undefined
            }
            compact
          />
        </div>
        {retryRunId !== null && onRetryWorkspacePreparation ? (
          <div className="ms-7 pb-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onRetryWorkspacePreparation(retryRunId)}
            >
              <RotateCcwIcon aria-hidden />
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
      </WorkLogRow>
    );
  }

  const showWarningIndicator = workEntry.sourceActivityKind === "runtime.warning";
  const showFailedIndicator =
    !showWarningIndicator && workEntryDisplayIndicatesToolFailure(workEntry);
  const showDestructiveRowStyle =
    !showWarningIndicator &&
    showFailedIndicator &&
    (workEntrySignalsSevereFailure(workEntry) || !workLogEntryIsToolLike(workEntry));
  const entryIconName =
    showWarningIndicator || showDestructiveRowStyle ? "circle-alert" : workEntryIconName(workEntry);
  const entryToolIcon =
    showWarningIndicator || showDestructiveRowStyle
      ? undefined
      : (workEntry.toolIcon ?? workEntry.toolSource?.icon);

  const isRunning = workEntry.toolLifecycleStatus === "inProgress";
  const isReasoningLive = isReasoning && isRunning;
  const settledReasoningPreview = ctx.workStepsPolicy?.settledReasoningPreview ?? true;
  const stepCopy = getWorkStepCardCopy(ctx.locale);
  const elapsedMs = resolveWorkEntryElapsedMs(workEntry);
  const elapsedLabel =
    elapsedMs !== null && elapsedMs >= 1 ? formatWorkStepElapsedMs(elapsedMs) : null;

  const inlineCopy = getInlineStepCopy(ctx.locale);
  const reasoningTitleLabel = isReasoningLive ? inlineCopy.reasoningLive : inlineCopy.reasoningDone;
  const reasoningSummaryLine = isReasoning
    ? extractReasoningSummaryLine(workEntry.detail, {
        live: isReasoningLive,
        settledReasoningPreview,
      })
    : null;
  const questionHeading = workEntry.questionAnswer
    ? getQuestionTextPreview(workEntry.questionAnswer)
    : "";

  const payload = workEntry.structuredPayload;
  const isCommandEntry =
    !isReasoning &&
    (payload?.type === "command_execution" ||
      workEntry.itemType === "command_execution" ||
      Boolean(workEntry.command?.trim()));
  const rawCommandText =
    payload?.type === "command_execution"
      ? payload.input
      : (workEntry.rawCommand ?? workEntry.command ?? "");
  const strippedCommand = isCommandEntry ? stripShellCommandWrapper(rawCommandText) : null;
  const commandExitCode = payload?.type === "command_execution" ? payload.exitCode : undefined;
  const toolDataRecord =
    workEntry.toolData !== null &&
    typeof workEntry.toolData === "object" &&
    !Array.isArray(workEntry.toolData)
      ? (workEntry.toolData as Record<string, unknown>)
      : undefined;
  const toolDataCwd = typeof toolDataRecord?.cwd === "string" ? toolDataRecord.cwd : undefined;

  const isFileChangeEntry =
    !isReasoning && (payload?.type === "file_change" || workEntry.itemType === "file_change");
  const fileChangePayload = payload?.type === "file_change" ? payload : undefined;
  const primaryFileChangePath = fileChangePayload
    ? formatWorkspaceRelativePath(fileChangePayload.fileName, workspaceRoot)
    : workEntry.changedFiles?.[0]
      ? formatWorkspaceRelativePath(workEntry.changedFiles[0], workspaceRoot)
      : null;
  const fileChangeSplit = primaryFileChangePath
    ? splitDisplayFilePath(primaryFileChangePath)
    : null;
  const fileChangeAction = isFileChangeEntry
    ? formatFileChangeAction(fileChangePayload?.changes?.[0]?.operation, ctx.locale)
    : null;
  const fileChangeExtraCount =
    fileChangePayload?.changes && fileChangePayload.changes.length > 1
      ? fileChangePayload.changes.length - 1
      : (workEntry.changedFiles?.length ?? 0) > 1
        ? (workEntry.changedFiles?.length ?? 1) - 1
        : 0;

  const readLineRange =
    !isReasoning && !isCommandEntry && !isFileChangeEntry && toolGroupAction(workEntry) === "read"
      ? extractReadLineRangeLabel(workEntry)
      : null;
  const searchMatchCount =
    payload?.type === "file_search" && payload.results?.length
      ? payload.results.length
      : payload?.type === "web_search" && payload.results?.length
        ? payload.results.length
        : null;

  const rawPreviewText = isReasoning
    ? reasoningSummaryLine
      ? `${reasoningTitleLabel} · ${reasoningSummaryLine}`
      : reasoningTitleLabel
    : isCommandEntry && strippedCommand?.displayCommand
      ? strippedCommand.displayCommand
      : questionHeading || (displayLabel ?? workEntryDisplayLabel(workEntry, workspaceRoot, m));
  const previewText =
    isReasoning || isCommandEntry
      ? rawPreviewText
      : localizeWorkStepLabel(rawPreviewText, ctx.locale);

  const searchFallbackData =
    !isReasoning && workEntry.projectedItem === undefined && isSearchWorkEntry(workEntry)
      ? normalizeSearchWorkEntry(workEntry, workspaceRoot, workEntry.detail)
      : null;
  const webFallbackData =
    !isReasoning &&
    !searchFallbackData &&
    workEntry.projectedItem === undefined &&
    isWebWorkEntry(workEntry)
      ? normalizeWebWorkEntry(workEntry, workEntry.detail)
      : null;
  const todoFallbackSnapshot =
    !isReasoning && workEntry.projectedItem === undefined
      ? extractTodoChecklistFromWorkEntry(workEntry)
      : null;
  const detailedCollapsedPreview =
    !expanded && !isReasoning && ctx.workStepsPolicy?.mode === "detailed"
      ? extractWorkStepCollapsedPreview(workEntry, {
          workspaceRoot,
          locale: ctx.locale,
          headingText: previewText,
        })
      : null;

  const answerPreview =
    workEntry.questionAnswer && hasQuestionAnswer(workEntry.questionAnswer)
      ? getQuestionAnswerPreview(workEntry.questionAnswer)
      : null;
  const viewedImagePath = workEntryViewedImagePath(workEntry);
  const mcpSignIn =
    payload?.type === "system_notice" &&
    payload.mcpSignIn !== undefined &&
    payload.providerThreadId !== null ? (
      <McpSignInAction
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={payload.threadId}
        providerThreadId={payload.providerThreadId}
        server={payload.mcpSignIn.server}
        noticeAt={DateTime.toEpochMillis(payload.updatedAt)}
      />
    ) : null;
  const skill =
    payload?.type === "dynamic_tool"
      ? claudeSkillInvocation(payload.toolName, payload.input)
      : undefined;
  const plainOutput =
    toolGroupAction(workEntry) === "read"
      ? workEntryReadOutput(workEntry, workspaceRoot)
      : skill
        ? (skill.args ?? null)
        : undefined;
  const viewedImage =
    viewedImagePath && threadRef
      ? resolveViewedImageAsset(viewedImagePath, {
          threadId: threadRef.threadId,
          workspaceRoot,
        })
      : null;
  const groupViewedImages = groupView?.viewedImages;
  const expandImage =
    viewedImage && groupViewedImages
      ? (preview: ExpandedImagePreview) =>
          onImageExpand(workGroupImageGallery(groupViewedImages, viewedImagePath, preview))
      : onImageExpand;
  const canExpand =
    previewText.trim().length > 0 ||
    (workEntry.itemType === "dynamic_tool" && workEntry.toolData !== undefined) ||
    Boolean(
      workEntryRawCommand(workEntry) ||
      workEntry.command?.trim() ||
      workEntry.detail?.trim() ||
      workEntry.changedFiles?.length ||
      viewedImage,
    );
  const expandedBody =
    expanded && !isReasoning
      ? plainOutput !== undefined
        ? plainOutput
        : buildToolCallExpandedBody(
            workEntry,
            workspaceRoot,
            previewText,
            viewedImage ? viewedImagePath : null,
            m,
          )
      : null;
  const plainOutputFetches =
    plainOutput !== undefined &&
    workEntry.projectedItem !== undefined &&
    turnItemNeedsDetailFetch(workEntry.projectedItem.item);
  const canExpandProjectedItem =
    (noticeMessage === null || noticeCutOff) &&
    (plainOutput !== undefined
      ? Boolean(plainOutput || viewedImage || workEntry.questionAnswer || plainOutputFetches)
      : workEntry.projectedItem === undefined
        ? Boolean(canExpand || searchFallbackData || webFallbackData || todoFallbackSnapshot)
        : isReasoning
          ? Boolean(workEntry.detail?.trim())
          : Boolean(
              viewedImage ||
              workEntry.questionAnswer ||
              turnItemHasDetail(workEntry.projectedItem.item) ||
              isSearchTurnItem(workEntry.projectedItem.item) ||
              isWebTurnItem(workEntry.projectedItem.item) ||
              extractTodoChecklistFromTurnItem(workEntry.projectedItem.item) !== null,
            ));

  const isWideEntryIcon = isWideToolActivityIcon(entryToolIcon, entryIconName);
  const useAccentLead =
    !showWarningIndicator &&
    !showDestructiveRowStyle &&
    !showFailedIndicator &&
    workEntry.tone !== "error" &&
    entryIconName !== "check";
  const accentLeadStyle: CSSProperties | undefined = useAccentLead
    ? { color: "var(--pmx-accent-text)" }
    : undefined;
  const iconWrapperClass = cn(
    "relative flex items-center justify-center",
    isWideEntryIcon ? "h-4 w-auto" : "size-4",
    showWarningIndicator
      ? "text-warning"
      : showDestructiveRowStyle || showFailedIndicator || workEntry.tone === "error"
        ? "text-destructive"
        : entryIconName === "check"
          ? "text-success-foreground"
          : undefined,
  );
  const headingClass = showWarningIndicator
    ? "font-medium text-warning"
    : showDestructiveRowStyle
      ? "font-medium text-destructive"
      : workLogEntryIsToolLike(workEntry)
        ? "text-foreground/90"
        : "text-foreground/85";
  const splitLeadPreview =
    !isReasoning &&
    !isCommandEntry &&
    !isFileChangeEntry &&
    useAccentLead &&
    workLogEntryIsToolLike(workEntry)
      ? splitWorkStepAccentLead(previewText)
      : null;
  const threadLabel = isReasoning ? null : threadReadLabel(previewText, workEntry, threadTarget, m);
  const accessiblePreview = [threadLabel?.text ?? previewText, answerPreview]
    .filter(Boolean)
    .join(": ");
  const accessibleDisplayText = showFailedIndicator
    ? gt("{label}, tool call failed", { label: accessiblePreview })
    : accessiblePreview;
  const handleRowKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      toggleExpanded();
    }
  };

  if (isReasoning) {
    return (
      <DshReasoningWorkEntryRow
        workEntry={workEntry}
        expanded={expanded}
        isReasoningLive={isReasoningLive}
        settledReasoningPreview={settledReasoningPreview}
        reasoningTitleLabel={reasoningTitleLabel}
        canExpandProjectedItem={canExpandProjectedItem}
        detailsId={detailsId}
        labelRef={labelRef}
        toggleExpanded={toggleExpanded}
        handleRowKeyDown={handleRowKeyDown}
        stopRowToggle={stopRowToggle}
        locale={ctx.locale}
      />
    );
  }

  const hasHeaderAccessory = Boolean(
    (isFileChangeEntry && fileChangePayload && workEntry.projectedItem && ctx.onOpenToolDiff) ||
    createdThread ||
    notifiedSubagentThreadId ||
    (showFailedIndicator && !showDestructiveRowStyle && !toolIconAcceptsTint(entryToolIcon)),
  );

  return (
    <div
      data-work-entry-id={workEntry.id}
      data-v2-item-type={workEntry.projectedItem?.item.type}
      data-v2-item-visibility={workEntry.projectedItem?.visibility}
      data-tool-row="true"
      data-open={expanded ? "true" : undefined}
      onClick={canExpandProjectedItem ? toggleExpanded : undefined}
      className="flex w-full min-w-0 flex-col"
    >
      <div
        data-disclosure-header="true"
        data-has-accessory={hasHeaderAccessory ? "true" : undefined}
        className={cn("flex min-w-0 items-center", hasHeaderAccessory && "gap-2")}
      >
        <div
          data-disclosure-row="true"
          data-expandable={canExpandProjectedItem ? "true" : undefined}
          role={canExpandProjectedItem ? "button" : undefined}
          tabIndex={canExpandProjectedItem ? 0 : undefined}
          aria-label={canExpandProjectedItem ? accessibleDisplayText : undefined}
          aria-expanded={canExpandProjectedItem ? expanded : undefined}
          aria-controls={canExpandProjectedItem ? detailsId : undefined}
          onKeyDown={canExpandProjectedItem ? handleRowKeyDown : undefined}
          className={cn(
            "group/disclosure-row relative flex h-6 min-w-0 flex-1 items-center overflow-hidden rounded-md text-left text-xs leading-6 text-muted-foreground transition-colors duration-200 ease-out select-none hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 motion-reduce:transition-none",
            canExpandProjectedItem && "cursor-pointer",
          )}
        >
          <DshDisclosureLeadingSlot
            icon={
              <ToolActivityIconView
                icon={entryToolIcon}
                fallbackName={entryIconName}
                className="block size-3.5 shrink-0 stroke-2"
                muted={false}
              />
            }
            expandable={canExpandProjectedItem}
            expanded={expanded}
            groupScope="disclosure-row"
            iconClassName={cn("mr-1.5", iconWrapperClass)}
            iconStyle={accentLeadStyle}
            role={showFailedIndicator ? "img" : undefined}
            ariaLabel={showFailedIndicator ? gt("Tool call failed") : undefined}
            liveDot={isRunning}
            wideIcon={isWideEntryIcon}
          />
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {isCommandEntry && strippedCommand ? (
              <span ref={labelRef} className="flex min-w-0 flex-1 items-center overflow-hidden">
                {(() => {
                  const commandDescription =
                    (typeof toolDataRecord?.description === "string" &&
                    toolDataRecord.description.trim().length > 0
                      ? toolDataRecord.description.trim()
                      : null) ??
                    (payload?.type === "command_execution" && payload.title?.trim()
                      ? payload.title.trim()
                      : null);
                  const commandLeadClass = showWarningIndicator
                    ? "shrink-0 font-medium text-warning"
                    : showDestructiveRowStyle || showFailedIndicator || workEntry.tone === "error"
                      ? "shrink-0 font-medium text-destructive"
                      : "shrink-0 font-medium";
                  if (commandDescription) {
                    return (
                      <>
                        <span
                          data-step-accent-lead={useAccentLead ? "true" : undefined}
                          className={commandLeadClass}
                          style={accentLeadStyle}
                        >
                          {inlineCopy.runCommand}
                        </span>
                        <span
                          aria-hidden="true"
                          className="mx-2 size-0.5 shrink-0 rounded-full bg-muted-foreground/60"
                        />
                        <span
                          className={cn(
                            "min-w-0 truncate text-xs font-normal text-muted-foreground/90",
                            detailedCollapsedPreview && "max-w-1/2 shrink-0",
                          )}
                        >
                          {commandDescription}
                        </span>
                      </>
                    );
                  }
                  return (
                    <>
                      <span
                        data-step-accent-lead={useAccentLead ? "true" : undefined}
                        className={commandLeadClass}
                        style={accentLeadStyle}
                      >
                        {inlineCopy.runCommand}
                      </span>
                      <span
                        aria-hidden="true"
                        className="mx-2 size-0.5 shrink-0 rounded-full bg-muted-foreground/60"
                      />
                      <code
                        className={cn(
                          "min-w-0 truncate font-mono text-xs font-normal text-muted-foreground/90",
                          detailedCollapsedPreview && "max-w-1/2 shrink-0",
                        )}
                      >
                        {strippedCommand.displayCommand}
                      </code>
                    </>
                  );
                })()}
                {isRunning ? (
                  <span
                    className="ml-2 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-px text-2xs leading-4.25 font-medium"
                    style={{
                      color: "var(--pmx-accent-text)",
                      backgroundColor: "var(--pmx-accent-soft)",
                    }}
                  >
                    <span
                      className="size-1 animate-pulse rounded-full motion-reduce:animate-none"
                      style={{ backgroundColor: "var(--pmx-accent-text)" }}
                    />
                    {stepCopy.running}
                  </span>
                ) : commandExitCode !== undefined && commandExitCode !== 0 ? (
                  <span
                    data-exit-code-badge="true"
                    className="ml-2 inline-flex shrink-0 items-center gap-1.25 rounded-full px-2 py-px text-2xs leading-4.25 font-medium tabular-nums text-muted-foreground"
                    style={{
                      backgroundColor:
                        "color-mix(in srgb, var(--contrast-foreground) 7%, transparent)",
                    }}
                  >
                    <span
                      aria-hidden="true"
                      data-exit-code-dot="true"
                      className="size-1 shrink-0 rounded-full"
                      style={{ backgroundColor: "var(--destructive)" }}
                    />
                    <span>{inlineCopy.exitCode(commandExitCode)}</span>
                  </span>
                ) : null}
                {detailedCollapsedPreview ? (
                  <>
                    <span
                      aria-hidden="true"
                      data-step-preview-separator="true"
                      className="mx-2 size-0.5 shrink-0 rounded-full bg-muted-foreground/60"
                    />
                    <span
                      data-step-collapsed-preview="true"
                      className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground/80"
                    >
                      {detailedCollapsedPreview}
                    </span>
                  </>
                ) : null}
              </span>
            ) : isFileChangeEntry && fileChangeSplit && fileChangeAction ? (
              <span
                ref={labelRef}
                className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden"
              >
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center rounded border px-1.5 py-px text-3xs font-medium leading-tight",
                    fileChangeActionPillClass(fileChangeAction.kind),
                  )}
                >
                  {fileChangeAction.label}
                </span>
                <span className="shrink-0 font-mono text-xs font-medium text-foreground/95">
                  {fileChangeSplit.basename}
                </span>
                {fileChangeSplit.dirPath ? (
                  <span
                    className={cn(
                      "min-w-0 truncate font-mono text-xs text-muted-foreground",
                      detailedCollapsedPreview && "max-w-1/3 shrink",
                    )}
                  >
                    {fileChangeSplit.dirPath}
                  </span>
                ) : null}
                {fileChangeExtraCount > 0 ? (
                  <span className="shrink-0 rounded-full border border-border/50 bg-muted/45 px-1.5 py-px font-mono text-3xs tabular-nums text-muted-foreground [[data-pmx-glass='1']_&]:border-foreground/14 [[data-pmx-glass='1']_&]:bg-card/65">
                    +{fileChangeExtraCount}
                  </span>
                ) : null}
                {fileChangePayload &&
                (fileChangePayload.additions !== undefined ||
                  fileChangePayload.deletions !== undefined) ? (
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs font-medium tabular-nums">
                    <span className="text-diff-addition-foreground">
                      +{formatDiffCount(fileChangePayload.additions ?? 0)}
                    </span>
                    <span className="text-diff-deletion-foreground">
                      -{formatDiffCount(fileChangePayload.deletions ?? 0)}
                    </span>
                  </span>
                ) : null}
                {detailedCollapsedPreview ? (
                  <>
                    <span
                      aria-hidden="true"
                      data-step-preview-separator="true"
                      className="size-0.5 shrink-0 rounded-full bg-muted-foreground/60"
                    />
                    <span
                      data-step-collapsed-preview="true"
                      className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground/80"
                    >
                      {detailedCollapsedPreview}
                    </span>
                  </>
                ) : null}
              </span>
            ) : (
              <span
                ref={labelRef}
                className={cn(
                  answerPreview || mcpSignIn ? "min-w-0" : "min-w-0 flex-1",
                  "flex items-center gap-1.5 overflow-hidden",
                  headingClass,
                )}
              >
                <span
                  className={cn(
                    "min-w-0 truncate",
                    detailedCollapsedPreview && "max-w-1/2 shrink-0",
                  )}
                >
                  {threadLabel ? (
                    <ThreadReadLabel
                      label={threadLabel}
                      environmentId={ctx.activeThreadEnvironmentId}
                      linked
                    />
                  ) : splitLeadPreview ? (
                    <>
                      <span
                        data-step-accent-lead="true"
                        className="font-medium"
                        style={{ color: "var(--pmx-accent-text)" }}
                      >
                        {splitLeadPreview.lead}
                      </span>
                      {splitLeadPreview.rest ? (
                        <span className="text-muted-foreground/90">
                          {splitLeadPreview.separator}
                          {splitLeadPreview.rest}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    previewText
                  )}
                </span>
                {readLineRange ? (
                  <span className="shrink-0 rounded border border-border/50 bg-muted/45 px-1.5 py-px font-mono text-3xs tabular-nums text-muted-foreground [[data-pmx-glass='1']_&]:border-foreground/14 [[data-pmx-glass='1']_&]:bg-card/65">
                    {readLineRange}
                  </span>
                ) : null}
                {searchMatchCount !== null ? (
                  <span className="shrink-0 rounded-full border border-border/50 bg-muted/45 px-1.5 py-px font-mono text-3xs tabular-nums text-muted-foreground [[data-pmx-glass='1']_&]:border-foreground/14 [[data-pmx-glass='1']_&]:bg-card/65">
                    {`${searchMatchCount}${
                      payload?.type === "web_search"
                        ? stepCopy.resultsSuffix
                        : stepCopy.matchesSuffix
                    }`}
                  </span>
                ) : null}
                {elapsedLabel && workLogEntryIsToolLike(workEntry) ? (
                  <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                    {elapsedLabel}
                  </span>
                ) : null}
                {detailedCollapsedPreview ? (
                  <>
                    <span
                      aria-hidden="true"
                      data-step-preview-separator="true"
                      className="size-0.5 shrink-0 rounded-full bg-muted-foreground/60"
                    />
                    <span
                      data-step-collapsed-preview="true"
                      className="min-w-0 flex-1 truncate text-2xs text-muted-foreground/80"
                    >
                      {detailedCollapsedPreview}
                    </span>
                  </>
                ) : null}
              </span>
            )}
            {answerPreview ? (
              <span
                className={cn(
                  "min-w-0 truncate",
                  !expanded &&
                    workEntry.questionAnswer &&
                    hasQuestionAnswer(workEntry.questionAnswer)
                    ? "text-foreground"
                    : "text-muted-foreground",
                )}
              >
                {answerPreview}
              </span>
            ) : null}
            {mcpSignIn}
          </div>
        </div>
        {hasHeaderAccessory ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {isFileChangeEntry &&
            fileChangePayload &&
            workEntry.projectedItem &&
            ctx.onOpenToolDiff ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  ctx.onOpenToolDiff?.({
                    threadId: workEntry.projectedItem!.sourceThreadId,
                    itemId: workEntry.projectedItem!.sourceItemId,
                    revision: turnItemDetailRevision(fileChangePayload),
                  });
                }}
                onKeyDown={stopRowToggle}
                className="shrink-0 cursor-pointer rounded-md border border-border/55 bg-background/70 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground transition-colors duration-150 motion-reduce:transition-none hover:border-primary/50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 [[data-pmx-glass='1']_&]:border-foreground/15 [[data-pmx-glass='1']_&]:bg-card/65"
              >
                <T>Open diff</T>
              </button>
            ) : null}
            {createdThread ? (
              <button
                type="button"
                className="shrink-0 rounded-sm text-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                aria-label={
                  createdThread.title != null
                    ? gt("Open {title}", { title: createdThread.title })
                    : gt("Open created thread")
                }
                onClick={(event) => {
                  event.stopPropagation();
                  ctx.onOpenThread(createdThread.targetThreadId);
                }}
                onKeyDown={stopRowToggle}
              >
                <T>Open chat</T>
              </button>
            ) : null}
            {notifiedSubagentThreadId ? (
              <InlineButton
                aria-label={gt("Open subagent thread")}
                onClick={(event) => {
                  event.stopPropagation();
                  ctx.onOpenThread(notifiedSubagentThreadId);
                }}
                onKeyDown={stopRowToggle}
              >
                <T>Open subagent</T>
              </InlineButton>
            ) : null}
            {showFailedIndicator &&
            !showDestructiveRowStyle &&
            !toolIconAcceptsTint(entryToolIcon) ? (
              <XIcon aria-hidden className="size-3 shrink-0 text-destructive" />
            ) : null}
          </div>
        ) : null}
      </div>
      <SmoothDisclosure
        open={expanded}
        id={detailsId}
        onClick={stopRowToggle}
        onPointerDown={stopRowToggle}
      >
        {viewedImage && threadRef ? (
          <WorkLogDetails kind="media">
            <div className={cn(FROSTED_STEP_CARD_CLASS, "p-2")}>
              <ChatMarkdownAssetImage
                environmentId={threadRef.environmentId}
                resource={viewedImage.resource}
                alt={viewedImage.alt}
                srcFragment={viewedImage.srcFragment}
                workspaceRoot={workspaceRoot}
                maxHeightRem={16}
                onImageExpand={expandImage}
              />
            </div>
          </WorkLogDetails>
        ) : null}
        {workEntry.questionAnswer ? (
          <QuestionAnswerHistory answer={workEntry.questionAnswer} />
        ) : null}
        {!workEntry.questionAnswer &&
        canExpandProjectedItem &&
        (expandedBody ||
          plainOutputFetches ||
          searchFallbackData !== null ||
          webFallbackData !== null ||
          todoFallbackSnapshot !== null ||
          (workEntry.projectedItem && plainOutput === undefined)) ? (
          <WorkLogDetails kind="panel">
            {workEntry.projectedItem && plainOutput === undefined ? (
              <FrostedV2StepInspector
                onInitialOutputReady={onInitialOutputReady}
                projectedItem={workEntry.projectedItem}
                environmentId={ctx.activeThreadEnvironmentId}
                cwd={ctx.markdownCwd}
                workspaceRoot={workspaceRoot}
                onOpenToolDiff={ctx.onOpenToolDiff}
                onImageExpand={expandImage}
                source={ctx.turnItemSource}
                elapsedLabel={elapsedLabel}
                isRunning={isRunning}
                isFailed={showFailedIndicator}
                locale={ctx.locale}
                toolDataCwd={toolDataCwd}
              />
            ) : plainOutput !== undefined ? (
              <FrostedReadOutputCard
                plainOutput={plainOutput}
                plainOutputFetches={plainOutputFetches}
                projectedItem={workEntry.projectedItem}
                environmentId={ctx.activeThreadEnvironmentId}
                onImageExpand={expandImage}
                source={ctx.turnItemSource}
                onInitialOutputReady={onInitialOutputReady}
                locale={ctx.locale}
              />
            ) : searchFallbackData ? (
              <DshSearchBlock data={searchFallbackData} />
            ) : webFallbackData ? (
              <DshWebBlock
                data={webFallbackData}
                onOpenLink={(url, event) => {
                  void openFallbackWebLink(url, { event });
                }}
                renderMarkdown={(md) => (
                  <ChatMarkdown
                    text={md}
                    cwd={ctx.markdownCwd}
                    threadRef={ctx.threadRef ?? undefined}
                    lineBreaks
                  />
                )}
              />
            ) : todoFallbackSnapshot ? (
              <AgyTodoChecklist variant="inline" snapshot={todoFallbackSnapshot} defaultOpen />
            ) : isCommandEntry && rawCommandText ? (
              <CommandExecutionDetailCard
                rawCommand={rawCommandText}
                cwd={toolDataCwd}
                workspaceRoot={workspaceRoot}
                exitCode={commandExitCode}
                isRunning={isRunning}
                isFailed={showFailedIndicator}
                elapsedLabel={elapsedLabel}
                streamsOutput={false}
                environmentId={ctx.activeThreadEnvironmentId}
                outputText={workEntry.detail?.trim() || null}
                pending={false}
                error={null}
                empty={!workEntry.detail?.trim()}
                locale={ctx.locale}
              />
            ) : expandedBody ? (
              <div
                data-step-detail-card="generic"
                className={cn(FROSTED_STEP_CARD_CLASS, "px-3 py-2")}
              >
                {showFailedIndicator ? (
                  <LocalizedErrorCard error={expandedBody} compact />
                ) : (
                  <ExpandableCodeBlock text={expandedBody} highlightJson locale={ctx.locale} />
                )}
              </div>
            ) : null}
          </WorkLogDetails>
        ) : null}
      </SmoothDisclosure>
    </div>
  );
}

function QuestionAnswerHistory({
  answer,
}: {
  answer: import("@prismux/core-contracts").UserInputAttachmentAnswerPayload;
}) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const attachments = Object.values(answer.attachmentsByQuestionId).flat();
  const resources = attachments.map((attachment) => ({
    _tag: "attachment" as const,
    attachmentId: attachment.id,
  }));
  const urls = useAssetUrls(activeThreadEnvironmentId, resources);
  return (
    <div
      className={cn(FROSTED_STEP_CARD_CLASS, "ms-7 space-y-2 px-3 py-2.5")}
      onClick={stopRowToggle}
    >
      {[
        ...new Set([
          ...Object.keys(answer.questionTextById ?? {}),
          ...Object.keys(answer.answers),
          ...Object.keys(answer.attachmentsByQuestionId),
        ]),
      ].map((questionId) => (
        <div key={questionId} className="space-y-1">
          {answer.questionTextById?.[questionId] ? (
            <p className="whitespace-pre-wrap text-sm font-medium text-foreground/90">
              {answer.questionTextById[questionId]}
            </p>
          ) : null}
          {getQuestionAnswerText(answer.answers[questionId]) ? (
            <p className="ms-3 whitespace-pre-wrap text-sm text-muted-foreground">
              {getQuestionAnswerText(answer.answers[questionId])}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {(answer.attachmentsByQuestionId[questionId] ?? []).map((attachment) => {
              const url = urls[attachments.indexOf(attachment)];
              return (
                <a
                  key={attachment.id}
                  href={url ?? undefined}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm text-primary underline"
                >
                  {attachment.type === "image" && url ? (
                    <img
                      src={url}
                      alt={attachment.name}
                      className="h-20 max-w-32 rounded object-contain"
                    />
                  ) : (
                    attachment.name
                  )}
                </a>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
