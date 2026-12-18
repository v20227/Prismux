import { m } from "../i18n/messages";
import { thrownErrorMessage } from "@prismux/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { ChildThreadApprovals } from "./chat/ChildThreadApprovals";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { sourceControlClients } from "@prismux/client-runtime/source-control-clients";
import { resolveNewThreadModelSelection } from "@prismux/core-shared/usageLimits";
import { queuedRunEditBlockedReason } from "@prismux/client-runtime/queued-run-edit";
import { ScrollToEndButton, WorkspaceFileDropOverlay } from "./chat/TimelineOverlays";
import { usePasteToFocusComposer } from "./chat/usePasteToFocusComposer";
import { useFocusComposerOnThreadOpen } from "./chat/useFocusComposerOnThreadOpen";
import { configuredHostedAppUrl } from "../hostedPairing";
import {
  announcedRun,
  isDetailBehindShell,
} from "@prismux/client-runtime/state/thread-activity-announcement";
import {
  deriveAvailableRevertTurnCounts,
  deriveThreadPendingBackgroundTasks,
  presentThreadShellFromProjection,
} from "./ChatView.logic";
import { usePullRequestDraftThread } from "./chat/usePullRequestDraftThread";
import { usePullRequestLinking } from "../hooks/usePullRequestLinking";
import { useComposerSelection } from "./chat/useComposerSelection";
import { useComposerFocus } from "./chat/useComposerFocus";
import { useProjectCloneBanner } from "./chat/useProjectCloneBanner";
import { useAttachmentPreviewHandoff } from "./chat/useAttachmentPreviewHandoff";
import {
  applyOptimisticUserMessagesAction,
  createOptimisticBlobPreviews,
  emptyOptimisticUserMessages,
  reconcileOptimisticUserMessages,
} from "./chat/optimisticUserMessages";
import { useTimelineRewind } from "./chat/useTimelineRewind";
import { useThreadLifecycle } from "./chat/useThreadLifecycle";
import { useRightPanelActions } from "./chat/useRightPanelActions";
import { PrismuxTopbarControls } from "../prismux/PrismuxWallpaperBridge";
import { formatAgentBrandName, resolveProviderEntryDisplayName } from "../prismux/agentBrand";
import {
  AgyWelcomeGreeting,
  AgyWelcomeSuggestions,
  resolveCurrentUserDisplayName,
} from "../prismux/AgyWelcomeHero";
import { ChatWidthDragHandles } from "../prismux/ChatWidthDragHandles";
import { useChatContentWidth } from "../prismux/chatWidthController";
import { isTriagePrompt } from "@prismux/core-shared/triagePrompt";
import {
  buildContinueInTerminalPlan,
  buildSessionContinuationSourceFromMessages,
  type ContinueInTerminalPlan,
} from "./chat/continueInTerminal.logic";
import { AgentSessionContinuationDialog } from "./chat/AgentSessionContinuationDialog";
import { supportsDualLaunchMode } from "./settings/prismuxProviderMeta";
import {
  resolveEffectiveLaunchMode,
  useProviderLaunchModePreferences,
} from "./settings/prismuxProviderMode";
import { MessageSquareIcon, TerminalIcon } from "lucide-react";
import { Button } from "./ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { type TerminalLaunchContext, useChatTerminalActions } from "./chat/useChatTerminalActions";
import {
  buildPlanExecutionPrompt,
  collectProposedPlanIds,
  resolveProposedPlanForSidebar,
  shouldAutoOpenPlanSidebar,
} from "./chat/planReview.logic";
import { proposedPlanTitle } from "@prismux/core-shared/proposedPlanText";
import { useComposerSend } from "./chat/useComposerSend";
import { useComposerResume } from "./chat/useComposerResume";
import { ThreadFind, ThreadFindCanvas } from "./chat/ThreadFindProvider";
import { closeThreadFind, openThreadFind, useThreadFindOpen } from "./chat/threadFindStore";
import { THREAD_FIND_BAR_RESERVED_HEIGHT } from "./chat/ThreadFindBar";
import { useUsageLimitRecoveryBannerItem } from "./chat/UsageLimitRecoveryBanner";
import {
  isThreadEnvironmentLocked,
  resolveDraftHeroState,
  resolveThreadErrorBanner,
} from "./ChatView.logic";
import { useQueuedRunEdit } from "./chat/useQueuedRunEdit";
import { recallCheckoutIsRepo, rememberCheckoutIsRepo } from "./ChatView.logic";
import { useLogicalProjectEnvironments } from "../hooks/useLogicalProjectEnvironments";
import { useStableCallback } from "../hooks/useStableCallback";
import { useProjectScriptEditing } from "./chat/useProjectScriptEditing";
import { createPortal } from "react-dom";
import { RightPanelSurfaceContent } from "./chat/RightPanelSurfaceContent";
import { RightPanelAgentSessionPane } from "./workspace/RightPanelAgentSessionPane";
import {
  PrismuxStageFrame,
  useWorkspaceSplitPane,
  useWorkspaceTopbarPortal,
} from "./workspace/WorkspaceTopbarPortalContext";
import { usePendingThreadRequests } from "./chat/usePendingThreadRequests";
import { isScratchProject } from "@prismux/client-runtime/state/projects";
import { resolveWorktreeRepositorySelection } from "@prismux/client-runtime/state/thread-repositories";
import { visibleThreadPullRequests } from "@prismux/core-shared/threadPullRequests";
import type { UsageLimitSourceSnapshots } from "@prismux/core-contracts";
import { feedbackBannerItem } from "./chat/ComposerFeedback";
import { freshSessionBannerItem } from "./chat/ComposerFreshSession";
import { heldComposerSendBannerItem } from "./chat/ComposerHeldSendBanner";
import { armFreshSession, disarmFreshSession, useFreshSessionArmed } from "./chat/freshSessionArms";
import { cancelHeldComposerSend, useComposerSendHeld } from "./chat/preparingComposerImages";
import { useUsageLimitsPanel } from "./chat/useUsageLimitsPanel";
import { useWorktreeSetup } from "./chat/useWorktreeSetup";
import { useChatShortcuts } from "./chat/useChatShortcuts";
import { maybeShowInitialTitleBlockedToast } from "./threadTitleRegenerationToast";
import {
  isChiefProtectedThread,
  isChiefWorkspaceProject,
} from "./sidebar/sidebarWorkspaceGrouping";
import { ChiefWorkspaceBanner } from "../prismux/ChiefWorkspaceBanner";
import * as Schema from "effect/Schema";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  type AssistantCitation,
  type ResponseContextRecord,
  type ChatFileAttachment,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type PreviewAnnotationPayload,
  ProviderInstanceId,
  type ServerProvider,
  type ScopedThreadRef,
  type ThreadId,
  ProviderInteractionMode,
  resolveIdleCompaction,
  RuntimeMode,
} from "@prismux/core-contracts";
import {
  canResumeThread,
  deriveProviderSubagentStatus,
  deriveProviderExtensionStatuses,
  deriveReportedModelSelection,
  deriveResumableRunId,
  formatModelSelectionEffort,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveLatestThreadRun,
  deriveThreadStructureRuntime,
} from "@prismux/client-runtime/state/thread-execution";
import {
  resolveWorkflowOpening,
  workflowOpeningParentThreadId,
} from "@prismux/client-runtime/state/subagentRuntime";
import {
  getUserQueuedThreadRuns,
  threadCanSteer,
  threadSupportsProviderHandoff,
} from "@prismux/client-runtime/state/thread-workflows";
import { resolvePendingHandoff } from "@prismux/client-runtime/handoff";
import { HandoffRow } from "./chat/V2LifecycleRow";
import {
  codexFeedbackMessage,
  deriveWorkspaceMutationId,
  isCompleteTurnItemRow,
  shouldShowLoadEarlierControl,
  type CodexFeedbackSubmission,
} from "@prismux/client-runtime/state/threads";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@prismux/client-runtime/environment";
import { formatModelSlugName, resolveSelectableModel } from "@prismux/core-shared/model";
import { projectScriptCwd, resolveProjectScripts } from "@prismux/core-shared/projectScripts";
import { resolveProjectSettings } from "@prismux/core-shared/projectSettings";
import { orchestrationV2WorktreePending } from "@prismux/core-shared/orchestrationV2ThreadError";
import { resolveThreadReferenceCopyTarget } from "@prismux/client-runtime/thread-reference";
import { resolveTerminalSessionLabel } from "@prismux/core-shared/terminalLabelsCopy";
import { useAtomValue } from "@effect/atom-react";
import {
  type CSSProperties,
  lazy,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BackgroundThreadContext, HiddenThreadContext } from "./chat/backgroundThread";
import { WorkspaceMutationIdContext } from "./chat/ChatMarkdownMedia";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  assistantCitationFromLocation,
  useSideChatCitationReveal,
} from "../lib/assistantCitationNavigation";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { shallow } from "zustand/vanilla/shallow";
import { useShallow } from "zustand/react/shallow";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@prismux/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { isElectron } from "../env";
import { useActiveThreadRef } from "../hooks/useActiveThreadRef";
import { composerRequiresModifier } from "../composer-logic";
import {
  derivePhase,
  deriveActiveWorkStartedAt,
  deriveCanInterruptRunningThread,
  deriveRevertTurnCountByUserMessageId,
  findRevertCheckpoint,
  isLatestRunSettled,
} from "../session-logic";
import { type LegendListRef } from "@legendapp/list/react";
import { useWorkspaceRevision } from "../hooks/useWorkspaceRevision";
import { DEFAULT_INTERACTION_MODE, type ChatMessage } from "../types";
import { buildThreadRouteParams } from "../threadRoutes";
import { useTheme } from "../hooks/useTheme";
import { copyThreadReference } from "../lib/copyThreadReference";
import { subscribeSnapShotComposerFocus } from "../lib/desktopSnapShot";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { FileMetadataThreadProvider } from "../hooks/FileMetadataThreadProvider";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";
import {
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectPaneOverviewOpen,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { isPreviewSupportedInRuntime, useThreadPreviewState } from "../previewStateStore";
import { previewRuntimeTabId } from "../browser/previewRuntimeTabId";
import {
  ThreadPreviewMiniPlayer,
  useThreadPreviewCanvasSource,
} from "./preview/ThreadPreviewMiniPlayer";
import { createChatCanvasStore } from "./chat/canvasStore";
import { usePreviewSession } from "./preview/usePreviewSession";
import { getConfiguredPreviewUrls } from "./preview/previewEmptyStateLogic";

import {
  previewMiniPlayerSourceKey,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "../previewMiniPlayerStore";
import { threadPullRequestPanelTarget } from "./pullRequest/pullRequestDetail.logic";
import { LinkPullRequestDialogHost } from "./pullRequest/LinkPullRequestDialog";
import { GuestPendingMessages } from "./chat/GuestShareControls";
import { useDeviceState, useDeviceSupportEnabled } from "~/state/device";
import { BranchToolbar, type BranchToolbarHandle } from "./BranchToolbar";
import { makeWorkspaceFileDropHandlers } from "./chat/workspaceFileDrop";
import { isEditableFocused } from "../lib/editableFocus";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@prismux/core-shared/keybindings";
import { formatShortcutLabelsForCommand, shortcutLabelForCommand } from "../keybindings";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { projectScriptIdFromCommand } from "~/projectScripts";
import { newMessageId } from "~/lib/utils";
import {
  composeSideAskPromptWithCitations,
  consumePendingSideAskCitations,
  deliverCitationToSideThread,
  enqueueSideAskCitation,
  extractSideAskTitleFromPrompt,
  isInSideChatPane,
  resolveThreadOpenRoute,
  type SideChatParentPanel,
} from "~/lib/sideChatPane";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  shouldShowInstanceBadge,
} from "../providerInstances";
import { resolveProjectDefaultModelSelectionForDraft } from "../reasoningEffort";
import {
  useClientSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { usePanelAnimationSettings, usePanelPresence } from "../panelAnimations";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useWorktreeRepositoryChoices } from "../hooks/useWorktreeRepositoryChoices";
import { useRememberedWorktreeRepositories } from "../worktreeRepositoryChoiceStore";
import { useOpenPanelPullRequestUrl } from "../hooks/useOpenPanelPullRequestUrl";
import { isPreviewFocused } from "../lib/previewFocus";
import { getTerminalFocusOwner } from "../lib/terminalFocus";
import { draftModelSelectionApplies, threadHasStarted } from "../lib/chatThreadActions";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@prismux/client-runtime/state/project-grouping";
import {
  isSameSidebarThreadRef,
  useSidebarPendingFileDropStore,
} from "../sidebarPendingFileDropStore";
import {
  composerDraftHasUserContent,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  composerTargetKey,
  useComposerDraftStore,
  DraftId,
} from "../composerDraftStore";
import {
  formatTerminalContextLabel,
  formatTerminalContextReference,
  normalizeTerminalContextText,
  type TerminalContextDraft,
  type TerminalContextSelection,
} from "../lib/terminalContext";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@prismux/core-shared/composerContextReferences";
import type { TerminalContextRecord } from "@prismux/core-contracts";
import { collectInlineContextIds } from "../lib/composerContextReferences";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useKnownTerminalSessions, useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useEnvironmentQueryRefresh } from "../state/query";
import { revisionedQuery } from "../state/revisionedQuery";
import { useEnvironmentScope } from "~/state/session";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { hostEnvironmentIdAtom } from "../state/primaryEnvironment";
import { threadEnvironment } from "../state/threads";
import {
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
  resolveProvidersForCwd,
} from "@prismux/client-runtime/providerSkills";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../state/vcs";
import {
  type EnvironmentPresentation,
  useEnvironment,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironment,
} from "../state/environments";
import {
  resolveThreadDetailRef,
  useEnvironmentSupportsServerBrowser,
  useProject,
  useQuietThreadProjection,
  useThreadUpdatedAt,
  useThreadLastVisitedAt,
  useQuietThreadVisibleTurnItems,
  useThreadError,
  useThreadStatus,
  useThreadHistory,
  readThreadShell,
  readThreadVisibleTurnItems,
  useQuietThreadShell,
  useThreadCheckpointSummaries,
  useThreadShells,
} from "../state/entities";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";
import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "./chat/ExpandedImageDialog";
import { FloatingResourceWindowHost } from "./prismux/FloatingResourceWindowHost";
import { openUrlInPreview } from "../browser/openFileInPreview";
import { previewEnvironment } from "../state/preview";
import {
  BranchRestoreConfirmHost,
  DeviceSetupDialogHost,
  openBranchRestoreConfirm,
  PullRequestThreadDialogHost,
  RevertConfirmHost,
} from "./chat/ChatOverlayHosts";
import type { AssistantCitationRequest } from "./chat/AssistantCitationSource";
import { createSelectionToolbarShortcutConfig } from "./chat/AssistantSelectionToolbar";
import { useCitedHistory } from "./chat/citationProcedure";
import type { MessagesTimelineHistoryControls } from "./chat/MessagesTimeline";
import { ThreadTimeline } from "./chat/ThreadTimeline";
import { NativeChildWorkDialog } from "./chat/NativeChildWorkDialog";
import { useAgentAuxActivation } from "../prismux/agentAux/useAgentAuxActivation";
import { ProviderSubagentBar } from "./chat/ProviderSubagentBar";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import { resolveScrollToEndClearance } from "./composerFooterLayout";
import { ChatHeader } from "./chat/ChatHeader";
import { useSideChat } from "./chat/useSideChat";
import {
  deriveBtwThreadTitle,
  isBtwSideThread,
  normalizeBtwDisplayTitle,
  resolveBtwRuntimeMode,
} from "./chat/btwMode";
import { sideThreadComposer, sideThreadKindOf } from "@prismux/client-runtime/side-thread";
import { useOpenSurfaceInMainView } from "../hooks/useOpenSurfaceInMainView";
import { useRemoteOpenState } from "~/remoteOpen";
import { shouldShowOpenInPicker } from "./chat/OpenInPicker.logic";
import { useOpenFavoriteEditorShortcut } from "./chat/OpenInPickerShortcut";
import {
  PanelLayoutControls,
  type PanelLayoutControlsProps,
  RightPanelMaximizeControl,
  ThreadPanelHeaderControl,
  WorkspaceTitlebarControls,
} from "./chat/PanelLayoutControls";
import type { ExpandedImagePreview } from "./chat/ExpandedImagePreview";
const SessionOverviewPanel = lazy(() =>
  import("./overview/SessionOverviewPanel").then((module) => ({
    default: module.SessionOverviewPanel,
  })),
);
import { resolveFloatingOverviewComposerHeight } from "./overview/sessionOverview.logic";
import { NoActiveThreadState } from "./NoActiveThreadState";
import {
  resolveEffectiveEnvMode,
  resolveLocalCheckoutBranchMismatch,
  shouldShowComposerContextStrip,
  shouldShowEnvironmentIndicator,
} from "./BranchToolbar.logic";
import {
  buildBlockingProviderComposerBannerItem,
  dismissProviderStatusBannerForSession,
  getProviderStatusDismissalKey,
  isBlockingProviderStatus,
  pushNonBlockingProviderWarningToast,
  shouldShowProviderStatusBanner,
  useProviderStatusBannerDismissed,
} from "./chat/ProviderStatusBanner";
import {
  dismissThreadErrorBannerForSession,
  getThreadErrorBannerKey,
  isThreadErrorBannerDismissedForSession,
  pushThreadErrorToast,
  shouldShowThreadErrorBanner,
} from "./chat/ThreadErrorBanner";
import { orderProviderInstanceEntries } from "./chat/ProviderModelPicker.logic";
import { resolveProviderBrandIdForEntry } from "./workspace/workspaceQuickLaunch.logic";
import { diagnoseModelError } from "../prismux/errorDiagnostics";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./chat/QueuedRunsControl";
import { useThreadLinkedPullRequest } from "./pullRequest/useThreadLinkedPullRequest";
import { useProactivePanels } from "../hooks/useProactivePanels";
import { isPaneOrThreadInActiveArena, useSplitArenaStore } from "./workspace/splitArenaStore";
import { useIncrementalTimelineEntries } from "../hooks/useIncrementalTimelineEntries";
import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import { AgyTodoChecklist } from "./chat/AgyTodoChecklist";
import { modelFallbackBannerItem } from "./chat/ComposerUsageLimits";
import { ComposerSurface } from "./chat/ComposerSurface";
import { ComposerLiveTelemetryStrip } from "./chat/ComposerLiveTelemetryStrip";
import { useSessionCallTelemetry } from "./chat/useSessionCallTelemetry";
import { resolveThreadSyncPhase } from "../threadSync";
import {
  buildPrismuxFreshCompactionPrompt,
  hasAvailableCompactionProvider,
  resolveCompactExecutionStrategy,
} from "./chat/compaction.logic";
import {
  deriveLatestContextWindowSnapshot,
  hasDismissedResumeCompaction,
  latestProviderTurnTokenUsage,
  shouldOfferResumeCompaction,
} from "@prismux/client-runtime/state/context-window";
import {
  MOBILE_COMPOSER_VIEW_TRANSITION_NAME,
  MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME,
} from "./chat/draftHeroTransition";
import {
  buildLocalDraftThread,
  deriveCommittedServerUserMessageIds,
  deriveTimelineWorking,
  dismissBranchMismatchForSession,
  shouldRenderPreviewMiniPlayer,
  deriveLockedProvider,
  resolveFileAttachmentUrl,
  resolveComposerProviderSelection,
  resolveThreadMetadataUpdateForNextTurn,
  resolveSendEnvMode,
  startNewThreadForProject,
  codexArtifactTemplatePromptToAppend,
  shouldRefocusComposerOnWindowFocus,
  hasCompactableConversation,
} from "./ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useComposerHandleContext } from "../composerHandleContext";
import { clampFileAttachmentUploadBytes } from "@prismux/client-runtime/state/attachments";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { observeResize } from "~/lib/observeResize";
import { ThreadVisitWatermark } from "./chat/ThreadVisitWatermark";
import { ChatTerminalDrawers } from "./chat/ChatTerminalDrawers";
import { ChatRightPanel } from "./chat/ChatRightPanel";
import { useDraftEnvironmentRouting } from "./chat/useDraftEnvironmentRouting";
import { branchMismatchBannerItem, extensionStatusBannerItem } from "./chat/ThreadActivityBanners";
import { ThreadNow } from "./chat/ThreadNow";
import { threadRuntimeIsActive, type ThreadStructure } from "@prismux/client-runtime/state/shell";
import { useDelayedStatus } from "../hooks/useDelayedStatus";
import { useTimelineFollow } from "./chat/useTimelineFollow";
import {
  type EnvironmentUnavailableState,
  useSystemComposerBanners,
} from "./chat/useSystemComposerBanners";
import { useDraftHeroLayoutTransition } from "./chat/useDraftHeroLayoutTransition";
import { useLocalDispatchState } from "./chat/useLocalDispatchState";
import { draftFanoutSelectionsAtom, draftSendState } from "./chat/chatViewSend";
import {
  isCompactCommandMessage,
  type LocalThreadErrorEntry,
  makeThreadErrorSetter,
} from "./ChatView.logic";

const EMPTY_PROVIDERS: ServerProvider[] = [];
const EMPTY_PROVIDER_MODELS: ServerProvider["models"] = [];
const EMPTY_USAGE_LIMIT_SOURCES: UsageLimitSourceSnapshots = [];
import type { CodexArtifactTemplate } from "@prismux/core-shared/codexArtifactTemplates";

const EMPTY_FEEDBACK_SUBMISSIONS: ReadonlyArray<CodexFeedbackSubmission> = [];
const EMPTY_PROVIDER_SKILLS: ServerProvider["skills"] = [];
const EMPTY_TURN_ITEMS: ThreadStructure["turnItems"] = [];
const EMPTY_RUNS: ThreadStructure["runs"] = [];
const EMPTY_AUTO_UPDATE_ENVIRONMENTS: ReadonlyArray<EnvironmentPresentation> = [];
const EMPTY_COMPOSER_BANNER_ITEMS: ReadonlyArray<ComposerBannerStackItem> = [];

const EMPTY_PENDING_FILE_SURFACE_IDS: ReadonlySet<string> = new Set();

interface ChatViewSplitPaneProps {
  readonly paneId: string;
  readonly isFocused: boolean;
  readonly onFocusPane: () => void;
}

type ChatViewProps =
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      /** A side chat in its parent's right panel; the parent keeps the keyboard and workspace UI. */
      embedded?: SideChatParentPanel;
      /** Split-pane ownership metadata when rendered inside a multi-pane workspace split. */
      splitPane?: ChatViewSplitPaneProps;
      routeKind: "server";
      draftId?: never;
    }
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      embedded?: never;
      /** Split-pane ownership metadata when rendered inside a multi-pane workspace split. */
      splitPane?: ChatViewSplitPaneProps;
      routeKind: "draft";
      draftId: DraftId;
    };

const DismissedFallbackWindowSchema = Schema.NullOr(Schema.String);

const ignoreComposerFocus = () => {};

export default function ChatView(props: ChatViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const {
    environmentId,
    threadId,
    routeKind,
    onDiffPanelOpen,
    reserveTitleBarControlInset = true,
    forceExpandedMobileComposer = false,
    embedded: parentPanel,
    splitPane: splitPaneProp,
  } = props;
  const embedded = parentPanel !== undefined;
  const splitPaneContext = useWorkspaceSplitPane();
  const inSplitWorkspace = !embedded && (splitPaneProp !== undefined || splitPaneContext.inSplit);
  const currentPaneId = embedded
    ? null
    : (splitPaneProp?.paneId ?? splitPaneContext.paneId ?? null);
  const isPaneFocused = embedded
    ? false
    : (splitPaneProp?.isFocused ?? splitPaneContext.isFocused ?? true);
  const focusOwnPaneStable = useStableCallback(() => {
    if (splitPaneProp) {
      splitPaneProp.onFocusPane();
    } else if (currentPaneId) {
      splitPaneContext.onFocusPane?.(currentPaneId);
    }
  });
  // Single-pane views own ChatRightPanel + topbar controls directly; split panes delegate to the
  // unified workspace-level split right sidebar dock while keeping per-pane overview & telemetry.
  const ownsRightPanel = !embedded && !inSplitWorkspace;
  const ownsGlobalSideEffects = !embedded && (!inSplitWorkspace || isPaneFocused);
  const panelHostShell = useQuietThreadShell(parentPanel?.hostRef ?? null);
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const draftId = routeKind === "draft" ? props.draftId : null;
  const handleNewThread = useNewThreadHandler();
  const routeThreadRef = scopeThreadRef(environmentId, threadId);
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- publishes the committed route thread key to a ref that async handlers check before applying results
  useLayoutEffect(() => {
    currentRouteThreadKeyRef.current = routeThreadKey;
    return () => {
      currentRouteThreadKeyRef.current = null;
    };
  }, [routeThreadKey]);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const setThreadRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  const setThreadInteractionMode = useOrchestrationCommand(threadEnvironment.setInteractionMode, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const openFloatingPreviewUrl = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const baseComposerDraftTarget: ScopedThreadRef | DraftId =
    routeKind === "server" ? routeThreadRef : props.draftId;
  const draftThread = useComposerDraftStore((store) =>
    routeKind === "server"
      ? store.getDraftSessionByRef(routeThreadRef)
      : draftId
        ? store.getDraftSession(draftId)
        : null,
  );
  const serverThreadShell = useQuietThreadShell(routeThreadRef);
  const routeThreadDetailRef = resolveThreadDetailRef(routeThreadRef, {
    shellExists: serverThreadShell !== null,
    waitForShell: draftThread !== null,
  });
  const serverThreadProjection = useQuietThreadProjection(routeThreadDetailRef);
  const serverProjection = serverThreadProjection?.projection ?? null;
  // Only the shell-less fallback needs these; with a shell, the shell carries them.
  const fallbackDetailRef = serverThreadShell === null ? routeThreadDetailRef : null;
  const fallbackUpdatedAt = useThreadUpdatedAt(fallbackDetailRef);
  const fallbackLastVisitedAt = useThreadLastVisitedAt(fallbackDetailRef);
  const serverThread =
    serverThreadShell !== null || serverProjection === null || fallbackUpdatedAt === null
      ? serverThreadShell
      : presentThreadShellFromProjection(environmentId, threadId, serverProjection, {
          updatedAt: fallbackUpdatedAt,
          lastVisitedAt: fallbackLastVisitedAt,
        });
  const promptRef = useRef("");
  const localComposerRef = useRef<ChatComposerHandle | null>(null);
  const composerRef = useComposerHandleContext() ?? localComposerRef;
  const queuedRunEdit = useQueuedRunEdit({
    environmentId,
    routeThreadRef,
    threadDraftTarget: baseComposerDraftTarget,
    activeThreadId: serverThread !== null || draftThread !== null ? threadId : null,
    serverProjection,
    promptRef,
    composerRef,
  });
  const composerDraftTarget = queuedRunEdit.draftTarget;
  const reportedModelSelection = serverProjection
    ? deriveReportedModelSelection(serverProjection)
    : null;
  const threadStatus = useThreadStatus(routeThreadDetailRef);
  const threadSyncError = useThreadError(routeThreadDetailRef);
  const threadSyncPhase = resolveThreadSyncPhase({
    detailExists: serverProjection !== null,
    shellExists: serverThread !== null,
    status: threadStatus,
    hasError: threadSyncError !== null,
  });
  const threadDetailLoading = threadSyncPhase === "loading";
  // Held back briefly, so a quick sync does not flash a status line at the end of the timeline.
  const delayedThreadSyncPhase = useDelayedStatus(routeThreadKey, threadSyncPhase);
  const activeProviderThread = serverProjection?.providerThreads.find(
    (thread) => thread.id === serverProjection.thread.activeProviderThreadId,
  );
  const activeThreadLiveTokenUsage = latestProviderTurnTokenUsage(
    serverProjection?.providerTurns ?? [],
    serverProjection,
    activeProviderThread,
  );
  const serverVisibleTurnItems = useQuietThreadVisibleTurnItems(routeThreadDetailRef);
  const serverThreadHistory = useThreadHistory(routeThreadDetailRef);
  const threadHistoryControls = (() => {
    if (routeThreadDetailRef === null || !shouldShowLoadEarlierControl(serverThreadHistory)) {
      return undefined;
    }
    return {
      hasMoreHistory: serverThreadHistory.hasMoreHistory,
      loading: serverThreadHistory.loading,
      error: serverThreadHistory.error,
      onLoadEarlier: (throughEntryId) => {
        void loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: {
            threadId: routeThreadDetailRef.threadId,
            ...(throughEntryId === undefined ? {} : { throughEntryId }),
          },
        });
      },
    };
  })() as MessagesTimelineHistoryControls | undefined;
  const committedServerMessageIds = deriveCommittedServerUserMessageIds(serverVisibleTurnItems);
  // Queued messages have no turn item until starting, so cancellation must retire their optimistic rows
  // separately.
  const serverAcknowledgedUserMessageIds = (() => {
    const ids = new Set(committedServerMessageIds);
    for (const message of serverProjection?.messages ?? []) {
      if (message.role === "user") ids.add(message.id);
    }
    return ids;
  })();
  const settings = useEnvironmentSettings(environmentId);
  const clientSettingsHydrated = useClientSettingsHydrated();
  const timestampFormat = settings.timestampFormat;
  const navigate = useNavigate();
  // Selects primitives: an object here is new on every router store update, which
  // re-renders ChatView on unrelated navigation state changes.
  const citationHref = useLocation({ select: (location) => location.href });
  const citationKey = useLocation({
    select: (location) => location.state.assistantCitationActivation ?? location.state.__TSR_key,
  });
  const citationLocation = { href: citationHref, key: citationKey };
  const locationCitation = assistantCitationFromLocation(citationLocation.href);
  const citationActivation = citationLocation.key ?? citationLocation.href;
  const citationRequest = (
    locationCitation &&
    locationCitation.environmentId === environmentId &&
    locationCitation.threadId === threadId
      ? { citation: locationCitation, key: citationActivation }
      : null
  ) as AssistantCitationRequest | null;
  useSideChatCitationReveal(
    ownsGlobalSideEffects ? routeThreadRef : null,
    locationCitation,
    citationActivation,
  );
  const citationHistory = useCitedHistory(citationRequest);
  const { resolvedTheme } = useTheme();
  const composerRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.runtimeMode ?? null,
  );
  const composerActiveProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.activeProvider ?? null,
  );
  const composerModelSelectionExplicit = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.modelSelectionExplicit === true,
  );
  const composerSelectedModelSelection = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft?.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
  });
  const composerHasAttachments = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return (draft?.images.length ?? 0) > 0 || (draft?.files.length ?? 0) > 0;
  });
  const referencedThreadContexts = useComposerDraftStore(
    useShallow((store) => {
      const draft = store.getComposerDraft(composerDraftTarget);
      if (!draft?.threadContexts.length) return [];
      // Linked prompts can replace text without pruning stored context records.
      const referenced = new Set(collectInlineContextIds(draft.prompt));
      return draft.threadContexts.filter((record) => referenced.has(record.contextId));
    }),
  );
  const composerHasNonPromptContent = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft ? composerDraftHasUserContent({ ...draft, prompt: "" }) : false;
  });
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);
  const branchToolbarRef = useRef<BranchToolbarHandle>(null);
  const citeAssistantText = (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => {
    const inserted = composerRef.current?.citeAssistantText(citation, sourceAnchor) ?? false;
    if (!inserted) {
      toastManager.add({
        type: "warning",
        title: gt("The composer is not ready"),
        description: gt(
          "Try citing the selection after the connection or pending input is resolved.",
        ),
      });
    }
    return inserted;
  };
  const citeAssistantTextStable = useStableCallback(citeAssistantText);
  const replyToResponseStable = useStableCallback((response: ResponseContextRecord) => {
    const accepted = composerRef.current?.replyToResponse(response) ?? false;
    if (!accepted) {
      toastManager.add({
        type: "warning",
        title: gt("The composer is not ready"),
        description: gt("Try replying after the connection or pending input is resolved."),
      });
    }
    return accepted;
  });
  const [isWorkspaceFileDragActive, setIsWorkspaceFileDragActive] = useState(false);
  const [optimisticBlobPreviews] = useState(createOptimisticBlobPreviews);
  const [heldOptimisticUserMessages, setHeldOptimisticUserMessages] = useState(() =>
    emptyOptimisticUserMessages(threadId),
  );
  // Acknowledged messages leave the timeline in the same render the server's copy enters it.
  const optimisticState = reconcileOptimisticUserMessages(
    heldOptimisticUserMessages,
    threadId,
    serverAcknowledgedUserMessageIds,
  );
  if (optimisticState !== heldOptimisticUserMessages) {
    // Idempotent, and a discarded render only delays revocation to the thread's end.
    optimisticBlobPreviews.handOff(optimisticState);
    setHeldOptimisticUserMessages(optimisticState);
  }
  const optimisticUserMessages = optimisticState.messages;
  const setOptimisticUserMessages = (action: SetStateAction<ChatMessage[]>) =>
    setHeldOptimisticUserMessages((state) =>
      applyOptimisticUserMessagesAction(state, threadId, action),
    );
  // Draft ids survive promotion and expire on navigation, keeping the pending resend scoped correctly.
  const [workLocallyResendDraftId, setWorkLocallyResendDraftId] = useState<DraftId | null>(null);
  const [feedbackSubmissionsByThreadKey, setFeedbackSubmissionsByThreadKey] = useState<
    Record<string, ReadonlyArray<CodexFeedbackSubmission>>
  >({});
  const feedbackSubmissions =
    feedbackSubmissionsByThreadKey[routeThreadKey] ?? EMPTY_FEEDBACK_SUBMISSIONS;
  const feedbackUploading = feedbackSubmissions.some(
    (submission) => submission.status === "uploading",
  );
  const [localDraftErrorsByDraftId, setLocalDraftErrorsByDraftId] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const [localServerErrorsByThreadKey, setLocalServerErrorsByThreadKey] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const isRevertingCheckpoint = useComposerDraftStore((store) =>
    store.rewindingThreadKeys.has(routeThreadKey),
  );

  const workspaceFileDragRouteKey = `${routeThreadKey}:${draftId ?? ""}`;
  const [workspaceFileDragRoute, setWorkspaceFileDragRoute] = useState(workspaceFileDragRouteKey);
  if (workspaceFileDragRoute !== workspaceFileDragRouteKey) {
    setWorkspaceFileDragRoute(workspaceFileDragRouteKey);
    setIsWorkspaceFileDragActive(false);
  }

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- window dragend listener that clears the workspace file drag state
  useEffect(() => {
    if (!isWorkspaceFileDragActive) return;
    const clearWorkspaceFileDrag = () => setIsWorkspaceFileDragActive(false);
    window.addEventListener("dragend", clearWorkspaceFileDrag);
    return () => window.removeEventListener("dragend", clearWorkspaceFileDrag);
  }, [isWorkspaceFileDragActive]);
  const prefersPlanSidebarSheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const isMobileViewport = useMediaQuery("max-sm");
  // Focusing the composer without a tap raises the on-screen keyboard on touch devices.
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const [workspaceLayoutElement, setWorkspaceLayoutElement] = useState<HTMLDivElement | null>(null);
  const [terminalUiLaunchContext, setTerminalUiLaunchContext] =
    useState<TerminalLaunchContext | null>(null);
  // Overrides chosen before a server thread's first turn; they belong to that thread only.
  const [pendingServerThreadEnvModeEntry, setPendingServerThreadEnvModeEntry] = useState<{
    readonly threadId: ThreadId;
    readonly mode: DraftThreadEnvMode;
  } | null>(null);
  const [pendingServerThreadBranchEntry, setPendingServerThreadBranchEntry] = useState<{
    readonly threadId: ThreadId;
    readonly branch: string | null;
  } | null>(null);
  const [
    pendingServerThreadStartFromOriginByThreadId,
    setPendingServerThreadStartFromOriginByThreadId,
  ] = useState<Record<string, boolean>>({});
  const legendListRef = useRef<LegendListRef | null>(null);
  const conversationArea = workspaceAreaProps("conversation", 1, gt("Conversation"));
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [composerTimelineInset, setComposerTimelineInset] = useState(0);
  const composerTimelineInsetRef = useRef(0);
  const [composerReservedHeight, setComposerReservedHeight] = useState(0);
  const composerReservedHeightRef = useRef(0);
  const composerExpandedHeightRef = useRef(0);
  const [floatingOverviewComposerHeight, setFloatingOverviewComposerHeight] = useState(0);
  const floatingOverviewComposerHeightRef = useRef(0);
  const [floatingOverviewCanvasHeight, setFloatingOverviewCanvasHeight] = useState(0);
  const floatingOverviewCanvasHeightRef = useRef(0);
  const [scrollToEndClearance, setScrollToEndClearance] = useState(0);
  const fanoutSelectionsAtom = draftFanoutSelectionsAtom(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
  const multipleModelSelections = useAtomValue(fanoutSelectionsAtom);
  const setMultipleModelSelections = (
    selections: SetStateAction<ReadonlyArray<ModelSelection> | null>,
  ) => {
    appAtomRegistry.update(fanoutSelectionsAtom, (current) =>
      typeof selections === "function" ? selections(current) : selections,
    );
  };
  const setMultipleModelSelectionsStable = useStableCallback(setMultipleModelSelections);
  const feedbackUploadsInFlightRef = useRef(new Set<string>());

  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef),
  );

  const fallbackDraftProjectRef = draftThread
    ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
    : null;
  const fallbackDraftProject = useProject(fallbackDraftProjectRef);
  const localDraftError = serverThread
    ? null
    : ((draftId ? localDraftErrorsByDraftId[draftId]?.message : null) ?? null);
  const localServerError = localServerErrorsByThreadKey[routeThreadKey]?.message ?? null;
  const promotedDraftError =
    serverThread && draftId ? localDraftErrorsByDraftId[draftId] : undefined;
  if (promotedDraftError !== undefined && draftId) {
    const remainingDraftErrors = { ...localDraftErrorsByDraftId };
    delete remainingDraftErrors[draftId];
    setLocalDraftErrorsByDraftId(remainingDraftErrors);
    const currentEntry = localServerErrorsByThreadKey[routeThreadKey];
    if (
      currentEntry === undefined ||
      (currentEntry.at <= promotedDraftError.at &&
        currentEntry.message !== promotedDraftError.message)
    ) {
      setLocalServerErrorsByThreadKey({
        ...localServerErrorsByThreadKey,
        [routeThreadKey]: promotedDraftError,
      });
    }
  }
  const nowMinute = useNowMinute();
  const draftProviders = draftThread
    ? (providersByEnvironment.get(draftThread.environmentId) ?? [])
    : [];
  const draftDefaultModelSelection = draftThread
    ? resolveProjectDefaultModelSelectionForDraft(
        resolveProjectSettings(
          settings,
          fallbackDraftProject?.id ?? null,
          fallbackDraftProject ?? undefined,
        ),
        draftProviders,
      )
    : null;
  const draftModelResolution = draftThread
    ? resolveNewThreadModelSelection({
        defaultSelection:
          draftDefaultModelSelection ??
          resolveProjectDefaultProviderModelSelection(
            draftProviders,
            settings,
            draftThread.projectId,
          ),
        fallbackSelection: settings.fallbackModelSelection,
        providers: draftProviders,
        settings,
        projectId: draftThread.projectId,
        now: Date.parse(`${nowMinute}:00Z`),
      })
    : null;
  const draftFallback = draftModelResolution?.fallback ? draftModelResolution : null;
  const localDraftThread = draftThread
    ? buildLocalDraftThread(
        threadId,
        draftThread,
        (draftFallback ? draftFallback.selection : draftDefaultModelSelection) ??
          NO_PROVIDER_MODEL_SELECTION,
        messages,
      )
    : undefined;
  const isServerThread = serverThread !== null;
  const activeThread = isServerThread ? serverThread : localDraftThread;
  const serverLatestRun =
    serverProjection === null ? null : deriveLatestThreadRun(serverProjection);
  const serverActivityRun =
    serverProjection === null ? null : deriveThreadActivityRun(serverProjection);
  const serverRuntime =
    serverProjection === null ? null : deriveThreadStructureRuntime(serverProjection);
  const runlessWorkStartedAt =
    serverProjection === null ? null : deriveRunlessWorkStartedAt(serverProjection);
  const providerSubagentStatus =
    serverProjection === null ? null : deriveProviderSubagentStatus(serverProjection);
  const sideThreadKind = serverThread === null ? null : sideThreadKindOf(serverThread.source);
  const isProviderSubagent =
    sideThreadKind !== null && sideThreadComposer(sideThreadKind) === "read-only";
  const supportsProviderSwitchingViaHandoff = threadSupportsProviderHandoff(serverProjection);
  const activeLatestRun = isServerThread ? serverLatestRun : (activeThread?.latestRun ?? null);
  const activeActivityRun = isServerThread ? serverActivityRun : (activeThread?.latestRun ?? null);
  const activeRuntime = isServerThread ? serverRuntime : (activeThread?.runtime ?? null);
  const hasHeldQueuedRuns =
    isServerThread &&
    serverProjection?.runs.some((run) => run.status === "queued" && run.queueHeld === true) ===
      true;
  const resumableRunId =
    !isServerThread || serverProjection === null
      ? null
      : deriveResumableRunId(serverProjection, serverRuntime);
  const canResume =
    serverProjection !== null &&
    canResumeThread(serverProjection, resumableRunId, hasHeldQueuedRuns);
  const parentSubagentThreadId =
    activeThread?.lineage.relationshipToParent === "subagent"
      ? activeThread.lineage.parentThreadId
      : null;
  const parentSubagentEnvironmentId = activeThread?.environmentId ?? null;
  const parentSubagentThreadRef = (() => {
    if (parentSubagentEnvironmentId === null || parentSubagentThreadId === null) {
      return null;
    }
    return scopeThreadRef(parentSubagentEnvironmentId, parentSubagentThreadId);
  })();
  const parentSubagentThread = useQuietThreadShell(parentSubagentThreadRef);
  // Workflow threads open with a script; their replacement plan lives on the parent's coordinator row.
  const workflowOpeningParentId =
    serverProjection === null
      ? null
      : workflowOpeningParentThreadId({
          thread: serverProjection.thread,
          messages: serverProjection.messages,
        });
  const workflowOpeningParentProjection = useQuietThreadProjection(
    workflowOpeningParentId === null || parentSubagentEnvironmentId === null
      ? null
      : scopeThreadRef(parentSubagentEnvironmentId, workflowOpeningParentId),
  );
  const workflowOpening =
    serverProjection === null || workflowOpeningParentId === null
      ? null
      : resolveWorkflowOpening(
          {
            thread: serverProjection.thread,
            messages: serverProjection.messages,
            parentSubagents: workflowOpeningParentProjection?.projection.subagents ?? null,
          },
          messages,
        );
  // A linked environment's agent may have delegated this thread from there.
  const delegatedFrom = activeThread?.delegatedFrom ?? null;
  const delegatedFromEnvironment = useEnvironment(delegatedFrom?.environmentId ?? null);
  const delegatedFromRef =
    delegatedFrom === null
      ? null
      : scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const delegatedFromThread = useQuietThreadShell(delegatedFromRef);
  const sideChatParentRef =
    activeThread?.lineage.sideChat === true && activeThread.lineage.parentThreadId !== null
      ? scopeThreadRef(activeThread.environmentId, activeThread.lineage.parentThreadId)
      : null;
  const sideChatParent = useQuietThreadShell(sideChatParentRef);
  const parentThreadLink = (() => {
    if (sideChatParentRef !== null) {
      const title = sideChatParent?.title ?? gt("Parent thread");
      // Embedded, the parent is the view around it.
      if (embedded) return { title, sideChat: true };
      return {
        title,
        sideChat: true,
        open: (): void => {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(sideChatParentRef),
          });
        },
      };
    }
    if (parentSubagentThreadRef !== null) {
      const title = parentSubagentThread?.title ?? gt("Parent thread");
      // Embedded in its parent's panel, the parent is the view around it.
      if (
        parentPanel !== undefined &&
        scopedThreadKey(parentPanel.hostRef) === scopedThreadKey(parentSubagentThreadRef)
      ) {
        return { title };
      }
      return {
        title,
        open: (): void => {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(
              resolveThreadOpenRoute(parentSubagentThreadRef, parentSubagentThread),
            ),
          });
        },
      };
    }
    if (delegatedFrom === null || delegatedFromRef === null) return null;
    const parentRef = delegatedFromRef;
    return {
      title: delegatedFromThread?.title ?? delegatedFrom.title,
      environmentLabel: delegatedFromEnvironment?.label ?? activeThread?.linkOrigin?.label ?? "",
      // Only an environment this client is connected to can open the parent.
      ...(delegatedFromEnvironment === null
        ? {}
        : {
            open: (): void => {
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(parentRef),
              });
            },
          }),
    };
  })();
  // The header's breadcrumb opens a parent in this environment only.
  const headerParentThreadLink =
    parentSubagentThreadRef === null
      ? null
      : {
          threadId: parentSubagentThreadRef.threadId,
          title: parentSubagentThread?.title ?? gt("Parent thread"),
        };
  const { threadError, sessionDismissal: threadErrorSessionDismissal } = resolveThreadErrorBanner({
    isServerThread,
    localServerError,
    localDraftError,
    runtimeError: serverRuntime?.lastError ?? null,
    runtimeErrorSource: serverRuntime?.lastErrorSource ?? null,
  });
  const threadErrorBannerKey =
    threadErrorSessionDismissal === null
      ? null
      : getThreadErrorBannerKey(
          routeThreadKey,
          threadErrorSessionDismissal.error,
          threadErrorSessionDismissal.source,
        );
  const visibleThreadError = shouldShowThreadErrorBanner(
    routeThreadKey,
    threadError,
    isThreadErrorBannerDismissedForSession(threadErrorBannerKey),
  )
    ? threadError
    : null;
  const [, setThreadErrorBannerDismissTick] = useState(0);
  const threadErrorIsServerRuntimeError =
    localServerError === null && visibleThreadError === serverRuntime?.lastError;
  const isBtwThread = isBtwSideThread(activeThread);
  const defaultRuntimeMode = resolveProjectSettings(settings, activeThread?.projectId ?? null)
    .settings.defaultRuntimeMode;
  const btwParentRuntimeModeCeiling = isBtwThread
    ? (sideChatParent?.runtimeMode ?? activeThread?.runtimeMode ?? defaultRuntimeMode)
    : undefined;
  const runtimeMode = isBtwThread
    ? resolveBtwRuntimeMode(btwParentRuntimeModeCeiling, {
        requestedRuntimeMode: composerRuntimeMode ?? activeThread?.runtimeMode,
      })
    : (composerRuntimeMode ??
      (isServerThread ? activeThread?.runtimeMode : undefined) ??
      defaultRuntimeMode);
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const canCheckoutPullRequestIntoThread = canWriteSourceControl && isLocalDraftThread;
  const activeThreadId = activeThread?.id ?? null;
  // Turn items can lag projection hydration; keep the environment locked through that gap.
  const activeMessageCount = isServerThread
    ? Math.max(committedServerMessageIds.size, serverProjection?.messages.length ?? 0)
    : 0;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessionsRaw = useKnownTerminalSessions({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessions = (() => {
    if (activeThreadId === null || activeThreadKnownSessionsRaw === null) {
      return [];
    }
    return activeThreadKnownSessionsRaw.filter(
      (session) => session.target.threadId === activeThreadId,
    );
  })();
  const activeServerOrderedTerminalIds = activeThreadKnownSessions.map(
    (session) => session.target.terminalId,
  );
  const activeTerminalLabelsById = (() => {
    const labels = new Map<string, string>();
    for (const session of activeThreadKnownSessions) {
      labels.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary, messages),
      );
    }
    return labels;
  })();
  const activeThreadRef = useActiveThreadRef(activeThread);
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const activeEnvironmentServerBrowser = useEnvironmentSupportsServerBrowser(
    activeThreadRef?.environmentId ?? null,
  );
  const browserAvailable = isPreviewSupportedInRuntime() || activeEnvironmentServerBrowser;
  const activeThreadShell = serverThread;
  const limitRecoveryRun =
    serverRuntime?.status === "failed" && serverRuntime.lastErrorClass === "usage_limit"
      ? (activeThreadShell?.latestRun ?? null)
      : null;
  const timelineThreadError =
    limitRecoveryRun !== null && visibleThreadError === serverRuntime?.lastError
      ? null
      : visibleThreadError;

  const [timelineAnchor, setTimelineAnchor] = useState<{
    readonly threadKey: string | null;
    readonly messageId: MessageId | null;
  }>({ threadKey: activeThreadKey, messageId: null });
  if (timelineAnchor.threadKey !== activeThreadKey) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const timelineAnchorMessageId = timelineAnchor.messageId;
  // LegendList never recomputes anchored end-space geometry, leaving phantom scroll range after content fits.
  const anchorRunSettled = (() => {
    if (timelineAnchorMessageId === null) return false;
    const anchorRun = serverProjection?.runs.find(
      (run) => run.userMessageId === timelineAnchorMessageId,
    );
    if (anchorRun === undefined) return false;
    return (
      anchorRun.status !== "preparing" &&
      anchorRun.status !== "queued" &&
      anchorRun.status !== "starting" &&
      anchorRun.status !== "running" &&
      anchorRun.status !== "waiting"
    );
  })();
  if (anchorRunSettled) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const activeRightPanelKind = useRightPanelStore((state) =>
    selectActiveRightPanel(state.byThreadKey, activeThreadRef),
  );
  const diffOpen = activeRightPanelKind === "diff";
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, activeThreadRef),
  );
  const shouldUsePlanSidebarSheet = prefersPlanSidebarSheet && rightPanelState.maximized !== true;
  const activeRightPanelSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, activeThreadRef),
  );
  const activePreviewState = useThreadPreviewState(activeThreadRef);
  const activePreviewServerEpoch = activePreviewState.serverEpoch;
  const resolvePreviewRuntimeTabId = activeThreadRef
    ? (tabId: string) => previewRuntimeTabId(activeThreadRef, activePreviewServerEpoch, tabId)
    : undefined;
  const activePreviewMiniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, activeThreadRef),
  );
  const panelTerminalIds = new Set(
    rightPanelState.surfaces.flatMap((surface) =>
      surface.kind === "terminal" ? surface.terminalIds : [],
    ),
  );
  const canReuseTerminal = activeThreadKnownSessionsRaw !== null;
  const previewPanelOpen = activeRightPanelKind === "preview" && browserAvailable;
  const rightPanelOpen = rightPanelState.isOpen;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const rightPanelPresenceValue = {
    activeSurface: activeRightPanelSurface,
    surfaces: rightPanelState.surfaces,
  };
  const rightPanelPresence = usePanelPresence(
    rightPanelOpen && activeThreadRef !== null,
    rightPanelPresenceValue,
    panelAnimationsActive,
    activeThreadKey,
    panelAnimationDurationMs,
  );
  const rightPanelPresent = rightPanelPresence.present;
  const rightPanelControlsInPanel =
    shouldUsePlanSidebarSheet && rightPanelPresent && rightPanelOpen;
  const rightPanelControlsAtRoot = rightPanelPresent && !shouldUsePlanSidebarSheet;
  const renderedRightPanelSurface = rightPanelPresence.value?.activeSurface ?? null;
  const renderedRightPanelSurfaces = rightPanelPresence.value?.surfaces ?? [];
  const previewMiniPlayerVisible = shouldRenderPreviewMiniPlayer(
    activePreviewMiniPlayer?.source ?? null,
    renderedRightPanelSurface,
  );
  const canMaximizeRightPanel = rightPanelOpen;
  // An embedded side chat or split pane has no per-view right panel; a stale maximized flag would hide its own column.
  const rightPanelMaximized =
    ownsRightPanel && canMaximizeRightPanel && rightPanelState.maximized === true;
  const inlineRightPanelOwnsTitleBar =
    ownsRightPanel && rightPanelOpen && !shouldUsePlanSidebarSheet;
  const [chatCanvasStore] = useState(createChatCanvasStore);

  const latestRunSettled = isLatestRunSettled(activeLatestRun, activeRuntime);
  const activeThreadEnvironmentId = activeThread?.environmentId;
  const activeThreadProjectId = activeThread?.projectId;
  const activeProjectRef =
    activeThreadEnvironmentId !== undefined && activeThreadProjectId !== undefined
      ? scopeProjectRef(activeThreadEnvironmentId, activeThreadProjectId)
      : null;
  const activeProject = useProject(activeProjectRef);
  const activeProjectSettings = resolveProjectSettings(
    settings,
    activeProject?.id ?? null,
    activeProject ?? undefined,
  );
  const activeProjectScripts = activeProject ? resolveProjectScripts(settings, activeProject) : [];
  const { projectCloneBannerItem, projectCloneSendBlockReason } =
    useProjectCloneBanner(activeProjectRef);
  const activeProjectDefaultModelSelection =
    !isServerThread && draftFallback
      ? draftFallback.selection
      : !isServerThread
        ? resolveProjectDefaultModelSelectionForDraft(activeProjectSettings, draftProviders)
        : activeProjectSettings.settings.defaultModelSelection;
  const handleNewThreadInActiveProject = () => {
    if (!activeProjectRef) return;
    const activeWsId = activeThread?.workspaceId ?? draftThread?.workspaceId ?? undefined;
    const activeWtPath = activeThread?.worktreePath ?? draftThread?.worktreePath ?? undefined;
    const activeBr = activeThread?.branch ?? draftThread?.branch ?? undefined;
    if (activeWsId !== undefined || activeWtPath !== undefined) {
      void handleNewThread(activeProjectRef, {
        ...(activeWsId !== undefined ? { workspaceId: activeWsId } : {}),
        ...(activeWtPath !== undefined ? { worktreePath: activeWtPath } : {}),
        ...(activeBr !== undefined ? { branch: activeBr } : {}),
        envMode: activeWtPath ? "worktree" : "local",
        forceNew: true,
        ephemeral: true,
      });
      return;
    }
    startNewThreadForProject(activeProjectRef, handleNewThread);
  };
  const handleNewThreadInActiveProjectStable = useStableCallback(handleNewThreadInActiveProject);
  const projectGroupingSettings = selectProjectGroupingSettings(settings);
  const activeDraftLogicalProjectKey =
    !isServerThread && activeProject
      ? deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings)
      : undefined;
  const handleOpenDraftProjectSettings = () => {
    if (!activeDraftLogicalProjectKey) return;
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: activeDraftLogicalProjectKey },
    });
  };
  const handleOpenDraftProjectSettingsStable = useStableCallback(handleOpenDraftProjectSettings);
  const activeEnvironmentBootstrapComplete = useEnvironmentShellHasSnapshot(
    activeThread?.environmentId ?? null,
  );
  const activeProjectKey = activeProject
    ? `${activeProject.environmentId}:${activeProject.workspaceRoot}`
    : null;
  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFileSurfaceIds = activeProjectKey
    ? (pendingFileSurfaceIdsByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS)
    : EMPTY_PENDING_FILE_SURFACE_IDS;
  const handleFilePendingChange = (relativePath: string, pending: boolean) => {
    if (!activeProjectKey) return;
    setPendingFileSurfaceIdsByProject((currentByProject) => {
      const current = currentByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS;
      const surfaceId = `file:${relativePath}`;
      if (current.has(surfaceId) === pending) return currentByProject;
      const next = new Set(current);
      if (pending) next.add(surfaceId);
      else next.delete(surfaceId);
      const nextByProject = new Map(currentByProject);
      if (next.size === 0) nextByProject.delete(activeProjectKey);
      else nextByProject.set(activeProjectKey, next);
      return nextByProject;
    });
  };
  const handleFilePendingChangeStable = useStableCallback(handleFilePendingChange);
  const configuredPreviewUrls = getConfiguredPreviewUrls(activeProjectScripts);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- drops file surfaces from the right panel store once bootstrap shows the thread has no workspace
  useEffect(() => {
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore.getState().reconcileFileSurfaces(activeThreadRef, activeProject !== null);
  }, [activeEnvironmentBootstrapComplete, activeProject, activeThreadRef]);

  const activeEnvironment =
    activeThread == null ? null : (environmentById.get(activeThread.environmentId) ?? null);
  const activeEnvironmentUnavailable =
    activeEnvironment !== null && activeEnvironment.connection.phase !== "connected";
  const activeEnvironmentUnavailableLabel = activeEnvironment?.label ?? null;
  const activeEnvironmentUnavailableState = (() => {
    if (!activeEnvironmentUnavailable || !activeEnvironmentUnavailableLabel || !activeEnvironment) {
      return null;
    }

    return {
      environmentId: activeEnvironment.environmentId,
      label: activeEnvironmentUnavailableLabel,
      connection: activeEnvironment.connection,
    };
  })() as EnvironmentUnavailableState | null;
  const activeProjectIsScratch =
    activeProject !== null &&
    isScratchProject(
      activeProject,
      environmentById.get(activeProject.environmentId)?.serverConfig?.scratchWorkspaceRoot ?? null,
    );
  const logicalProjectEnvironments = useLogicalProjectEnvironments(
    activeProject,
    activeProjectIsScratch && draftId !== null,
  );
  const hasMultipleEnvironments = logicalProjectEnvironments.length > 1;
  const canAutoBalanceEnvironments = hasMultipleEnvironments && !activeProjectIsScratch;
  const activeEnvironmentOption =
    logicalProjectEnvironments.find(
      (environment) => environment.environmentId === activeThread?.environmentId,
    ) ?? null;
  const showComposerEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments,
  });

  const pullRequestLinking = usePullRequestLinking(environmentId);
  // Best effort: the thread already exists, so a failed link is only logged.
  const linkCheckoutPullRequest = useStableCallback((threadRef: ScopedThreadRef, url: string) => {
    pullRequestLinking.changeLink(threadRef, url, true).catch((error: unknown) => {
      console.warn("Failed to link the checked-out pull request to its thread.", error);
    });
  });
  const { handlePreparedPullRequestThreadStable, openPullRequestDialogStable } =
    usePullRequestDraftThread({
      routeKind,
      draftId,
      settings,
      projectGroupingSettings,
      activeProject,
      activeThreadKey,
      isServerThread,
      canCheckoutPullRequestIntoThread,
    });
  const serverConfig = activeThread
    ? (activeEnvironment?.serverConfig ?? null)
    : (primaryEnvironment?.serverConfig ?? null);
  const providerEnvironmentId = (activeThread ? activeEnvironment : primaryEnvironment)
    ?.environmentId;
  const gitCwd = activeProject
    ? projectScriptCwd({
        project: { cwd: activeProject.workspaceRoot },
        worktreePath: activeThread?.worktreePath ?? null,
      })
    : null;
  const providerStatuses = resolveProvidersForCwd(
    (providerEnvironmentId === undefined
      ? undefined
      : providersByEnvironment.get(providerEnvironmentId)) ?? EMPTY_PROVIDERS,
    gitCwd,
  );
  const composerModelSelectionApplies = draftModelSelectionApplies(
    { modelSelectionExplicit: composerModelSelectionExplicit },
    threadHasStarted(activeThread),
  );
  const selectedProviderByThreadId = composerModelSelectionApplies ? composerActiveProvider : null;
  const threadProvider =
    activeThread?.modelSelection.instanceId ??
    activeProjectDefaultModelSelection?.instanceId ??
    null;
  const lockedProvider = deriveLockedProvider({
    thread: activeThread,
    selectedProvider: selectedProviderByThreadId,
    threadProvider,
    providers: providerStatuses,
  });
  const modelPickerLockedProvider = supportsProviderSwitchingViaHandoff ? null : lockedProvider;
  const pullRequestsCapabilityKnown = serverConfig !== null;
  const supportsPullRequests = serverConfig !== null;
  const attachmentEnvironmentConfig = environmentById.get(environmentId)?.serverConfig ?? null;
  const attachmentUploadsCapabilityKnown = attachmentEnvironmentConfig !== null;
  const supportsQuestionAttachments = attachmentEnvironmentConfig !== null;
  const supportsAttachmentUploads = attachmentEnvironmentConfig !== null;
  const advertisedFileAttachmentBytes =
    attachmentEnvironmentConfig?.environment.capabilities.fileAttachments?.maxUploadBytes ?? null;
  const maxFileAttachmentBytes =
    advertisedFileAttachmentBytes === null
      ? null
      : clampFileAttachmentUploadBytes(advertisedFileAttachmentBytes);
  const envLocked =
    Boolean(activeThread) &&
    isThreadEnvironmentLocked({
      messageCount: activeMessageCount,
      hasRuntime: activeRuntime !== null,
      activeProviderThreadId: serverThread?.activeProviderThreadId ?? null,
    });
  // onEnvironmentChange only retargets an unsent draft. envLocked alone does not
  // rule out a started thread: one whose machine is offline never loads its
  // messages, so it would otherwise be offered a machine picker that does nothing.
  const canChangeEnvironment =
    hasMultipleEnvironments && !envLocked && draftId !== null && !draftThread?.promotedTo;

  const loadBalancingSettings = useClientSettings((settings) => ({
    loadBalancingEnabled: settings.loadBalancingEnabled,
    loadBalancingWeights: settings.loadBalancingWeights,
  }));
  const automaticEnvironment = Boolean(
    clientSettingsHydrated &&
    draftId &&
    !envLocked &&
    canAutoBalanceEnvironments &&
    loadBalancingSettings.loadBalancingEnabled &&
    draftThread?.environmentSelection !== "manual" &&
    (!composerHasAttachments || Boolean(draftThread?.loadBalancedEnvironmentId)) &&
    (!draftThread?.branch || draftThread.environmentSelection === "auto") &&
    !draftThread?.worktreePath,
  );
  const autoUpdateEnvironments = automaticEnvironment
    ? logicalProjectEnvironments.flatMap(({ environmentId }) => {
        const environment = environmentById.get(environmentId);
        return environment ? [environment] : [];
      })
    : EMPTY_AUTO_UPDATE_ENVIRONMENTS;
  const systemComposerBannerItems = useSystemComposerBanners({
    activeEnvironment,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableState,
    activeThreadEnvironmentId: activeThread?.environmentId ?? null,
    serverConfig,
    hasMultipleRegisteredEnvironments: environments.length > 1,
    automaticEnvironment,
    autoUpdateEnvironments,
  });
  const providerInstanceEntries = orderProviderInstanceEntries(
    providerInstanceEntriesFor(providerStatuses, settings, activeProject?.id ?? null),
    settings.providerOrder,
  );
  const activeThreadModelInstanceId = activeThread?.modelSelection.instanceId;
  const { selectedProviderEntry, requestedDriverKind } = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: [
      selectedProviderByThreadId,
      activeRuntime?.providerInstanceId,
      activeThreadModelInstanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId: activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId,
  });
  const selectedProvider = selectedProviderEntry?.driverKind ?? requestedDriverKind;
  const activeProviderInstanceId = selectedProviderEntry?.instanceId ?? null;
  const activeProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const activeUsageModel =
    [
      composerModelSelectionApplies ? composerSelectedModelSelection : null,
      activeThread?.modelSelection,
    ].find((selection) => selection?.instanceId === activeProviderInstanceId)?.model ?? null;
  const conversationProviderStatus =
    providerStatuses.find((status) => status.instanceId === activeRuntime?.providerInstanceId) ??
    activeProviderStatus;
  const supportsConversationRollback =
    canOperateThread &&
    (conversationProviderStatus === null
      ? serverProjection !== null
      : conversationProviderStatus.supportsConversationRollback !== false);
  const phase = derivePhase(activeRuntime);
  const serverThreadId = serverThread?.id;
  const serverThreadEnvironmentId = serverThread?.environmentId;
  const setThreadError = makeThreadErrorSetter({
    routeThreadRef,
    routeThreadKey,
    draftId,
    serverThreadRef:
      serverThreadId !== undefined && serverThreadEnvironmentId !== undefined
        ? { threadId: serverThreadId, environmentId: serverThreadEnvironmentId }
        : null,
    setLocalServerErrorsByThreadKey,
    setLocalDraftErrorsByDraftId,
  });
  const {
    pendingApprovals,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    activePendingIsResponding,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput: onDismissUserInputStable,
    onSelectActivePendingUserInputOption: onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onPreviousActivePendingUserInputQuestion: onPreviousActivePendingUserInputQuestionStable,
  } = usePendingThreadRequests({
    environmentId,
    activeThreadId,
    serverProjection,
    supportsQuestionAttachments,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError,
  });
  const [heldApprovalRequestIds, setHeldApprovalRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const onHeldRequestIdsChange = useStableCallback((requestIds: ReadonlySet<string>) => {
    setHeldApprovalRequestIds((current) => (shallow(current, requestIds) ? current : requestIds));
  });
  // Answering an approval or question on any client resumes quota spending, so include it in the key.
  const usageLimitsKey =
    activeProviderInstanceId === null || (isServerThread && activeThread === undefined)
      ? null
      : [
          routeThreadKey,
          activeProviderInstanceId,
          activeThread?.latestRun?.runId ?? "",
          activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? "",
        ].join(":");
  const {
    banner: usageLimitsBanner,
    offered: usageLimitsOffered,
    open: openUsageLimits,
    clearFor: clearUsageLimitsFor,
  } = useUsageLimitsPanel({
    environmentId,
    threadKey: routeThreadKey,
    panelKey: usageLimitsKey,
    providerInstanceId: activeProviderInstanceId,
    model: activeUsageModel,
    providerDriver: activeProviderStatus?.driver ?? null,
    providers: providerStatuses,
    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
  });
  const {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt,
    isPreparingWorktree: isLocallyPreparingWorktree,
    isSendBusy,
    backgroundSubmissionPending,
  } = useLocalDispatchState({
    environmentId,
    activeThread,
    activeLatestRun,
    latestUserMessageId:
      serverProjection?.messages.findLast((message) => message.role === "user")?.id ?? null,
    phase,
    activePendingApproval: activePendingApproval?.requestId ?? null,
    activePendingUserInput: activePendingUserInput?.requestId ?? null,
    threadError,
  });
  const optimisticCompactionMessage = optimisticUserMessages.at(-1);
  const latestServerUserItem = serverVisibleTurnItems.findLast(
    (row) => row.item.type === "user_message",
  )?.item;
  const compactRequestIsActive =
    (isSendBusy &&
      optimisticCompactionMessage !== undefined &&
      isCompactCommandMessage(optimisticCompactionMessage)) ||
    (latestServerUserItem?.type === "user_message" &&
      latestServerUserItem.text.trim().toLowerCase() === "/compact" &&
      latestServerUserItem.attachments.length === 0 &&
      latestServerUserItem.runId === activeActivityRun?.runId &&
      !isLatestRunSettled(activeActivityRun, activeRuntime));
  const compactionSettled = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId === activeActivityRun?.runId &&
      (item.status === "completed" ||
        item.status === "failed" ||
        item.status === "interrupted" ||
        item.status === "cancelled"),
  );
  const compactionRunning = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId !== null &&
      item.runId === activeRuntime?.activeRunId &&
      item.status === "running",
  );
  const compactCommandIsActive = compactRequestIsActive && !compactionSettled;
  const isCompacting =
    (isSendBusy || phase === "connecting" || phase === "running") &&
    (compactionRunning || compactCommandIsActive);
  const canSteer = threadCanSteer(serverProjection, {
    compactCommandIsActive,
    compactionRunning,
    activeRunId: activeRuntime?.activeRunId,
  });
  const isWorking = deriveTimelineWorking({
    phase,
    isSendBusy,
    isCompacting,
    runlessWorkStartedAt,
  });
  const activeContextWindow = deriveLatestContextWindowSnapshot(
    serverVisibleTurnItems ?? [],
    activeThreadLiveTokenUsage,
    activeProviderThread,
  );
  const pendingBackgroundTasks = deriveThreadPendingBackgroundTasks(serverProjection);
  const activeWorkStartedAt =
    deriveActiveWorkStartedAt(activeActivityRun, activeRuntime, localDispatchStartedAt) ??
    runlessWorkStartedAt;
  useSessionCallTelemetry({
    threadId: activeThreadId ?? threadId,
    provider: selectedProvider ?? null,
    model: reportedModelSelection?.model ?? activeThread?.modelSelection?.model ?? null,
    serverProjection,
    activeContextWindow,
    providerStatuses,
    isWorking,
    activeWorkStartedAt,
  });
  const activeRunPreparing = activeActivityRun?.status === "preparing";
  const sendQueuesBehindSetup =
    isServerThread && (activeRunPreparing || activeActivityRun?.status === "starting");
  const [setupQueueSendThreadKey, setSetupQueueSendThreadKey] = useState<string | null>(null);
  const downloadFileAttachment = async (attachment: ChatFileAttachment) => {
    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      const diagnosed = diagnoseModelError("The environment is not connected.");
      toastManager.add({
        type: "error",
        title: diagnosed.titleZh,
        description: diagnosed.diagnosisZh,
      });
      return;
    }

    try {
      const url = await resolveFileAttachmentUrl({
        attachment,
        environmentId,
        httpBaseUrl: connection.httpBaseUrl,
        createAssetUrl: createAttachmentAssetUrl,
      });
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = attachment.name;
      anchor.click();
    } catch (error) {
      const rawError = thrownErrorMessage(error, m) ?? gt("The attachment is unavailable.");
      const diagnosed = diagnoseModelError(rawError);
      toastManager.add({
        type: "error",
        title: `无法下载 ${attachment.name}：${diagnosed.titleZh}`,
        description: diagnosed.diagnosisZh,
        data: {
          expandableLabels: { expand: "查看原始报错", collapse: "收起原始报错" },
          expandableContent: (
            <pre className="whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed">
              {diagnosed.formattedRawError}
            </pre>
          ),
        },
      });
    }
  };
  const downloadFileAttachmentStable = useStableCallback(downloadFileAttachment);
  const openFileAttachment = (attachment: ChatFileAttachment) => {
    if (activeThreadRef) {
      if (inSplitWorkspace) focusOwnPaneStable();
      useRightPanelStore.getState().openAttachment(activeThreadRef, attachment);
      return;
    }
  };
  const openFileAttachmentStable = useStableCallback(openFileAttachment);
  const { timelineAttachmentUrlById } = useAttachmentPreviewHandoff({
    environmentId,
    threadId,
    serverVisibleTurnItems,
    handoff: optimisticState.handoff,
    blobPreviews: optimisticBlobPreviews,
    setOptimisticUserMessages: setHeldOptimisticUserMessages,
  });
  const anchoredTimelineMessages = feedbackSubmissions.flatMap((submission) =>
    submission.status === "interrupted"
      ? []
      : [
          { ...codexFeedbackMessage(submission, "user", messages), runId: null },
          { ...codexFeedbackMessage(submission, "assistant", messages), runId: null },
        ],
  );
  const timelineEntriesInput = {
    optimisticMessages: optimisticUserMessages,
    anchoredMessages: anchoredTimelineMessages,
    attachmentUrlById: timelineAttachmentUrlById,
    ...(serverProjection === null
      ? {}
      : {
          attempts: serverProjection.attempts,
          nodes: serverProjection.nodes,
          plans: serverProjection.plans,
        }),
  };
  // The structure has no assistant or reasoning text, so those rows stay out of
  // ChatView's own entries (anchoring, rewind, prompt history); ThreadTimeline
  // renders every row from the live turn items.
  const serverTimelineRows = serverVisibleTurnItems.filter(isCompleteTurnItemRow);
  const hasStreamedTimelineRows =
    isServerThread && serverTimelineRows.length !== serverVisibleTurnItems.length;
  const serverTimelineEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...timelineEntriesInput,
    visibleTurnItems: serverTimelineRows,
  });
  const draftTimelineEntries = optimisticUserMessages.map(
    (message) =>
      ({
        id: message.id,
        kind: "message",
        createdAt: message.createdAt,
        message,
      }) as const,
  );
  const timelineEntries = isServerThread ? serverTimelineEntries : draftTimelineEntries;
  const timelineMessages = timelineEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.message] : [],
  );
  const timelineEmpty = timelineEntries.length === 0 && !hasStreamedTimelineRows;
  const displayedTimelineKey = activeThreadKey ?? routeThreadKey;
  const displayedThreadRef = parseScopedThreadKey(displayedTimelineKey);
  const {
    worktreeSetup,
    isPreparingWorktree,
    blocksSend: worktreeSetupBlocksSend,
    retryableRunIds: retryableWorkspacePreparationRunIds,
    begin: beginWorktreeSetup,
    cancel: cancelWorktreeSetup,
    retryPreparation: onRetryWorkspacePreparationStable,
    openSetupTerminal: onOpenWorktreeSetupTerminal,
  } = useWorktreeSetup({
    routeThreadRef,
    ownerKey: draftId ?? routeThreadKey,
    activeThread,
    threadRef: activeThreadRef,
    serverProjection,
    activityRun: activeActivityRun,
    localPreparing: isLocallyPreparingWorktree,
    sendQueuesBehindSetup,
    // Include optimistic sends to retire the row before the server echo.
    followUpSent: timelineMessages.filter((message) => message.role === "user").length > 1,
  });
  const onCancelWorktreeSetupStable = useStableCallback(() => void cancelWorktreeSetup());
  const [dockedDraftHeroThreadKey, setDockedDraftHeroThreadKey] = useState<string | null>(null);
  const draftHeroDockRequested =
    activeThreadKey !== null && dockedDraftHeroThreadKey === activeThreadKey;
  const isDraftHeroState = resolveDraftHeroState({
    isLocalDraftThread,
    hasTimelineEntries: !timelineEmpty,
    isWorking,
    draftHeroDockRequested,
    backgroundSubmissionPending,
    hasWorktreeSetupCard: worktreeSetup !== null,
  });
  const {
    transitionGroupRef: draftHeroTransitionGroupRef,
    composerAnchorRef: draftHeroComposerAnchorRef,
    captureComposerRect: captureDraftHeroComposerRect,
  } = useDraftHeroLayoutTransition(
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const turnDiffSummaries = useThreadCheckpointSummaries(routeThreadDetailRef);
  const availableRevertTurnCounts = deriveAvailableRevertTurnCounts(serverProjection);
  // A paged history window cannot identify the first loaded run as the thread start.
  const threadStartCheckpointAvailable =
    !serverThreadHistory.hasMoreHistory && findRevertCheckpoint(serverProjection, 0) !== undefined;

  const workspaceMutationId = deriveWorkspaceMutationId(
    serverVisibleTurnItems,
    turnDiffSummaries.at(-1)?.completedAt ?? null,
  );

  const gitStatusCwd = activeThread?.worktreePath ?? gitCwd;
  const gitStatusAtom =
    gitStatusCwd === null
      ? null
      : vcsEnvironment.status({
          environmentId,
          input: { cwd: gitStatusCwd },
        });
  const workspaceRevision = useWorkspaceRevision({
    threadKey: activeThreadKey,
    // A running thread can change the workspace after this visit's reads began.
    unloaded:
      routeThreadDetailRef !== null &&
      threadStatus !== "live" &&
      threadStatus !== "deleted" &&
      !threadRuntimeIsActive(serverThreadShell?.runtime),
    mutationId: workspaceMutationId,
  });
  // Per thread: opening a thread with workspace changes reads a cached status again.
  const gitStatusRevision =
    workspaceRevision.revision === null
      ? undefined
      : `${activeThreadKey ?? ""}\u0000${workspaceRevision.revision}`;
  const gitStatusQuery = {
    data: useAtomValue(
      gitStatusAtom
        ? chatGitStatusAtom(
            workspaceRevision.pending
              ? revisionedQuery(gitStatusAtom, undefined, { startedUnder: gitStatusRevision })
              : revisionedQuery(
                  gitStatusAtom,
                  workspaceMutationId === null ? undefined : gitStatusRevision,
                ),
          )
        : NO_CHAT_GIT_STATUS_ATOM,
    ),
    refresh: useEnvironmentQueryRefresh(gitStatusAtom).refresh,
  };
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const backgroundThread = use(BackgroundThreadContext);
  const hiddenThread = use(HiddenThreadContext);
  const scriptKeybindings =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.keybindings ??
    DEFAULT_RESOLVED_KEYBINDINGS;
  const openInEnvironmentId = activeThread?.environmentId ?? environmentId;
  const availableEditors =
    useAtomValue(serverEnvironment.configValueAtom(openInEnvironmentId))?.availableEditors ?? [];
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(openInEnvironmentId);
  const showOpenInPicker = shouldShowOpenInPicker({
    activeProjectName: activeProject?.title,
    activeThreadEnvironmentId: openInEnvironmentId,
    primaryEnvironmentId: primaryEnvironment?.environmentId ?? null,
    hostEnvironmentId,
    remoteOpenMode: remoteOpenState.mode,
  });
  useOpenFavoriteEditorShortcut({
    enabled: showOpenInPicker && !backgroundThread && ownsGlobalSideEffects,
    environmentId: openInEnvironmentId,
    keybindings,
    availableEditors,
    openInCwd: gitCwd,
  });
  const manualCompactionProviderAvailable = hasAvailableCompactionProvider({
    providers: providerInstanceEntries,
    driverKind: selectedProvider,
    instanceId: activeProviderInstanceId,
    lockedInstanceId: lockedProvider
      ? (activeRuntime?.providerInstanceId ?? activeThread?.modelSelection.instanceId ?? null)
      : null,
    cwd: gitCwd,
  });
  const [resumeCompactionPermanentlyDismissed, setResumeCompactionPermanentlyDismissed] =
    useLocalStorage(
      `prismux:resume-compaction-dismissed:${environmentId}:${activeProviderInstanceId ?? "claudeAgent"}`,
      false,
      Schema.Boolean,
    );
  const nativeResumeCompactionDismissed = hasDismissedResumeCompaction(
    (serverProjection?.runtimeRequests ?? [])
      .filter((request) => request.kind === "user_input" && request.status === "resolved")
      .map((request) => ({
        kind: "user-input.resolved",
        payload: { answers: request.answers },
      })),
  );
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- persists the server-reported resume compaction dismissal to localStorage
  useEffect(() => {
    if (nativeResumeCompactionDismissed && !resumeCompactionPermanentlyDismissed) {
      setResumeCompactionPermanentlyDismissed(true);
    }
  }, [
    nativeResumeCompactionDismissed,
    resumeCompactionPermanentlyDismissed,
    setResumeCompactionPermanentlyDismissed,
  ]);
  const [dismissedFallbackWindow, setDismissedFallbackWindow] = useLocalStorage(
    `prismux:fallback-notice-dismissed:${environmentId}`,
    null,
    DismissedFallbackWindowSchema,
  );
  const providerStatusDismissalKey = getProviderStatusDismissalKey(
    providerEnvironmentId,
    activeProviderStatus,
  );
  const providerStatusDismissed = useProviderStatusBannerDismissed(providerStatusDismissalKey);
  const visibleProviderStatus = shouldShowProviderStatusBanner(
    activeProviderStatus,
    providerStatusDismissed,
  )
    ? activeProviderStatus
    : null;
  const blockingProviderStatus = isBlockingProviderStatus(visibleProviderStatus)
    ? visibleProviderStatus
    : null;
  const nonBlockingProviderStatus =
    visibleProviderStatus !== null && blockingProviderStatus === null
      ? visibleProviderStatus
      : null;

  // Route transient thread errors into the unified 8s bottom-right notification center
  // instead of pinning a floating overlay across the top of the conversation timeline.
  const pushedThreadErrorKeyRef = useRef<string | null>(null);
  const activeThreadErrorClass = threadErrorIsServerRuntimeError
    ? (serverRuntime?.lastErrorClass ?? null)
    : null;
  const activeThreadErrorCode = threadErrorIsServerRuntimeError
    ? (serverRuntime?.lastErrorCode ?? null)
    : null;
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- forwards transient thread runtime errors to the unified bottom-right toast center
  useEffect(() => {
    if (!timelineThreadError || !threadErrorBannerKey || !activeThreadId) {
      pushedThreadErrorKeyRef.current = null;
      return;
    }
    if (pushedThreadErrorKeyRef.current === threadErrorBannerKey) return;
    pushedThreadErrorKeyRef.current = threadErrorBannerKey;
    pushThreadErrorToast({
      bannerKey: threadErrorBannerKey,
      error: timelineThreadError,
      errorClass: activeThreadErrorClass,
      errorCode: activeThreadErrorCode,
      threadRef: activeThreadRef,
      onDismiss: () => {
        setThreadError(activeThreadId, null);
        dismissThreadErrorBannerForSession(threadErrorBannerKey);
        setThreadErrorBannerDismissTick((tick) => tick + 1);
      },
    });
  }, [
    activeThreadErrorClass,
    activeThreadErrorCode,
    activeThreadId,
    activeThreadRef,
    setThreadError,
    threadErrorBannerKey,
    timelineThreadError,
  ]);

  // Surface gentle one-time guidance when initial automatic thread titling hits a deterministic policy block.
  const lastTitleRegeneration = activeThreadShell?.source.lastTitleRegeneration;
  const initialTitleBlockedReason =
    lastTitleRegeneration?.status === "unchanged"
      ? (lastTitleRegeneration.blockedReason ?? null)
      : null;
  const initialTitleBlockedRequestId = lastTitleRegeneration?.requestId ?? null;
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- notifies user once per policy block reason when initial auto-titling is blocked
  useEffect(() => {
    if (!initialTitleBlockedReason || !initialTitleBlockedRequestId) return;
    maybeShowInitialTitleBlockedToast(initialTitleBlockedReason, initialTitleBlockedRequestId);
  }, [initialTitleBlockedReason, initialTitleBlockedRequestId]);
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeWorkspaceRoot = activeThreadWorktreePath ?? activeProjectCwd ?? undefined;
  const activeTerminalLaunchContext =
    terminalUiLaunchContext?.threadId === activeThreadId ? terminalUiLaunchContext : null;
  const liveIsGitRepo = gitStatusQuery.data?.isRepo;
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- records live git repo status in the session cache read while the status query is unavailable
  useEffect(() => {
    if (gitStatusCwd !== null && liveIsGitRepo !== undefined) {
      rememberCheckoutIsRepo(environmentId, gitStatusCwd, liveIsGitRepo);
    }
  }, [environmentId, gitStatusCwd, liveIsGitRepo]);
  const isGitRepo = liveIsGitRepo ?? recallCheckoutIsRepo(environmentId, gitStatusCwd) ?? true;
  // A plain folder holding tracked repositories has turn diffs without being a Git repository.
  const diffAvailable =
    isGitRepo ||
    (activeProject?.trackedFolders?.length ?? 0) > 0 ||
    turnDiffSummaries.some((summary) => summary.repositories !== undefined);
  // Provider-native subagents cannot take messages; approvals and questions go to the top-level parent.
  const showProviderSubagentBar = isProviderSubagent;
  const composerMounted = !showProviderSubagentBar;
  const providerSubagentModels = selectedProviderEntry?.models ?? EMPTY_PROVIDER_MODELS;
  // Providers can report dated model ids or aliases.
  const providerSubagentModelSlug = selectedProviderEntry
    ? resolveSelectableModel(
        selectedProviderEntry.driverKind,
        activeThread?.modelSelection.model,
        providerSubagentModels,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentModels.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const providerSubagentModelLabel = providerSubagentCatalogModel
    ? getTriggerDisplayModelName(providerSubagentCatalogModel, selectedProviderEntry?.driverKind)
    : formatModelSlugName(activeThread?.modelSelection.model ?? "");
  const providerSubagentEffortLabel =
    activeThread === undefined
      ? null
      : formatModelSelectionEffort(
          activeThread.modelSelection,
          providerSubagentModels,
          reportedModelSelection,
        );
  const showComposerContextStrip =
    !embedded &&
    shouldShowComposerContextStrip({
      isDraftHeroState,
      persistInActiveThreads: settings.persistComposerContextStrip,
      hasActiveProject: activeProject !== null && !showProviderSubagentBar,
      isGitRepo,
      showEnvironmentIndicator: showComposerEnvironmentIndicator,
    });
  const terminalShortcutLabelOptions = {
    context: {
      terminalFocus: true,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
    },
  };
  const splitTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.split",
    terminalShortcutLabelOptions,
  );
  const splitTerminalVerticalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.splitVertical",
    terminalShortcutLabelOptions,
  );
  const newTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.new",
    terminalShortcutLabelOptions,
  );
  const closeTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.close",
    terminalShortcutLabelOptions,
  );

  const {
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    onAutoEnvironmentStable,
    autoEnvironmentLabel,
    isEnvironmentChanging,
    readPendingEnvironmentChange,
    onEnvironmentChangeStable,
  } = useDraftEnvironmentRouting({
    draftId,
    draftThread,
    envLocked,
    automaticEnvironment,
    logicalProjectEnvironments,
    environmentById,
    providersByEnvironment,
    loadBalancingSettings,
    referencedThreadContexts,
    activeProviderInstanceId,
    selectedProvider,
    composerHasAttachments,
    activeProjectKey,
    activeProjectIsScratch,
    projectGroupingSettings,
    sendInFlightRef,
  });

  const { focusComposer: focusComposerStable, scheduleComposerFocus: scheduleComposerFocusStable } =
    useComposerFocus(composerRef);
  const canInterruptRunningThread =
    canOperateThread && deriveCanInterruptRunningThread(activeThread !== undefined, activeRuntime);
  const onInterrupt = async () => {
    if (
      !activeThread ||
      !readEnvironmentScope(activeThread.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const result = await interruptThreadTurn({
      environmentId,
      input: { threadId: activeThread.id },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThread.id,
        thrownErrorMessage(error, m) ?? gt("Failed to interrupt the current turn."),
      );
    }
  };
  const onInterruptStable = useStableCallback(onInterrupt);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- window listener for the desktop snapshot event that focuses the composer
  useEffect(
    () => (ownsGlobalSideEffects ? subscribeSnapShotComposerFocus(focusComposerStable) : undefined),
    [focusComposerStable, ownsGlobalSideEffects],
  );
  const insertArtifactTemplate = (template: CodexArtifactTemplate) => {
    const composer = composerRef.current;
    if (!composer) return;

    const currentDraft = composer.getSendContext().prompt;
    const prompt = codexArtifactTemplatePromptToAppend(currentDraft, template);
    if (prompt !== null && !composer.insertTextAtEnd(prompt, { ensureLeadingBoundary: true })) {
      toastManager.add({
        type: "error",
        title: gt("Unable to add to chat"),
        description: gt("The composer is busy; try again once it is ready."),
      });
      return;
    }
    scheduleComposerFocusStable();
  };
  const insertArtifactTemplateStable = useStableCallback(insertArtifactTemplate);
  const mainCanvasStageRef = useRef<HTMLDivElement | null>(null);
  const chatWidthController = useChatContentWidth(settings.chatWidth);
  const currentUserName = resolveCurrentUserDisplayName({
    osUsername: serverConfig?.osUsername,
    keybindingsConfigPath: serverConfig?.keybindingsConfigPath,
    scratchWorkspaceRoot: serverConfig?.scratchWorkspaceRoot,
    newProjectsRoot: serverConfig?.newProjectsRoot,
    cwd: serverConfig?.cwd,
    hostname: serverConfig?.hostname,
  });
  const isTriageDraftPrompt = useComposerDraftStore((store) =>
    draftId ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  const handleSelectWelcomeSuggestionStable = useStableCallback((prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    const composer = composerRef.current;
    if (composer) {
      composer.insertTextAtEnd(trimmed, { ensureLeadingBoundary: true });
    } else if (composerDraftTarget) {
      setComposerDraftPrompt(composerDraftTarget, trimmed);
    }
    scheduleComposerFocusStable();
  });
  const sendAppMessage = async (text: string) => {
    if (!isServerThread || activeThreadId === null) {
      throw new Error(gt("Messages from apps need a started thread."));
    }
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: activeThreadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error(gt("Could not send the app's message."));
    }
  };
  const sendAppMessageStable = useStableCallback(sendAppMessage);
  const [executingPlanId, setExecutingPlanId] = useState<
    import("@prismux/core-contracts").PlanId | null
  >(null);
  const activePlanSurfaceId =
    renderedRightPanelSurface?.kind === "plan" ? renderedRightPanelSurface.planId : undefined;
  const resolvedSidebarPlan = resolveProposedPlanForSidebar({
    plans: serverProjection?.plans,
    turnItems: serverProjection?.turnItems,
    runs: serverProjection?.runs,
    preferredPlanId: activePlanSurfaceId,
  });
  const latestThreadProposedPlan = resolveProposedPlanForSidebar({
    plans: serverProjection?.plans,
    turnItems: serverProjection?.turnItems,
    runs: serverProjection?.runs,
  });
  const planBaselineByThreadKeyRef = useRef<Map<string, Set<string>>>(new Map());
  // Auto-open the right sidebar to the Plan review surface as soon as a newly produced plan is ready.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- tracks per-thread hydration baseline and triggers one-shot right-sidebar reveal when a newly generated plan finishes
  useEffect(() => {
    if (embedded || !isServerThread || !activeThreadRef || !activeThreadKey || !serverProjection) {
      return;
    }
    let baseline = planBaselineByThreadKeyRef.current.get(activeThreadKey);
    if (baseline === undefined) {
      baseline = collectProposedPlanIds(serverProjection.plans, serverProjection.turnItems);
      planBaselineByThreadKeyRef.current.set(activeThreadKey, baseline);
      return;
    }
    const panelState = useRightPanelStore.getState().byThreadKey[scopedThreadKey(activeThreadRef)];
    const autoOpenedPlanIds = panelState?.autoOpenedPlanIds ?? [];
    const dismissedPlanIds = panelState?.dismissedPlanIds ?? [];
    if (
      !shouldAutoOpenPlanSidebar({
        plan: latestThreadProposedPlan,
        baselinePlanIds: baseline,
        autoOpenedPlanIds,
        dismissedPlanIds,
        isWorking,
      }) ||
      latestThreadProposedPlan === null
    ) {
      return;
    }
    const didOpen = useRightPanelStore.getState().openPlan(
      activeThreadRef,
      {
        planId: latestThreadProposedPlan.id,
        title: latestThreadProposedPlan.title ?? undefined,
      },
      true,
    );
    if (didOpen && inSplitWorkspace) {
      useRightPanelStore.getState().setSplitGlobalWallpaperOpen(false);
      useRightPanelStore.getState().setSplitDockOpen(true);
    }
  }, [
    activeThreadKey,
    activeThreadRef,
    embedded,
    inSplitWorkspace,
    isServerThread,
    isWorking,
    latestThreadProposedPlan,
    serverProjection,
  ]);
  const openProposedPlanInSidebarStable = useStableCallback(
    (plan: {
      readonly id?: import("@prismux/core-contracts").PlanId | undefined;
      readonly planMarkdown: string;
    }) => {
      if (!activeThreadRef) return;
      useRightPanelStore.getState().openPlan(
        activeThreadRef,
        {
          ...(plan.id !== undefined ? { planId: plan.id } : {}),
          title: proposedPlanTitle(plan.planMarkdown) ?? undefined,
          artifactKind: "plan",
        },
        false,
      );
      if (inSplitWorkspace) {
        useRightPanelStore.getState().setSplitGlobalWallpaperOpen(false);
        useRightPanelStore.getState().setSplitDockOpen(true);
      }
    },
  );
  const openWalkthroughInSidebarStable = useStableCallback(
    (input: { readonly title?: string | undefined; readonly markdown: string }) => {
      if (!activeThreadRef) return;
      useRightPanelStore.getState().openPlan(
        activeThreadRef,
        {
          title: input.title ?? gt("Walkthrough"),
          artifactKind: "walkthrough",
          walkthroughMarkdown: input.markdown,
        },
        false,
      );
      if (inSplitWorkspace) {
        useRightPanelStore.getState().setSplitGlobalWallpaperOpen(false);
        useRightPanelStore.getState().setSplitDockOpen(true);
      }
    },
  );
  const executeProposedPlanStable = useStableCallback(
    async (plan: {
      readonly id: import("@prismux/core-contracts").PlanId;
      readonly status: "draft" | "active" | "completed" | "superseded" | "stale";
      readonly planMarkdown: string;
    }) => {
      if (
        !isServerThread ||
        activeThreadId === null ||
        !canOperateThread ||
        isWorking ||
        executingPlanId !== null
      ) {
        return;
      }
      setExecutingPlanId(plan.id);
      try {
        if (activeThread?.interactionMode === "plan") {
          await setThreadInteractionMode({
            environmentId,
            input: {
              threadId: activeThreadId,
              interactionMode: DEFAULT_INTERACTION_MODE,
            },
          });
        }
        if (composerDraftTarget) {
          useComposerDraftStore
            .getState()
            .setInteractionMode(composerDraftTarget, DEFAULT_INTERACTION_MODE);
        }
        const result = await startThreadTurn({
          environmentId,
          input: {
            threadId: activeThreadId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: buildPlanExecutionPrompt(plan.planMarkdown),
              attachments: [],
            },
            ...(reportedModelSelection ? { modelSelection: reportedModelSelection } : {}),
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            ...(plan.status === "active"
              ? { sourceProposedPlan: { threadId: activeThreadId, planId: plan.id } }
              : {}),
          },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Failed to execute plan"),
              description:
                error instanceof Error ? error.message : gt("Could not start plan execution."),
            }),
          );
        }
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to execute plan"),
            description:
              error instanceof Error ? error.message : gt("Could not start plan execution."),
          }),
        );
      }
      setExecutingPlanId((current) => (current === plan.id ? null : current));
    },
  );
  // Global Ctrl+Enter / Cmd+Enter shortcut to execute the latest unimplemented Implementation Plan
  // (mirrors AGY Desktop's "Proceed Ctrl+↵" CTA while never stealing Enter when typing text in composer).
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- subscribes to window keydown for plan shortcut
  useEffect(() => {
    if (
      embedded ||
      !isServerThread ||
      !canOperateThread ||
      isWorking ||
      executingPlanId !== null ||
      latestThreadProposedPlan === null ||
      latestThreadProposedPlan.implemented ||
      latestThreadProposedPlan.streaming
    ) {
      return;
    }
    const handlePlanProceedShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
      if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey)) return;
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement) {
        const isEditable =
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "INPUT" ||
          activeEl.isContentEditable;
        if (isEditable) {
          const textContent =
            activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement
              ? activeEl.value
              : (activeEl.textContent ?? "");
          if (textContent.trim().length > 0) return;
        }
      }
      event.preventDefault();
      void executeProposedPlanStable({
        id: latestThreadProposedPlan.id,
        status: latestThreadProposedPlan.status,
        planMarkdown: latestThreadProposedPlan.planMarkdown,
      });
    };
    window.addEventListener("keydown", handlePlanProceedShortcut);
    return () => window.removeEventListener("keydown", handlePlanProceedShortcut);
  }, [
    canOperateThread,
    embedded,
    executeProposedPlanStable,
    executingPlanId,
    isServerThread,
    isWorking,
    latestThreadProposedPlan,
  ]);
  const queuedRunsControlRef = useRef<QueuedRunsControlHandle>(null);

  const {
    activatePanelTerminalStable,
    addTerminalContextToDraftStable,
    addTerminalSurfaceStable,
    closePanelTerminalStable,
    lastInvokedScriptByProjectId,
    runProjectScriptStable,
    runShellCommandStable,
    setTerminalOpenStable,
    splitPanelTerminalStable,
    splitPanelTerminalVerticalStable,
    toggleTerminalVisibilityStable,
    shortcuts: terminalShortcuts,
  } = useChatTerminalActions({
    environmentId,
    composerRef,
    terminalUiState,
    activeThread,
    activeThreadId,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    runningTerminalIds,
    activeServerOrderedTerminalIds,
    activeTerminalLabelsById,
    panelTerminalIds,
    canReuseTerminal,
    gitCwd,
    setTerminalUiLaunchContext,
    setThreadError,
  });
  const {
    saveProjectScript: saveProjectScriptStable,
    updateProjectScript: updateProjectScriptStable,
    deleteProjectScript: deleteProjectScriptStable,
  } = useProjectScriptEditing({
    environmentId,
    project: activeProject,
    scripts: activeProjectScripts,
    settings,
  });
  const canOperatePreview = useEnvironmentScope(
    activeThreadRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const shownPreviewMiniPlayer =
    activeThreadRef &&
    activePreviewMiniPlayer &&
    previewMiniPlayerVisible &&
    (activePreviewMiniPlayer.source.kind === "device" || canOperatePreview)
      ? activePreviewMiniPlayer
      : null;
  const canvasPreview = useThreadPreviewCanvasSource(activeThreadRef, shownPreviewMiniPlayer);
  const isArenaCompetitorThread = useSplitArenaStore((state) =>
    isPaneOrThreadInActiveArena(state.sessionsById, currentPaneId, activeThreadRef),
  );
  const threadPanelInlineOpen = useRightPanelStore((state) =>
    selectPaneOverviewOpen(
      state.paneOverviewOpenByPaneId,
      state.threadPanelVisibilityByThreadKey,
      currentPaneId,
      activeThreadRef,
      inSplitWorkspace,
      !isArenaCompetitorThread,
    ),
  );
  // SessionOverviewPanel always mounts as a true floating top-right overlay inside the chat pane,
  // never displacing the timeline or degrading into an anchored popover.
  const threadPanelPresentation = "inline" as const;
  const threadPanelOpen = threadPanelInlineOpen;
  const supportsThreadPullRequests = serverConfig !== null;
  const visiblePullRequests = visibleThreadPullRequests(
    (activeThreadShell ?? activeThread)?.pullRequests ?? [],
  );
  const visiblePullRequestCount = visiblePullRequests.length;
  const pullRequestsSurfaceAvailable =
    isServerThread && supportsThreadPullRequests && visiblePullRequestCount > 0;
  const linkedItemsSurfaceAvailable =
    pullRequestsSurfaceAvailable ||
    (isServerThread && (activeThreadShell?.issues?.length ?? 0) > 0);
  const deviceSupportEnabled = useDeviceSupportEnabled(activeThreadRef?.environmentId ?? null);
  const { state: deviceState, loaded: deviceStateLoaded } = useDeviceState(
    deviceSupportEnabled ? (activeThreadRef?.environmentId ?? null) : null,
  );
  // The thread's own change request, placed against the project it belongs to. Without a
  // project there is nothing to resolve it against, so the caller falls back to the browser.
  const activeProjectRepository = sourceControlClients.repositorySelector(
    activeProject?.repositoryIdentity,
  );
  const {
    linked: linkedThreadPullRequest,
    linkedKey: linkedThreadPullRequestKey,
    hasDetail: hasLinkedPullRequestDetail,
  } = useThreadLinkedPullRequest({
    serverThreadRef: isServerThread ? activeThreadRef : null,
    environmentId: activeThreadRef?.environmentId ?? null,
    persisted: isServerThread
      ? (activeThreadShell?.linkedPullRequest ?? activeThread?.linkedPullRequest ?? null)
      : (activeThread?.linkedPullRequest ?? null),
    projectId: activeProject?.id ?? null,
    projectRepository: activeProjectRepository,
    threadBranch: activeThread?.branch ?? null,
    gitStatus: gitStatusQuery.data ?? null,
  });
  const proactivePullRequestsKey = pullRequestsSurfaceAvailable
    ? JSON.stringify(
        visiblePullRequests.map((link) => [link.host, link.repository, link.number]).sort(),
      )
    : linkedThreadPullRequestKey;
  const activeRunningTurnId = activeRuntime?.activeRunId ?? null;
  useProactivePanels({
    threadRef: isServerThread && ownsGlobalSideEffects ? activeThreadRef : null,
    enabled:
      settings.proactivePanelsEnabled &&
      !shouldUsePlanSidebarSheet &&
      ownsGlobalSideEffects &&
      !isArenaCompetitorThread,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    latestRun: activeLatestRun,
    latestRunSettled,
    turnDiffSummaries,
    isGitRepo: gitStatusQuery.data?.isRepo,
    linkedPullRequest: linkedThreadPullRequest,
    hasLinkedPullRequestDetail,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    visiblePullRequestCount,
    onDiffPanelOpen,
  });
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- consumes a pending maximize request from the right panel store once the panel can maximize
  useEffect(() => {
    if (!ownsRightPanel || !canMaximizeRightPanel) return;
    if (useRightPanelStore.getState().consumeMaximizeRequest(routeThreadRef)) {
      useRightPanelStore.getState().setMaximized(routeThreadRef, true);
    }
  }, [canMaximizeRightPanel, ownsRightPanel, routeThreadRef]);
  const {
    closeSurface: closeRightPanelSurface,
    closeOtherSurfaces: closeOtherRightPanelSurfacesStable,
    closeSurfacesToRight: closeRightPanelSurfacesToRightStable,
    closeAllSurfaces: closeAllRightPanelSurfacesStable,
  } = useRightPanelSurfaceClose({
    threadRef: activeThreadRef,
    terminalLabelsById: activeTerminalLabelsById,
  });
  const closeRightPanelSurfaceStable = closeRightPanelSurface;
  const persistThreadSettingsForNextTurn = async (input: {
    threadId: ThreadId;
    createdAt: string;
    branch?: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  }): Promise<AtomCommandResult<void, unknown>> => {
    if (!serverThread) {
      return AsyncResult.success(undefined);
    }

    let result: AtomCommandResult<void, unknown> = AsyncResult.success(undefined);
    const metadataUpdate = resolveThreadMetadataUpdateForNextTurn({
      currentModelSelection: serverThread.modelSelection,
      currentBranch: serverThread.branch,
      ...(input.branch ? { nextBranch: input.branch } : {}),
    });
    if (metadataUpdate) {
      result = mapAtomCommandResult(
        await updateThreadMetadata({
          environmentId,
          input: {
            threadId: input.threadId,
            ...metadataUpdate,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.runtimeMode !== serverThread.runtimeMode) {
      result = mapAtomCommandResult(
        await setThreadRuntimeMode({
          environmentId,
          input: {
            threadId: input.threadId,
            runtimeMode: input.runtimeMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.interactionMode !== serverThread.interactionMode) {
      result = mapAtomCommandResult(
        await setThreadInteractionMode({
          environmentId,
          input: {
            threadId: input.threadId,
            interactionMode: input.interactionMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
    }
    return result;
  };

  const {
    showScrollToBottom,
    timelineLiveFollowEnabled,
    onComposerPageScrollKeyDownStable,
    onComposerPageScrollKeyUpStable,
    onComposerPageScrollReleaseStable,
    scrollToEnd,
    onTimelineAnchorReadyStable,
    onTimelineAnchorSizeChangedStable,
    onTimelineFooterGrowStable,
    onIsAtEndChangeStable,
    anchorNewTurn,
    attachTimelineViewport,
    attachComposerOverlay: attachFollowComposerOverlay,
  } = useTimelineFollow({
    legendListRef,
    composerTimelineInset,
    routeThreadKey,
    activeThreadKey,
    isServerThread,
    serverProjection,
    threadStatus,
    activeActivityRun,
    activeRunningTurnId,
    timelineEntries,
    timelineAnchorMessageId,
    setTimelineAnchor,
  });

  useFocusComposerOnThreadOpen(
    activeThreadRef,
    workspaceLayoutElement,
    ownsGlobalSideEffects,
    terminalUiState.terminalOpen,
    isCoarsePointer ? ignoreComposerFocus : focusComposerStable,
  );

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- window focus listener that refocuses the composer after the window regains focus on a fine pointer
  useEffect(() => {
    if (
      !ownsGlobalSideEffects ||
      !activeThread?.id ||
      terminalUiState.terminalOpen ||
      isMobileViewport ||
      isCoarsePointer
    ) {
      return;
    }
    let frame: number | null = null;
    const onWindowFocus = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      // Wait an extra frame after window focus so the composer treats focus as an expansion request.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          if (document.querySelector("[data-mcp-app-fullscreen]") !== null) return;
          if (
            !isInSideChatPane(document.activeElement) &&
            shouldRefocusComposerOnWindowFocus(document.activeElement, document.getSelection())
          ) {
            focusComposerStable();
          }
        });
      });
    };
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [
    activeThread?.id,
    focusComposerStable,
    isCoarsePointer,
    isMobileViewport,
    ownsGlobalSideEffects,
    terminalUiState.terminalOpen,
  ]);

  // Promotion drops draftId while a send may still be dispatching, so key by thread.
  const [localDispatchThreadId, setLocalDispatchThreadId] = useState(threadId);
  if (localDispatchThreadId !== threadId) {
    setLocalDispatchThreadId(threadId);
    resetLocalDispatch();
  }

  const activeWorktreePath = activeThread?.worktreePath ?? null;
  const derivedEnvMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: isServerThread,
    draftThreadEnvMode: isLocalDraftThread ? draftThread?.envMode : undefined,
    preparingWorktree: isPreparingWorktree,
  });
  const canOverrideServerThreadEnvMode = Boolean(
    isServerThread &&
    activeThread &&
    activeMessageCount === 0 &&
    activeThread.worktreePath === null &&
    !envLocked,
  );
  if (
    !canOverrideServerThreadEnvMode &&
    (pendingServerThreadEnvModeEntry !== null || pendingServerThreadBranchEntry !== null)
  ) {
    setPendingServerThreadEnvModeEntry(null);
    setPendingServerThreadBranchEntry(null);
  }
  const pendingServerThreadEnvMode =
    pendingServerThreadEnvModeEntry !== null &&
    pendingServerThreadEnvModeEntry.threadId === activeThread?.id
      ? pendingServerThreadEnvModeEntry.mode
      : null;
  const pendingServerThreadBranchEntryForThread =
    pendingServerThreadBranchEntry?.threadId === activeThread?.id
      ? pendingServerThreadBranchEntry
      : null;
  const setPendingServerThreadBranch = (branch: string | null) => {
    if (activeThread) setPendingServerThreadBranchEntry({ threadId: activeThread.id, branch });
  };
  const envMode: DraftThreadEnvMode = canOverrideServerThreadEnvMode
    ? (pendingServerThreadEnvMode ?? draftThread?.envMode ?? derivedEnvMode)
    : derivedEnvMode;
  const activeThreadBranch =
    canOverrideServerThreadEnvMode && pendingServerThreadBranchEntryForThread !== null
      ? pendingServerThreadBranchEntryForThread.branch
      : (activeThread?.branch ?? null);
  const startFromOrigin = isLocalDraftThread
    ? (draftThread?.startFromOrigin ?? false)
    : canOverrideServerThreadEnvMode
      ? (pendingServerThreadStartFromOriginByThreadId[activeThread?.id ?? ""] ??
        activeProjectSettings.settings.newWorktreesStartFromOrigin)
      : false;
  const worktreeRepositoryChoices = useWorktreeRepositoryChoices(activeProject);
  const rememberedWorktreeRepositories = useRememberedWorktreeRepositories(activeProject ?? null);
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  // Only a new thread's draft holds a choice; anything else leaves it to the server's default.
  const worktreeRepositories = resolveWorktreeRepositorySelection({
    choices: worktreeRepositoryChoices.choices,
    chosen: isLocalDraftThread
      ? (draftThread?.worktreeRepositories ?? rememberedWorktreeRepositories)
      : undefined,
  }).strategyRepositories;
  const localCheckoutBranchMismatch = isServerThread
    ? resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: envMode,
        activeWorktreePath,
        activeThreadBranch,
        currentGitBranch: gitStatusQuery.data?.refName ?? null,
      })
    : null;
  const publishComposerOverlayHeight = (height: number) => {
    const nextHeight = Math.ceil(height);
    const stack = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-stack="true"]',
    );
    const liveFloatingComposerHeight = resolveFloatingOverviewComposerHeight({
      isDraftHeroState,
      composerStackHeightPx: stack ? stack.getBoundingClientRect().height : 0,
      composerOverlayHeightPx: nextHeight,
    });
    if (floatingOverviewComposerHeightRef.current !== liveFloatingComposerHeight) {
      floatingOverviewComposerHeightRef.current = liveFloatingComposerHeight;
      setFloatingOverviewComposerHeight(liveFloatingComposerHeight);
    }
    const canvasHeight = Math.floor(
      composerOverlayElement?.parentElement?.clientHeight ??
        mainCanvasStageRef.current?.clientHeight ??
        0,
    );
    if (canvasHeight > 0 && floatingOverviewCanvasHeightRef.current !== canvasHeight) {
      floatingOverviewCanvasHeightRef.current = canvasHeight;
      setFloatingOverviewCanvasHeight(canvasHeight);
    }
    if (nextHeight <= 0) return;
    if (composerTimelineInsetRef.current !== nextHeight) {
      composerTimelineInsetRef.current = nextHeight;
      setComposerTimelineInset(nextHeight);
    }
    // Reserve the expanded composer height for the terminal drawer and empty placeholder.
    // Keep it while the mobile strip collapses, but allow growth from approvals or tasks.
    // A hero overlay fills the pane, so reserve only its stack.
    const expandedComposerHeight =
      isDraftHeroState && stack ? Math.ceil(stack.getBoundingClientRect().height) : nextHeight;
    const mobileCollapsed = Boolean(
      stack?.querySelector('[data-chat-composer-mobile-collapsed="true"]'),
    );
    if (!mobileCollapsed) composerExpandedHeightRef.current = expandedComposerHeight;
    const reservedHeight = Math.max(composerExpandedHeightRef.current, expandedComposerHeight);
    if (composerReservedHeightRef.current !== reservedHeight) {
      composerReservedHeightRef.current = reservedHeight;
      setComposerReservedHeight(reservedHeight);
    }
    const mainSurface = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-main-surface="true"]',
    );
    const button =
      composerOverlayElement?.parentElement?.querySelector<HTMLElement>("[data-scroll-to-end]");
    const clearance =
      composerOverlayElement && mainSurface && button
        ? resolveScrollToEndClearance({
            overlayHeight: nextHeight,
            mainSurfaceTop: mainSurface.getBoundingClientRect().top,
            button: button.getBoundingClientRect(),
            attachments: Array.from(
              composerOverlayElement.querySelectorAll<HTMLElement>(
                '[data-composer-banner-surface="attached"]',
              ),
              (element) => element.getBoundingClientRect(),
            ),
          })
        : nextHeight;
    setScrollToEndClearance(clearance);
  };
  const publishComposerOverlayHeightStable = useStableCallback(publishComposerOverlayHeight);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- measures the composer overlay element before paint for a new thread or composer mount
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;
    composerTimelineInsetRef.current = 0;
    composerReservedHeightRef.current = 0;
    composerExpandedHeightRef.current = 0;
    publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A thread switch or a composer mount/unmount must re-measure the overlay for the new timeline.
    activeThreadKey,
    composerMounted,
    composerOverlayElement,
    publishComposerOverlayHeightStable,
  ]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- observes the composer overlay element's size before paint and publishes its height
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;

    const updateHeight = () => {
      publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
    };

    updateHeight();
    // Always observe the composer stack and chat canvas in addition to the composer overlay so
    // multi-line input, attachments, approvals, and window resizes keep --pmx-composer-height live.
    const stack = composerOverlayElement.querySelector<HTMLElement>(
      '[data-chat-composer-stack="true"]',
    );
    const canvasElement = composerOverlayElement.parentElement;
    const observed: Element[] = [composerOverlayElement];
    if (stack) observed.push(stack);
    if (canvasElement && canvasElement !== composerOverlayElement) observed.push(canvasElement);
    return observeResize(observed, updateHeight);
  }, [
    composerOverlayElement,
    publishComposerOverlayHeightStable,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The scroll-to-bottom button changes the overlay's height without resizing the observed node first.
    showScrollToBottom,
  ]);
  const openPanelPullRequestUrl = useOpenPanelPullRequestUrl(activeThreadRef);
  const activeThreadReferenceCopyTarget =
    activeThreadRef === null || !isServerThread
      ? null
      : resolveThreadReferenceCopyTarget(
          {
            threadRef: activeThreadRef,
            title: activeThread?.title ?? "",
            openPanelPullRequestUrl,
            pullRequests: activeThread?.pullRequests,
            linkedPullRequestUrl: linkedThreadPullRequest?.url ?? null,
            hostedAppUrl: configuredHostedAppUrl(),
          },
          messages,
        );
  const copyActiveThreadReference = () => {
    if (activeThreadReferenceCopyTarget === null) return;
    void copyThreadReference(activeThreadReferenceCopyTarget);
  };
  const pullRequestPanelTarget = activeThread
    ? threadPullRequestPanelTarget({
        projectId: activeThread.projectId,
        pullRequests: visiblePullRequests,
        linkedPullRequest: linkedThreadPullRequest,
        branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
      })
    : null;
  const {
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addWallpaperSurfaceStable,
    openExtensionsSidebarStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    closePreviewPanelStable,
    copyRightPanelFilePathStable,
    createBrowserSurface,
    createBrowserSurfaceStable,
    duplicateBrowserSurfaceStable,
    moveRightPanelSurfaceStable,
    onOpenToolDiffStable,
    onOpenTurnDiffStable,
    openChangesFromThreadPanelStable,
    openFileSurfaceStable,
    toggleRightPanelMaximizedStable,
    toggleRightPanelStable,
    toggleThreadPanelStable,
    toggleWallpaperSurfaceStable,
    shortcuts: rightPanelShortcuts,
  } = useRightPanelActions({
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    activePreviewState,
    deviceState,
    deviceStateLoaded,
    pullRequestPanelTarget,
    threadPanelPresentation,
    isServerThread,
    embedded: embedded || (inSplitWorkspace && !isPaneFocused),
    paneId: currentPaneId,
    inSplit: inSplitWorkspace,
    onBeforeRightPanelAction: inSplitWorkspace ? focusOwnPaneStable : undefined,
    diffAvailable,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    previewPanelOpen,
    rightPanelOpen,
    canMaximizeRightPanel,
    rightPanelMaximized,
    supportsPullRequests,
    pullRequestsSurfaceAvailable: linkedItemsSurfaceAvailable,
    gitCwd,
    activeProjectCwd,
    onDiffPanelOpen,
    closeRightPanelSurface,
  });
  const addSessionAssetsSurfaceStable = useStableCallback(() => {
    if (!activeThreadRef) return;
    if (inSplitWorkspace) focusOwnPaneStable();
    useRightPanelStore.getState().openSessionAssets(activeThreadRef);
  });
  const {
    activeBranchMismatchKey,
    attentionNow,
    workNow,
    childInputNow,
    goalNow,
    handleSwitchCheckoutToThread,
    handleSwitchCheckoutToThreadStable,
    isRestoringThreadBranch,
    onOpenRelatedThreadStable,
    sendStandaloneCommand,
    setBranchMismatchDismissTick,
    showBranchMismatchBanner,
    threadStatusLine,
    shortcuts: threadLifecycleShortcuts,
  } = useThreadLifecycle({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    canOperateThread,
    clientSettingsHydrated,
    activeThread,
    activeThreadId,
    activeThreadRef,
    threadDetailRef: routeThreadDetailRef,
    activeThreadKey,
    activeThreadShell,
    activeProjectCwd,
    serverConfig,
    runtimeMode,
    isWorking,
    // A waiting run is checkpoint drain; Stop there reaches its background work.
    runIsLive: (isWorking && activeRuntime?.status !== "waiting") || phase === "connecting",
    pendingBackgroundTasks,
    turnItems: serverProjection?.turnItems ?? EMPTY_TURN_ITEMS,
    activePendingApproval,
    activePendingUserInput,
    localCheckoutBranchMismatch,
    gitStatusQuery,
    nowMinute,
    composerRef,
    composerDraftTarget,
    sendInFlightRef,
    setOptimisticUserMessages,
    setThreadError,
    clearUsageLimitsFor,
    beginLocalDispatch,
    resetLocalDispatch,
    scrollToEnd,
    persistThreadSettingsForNextTurn,
  });
  const activeThreadHasCompactableConversation = hasCompactableConversation({
    visibleTurnItems: serverVisibleTurnItems,
    hasMoreHistory: serverThreadHistory.hasMoreHistory,
    latestUserMessageAt: serverThread?.latestUserMessageAt ?? null,
  });
  const pendingHandoffSelection =
    (composerModelSelectionApplies ? composerSelectedModelSelection : null) ??
    activeThread?.modelSelection;
  const pendingHandoffSelectionUsable = providerInstanceEntries.some(
    (entry) =>
      entry.instanceId === pendingHandoffSelection?.instanceId &&
      entry.enabled &&
      entry.isAvailable,
  );
  const pendingHandoff = resolvePendingHandoff(
    serverProjection,
    pendingHandoffSelectionUsable ? pendingHandoffSelection : null,
    providerStatuses,
  );
  const freshContextCapable = serverConfig?.environment.capabilities.freshContext === true;
  const compactThreadUnavailable =
    !canOperateThread ||
    !activeThread ||
    !activeThreadHasCompactableConversation ||
    !activeProject ||
    !isServerThread ||
    (!manualCompactionProviderAvailable && !freshContextCapable) ||
    isWorking ||
    isRevertingCheckpoint ||
    threadDetailLoading ||
    isPreparingWorktree ||
    activeEnvironmentUnavailable ||
    feedbackUploading ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0;
  const compactDisabled = compactThreadUnavailable;
  const freshSessionAvailable = activeMessageCount > 0 && freshContextCapable;
  const freshSessionArmed = useFreshSessionArmed(routeThreadKey);
  const freshSessionPending = freshSessionAvailable && freshSessionArmed;
  // The context window is the current conversation's, so neither a handoff destination nor
  // the fresh session armed by /clear inherits it.
  const resumeCompactionTokens =
    activeContextWindow &&
    pendingHandoff === null &&
    !freshSessionPending &&
    resolveIdleCompaction(
      settings,
      activeProviderInstanceId ?? ProviderInstanceId.make("claudeAgent"),
    ) !== "off" &&
    !resumeCompactionPermanentlyDismissed &&
    !nativeResumeCompactionDismissed &&
    !compactDisabled &&
    manualCompactionProviderAvailable &&
    !hasHeldQueuedRuns &&
    multipleModelSelections === null &&
    shouldOfferResumeCompaction({
      provider: selectedProvider,
      usedTokens: activeContextWindow.usedTokens,
      updatedAt: activeContextWindow.updatedAt,
      promptCacheTtlMs: activeThreadLiveTokenUsage?.promptCacheTtlMs,
      now: `${nowMinute}:00.000Z`,
    })
      ? activeContextWindow.usedTokens
      : null;
  const [fullHistoryThreadKeys, setFullHistoryThreadKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const keepFullHistory = fullHistoryThreadKeys.has(routeThreadKey);
  const setKeepFullHistory = (threadKey: string, keep: boolean) => {
    setFullHistoryThreadKeys((current) => {
      if (current.has(threadKey) === keep) return current;
      const next = new Set(current);
      if (keep) next.add(threadKey);
      else next.delete(threadKey);
      return next;
    });
  };
  // While a question or approval owns the composer, its text answers that, not the agent.
  const freshSessionCommandAvailable =
    freshSessionAvailable && activePendingApproval === null && pendingUserInputs.length === 0;
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  const composerSendHeld = useComposerSendHeld(composerDraftTargetKey);
  const cancelHeldSendStable = useStableCallback(() => {
    cancelHeldComposerSend(composerDraftTargetKey);
    focusComposerStable();
  });
  const toggleKeepFullHistory = () => {
    cancelHeldComposerSend(composerDraftTargetKey);
    setKeepFullHistory(routeThreadKey, !keepFullHistory);
  };
  const toggleKeepFullHistoryStable = useStableCallback(toggleKeepFullHistory);
  const armFreshSessionStable = useStableCallback(() => armFreshSession(routeThreadKey));
  const handleRestoreThreadBranch = () => {
    if (!canWriteSourceControl) return;
    if (gitStatusQuery.data?.hasWorkingTreeChanges) {
      if (activeThreadKey !== null) openBranchRestoreConfirm(activeThreadKey);
      return;
    }
    void handleSwitchCheckoutToThread();
  };
  const handleRestoreThreadBranchStable = useStableCallback(handleRestoreThreadBranch);
  const feedbackBannerItems = feedbackSubmissions.flatMap((submission) => {
    const item = feedbackBannerItem(
      submission,
      () => {
        setFeedbackSubmissionsByThreadKey((current) => ({
          ...current,
          [routeThreadKey]: (current[routeThreadKey] ?? []).filter(
            (entry) => entry.id !== submission.id,
          ),
        }));
      },
      messages,
    );
    return item ? [item] : [];
  });
  const limitRecoveryBanner = useUsageLimitRecoveryBannerItem(
    limitRecoveryRun !== null && activeThreadShell !== null
      ? {
          runId: limitRecoveryRun.runId,
          errorCode: serverRuntime?.lastErrorCode ?? null,
          resetAt: serverRuntime?.usageLimitResetAt ?? null,
          stoppedAt: limitRecoveryRun.completedAt ?? activeThreadShell.updatedAt,
          settled: activeThreadShell.settledOverride === "settled",
          requestPending: pendingApprovals.length > 0 || pendingUserInputs.length > 0,
          recovery: activeThreadShell.limitRecovery ?? null,
          timestampFormat,
          onChange: async (limitRecovery) => {
            const result = await updateThreadMetadata({
              environmentId,
              input: { threadId: activeThreadShell.id, limitRecovery },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
        }
      : null,
    messages,
  );
  const composerBannerItems = (() => {
    const fallbackSelection = draftFallback?.selection;
    const defaultSelection =
      draftDefaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(
        providerStatuses,
        settings,
        draftThread?.projectId ?? null,
      );
    const fallback =
      !isServerThread &&
      multipleModelSelections === null &&
      !composerModelSelectionExplicit &&
      draftFallback?.fallback &&
      (!composerSelectedModelSelection ||
        (composerSelectedModelSelection.instanceId === fallbackSelection?.instanceId &&
          composerSelectedModelSelection.model === fallbackSelection?.model))
        ? draftFallback.fallback
        : null;
    const fallbackWindow = fallback
      ? `${fallback.provider.instanceId}:${fallback.resetsAt ?? ""}`
      : null;
    const fallbackItems: ComposerBannerStackItem[] =
      fallback &&
      fallbackSelection &&
      defaultSelection &&
      fallbackWindow !== dismissedFallbackWindow
        ? [
            modelFallbackBannerItem(
              {
                fallbackModelName:
                  providerStatuses
                    .find((provider) => provider.instanceId === fallbackSelection.instanceId)
                    ?.models.find((model) => model.slug === fallbackSelection.model)?.name ??
                  fallbackSelection.model,
                defaultProviderName: fallback.provider.displayName ?? fallback.provider.driver,
                defaultModelName:
                  fallback.provider.models.find((model) => model.slug === defaultSelection.model)
                    ?.name ?? defaultSelection.model,
                resetsAt: fallback.resetsAt,
                timestampFormat,
                onUseDefault: () =>
                  onProviderModelSelectStable(defaultSelection.instanceId, defaultSelection.model),
                onDismiss: () => setDismissedFallbackWindow(fallbackWindow),
              },
              messages,
            ),
          ]
        : [];
    const limitRecoveryItems = limitRecoveryBanner === null ? [] : [limitRecoveryBanner];
    const extensionStatusBanner = extensionStatusBannerItem(
      deriveProviderExtensionStatuses(serverProjection),
    );
    const extensionStatusItems = extensionStatusBanner === null ? [] : [extensionStatusBanner];
    const usageLimitsItems = usageLimitsBanner === null ? [] : [usageLimitsBanner];
    const projectCloneItems = projectCloneBannerItem === null ? [] : [projectCloneBannerItem];
    // An approval's feedback goes to that approval; the armed session waits for the next message.
    const freshSessionItems =
      freshSessionPending && activePendingApproval === null
        ? [freshSessionBannerItem(() => disarmFreshSession(routeThreadKey), messages)]
        : [];
    const heldSendItems = composerSendHeld
      ? [
          heldComposerSendBannerItem(
            { draftTarget: composerDraftTarget, onCancel: cancelHeldSendStable },
            messages,
          ),
        ]
      : [];
    const blockingProviderItems: ComposerBannerStackItem[] =
      blockingProviderStatus !== null && activeThread?.environmentId
        ? [
            buildBlockingProviderComposerBannerItem({
              environmentId: activeThread.environmentId,
              status: blockingProviderStatus,
              onOpenProviderSetup: (instanceId) => openProviderSetupStable(instanceId),
              onDismiss: () => dismissProviderStatusBannerForSession(providerStatusDismissalKey),
              resolve: messages,
            }),
          ]
        : [];
    if (!localCheckoutBranchMismatch || !showBranchMismatchBanner || !activeBranchMismatchKey) {
      return [
        ...blockingProviderItems,
        ...feedbackBannerItems,
        ...fallbackItems,
        ...limitRecoveryItems,
        ...extensionStatusItems,
        ...usageLimitsItems,
        ...projectCloneItems,
        ...freshSessionItems,
        ...heldSendItems,
        ...systemComposerBannerItems,
      ];
    }
    return [
      ...blockingProviderItems,
      ...feedbackBannerItems,
      ...fallbackItems,
      ...limitRecoveryItems,
      ...extensionStatusItems,
      ...usageLimitsItems,
      ...projectCloneItems,
      ...freshSessionItems,
      ...heldSendItems,
      ...systemComposerBannerItems,
      branchMismatchBannerItem(
        {
          mismatchKey: activeBranchMismatchKey,
          mismatch: localCheckoutBranchMismatch,
          restoreDisabled: !canWriteSourceControl || isRestoringThreadBranch,
          restoring: isRestoringThreadBranch,
          onRestore: handleRestoreThreadBranchStable,
          onDismiss: () => {
            dismissBranchMismatchForSession(activeBranchMismatchKey);
            setBranchMismatchDismissTick((tick) => tick + 1);
          },
        },
        messages,
      ),
    ];
  })() as ComposerBannerStackItem[];

  if (
    terminalUiLaunchContext !== null &&
    (terminalUiLaunchContext.threadId !== activeThreadId ||
      !terminalUiState.terminalOpen ||
      (activeProjectCwd !== null &&
        projectScriptCwd({
          project: { cwd: activeProjectCwd },
          worktreePath: activeThreadWorktreePath,
        }) === terminalUiLaunchContext.cwd &&
        (activeThreadWorktreePath ?? null) === terminalUiLaunchContext.worktreePath))
  ) {
    setTerminalUiLaunchContext(null);
  }

  const getShortcutContext = (eventTarget: EventTarget | null = document.activeElement) => ({
    terminalFocus: getTerminalFocusOwner() !== null,
    terminalOpen: Boolean(terminalUiState.terminalOpen),
    previewFocus: isPreviewFocused(),
    previewOpen: previewPanelOpen,
    rightPanelOpen,
    editableFocus: isEditableFocused(eventTarget),
    modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
    composerFocus:
      document.activeElement?.getAttribute("data-testid") === "composer-editor" &&
      (workspaceLayoutElement
        ? workspaceLayoutElement.contains(document.activeElement)
        : isInSideChatPane(document.activeElement) === embedded),
    draftThreadRoute: routeKind === "draft",
    turnRunning: phase === "running" || phase === "connecting",
    // A queued-message edit or a question's answer owns the composer even when its text is empty.
    composerEmpty:
      !queuedRunEdit.isEditing &&
      pendingUserInputs.length === 0 &&
      !composerHasNonPromptContent &&
      promptRef.current.trim().length === 0,
    composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, promptRef.current),
    isWeb: !isElectron,
    isDesktop: isElectron,
  });
  const getShortcutContextStable = useStableCallback(getShortcutContext);
  const timelineSkills = activeProviderStatus
    ? resolveProviderSkillsForCwd(activeProviderStatus, gitCwd)
    : EMPTY_PROVIDER_SKILLS;
  const threadFindEnabled = isServerThread && serverConfig?.threadFind === true;
  const isThreadFindActive = useThreadFindOpen(activeThreadRef, threadFindEnabled);
  const openThreadFindStable = useStableCallback((threadRef: ScopedThreadRef) => {
    if (threadFindEnabled && scopedThreadKey(threadRef) === activeThreadKey) {
      openThreadFind(activeThreadKey);
    }
  });

  const isChiefProtectedActiveThread = isChiefProtectedThread({
    threadId: activeThreadId,
    project: activeProject,
    worktreePath: activeThreadShell?.worktreePath,
  });
  const notifyChiefComposerShortcutBlocked = (title: string) => {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title,
        description: gt(
          "Chief Secretary is a permanent system workspace and cannot switch host, workspace, branch, or worktree.",
        ),
      }),
    );
  };

  useChatShortcuts({
    enabled: activeThreadId !== null && !backgroundThread && ownsGlobalSideEffects,
    embedded: embedded || (inSplitWorkspace && !isPaneFocused),
    composerElement: composerOverlayElement,
    keybindings,
    scriptKeybindings,
    getShortcutContext,
    threadFindActive: isThreadFindActive,
    composerRef,
    branchToolbarRef,
    closeThreadFind: () => {
      closeThreadFind();
      focusComposerStable();
    },
    commands: {
      ...terminalShortcuts,
      ...rightPanelShortcuts,
      ...threadLifecycleShortcuts,
      ...(isChiefProtectedActiveThread
        ? {
            "composer.workspace": ({ event }) => {
              if (!event.repeat) {
                notifyChiefComposerShortcutBlocked(
                  gt("Cannot switch workspace in Chief Secretary session"),
                );
              }
            },
            "composer.branch": ({ event }) => {
              if (!event.repeat) {
                notifyChiefComposerShortcutBlocked(
                  gt("Cannot switch branch in Chief Secretary session"),
                );
              }
            },
            "composer.previousWorktree": ({ event }) => {
              if (!event.repeat) {
                notifyChiefComposerShortcutBlocked(
                  gt("Cannot switch worktree in Chief Secretary session"),
                );
              }
            },
            "composer.host": ({ event }) => {
              if (!event.repeat) {
                notifyChiefComposerShortcutBlocked(
                  gt("Cannot switch host in Chief Secretary session"),
                );
              }
            },
          }
        : {}),
      "thread.copyReference": ({ event }) => {
        if (!event.repeat) copyActiveThreadReference();
      },
      "chat.find": () => {
        if (!isServerThread || serverConfig?.threadFind !== true || activeThreadKey === null)
          return false;
        openThreadFind(activeThreadKey);
      },
      "composer.cycleHost": ({ event }) => {
        if (isChiefProtectedActiveThread) {
          if (!event.repeat) {
            notifyChiefComposerShortcutBlocked(gt("Cannot switch host in Chief Secretary session"));
          }
          return;
        }
        if (!canChangeEnvironment) return false;
        if (event.repeat) return;
        const currentId = readPendingEnvironmentChange()?.environmentId ?? environmentId;
        const index = logicalProjectEnvironments.findIndex(
          (env) => env.environmentId === currentId,
        );
        const next = logicalProjectEnvironments[(index + 1) % logicalProjectEnvironments.length];
        if (next) onEnvironmentChangeStable(next.environmentId);
      },
      "thread.steerQueuedMessage": ({ event }) =>
        routeKind !== "draft" && queuedRunsControlRef.current?.steerNext(event.repeat) === true,
      "thread.editQueuedMessage": ({ event }) =>
        routeKind !== "draft" &&
        composerRef.current?.isCaretAtStart() === true &&
        queuedRunsControlRef.current?.editLatest(event.repeat) === true,
      "thread.stop": ({ event }) => {
        if (!canInterruptRunningThread) return false;
        if (!event.repeat) void onInterruptStable();
      },
    },
    fallback: (command) => {
      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject || !canOperateTerminal) return undefined;
      const script = activeProjectScripts.find((entry) => entry.id === scriptId);
      return script ? () => void runProjectScriptStable(script) : undefined;
    },
  });

  const closeActiveRightPanelSurfaceStable = useStableCallback(() => {
    if (activeRightPanelSurface) closeRightPanelSurface(activeRightPanelSurface);
  });

  // A focused desktop browser page forwards these chords as menu actions.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- subscribes to desktop bridge menu actions that toggle or close the right panel
  useEffect(() => {
    if (!ownsGlobalSideEffects || backgroundThread) return;
    return window.desktopBridge?.onMenuAction((action) => {
      if (action === "rightPanel.toggle") toggleRightPanelStable();
      else if (action === "rightPanel.toggleMaximized") toggleRightPanelMaximizedStable();
      else if (action === "rightPanel.close") closeActiveRightPanelSurfaceStable();
    });
  }, [
    backgroundThread,
    closeActiveRightPanelSurfaceStable,
    ownsGlobalSideEffects,
    toggleRightPanelMaximizedStable,
    toggleRightPanelStable,
  ]);

  usePasteToFocusComposer(ownsGlobalSideEffects ? activeThreadId : null, composerRef);
  // A delegated task is a remote thread's subagent.
  const isSubagentThread =
    activeThread?.lineage.relationshipToParent === "subagent" || delegatedFrom !== null;
  // Side chats do not nest or start from subagents, and older servers would fork a listed thread.
  const sideChatsOffered =
    !embedded &&
    canOperateThread &&
    activeThread?.lineage.sideChat !== true &&
    !isSubagentThread &&
    serverConfig?.environment.capabilities.sideChats === true;
  const sideChat = useSideChat({
    threadRef: sideChatsOffered && isServerThread ? activeThreadRef : null,
    readSettings: () => ({
      runtimeMode,
      modelSelection: composerRef.current?.getSendContext().selectedModelSelection,
    }),
    onError: (message) => {
      if (activeThread) setThreadError(activeThread.id, message);
    },
  });
  // An embedded thread's commands run in its host's terminal, which is the host's checkout.
  const runsOutsideHostCheckout =
    embedded && (activeThread?.worktreePath ?? null) !== (panelHostShell?.worktreePath ?? null);
  // A maximized panel covers the terminal drawer the command runs in.
  const runSideChatShellCommandStable = useStableCallback((command: string) => {
    if (activeThreadRef) useRightPanelStore.getState().setMaximized(activeThreadRef, false);
    runShellCommandStable(command);
  });
  // Main-thread surfaces show this reason; `/side` sent anyway gets it as a toast.
  const sideChatDisabledReason =
    activeThread?.lineage.sideChat === true
      ? gt("Side chats cannot start side chats.")
      : isSubagentThread
        ? gt("Subagent threads cannot start side chats.")
        : serverConfig === null
          ? gt("Side chats are not ready yet. Try again in a moment.")
          : serverConfig.environment.capabilities.sideChats !== true
            ? gt("Update this environment's Prismux server to use side chats.")
            : sideChatsOffered && !isServerThread
              ? gt("Side chats start after the first message.")
              : sideChat.available &&
                  orchestrationV2WorktreePending(
                    activeThread?.worktreePath ?? null,
                    serverProjection?.runs ?? [],
                  )
                ? gt("Available once the thread's worktree is set up.")
                : null;
  const canStartSideChat = sideChatsOffered && sideChat.available && !sideChatDisabledReason;
  const askTerminalContextInBtwStable = useStableCallback(
    (selection: TerminalContextSelection, promptPrefix?: string) => {
      const normalizedText = normalizeTerminalContextText(selection.text);
      if (normalizedText.length === 0) return;
      if (!canStartSideChat) {
        addTerminalContextToDraftStable(selection);
        return;
      }
      const producerId = `${selection.terminalId}:${selection.lineStart}-${selection.lineEnd}:${Date.now().toString(36)}`;
      const contextId = toKindScopedComposerContextId("terminal", producerId);
      const label = sanitizeComposerContextLabel(
        formatTerminalContextLabel({
          terminalLabel: selection.terminalLabel,
          lineStart: selection.lineStart,
          lineEnd: selection.lineEnd,
        }),
        "terminal",
      );
      const record: TerminalContextRecord = {
        version: 1,
        kind: "terminal",
        contextId,
        label,
        terminalId: selection.terminalId,
        terminalLabel: selection.terminalLabel,
        lineStart: selection.lineStart,
        lineEnd: selection.lineEnd,
        text: normalizedText,
      };
      const reference = formatTerminalContextReference({
        id: producerId,
        terminalLabel: selection.terminalLabel,
        lineStart: selection.lineStart,
        lineEnd: selection.lineEnd,
      });
      const lead =
        promptPrefix?.trim() ||
        gt("Analyze this terminal error, identify the root cause, and suggest a minimal fix:");
      void sideChat.open({
        text: `${lead}\n\n${reference}`,
        attachments: [],
        context: {
          version: 1,
          records: [record],
        },
        titleSeed: gt("Terminal error diagnosis"),
      });
    },
  );
  const canSideAskFromSelection =
    !embedded &&
    activeThreadRef !== null &&
    canOperateThread &&
    activeThread?.lineage.sideChat !== true &&
    !isSubagentThread &&
    (serverConfig === null || serverConfig.environment.capabilities.sideChats === true);
  const openSideChatStable = useStableCallback(() => {
    const pendingCitations = activeThreadRef ? consumePendingSideAskCitations(activeThreadRef) : [];
    const initialPrompt =
      pendingCitations.length > 0
        ? `${composeSideAskPromptWithCitations(pendingCitations, "")} `
        : undefined;
    void sideChat.open(undefined, initialPrompt ? { initialPrompt } : undefined);
  });
  const quickAskSideChatStable = useStableCallback(
    async (question: string, options?: { readonly titleSeed?: string }) => {
      const trimmed = question.trim();
      if (!trimmed) return false;
      return sideChat.open({
        text: trimmed,
        attachments: [],
        titleSeed: options?.titleSeed
          ? deriveBtwThreadTitle(options.titleSeed)
          : extractSideAskTitleFromPrompt(trimmed),
      });
    },
  );
  const sideAskAssistantTextStable = useStableCallback(
    (citation: AssistantCitation, _sourceAnchor: AssistantCitationSourceAnchor): boolean => {
      if (!canSideAskFromSelection || !activeThreadRef) return false;
      if (inSplitWorkspace) {
        focusOwnPaneStable();
        useRightPanelStore.getState().setSplitDockOpen(true);
      }
      const store = useRightPanelStore.getState();
      const panelState = selectThreadRightPanelState(store.byThreadKey, activeThreadRef);
      const sideChatSurfaces = panelState.surfaces.filter(
        (surface) =>
          surface.kind === "thread" &&
          readThreadShell(scopeThreadRef(activeThreadRef.environmentId, surface.threadId))?.lineage
            .sideChat === true,
      );
      const activeExistingSideChat =
        sideChatSurfaces.find((surface) => surface.id === panelState.activeSurfaceId) ??
        sideChatSurfaces[0] ??
        null;
      if (activeExistingSideChat && activeExistingSideChat.kind === "thread") {
        const sideThreadRef = scopeThreadRef(
          activeThreadRef.environmentId,
          activeExistingSideChat.threadId,
        );
        store.activateSurface(activeThreadRef, activeExistingSideChat.id);
        deliverCitationToSideThread(sideThreadRef, citation);
        return true;
      }
      enqueueSideAskCitation(activeThreadRef, citation);
      store.open(activeThreadRef, "side-chat-empty");
      return true;
    },
  );
  const readCurrentModelSelectionStable = useStableCallback(
    () => composerRef.current?.getSendContext().selectedModelSelection,
  );
  const openSideChatSurfaceStable = useStableCallback(() => {
    if (!activeThreadRef) return;
    if (inSplitWorkspace) focusOwnPaneStable();
    const store = useRightPanelStore.getState();
    const existingSideChat = selectThreadRightPanelState(
      store.byThreadKey,
      activeThreadRef,
    ).surfaces.find(
      (surface) =>
        surface.kind === "thread" &&
        readThreadShell(scopeThreadRef(activeThreadRef.environmentId, surface.threadId))?.lineage
          .sideChat === true,
    );
    if (existingSideChat) {
      store.activateSurface(activeThreadRef, existingSideChat.id);
      return;
    }
    if (canStartSideChat) {
      void sideChat.open();
      return;
    }
    store.open(activeThreadRef, "side-chat-empty");
  });
  const openSurfaceInMainView = useOpenSurfaceInMainView(activeThreadRef);
  const sendSideChatStable = useStableCallback(sideChat.open);
  const { onConfirmRevertStable, onForkFromRunStable, onRevertTimelineTurnStable } =
    useTimelineRewind({
      environmentId,
      routeThreadRef,
      routeThreadKey,
      currentRouteThreadKeyRef,
      serverProjection,
      activeThread,
      timelineMessages,
      phase,
      isSendBusy,
      isRevertingCheckpoint,
      supportsConversationRollback,
      activeEnvironmentUnavailable,
      activeEnvironmentUnavailableLabel,
      promptRef,
      composerRef,
      composerDraftTarget,
      setThreadError,
    });
  const onActivatePlanMode = () => {
    if (activeThread && isBtwSideThread(activeThread)) return;
    if (composerDraftTarget) {
      useComposerDraftStore.getState().setInteractionMode(composerDraftTarget, "plan");
    }
    if (isServerThread && activeThreadId !== null && activeThread?.interactionMode !== "plan") {
      void setThreadInteractionMode({
        environmentId,
        input: {
          threadId: activeThreadId,
          interactionMode: "plan",
        },
      });
    }
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: "已进入规划模式",
        description: "接下来发送的消息将以只读调研方式生成可执行方案，确认后再动手实施。",
      }),
    );
  };
  const onActivatePlanModeStable = useStableCallback(onActivatePlanMode);
  const onCompactContext = (instructions?: string) => {
    if (compactDisabled) return;
    const trimmedInstructions = instructions?.trim() ?? "";
    const strategy = resolveCompactExecutionStrategy({
      driverKind: selectedProvider,
      nativeCompactionAvailable: manualCompactionProviderAvailable,
      freshContextAvailable: freshContextCapable,
    });
    if (strategy === "native-bare") {
      if (trimmedInstructions.length > 0) {
        toastManager.add({
          type: "info",
          title: gt("Running standard native context compaction"),
          description: gt(
            "This driver's native compaction API does not accept custom focus instructions; running standard /compact instead.",
          ),
        });
      }
      void sendStandaloneCommand("/compact", gt("Failed to compact context."));
      return;
    }
    if (strategy === "native-with-instructions") {
      const commandText =
        trimmedInstructions.length > 0 ? `/compact ${trimmedInstructions}` : "/compact";
      void sendStandaloneCommand(commandText, gt("Failed to compact context."));
      return;
    }
    if (strategy === "prismux-fresh-context") {
      const liveVisibleItems = routeThreadDetailRef
        ? readThreadVisibleTurnItems(routeThreadDetailRef).map((entry) => entry.item)
        : [];
      const digestPrompt = buildPrismuxFreshCompactionPrompt({
        items: liveVisibleItems,
        instructions: trimmedInstructions || undefined,
      });
      void sendStandaloneCommand(digestPrompt, gt("Failed to compact context."), {
        freshContext: true,
      });
    }
  };
  const onComposerCompactContextStable = useStableCallback(onCompactContext);

  const {
    getModelDisabledReason,
    handleRuntimeModeChangeStable,
    onEnvModeChangeStable,
    onProviderModelSelectStable,
    onStartFromOriginChange,
    openProviderSetupStable,
  } = useComposerSelection({
    environmentId,
    composerDraftTarget,
    draftThread,
    activeThread,
    activeRuntime,
    activeProjectSettings,
    settings,
    providerStatuses,
    lockedProvider,
    supportsProviderSwitchingViaHandoff,
    multipleModelSelections,
    runtimeMode,
    isLocalDraftThread,
    canOverrideServerThreadEnvMode,
    setPendingServerThreadEnvModeEntry,
    setPendingServerThreadStartFromOriginByThreadId,
    scheduleComposerFocus: scheduleComposerFocusStable,
  });

  // Route non-blocking provider warnings into the 6s bottom-right notification center.
  const pushedProviderWarningKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- forwards non-blocking provider warnings to the unified bottom-right toast center
  useEffect(() => {
    if (!nonBlockingProviderStatus || !providerStatusDismissalKey) {
      pushedProviderWarningKeyRef.current = null;
      return;
    }
    if (pushedProviderWarningKeyRef.current === providerStatusDismissalKey) return;
    pushedProviderWarningKeyRef.current = providerStatusDismissalKey;
    pushNonBlockingProviderWarningToast({
      dismissalKey: providerStatusDismissalKey,
      status: nonBlockingProviderStatus,
      onOpenProviderSetup: openProviderSetupStable,
      onDismiss: () => dismissProviderStatusBannerForSession(providerStatusDismissalKey),
      resolve: messages,
    });
  }, [messages, nonBlockingProviderStatus, openProviderSetupStable, providerStatusDismissalKey]);
  const { onResume, isResuming } = useComposerResume({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    resumableRunId,
    hasHeldQueuedRuns,
    canResume,
    isSendBusy,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    runtimeMode,
    localCheckoutBranchMismatch,
    composerRef,
    persistThreadSettingsForNextTurn,
    clearUsageLimitsFor,
    scrollToEnd,
    setThreadError,
  });
  const { onSend, captureDetachedSend } = useComposerSend({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    draftId,
    draftThread,
    activeThread,
    activeThreadKey,
    activeThreadBranch,
    activeProject,
    activeProjectIsScratch,
    activeProjectDefaultModelSelection,
    activeMessageCount,
    isServerThread,
    isLocalDraftThread,
    isGitRepo,
    phase,
    runtimeMode,
    sendEnvMode,
    worktreeRepositories,
    startFromOrigin,
    localCheckoutBranchMismatch,
    logicalProjectEnvironments,
    providerInstanceEntries,
    composerRef,
    composerDraftTarget,
    promptRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    feedbackUploadsInFlightRef,
    queuedRunEdit,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    isSendBusy,
    sendQueuesBehindSetup,
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
    keepFullHistory,
    freshSessionAvailable: freshSessionCommandAvailable,
    resumeCompactionTokens,
    usageLimitsKey,
    usageLimitsOffered,
    openUsageLimits,
    clearUsageLimitsFor,
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    readPendingEnvironmentChange,
    pendingApprovals,
    respondingRequestIds,
    activePendingUserInput,
    onAdvanceActivePendingUserInput,
    onRespondToApproval: onRespondToApprovalStable,
    beginLocalDispatch,
    resetLocalDispatch,
    beginWorktreeSetup,
    captureDraftHeroComposerRect,
    setDockedDraftHeroThreadKey,
    setSetupQueueSendThreadKey,
    setOptimisticUserMessages,
    optimisticBlobPreviews: {
      track: (message) => optimisticBlobPreviews.track(threadId, message),
      release: (message) => optimisticBlobPreviews.release(threadId, message),
    },
    setFeedbackSubmissionsByThreadKey,
    setThreadError,
    setKeepFullHistory,
    anchorNewTurn,
    onSideChat: sideChat.available ? sendSideChatStable : undefined,
    sideChatDisabledReason,
    compactDisabled,
    onCompactContext: onComposerCompactContextStable,
    onActivatePlanMode: onActivatePlanModeStable,
    selectedProviderDisplayName: selectedProviderEntry?.displayName,
    selectedProviderSlashCommands: activeProviderStatus
      ? resolveProviderSlashCommandsForCwd(activeProviderStatus, gitCwd)
      : [],
    selectedProviderSkills: activeProviderStatus
      ? resolveProviderSkillsForCwd(activeProviderStatus, gitCwd)
      : [],
    handleNewThreadInActiveProject,
    persistThreadSettingsForNextTurn,
    linkCheckoutPullRequest,
  });

  const onWorktreeSetupWorkLocally = () => {
    if (!worktreeSetup || worktreeSetup.phase !== "running" || !draftId) {
      return;
    }
    void cancelWorktreeSetup().then((cancelled) => {
      if (cancelled) setWorkLocallyResendDraftId(draftId);
    });
  };
  const onWorktreeSetupWorkLocallyStable = useStableCallback(onWorktreeSetupWorkLocally);
  const onComposerSendStable = useStableCallback(onSend);
  const sendPreviewAnnotation = (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => {
    void onSend(undefined, "auto", "foreground", { annotation, image });
  };
  const sendPreviewAnnotationStable = useStableCallback(sendPreviewAnnotation);
  const onComposerResumeStable = useStableCallback(onResume);
  // Read from the projection the footer renders, so the scroll below sees the new message.
  const pendingGuestMessageIds =
    serverProjection?.thread.guestShare?.messages.flatMap((message) =>
      message.status === "pending" ? [message.id] : [],
    ) ?? [];
  const pendingGuestMessageCount = pendingGuestMessageIds.length;
  const pendingGuestMessageKey = pendingGuestMessageIds.join(",");
  const previousPendingGuestMessagesRef = useRef({
    threadKey: routeThreadKey,
    key: pendingGuestMessageKey,
  });
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- scrolls the timeline list to the end when a new pending guest message joins its footer
  useEffect(() => {
    const previous = previousPendingGuestMessagesRef.current;
    previousPendingGuestMessagesRef.current = {
      threadKey: routeThreadKey,
      key: pendingGuestMessageKey,
    };
    // Opening another thread is not a new message; its own scroll position wins.
    if (previous.threadKey !== routeThreadKey) return;
    // Pending guest messages sit in the list footer, which the list does not follow on its own.
    // The follow flag reflects the owner's position before the footer grew; a live measure may not.
    // Any new id counts, even when another one was resolved in the same update.
    const previousIds = new Set(previous.key.split(","));
    const hasNewMessage = pendingGuestMessageKey
      .split(",")
      .some((id) => id !== "" && !previousIds.has(id));
    if (hasNewMessage && timelineLiveFollowEnabled) scrollToEnd(true);
  }, [routeThreadKey, pendingGuestMessageKey, timelineLiveFollowEnabled, scrollToEnd]);
  const onExpandTimelineImage = (preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview);
  };
  const onExpandTimelineImageStable = useStableCallback(onExpandTimelineImage);
  const queuedRunsControl =
    isServerThread && activeThread ? (
      <>
        <QueuedRunsControl
          ref={queuedRunsControlRef}
          steerShortcutLabel={formatShortcutLabelsForCommand(
            keybindings,
            "thread.steerQueuedMessage",
            {
              context: { terminalFocus: false },
            },
          )}
          editShortcutLabel={formatShortcutLabelsForCommand(
            keybindings,
            "thread.editQueuedMessage",
            {
              context: { composerFocus: true },
            },
          )}
          environmentId={activeThread.environmentId}
          threadId={activeThread.id}
          optimisticMessages={optimisticUserMessages}
          editingRunId={queuedRunEdit.editingRunId}
          editBlockedReason={queuedRunEditBlockedReason(
            { openQuestionCount: pendingUserInputs.length },
            messages,
          )}
          onEditQueuedRun={queuedRunEdit.beginEdit}
          onCancelEdit={queuedRunEdit.cancelEdit}
          timestampFormat={timestampFormat}
          onOpenThread={onOpenRelatedThreadStable}
          onImageExpand={onExpandTimelineImageStable}
        />
      </>
    ) : null;
  const resendAfterWorkLocally = () => {
    setWorkLocallyResendDraftId(null);
    void onComposerSendStable();
  };
  const resendAfterWorkLocallyStable = useStableCallback(resendAfterWorkLocally);
  const workLocallyResendReady =
    workLocallyResendDraftId !== null &&
    workLocallyResendDraftId === draftId &&
    isLocalDraftThread &&
    !isSendBusy &&
    !isRevertingCheckpoint &&
    !threadDetailLoading &&
    clientSettingsHydrated &&
    !needsLoadBalancing &&
    !activeEnvironmentUnavailable &&
    !activePendingUserInput &&
    !feedbackUploading;
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- switches the draft to local mode, then resends the waiting message once sending is idle
  useEffect(() => {
    if (
      !workLocallyResendReady ||
      sendInFlightRef.current ||
      feedbackUploadsInFlightRef.current.has(routeThreadKey)
    ) {
      return;
    }
    if (sendEnvMode !== "local") {
      setDraftThreadContext(composerDraftTarget, { envMode: "local", startFromOrigin: false });
      return;
    }
    resendAfterWorkLocallyStable();
  }, [
    composerDraftTarget,
    feedbackUploadsInFlightRef,
    resendAfterWorkLocallyStable,
    sendInFlightRef,
    routeThreadKey,
    sendEnvMode,
    setDraftThreadContext,
    workLocallyResendReady,
  ]);

  const shownThreadSyncPhase = activeEnvironmentUnavailable ? null : delayedThreadSyncPhase;
  const hasThreadNow =
    attentionNow !== null || workNow !== null || goalNow !== null || shownThreadSyncPhase !== null;
  const queuedRunCount = serverProjection ? getUserQueuedThreadRuns(serverProjection).length : 0;
  // The queue control is mounted for every server thread but joins the footer only while it shows
  // something, by its own rule: an optimistic message stops counting once the server has it.
  const hasQueuedTurns =
    queuedRunCount > 0 ||
    optimisticUserMessages.some(
      (message) =>
        message.inputIntent === "queued_turn" &&
        !serverProjection?.messages.some((committed) => committed.id === message.id),
    );
  const scrollToEndSummary =
    [
      childInputNow?.waitingLabel ?? null,
      queuedRunCount === 0
        ? null
        : gt("{count, plural, one {{count} queued} other {{count} queued}}", {
            count: queuedRunCount,
          }),
    ]
      .filter((part) => part !== null)
      .join(" · ") || null;
  // The end of the timeline holds the thread's present turn status & guest messages awaiting you;
  // queued user messages stay pinned directly above the composer so scrolling never hides them.
  const timelineFooter =
    pendingHandoff === null &&
    !hasThreadNow &&
    threadStatusLine === null &&
    pendingGuestMessageCount === 0 ? null : (
      <>
        {pendingHandoff === null ? null : (
          <div className="chat-content-lane">
            <HandoffRow
              environmentId={environmentId}
              endpoints={pendingHandoff}
              providers={providerStatuses}
              pending
            />
          </div>
        )}
        <ThreadNow
          key={routeThreadKey}
          attention={attentionNow}
          work={workNow}
          syncPhase={shownThreadSyncPhase}
          goal={goalNow}
        />
        {threadStatusLine}
        {pendingGuestMessageCount > 0 && isServerThread && activeThread ? (
          <GuestPendingMessages
            threadRef={scopeThreadRef(activeThread.environmentId, activeThread.id)}
            onImageExpand={onExpandTimelineImageStable}
            onFileOpen={openFileAttachmentStable}
          />
        ) : null}
      </>
    );

  const pendingSidebarFileDrops = useSidebarPendingFileDropStore((state) => state.pending);
  const consumePendingFileDrop = useSidebarPendingFileDropStore(
    (state) => state.consumePendingFileDrop,
  );
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- hands pending sidebar file drops to the composer's imperative API once it mounts
  useEffect(() => {
    if (pendingSidebarFileDrops.length === 0) return;
    if (
      typeof composerDraftTarget === "string" ||
      !pendingSidebarFileDrops.some((drop) =>
        isSameSidebarThreadRef(composerDraftTarget, drop.threadRef),
      )
    ) {
      return;
    }
    if (!activeThread) return;
    if (!composerRef.current) {
      const raf = window.requestAnimationFrame(() => {
        if (!composerRef.current || typeof composerDraftTarget === "string") return;
        const files = consumePendingFileDrop(composerDraftTarget);
        if (files !== null) composerRef.current?.addDroppedFiles(files);
      });
      return () => window.cancelAnimationFrame(raf);
    }
    const files = consumePendingFileDrop(composerDraftTarget);
    if (files !== null) composerRef.current.addDroppedFiles(files);
  }, [
    activeThread,
    composerDraftTarget,
    composerRef,
    consumePendingFileDrop,
    pendingSidebarFileDrops,
  ]);

  const addDroppedFilesToComposer = useStableCallback(
    (files: Parameters<ChatComposerHandle["addDroppedFiles"]>[0]) =>
      composerRef.current?.addDroppedFiles(files),
  );
  const addDroppedFoldersToComposer = useStableCallback(
    (folders: Parameters<ChatComposerHandle["addDroppedFolders"]>[0]) =>
      composerRef.current?.addDroppedFolders(folders),
  );
  const openChiefSettingsStable = useStableCallback(() => {
    void navigate({ to: "/settings/memory" as never });
  });
  const { state: launchModePreferences } = useProviderLaunchModePreferences();
  const [terminalHostedByThreadKey, setTerminalHostedByThreadKey] = useState<
    Record<string, boolean>
  >({});
  const [dismissedCliHintByThreadKey, setDismissedCliHintByThreadKey] = useState<
    Record<string, boolean>
  >({});
  const activeInstanceConfig = activeProviderInstanceId
    ? settings.providerInstances?.[activeProviderInstanceId]
    : undefined;
  const activeContinueCwd =
    activeThread?.worktreePath ?? gitCwd ?? activeProject?.workspaceRoot ?? null;
  const continueInTerminalPlan = buildContinueInTerminalPlan({
    driver: selectedProvider,
    instanceId: activeProviderInstanceId,
    config: activeInstanceConfig?.config,
    displayName: activeInstanceConfig?.displayName ?? activeProviderStatus?.displayName ?? null,
    cwd: activeContinueCwd,
    projection: serverProjection,
  });
  const allAgentAuxShells = useThreadShells(isServerThread);
  const agentAuxRelationshipShells =
    isServerThread && activeThreadRef
      ? allAgentAuxShells.filter(
          (shell) =>
            shell.environmentId === activeThreadRef.environmentId &&
            shell.lineage.parentThreadId === activeThreadRef.threadId,
        )
      : undefined;
  const agentAux = useAgentAuxActivation({
    activeThreadRef,
    isServerThread,
    embedded,
    provider: selectedProvider,
    providerEntry: selectedProviderEntry ?? null,
    model: activeUsageModel ?? activeThread?.modelSelection.model ?? null,
    providerEntries: providerInstanceEntries,
    cwd: activeContinueCwd,
    projection: serverProjection,
    threadShell: serverThreadShell,
    relationshipShells: agentAuxRelationshipShells,
    isProviderNativeSubagent:
      showProviderSubagentBar && selectedProviderEntry?.driverKind === "antigravity",
  });
  const dualModeSupported = selectedProvider
    ? supportsDualLaunchMode({
        driver: selectedProvider,
        instanceId: activeProviderInstanceId,
        config: activeInstanceConfig?.config,
      })
    : false;
  const preferredLaunchMode = resolveEffectiveLaunchMode(
    launchModePreferences,
    activeProviderInstanceId,
    dualModeSupported,
  );
  const isTerminalHosted = Boolean(
    activeThreadKey && terminalHostedByThreadKey[activeThreadKey] && terminalUiState.terminalOpen,
  );
  const showCliPreferenceBanner =
    !isServerThread &&
    isDraftHeroState &&
    preferredLaunchMode === "cli" &&
    continueInTerminalPlan !== null &&
    Boolean(activeThreadKey && !dismissedCliHintByThreadKey[activeThreadKey]) &&
    !isTerminalHosted;
  const handleContinueInTerminalStable = useStableCallback(async () => {
    if (!continueInTerminalPlan || !activeThreadKey) return;
    // Contract invariant: never interrupt, kill, or archive the existing Chat thread.
    const resolvedProviderInstanceId =
      activeProviderStatus && activeProviderInstanceId ? activeProviderInstanceId : null;
    const launched = await runProjectScriptStable(continueInTerminalPlan.script, {
      cwd: continueInTerminalPlan.cwd,
      worktreePath: activeThread?.worktreePath ?? null,
      ...(resolvedProviderInstanceId ? { providerInstanceId: resolvedProviderInstanceId } : {}),
      preferNewTerminal: true,
      rememberAsLastInvoked: false,
      shellHistory: "preserve",
    });
    if (!launched) {
      toastManager.add({
        type: "error",
        title: gt("Unable to launch {label} in terminal", {
          label: continueInTerminalPlan.label,
        }),
        description: gt(
          "Could not open a persistent PTY for {command}. Ensure a workspace folder is attached and terminal access is available.",
          { command: continueInTerminalPlan.command },
        ),
      });
      return;
    }
    setTerminalHostedByThreadKey((prev) => ({ ...prev, [activeThreadKey]: true }));
    toastManager.add({
      type: "info",
      title: gt("Continuing in terminal"),
      description: continueInTerminalPlan.supportsResume
        ? gt("Started {command} in a persistent PTY. Your Chat thread stays intact.", {
            command: continueInTerminalPlan.command,
          })
        : gt(
            "Opened {label} in a persistent PTY at the session workspace. Your Chat thread stays intact.",
            {
              label: continueInTerminalPlan.label,
            },
          ),
    });
  });
  const handleReturnToChatViewStable = useStableCallback(() => {
    if (!activeThreadKey) return;
    setTerminalHostedByThreadKey((prev) => ({ ...prev, [activeThreadKey]: false }));
    setTerminalOpenStable(false);
    focusComposerStable();
  });
  const [continuationDialogOpen, setContinuationDialogOpen] = useState(false);
  const continuationCandidates = providerStatuses.map((status) => ({
    instanceId: status.instanceId,
    driver: status.driver,
    label:
      settings.providerInstances?.[status.instanceId]?.displayName?.trim() ||
      status.displayName?.trim() ||
      status.driver,
    installed: status.installed,
    config: settings.providerInstances?.[status.instanceId]?.config,
    documentationUrl: status.setup?.documentationUrl ?? null,
  }));
  const continuationSource =
    timelineMessages.length > 0
      ? buildSessionContinuationSourceFromMessages({
          sourceDriver: selectedProvider ?? null,
          sourceAgentLabel:
            activeInstanceConfig?.displayName ?? activeProviderStatus?.displayName ?? null,
          sourceTitle: activeThread?.title ?? null,
          sourceWorkingDirectory: activeContinueCwd,
          messages: timelineMessages,
        })
      : null;
  const handleLaunchContinuationInTerminalStable = useStableCallback(
    async (plan: ContinueInTerminalPlan) => {
      if (!activeThreadKey) return;
      const validProviderInstanceId =
        plan.instanceId && providerStatuses.some((status) => status.instanceId === plan.instanceId)
          ? plan.instanceId
          : null;
      const launched = await runProjectScriptStable(plan.script, {
        cwd: plan.cwd,
        worktreePath: activeThread?.worktreePath ?? null,
        ...(validProviderInstanceId ? { providerInstanceId: validProviderInstanceId } : {}),
        preferNewTerminal: true,
        rememberAsLastInvoked: false,
        shellHistory: "preserve",
      });
      if (!launched) {
        toastManager.add({
          type: "error",
          title: gt("Unable to launch {label} in terminal", { label: plan.label }),
          description: gt("Could not open a persistent PTY for {command}.", {
            command: plan.command,
          }),
        });
        return;
      }
      setTerminalHostedByThreadKey((prev) => ({ ...prev, [activeThreadKey]: true }));
      toastManager.add({
        type: "info",
        title: gt("Handed off to {label}", { label: plan.label }),
        description: gt(
          "Copied hand-off context and opened {command} in a persistent PTY. Your original Chat thread stays unchanged.",
          { command: plan.command },
        ),
      });
    },
  );
  // Above the early return, where React Compiler can cache it for the side chat pane.
  const sideChatParentPanel = {
    hostRef: scopeThreadRef(environmentId, threadId),
    openToolDiff: onOpenToolDiffStable,
    runShellCommand: runSideChatShellCommandStable,
    ...(canStartSideChat ? { onNewSideChat: openSideChatStable } : {}),
  };
  const existingBtwSideThreads = (agentAuxRelationshipShells ?? [])
    .filter((shell) => shell.lineage.sideChat === true && shell.deletedAt == null)
    .map((shell) => ({
      threadId: shell.id,
      title: normalizeBtwDisplayTitle(shell.title, gt("Side chat")),
      running: shell.runtime?.status === "running" || shell.latestRun?.status === "running",
    }));

  const topbarPortal = useWorkspaceTopbarPortal();
  const topbarManaged = topbarPortal.managed && ownsRightPanel;
  const hasActiveThreadForTopbar = activeThread !== null;
  const { setActiveChatProvider, setPaneChatProvider } = topbarPortal;
  const chatRouteKey =
    routeKind === "server" ? `server:${environmentId}:${threadId}` : `draft:${props.draftId}`;
  const effectiveTabInstanceId =
    activeProviderInstanceId ??
    (isServerThread
      ? (activeRuntime?.providerInstanceId ??
        (activeThreadModelInstanceId &&
        activeThreadModelInstanceId !== NO_PROVIDER_MODEL_SELECTION.instanceId
          ? activeThreadModelInstanceId
          : null))
      : null);
  const effectiveTabProviderEntry =
    selectedProviderEntry ??
    (effectiveTabInstanceId
      ? (providerInstanceEntries.find((entry) => entry.instanceId === effectiveTabInstanceId) ??
        null)
      : null);
  const activeChatProviderId = effectiveTabProviderEntry
    ? resolveProviderBrandIdForEntry(effectiveTabProviderEntry)
    : selectedProvider && selectedProvider !== "unconfigured"
      ? selectedProvider
      : effectiveTabInstanceId;
  const activeChatDisplayName = effectiveTabProviderEntry
    ? resolveProviderEntryDisplayName(effectiveTabProviderEntry)
    : activeChatProviderId
      ? formatAgentBrandName(activeChatProviderId)
      : null;
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- notifies the parent WorkspaceSplitContainer when ChatView portals its live controls into the single topbar slot
  useEffect(() => {
    if (!topbarManaged || !hasActiveThreadForTopbar) return;
    topbarPortal.setHasActiveChatControls(true);
    return () => {
      topbarPortal.setHasActiveChatControls(false);
    };
  }, [hasActiveThreadForTopbar, topbarManaged, topbarPortal]);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- mirrors ChatView's authoritative resolved provider/model to the parent WorkspaceSplitContainer tab bar
  useEffect(() => {
    if (!topbarManaged || !setActiveChatProvider) return;
    if (!hasActiveThreadForTopbar) {
      setActiveChatProvider(null);
      return;
    }
    setActiveChatProvider({
      routeKey: chatRouteKey,
      instanceId: effectiveTabInstanceId,
      providerId: activeChatProviderId,
      model: activeUsageModel,
      displayName: activeChatDisplayName,
    });
  }, [
    activeChatDisplayName,
    activeChatProviderId,
    activeUsageModel,
    chatRouteKey,
    effectiveTabInstanceId,
    hasActiveThreadForTopbar,
    setActiveChatProvider,
    topbarManaged,
  ]);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- clears ChatView provider snapshot when unmounted from managed topbar
  useEffect(() => {
    if (!topbarManaged || !setActiveChatProvider) return;
    return () => {
      setActiveChatProvider(null);
    };
  }, [setActiveChatProvider, topbarManaged]);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- reports each split pane's isolated resolved provider/model to WorkspaceSplitContainer without affecting other panes
  useEffect(() => {
    if (!inSplitWorkspace || !currentPaneId || embedded || !setPaneChatProvider) return;
    if (!hasActiveThreadForTopbar) {
      setPaneChatProvider(currentPaneId, null);
      return;
    }
    setPaneChatProvider(currentPaneId, {
      routeKey: chatRouteKey,
      instanceId: effectiveTabInstanceId,
      providerId: activeChatProviderId,
      model: activeUsageModel,
      displayName: activeChatDisplayName,
    });
  }, [
    activeChatDisplayName,
    activeChatProviderId,
    activeUsageModel,
    chatRouteKey,
    currentPaneId,
    effectiveTabInstanceId,
    embedded,
    hasActiveThreadForTopbar,
    inSplitWorkspace,
    setPaneChatProvider,
  ]);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- clears per-pane provider snapshot when split pane ChatView unmounts
  useEffect(() => {
    if (!inSplitWorkspace || !currentPaneId || embedded || !setPaneChatProvider) return;
    return () => {
      setPaneChatProvider(currentPaneId, null);
    };
  }, [currentPaneId, embedded, inSplitWorkspace, setPaneChatProvider]);

  if (!activeThread) {
    return embedded ? null : <NoActiveThreadState />;
  }

  const rightPanelContent = activeThreadRef ? (
    renderedRightPanelSurface?.kind === "agent-session" ? (
      <RightPanelAgentSessionPane
        hostThreadRef={activeThreadRef}
        surface={renderedRightPanelSurface}
        activeProjectRef={activeProjectRef}
        sideChatParentPanel={sideChatParentPanel}
        onUpdateSurface={(patch) => {
          useRightPanelStore
            .getState()
            .updateAgentSession(activeThreadRef, renderedRightPanelSurface.id, patch);
        }}
        onClose={() => closeRightPanelSurfaceStable(renderedRightPanelSurface)}
      />
    ) : (
      <RightPanelSurfaceContent
        surface={renderedRightPanelSurface}
        activeSurfaceId={activeRightPanelSurface?.id ?? null}
        threadRef={activeThreadRef}
        environmentId={activeThread.environmentId}
        visible={rightPanelOpen}
        composerDraftTarget={composerDraftTarget}
        keybindings={keybindings}
        configuredPreviewUrls={configuredPreviewUrls}
        workspaceMutationId={workspaceMutationId}
        workspaceRevision={workspaceRevision.revision}
        getShortcutContext={getShortcutContextStable}
        onSendAnnotation={sendPreviewAnnotationStable}
        onCloseSurface={closeRightPanelSurface}
        sideChatParentPanel={sideChatParentPanel}
        terminal={{
          launchContext: activeTerminalLaunchContext ?? null,
          keybindings,
          onAddTerminalContext: addTerminalContextToDraftStable,
          onSplitTerminal: splitPanelTerminalStable,
          onSplitTerminalVertical: splitPanelTerminalVerticalStable,
          onNewTerminal: addTerminalSurfaceStable,
          onActiveTerminalChange: activatePanelTerminalStable,
          onCloseTerminal: closePanelTerminalStable,
          splitShortcutLabel: splitTerminalShortcutLabel ?? undefined,
          splitVerticalShortcutLabel: splitTerminalVerticalShortcutLabel ?? undefined,
          newShortcutLabel: newTerminalShortcutLabel ?? undefined,
          closeShortcutLabel: closeTerminalShortcutLabel ?? undefined,
        }}
        pullRequest={{
          capabilityKnown: pullRequestsCapabilityKnown,
          supported: supportsPullRequests,
          isServerThread,
          projectId: activeThread.projectId,
          pullRequests: visiblePullRequests,
          linkedPullRequest: linkedThreadPullRequest,
          branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
          onBack:
            pullRequestsSurfaceAvailable && visiblePullRequestCount > 1
              ? addPullRequestsSurfaceStable
              : undefined,
          onOpenLinkedItems: addPullRequestsSurfaceStable,
        }}
        sideChat={{
          canStart: canStartSideChat,
          disabledReason: sideChatDisabledReason,
          onStart: canStartSideChat ? openSideChatStable : undefined,
          onQuickAsk: canStartSideChat ? quickAskSideChatStable : undefined,
          isServerThread,
          existingSideThreads: existingBtwSideThreads,
          onOpenExistingSideThread: (sideThreadId) => {
            const pendingCitations = consumePendingSideAskCitations(activeThreadRef);
            useRightPanelStore.getState().openThread(activeThreadRef, sideThreadId);
            if (pendingCitations.length > 0) {
              const sideThreadRef = scopeThreadRef(activeThreadRef.environmentId, sideThreadId);
              for (const pendingCitation of pendingCitations) {
                deliverCitationToSideThread(sideThreadRef, pendingCitation);
              }
            }
          },
        }}
        issuesSupported={serverConfig?.environment.capabilities.issues === true}
        files={{
          projectId: activeProject?.id,
          projectName: activeProject?.title ?? null,
          workspaceRoot: activeWorkspaceRoot,
          availableEditors,
          pendingSurfaceIds: pendingFileSurfaceIds,
          onOpenFile: openFileSurfaceStable,
          onPendingChange: handleFilePendingChangeStable,
        }}
        agentAux={{
          model: agentAux.model,
          isLoading: agentAux.isLoading,
          onRefresh: agentAux.refresh,
          onOpenChildThread: (childThreadId) => {
            useRightPanelStore.getState().openThread(activeThreadRef, childThreadId);
          },
        }}
        sessionAssets={{
          isServerThread,
          projection: serverProjection,
          workspaceRoot: activeWorkspaceRoot,
          onOpenFile: openFileSurfaceStable,
          onOpenAttachment: (attachment) => {
            useRightPanelStore.getState().openAttachment(activeThreadRef, attachment);
          },
          onCopyPath: copyRightPanelFilePathStable,
        }}
        planReview={{
          plan: resolvedSidebarPlan,
          cwd: gitCwd ?? undefined,
          workspaceRoot: activeWorkspaceRoot,
          isWorking,
          isExecuting: resolvedSidebarPlan !== null && executingPlanId === resolvedSidebarPlan.id,
          canOperate: canOperateThread,
          onExecutePlan: executeProposedPlanStable,
        }}
      />
    )
  ) : null;
  const panelToggleControlProps = {
    terminalAvailable: activeProject !== null,
    terminalOpen: terminalUiState.terminalOpen,
    terminalShortcutLabel: shortcutLabelForCommand(keybindings, "terminal.toggle"),
    threadPanelOpen,
    threadPanelPresentation,
    threadPanelShortcutLabel: shortcutLabelForCommand(keybindings, "threadPanel.toggle"),
    rightPanelAvailable: activeProject !== null,
    rightPanelOpen,
    rightPanelShortcutLabel: shortcutLabelForCommand(keybindings, "rightPanel.toggle"),
    onToggleTerminal: toggleTerminalVisibilityStable,
    onToggleThreadPanel: toggleThreadPanelStable,
    onToggleRightPanel: toggleRightPanelStable,
  } satisfies PanelLayoutControlsProps;
  const panelToggleControls = (
    <PanelLayoutControls
      {...panelToggleControlProps}
      showThreadPanelControl={!inlineRightPanelOwnsTitleBar}
    />
  );
  const threadPanelHeaderControl = <ThreadPanelHeaderControl {...panelToggleControlProps} />;
  const panelLayoutControls = (
    <WorkspaceTitlebarControls
      showMaximizeControl={!shouldUsePlanSidebarSheet}
      rightPanelOpen={rightPanelOpen}
      animationsActive={panelAnimationsActive}
      maximized={rightPanelMaximized}
      onToggleMaximized={toggleRightPanelMaximizedStable}
    >
      {panelToggleControls}
    </WorkspaceTitlebarControls>
  );
  const workspaceFileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: setIsWorkspaceFileDragActive,
    addFiles: addDroppedFilesToComposer,
    addFolders: addDroppedFoldersToComposer,
  });

  const continuationHeaderControls =
    continueInTerminalPlan && isTerminalHosted ? (
      <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant="secondary"
                data-action="return-to-chat-view"
                onClick={handleReturnToChatViewStable}
                className="h-6.5 gap-1.5 px-2 text-xs"
              >
                <MessageSquareIcon className="size-3.5" />
                <span className="hidden lg:inline">{gt("Return to chat")}</span>
              </Button>
            }
          />
          <TooltipPopup side="bottom">{gt("Switch back to structured Chat view")}</TooltipPopup>
        </Tooltip>
      </div>
    ) : null;

  const unifiedSingleTopbarControls =
    topbarManaged && topbarPortal.slotElement
      ? createPortal(
          <>
            {continuationHeaderControls}
            <PrismuxTopbarControls
              overviewOpen={threadPanelOpen}
              overviewPresentation={threadPanelPresentation}
              overviewShortcutLabel={panelToggleControlProps.threadPanelShortcutLabel}
              onToggleOverview={toggleThreadPanelStable}
              wallpaperOpen={rightPanelOpen && activeRightPanelSurface?.kind === "wallpaper"}
              wallpaperAvailable={activeThreadRef !== null}
              inlineRightPanelOwnsTitleBar={inlineRightPanelOwnsTitleBar}
              onToggleWallpaper={toggleWallpaperSurfaceStable}
              onOpenChiefSettings={openChiefSettingsStable}
            />
            <PanelLayoutControls {...panelToggleControlProps} showThreadPanelControl={false} />
            {rightPanelOpen && !shouldUsePlanSidebarSheet ? (
              <RightPanelMaximizeControl
                maximized={rightPanelMaximized}
                onToggle={toggleRightPanelMaximizedStable}
              />
            ) : null}
          </>,
          topbarPortal.slotElement,
        )
      : null;

  const chatStageInnerContent = (
    <>
      <ThreadFindCanvas
        findOptions={{
          skills: timelineSkills,
          progressive: serverConfig?.threadFindProgressive === true,
          thread: activeThreadRef,
          enabled: threadFindEnabled,
        }}
        store={chatCanvasStore}
        threadRef={activeThreadRef}
        preview={canvasPreview}
        detailsCardTopInset={isThreadFindActive ? THREAD_FIND_BAR_RESERVED_HEIGHT : 0}
        composerOverlayElement={isDraftHeroState ? null : composerOverlayElement}
        data-chat-workspace-drop-target="true"
        onDragEnter={workspaceFileDropHandlers.onDragEnter}
        onDragOver={workspaceFileDropHandlers.onDragOver}
        onDragLeave={workspaceFileDropHandlers.onDragLeave}
        onDrop={workspaceFileDropHandlers.onDrop}
      >
        <ThreadFind onClose={focusComposerStable} />
        {isWorkspaceFileDragActive ? <WorkspaceFileDropOverlay /> : null}
        {isChiefWorkspaceProject(activeProject) || activeThread.id.startsWith("chief-main-") ? (
          <div className="w-full px-3 pt-2.5 sm:px-5">
            <ChiefWorkspaceBanner
              environmentId={activeThread.environmentId}
              onNavigateToThread={(nextRef) => {
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: {
                    environmentId: nextRef.environmentId,
                    threadId: nextRef.threadId,
                  },
                });
              }}
              onRotatedToThread={(nextRef) => {
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: {
                    environmentId: nextRef.environmentId,
                    threadId: nextRef.threadId,
                  },
                });
              }}
            />
          </div>
        ) : null}
        {showCliPreferenceBanner && continueInTerminalPlan ? (
          <div className="w-full px-3 pt-2 sm:px-5">
            <div
              data-cli-launch-banner
              className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2.5 rounded-xl border border-black/12 bg-white/88 px-3.5 py-2.5 text-xs text-slate-900 shadow-[0_6px_20px_rgba(15,23,42,0.10)] backdrop-blur-md dark:border-white/18 dark:bg-zinc-900/86 dark:text-white dark:shadow-[0_8px_24px_rgba(0,0,0,0.42)] [[data-pmx-glass='1']_&]:border-white/22 [[data-pmx-glass='1']_&]:bg-slate-950/72 [[data-pmx-glass='1']_&]:text-white [[data-pmx-glass='1']_&]:shadow-[0_10px_28px_rgba(0,0,0,0.46),inset_0_1px_0_rgba(255,255,255,0.14)] [html:not(.dark)[data-pmx-glass='1']_&]:border-slate-900/14 [html:not(.dark)[data-pmx-glass='1']_&]:bg-white/84 [html:not(.dark)[data-pmx-glass='1']_&]:text-slate-950 [html:not(.dark)[data-pmx-glass='1']_&]:shadow-[0_8px_24px_rgba(15,23,42,0.12),inset_0_1px_0_rgba(255,255,255,0.72)]"
            >
              <div className="flex min-w-0 items-center gap-2 font-medium text-inherit">
                <TerminalIcon className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400 [[data-pmx-glass='1']_&]:text-blue-300 [html:not(.dark)[data-pmx-glass='1']_&]:text-blue-600" />
                <span className="truncate">
                  {gt("{provider} is set to CLI mode for new sessions.", {
                    provider: continueInTerminalPlan.label,
                  })}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  data-cli-launch-primary
                  className="border border-blue-500/85 bg-blue-600 font-medium text-white shadow-xs hover:bg-blue-500 active:bg-blue-700 dark:border-blue-400/70 dark:bg-blue-600 dark:text-white dark:hover:bg-blue-500"
                  onClick={() => void handleContinueInTerminalStable()}
                >
                  <TerminalIcon className="size-3" />
                  {gt("Launch in terminal")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-cli-launch-secondary
                  className="border-black/18 bg-black/[0.04] font-medium text-slate-900 shadow-none hover:bg-black/[0.09] dark:border-white/24 dark:bg-white/10 dark:text-white dark:hover:bg-white/18 [[data-pmx-glass='1']_&]:border-white/28 [[data-pmx-glass='1']_&]:bg-white/10 [[data-pmx-glass='1']_&]:text-white [[data-pmx-glass='1']_&]:hover:bg-white/18 [html:not(.dark)[data-pmx-glass='1']_&]:border-slate-900/20 [html:not(.dark)[data-pmx-glass='1']_&]:bg-slate-900/[0.05] [html:not(.dark)[data-pmx-glass='1']_&]:text-slate-900 [html:not(.dark)[data-pmx-glass='1']_&]:hover:bg-slate-900/[0.11]"
                  onClick={() => {
                    if (!activeThreadKey) return;
                    setDismissedCliHintByThreadKey((prev) => ({
                      ...prev,
                      [activeThreadKey]: true,
                    }));
                  }}
                >
                  {gt("Stay in Chat")}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
        <div {...conversationArea} className="relative flex min-h-0 flex-1 flex-col bg-background">
          <WorkspaceMutationIdContext value={workspaceMutationId}>
            <ThreadTimeline
              pendingApprovals={pendingApprovals}
              heldApprovalRequestIds={heldApprovalRequestIds}
              respondingRequestIds={respondingRequestIds}
              onRespondToApproval={onRespondToApprovalStable}
              canOperateThread={canOperateThread}
              threadDetailRef={routeThreadDetailRef}
              entriesInput={timelineEntriesInput}
              draftEntries={isServerThread ? null : draftTimelineEntries}
              activeThreadKey={activeThreadKey}
              syncing={threadSyncPhase !== null}
              detailLoading={threadDetailLoading}
              citationRequest={citationRequest}
              citationHistory={citationHistory}
              onCiteAssistantText={citeAssistantTextStable}
              onSideAskAssistantText={sideAskAssistantTextStable}
              canSideAskAssistantText={canSideAskFromSelection}
              selectionShortcuts={createSelectionToolbarShortcutConfig(keybindings)}
              onReplyToResponse={replyToResponseStable}
              {...(activeProject && !runsOutsideHostCheckout
                ? { onRunShellCommand: parentPanel?.runShellCommand ?? runShellCommandStable }
                : {})}
              isWorking={isWorking}
              runlessWorkActive={runlessWorkStartedAt !== null}
              isCompacting={isCompacting}
              awaitingUser={
                activePendingApproval !== null
                  ? "approval"
                  : activePendingUserInput !== null ||
                      // A secret request has no runtime request; the shell carries it.
                      activeThreadShell?.hasPendingUserInput === true
                    ? "input"
                    : null
              }
              awaitingRequestId={
                activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? null
              }
              activeTurnStartedAt={activeWorkStartedAt}
              providerStartingLabel={
                activeActivityRun?.providerStartingLabelMsg
                  ? messages(activeActivityRun.providerStartingLabelMsg)
                  : null
              }
              worktreeSetup={worktreeSetup}
              onCancelWorktreeSetup={onCancelWorktreeSetupStable}
              retryableWorkspacePreparationRunIds={retryableWorkspacePreparationRunIds}
              onRetryWorkspacePreparation={onRetryWorkspacePreparationStable}
              {...(draftId ? { onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocallyStable } : {})}
              {...(onOpenWorktreeSetupTerminal ? { onOpenWorktreeSetupTerminal } : {})}
              isPreparingWorktree={isPreparingWorktree}
              footer={timelineFooter}
              listRef={legendListRef}
              runs={serverProjection?.runs ?? []}
              providerTurns={serverProjection?.providerTurns ?? []}
              attempts={serverProjection?.attempts ?? []}
              providerThreads={serverProjection?.providerThreads ?? []}
              latestRun={activeActivityRun}
              announcedRun={announcedRun(activeActivityRun, serverProjection?.runs ?? [])}
              detailBehindShell={isDetailBehindShell(
                activeLatestRun,
                activeThreadShell?.latestRun ?? null,
              )}
              runningRunId={activeRunningTurnId}
              turnDiffSummaries={turnDiffSummaries}
              activeThreadEnvironmentId={
                displayedThreadRef?.environmentId ?? activeThread.environmentId
              }
              routeThreadKey={displayedTimelineKey}
              displayThreadKey={displayedTimelineKey}
              announceTurnStatus={!isProviderSubagent}
              onOpenToolDiff={parentPanel?.openToolDiff ?? onOpenToolDiffStable}
              // Side chat runs keep no checkpoints to diff, and a fork would promote the side chat.
              {...(embedded
                ? {}
                : { onOpenTurnDiff: onOpenTurnDiffStable, onForkFromRun: onForkFromRunStable })}
              onOpenThread={onOpenRelatedThreadStable}
              parentThreadLink={parentThreadLink}
              workflowOpening={workflowOpening}
              supportsConversationRollback={supportsConversationRollback}
              threadStartCheckpointAvailable={threadStartCheckpointAvailable}
              availableRevertTurnCounts={availableRevertTurnCounts}
              onRevertToTurnCount={onRevertTimelineTurnStable}
              onUseArtifactTemplate={insertArtifactTemplateStable}
              onSendAppMessage={sendAppMessageStable}
              onExecuteProposedPlan={executeProposedPlanStable}
              onOpenProposedPlanInSidebar={openProposedPlanInSidebarStable}
              onOpenWalkthroughInSidebar={openWalkthroughInSidebarStable}
              executingPlanId={executingPlanId}
              isRevertingCheckpoint={isRevertingCheckpoint}
              onImageExpand={onExpandTimelineImageStable}
              onFileOpen={openFileAttachmentStable}
              onFileDownload={downloadFileAttachmentStable}
              markdownCwd={gitCwd ?? undefined}
              resolvedTheme={resolvedTheme}
              timestampFormat={timestampFormat}
              workspaceRoot={activeWorkspaceRoot}
              skills={timelineSkills}
              anchorMessageId={timelineAnchorMessageId}
              onAnchorReady={onTimelineAnchorReadyStable}
              onAnchorSizeChanged={onTimelineAnchorSizeChangedStable}
              contentInsetEndAdjustment={composerTimelineInset}
              liveFollowEnabled={timelineLiveFollowEnabled}
              onIsAtEndChange={onIsAtEndChangeStable}
              onViewportAttach={attachTimelineViewport}
              onFooterGrow={onTimelineFooterGrowStable}
              hideEmptyPlaceholder={isDraftHeroState || threadDetailLoading}
              emptyPlaceholderInset={composerReservedHeight}
              topFadeEnabled={true}
              {...(threadHistoryControls === undefined
                ? {}
                : { historyControls: threadHistoryControls })}
            />
          </WorkspaceMutationIdContext>

          {showScrollToBottom && !isThreadFindActive && (
            <ScrollToEndButton
              bottom={scrollToEndClearance + 4}
              summary={scrollToEndSummary}
              onScrollToEnd={() => scrollToEnd(true)}
            />
          )}
        </div>

        <div
          {...workspaceAreaProps("composer", 2, showProviderSubagentBar ? "Subagent" : undefined)}
          ref={(overlay: HTMLDivElement | null) => {
            setComposerOverlayElement(overlay);
            attachFollowComposerOverlay(overlay);
          }}
          inert={isRevertingCheckpoint}
          data-chat-composer-overlay="true"
          className={
            isDraftHeroState
              ? "pointer-events-none absolute inset-0 z-20 flex flex-col justify-between"
              : "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2"
          }
        >
          {isDraftHeroState ? (
            <div
              className="pointer-events-none flex min-h-0 flex-1 flex-col items-center justify-center ps-6 pe-[calc(1.5rem+var(--pmx-chat-collision-inset-end,0px))] pt-8 pb-4"
              style={
                forceExpandedMobileComposer
                  ? { viewTransitionName: MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME }
                  : undefined
              }
            >
              {isTriageDraftPrompt ? (
                <DraftHeroHeadline
                  draftId={draftId}
                  activeProjectRef={activeProjectRef}
                  activeProjectTitle={activeProject?.title ?? null}
                />
              ) : (
                <AgyWelcomeGreeting
                  key={activeThreadKey ?? draftId ?? "welcome"}
                  userName={currentUserName}
                  provider={selectedProvider}
                  providerInstanceId={activeProviderInstanceId}
                  providerDisplayName={
                    activeInstanceConfig?.displayName ?? activeProviderStatus?.displayName ?? null
                  }
                />
              )}
            </div>
          ) : null}
          <div ref={draftHeroTransitionGroupRef} className="chat-composer-lane w-full shrink-0">
            <div
              data-chat-composer-stack="true"
              className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--pmx-chat-content-max-width,var(--chat-content-max-width))"
            >
              {isDraftHeroState && !isTriageDraftPrompt && !embedded ? (
                <AgyWelcomeSuggestions onSelectPrompt={handleSelectWelcomeSuggestionStable} />
              ) : null}
              <div
                ref={draftHeroComposerAnchorRef}
                className="relative z-10"
                style={
                  forceExpandedMobileComposer
                    ? { viewTransitionName: MOBILE_COMPOSER_VIEW_TRANSITION_NAME }
                    : undefined
                }
              >
                <ChildThreadApprovals threadRef={activeThreadRef} />
                {!isDraftHeroState && !embedded ? (
                  <AgyTodoChecklist
                    variant="dock"
                    plans={serverProjection?.plans}
                    turnItems={serverProjection?.turnItems}
                    runs={serverProjection?.runs}
                    latestRunId={activeLatestRun?.runId ?? activeRuntime?.activeRunId ?? null}
                    turnStartedAtMs={
                      activeWorkStartedAt && Number.isFinite(Date.parse(activeWorkStartedAt))
                        ? Date.parse(activeWorkStartedAt)
                        : null
                    }
                    isTurnWorking={isWorking}
                    threadKey={activeThreadKey ?? threadId}
                    className="mb-2"
                  />
                ) : null}
                {hasQueuedTurns ? (
                  <div
                    data-chat-pinned-queue="true"
                    className="pointer-events-auto relative z-20 mb-2"
                  >
                    {queuedRunsControl}
                  </div>
                ) : null}
                <div className="relative">
                  <ComposerSurface.Shell
                    contextRow={!composerMounted && (showComposerContextStrip || !embedded)}
                  >
                    <ComposerSurface.Host
                      inert={queuedRunEdit.isSaving}
                      aria-busy={queuedRunEdit.isSaving}
                    >
                      <div className="relative z-10">
                        {showProviderSubagentBar ? (
                          <ProviderSubagentBar
                            provider={selectedProviderEntry ?? null}
                            showInstanceBadge={
                              selectedProviderEntry !== undefined &&
                              shouldShowInstanceBadge(
                                selectedProviderEntry,
                                providerInstanceEntries,
                              )
                            }
                            modelLabel={providerSubagentModelLabel}
                            effortLabel={providerSubagentEffortLabel}
                            status={providerSubagentStatus}
                            onOpenParent={parentThreadLink?.open ?? null}
                            actions={
                              selectedProviderEntry?.driverKind === "antigravity" ? (
                                <NativeChildWorkDialog
                                  environmentId={environmentId}
                                  threadId={threadId}
                                />
                              ) : null
                            }
                          />
                        ) : null}
                        {!composerMounted ? null : (
                          <ChatComposer
                            onOpenExtensionsSidebar={openExtensionsSidebarStable}
                            canOperateThread={canOperateThread}
                            reportedModelSelection={reportedModelSelection}
                            multipleModelSelections={multipleModelSelections}
                            supportsMultipleModels={
                              serverConfig?.environment.capabilities.requiredWorktreeBootstrap ===
                              true
                            }
                            onMultipleModelSelectionsChange={setMultipleModelSelectionsStable}
                            composerRef={composerRef}
                            composerDraftTarget={composerDraftTarget}
                            environmentId={environmentId}
                            attachmentUploadsCapabilityKnown={attachmentUploadsCapabilityKnown}
                            supportsAttachmentUploads={supportsAttachmentUploads}
                            supportsQuestionAttachments={supportsQuestionAttachments}
                            maxFileAttachmentBytes={maxFileAttachmentBytes}
                            routeKind={routeKind}
                            routeThreadRef={routeThreadRef}
                            draftId={draftId}
                            activeThreadId={activeThreadId}
                            activeThread={activeThread}
                            activeThreadRuns={serverProjection?.runs ?? EMPTY_RUNS}
                            promptHistoryEntries={timelineEntries}
                            forceExpandedOnMobile={forceExpandedMobileComposer && isDraftHeroState}
                            projectSelectionRequired={isLocalDraftThread && activeProject === null}
                            phase={phase}
                            canSteer={canSteer}
                            canInterrupt={canInterruptRunningThread}
                            isSendBusy={
                              (isSendBusy && !sendQueuesBehindSetup) ||
                              (setupQueueSendThreadKey !== null &&
                                setupQueueSendThreadKey === activeThreadKey) ||
                              queuedRunEdit.isSaving ||
                              isResuming
                            }
                            canResume={canResume}
                            isRevertingCheckpoint={isRevertingCheckpoint}
                            sendDisabledReason={
                              !canOperateThread
                                ? gt("This connection cannot change threads.")
                                : isEnvironmentChanging
                                  ? gt("Preparing machine")
                                  : isRevertingCheckpoint
                                    ? gt("Rewinding conversation")
                                    : feedbackUploading
                                      ? gt("Sending feedback")
                                      : threadDetailLoading
                                        ? gt("Messages loading")
                                        : worktreeSetupBlocksSend
                                          ? gt("Preparing worktree")
                                          : projectCloneSendBlockReason
                            }
                            isPreparingWorktree={isPreparingWorktree && !sendQueuesBehindSetup}
                            bannerItems={
                              composerBannerItems.length === 0
                                ? EMPTY_COMPOSER_BANNER_ITEMS
                                : isDraftHeroState
                                  ? projectCloneBannerItem !== null
                                    ? [projectCloneBannerItem]
                                    : EMPTY_COMPOSER_BANNER_ITEMS
                                  : composerBannerItems
                            }
                            resumeCompactionTokens={resumeCompactionTokens}
                            keepFullHistory={keepFullHistory}
                            onToggleKeepFullHistory={toggleKeepFullHistoryStable}
                            sideChatAvailable={sideChat.available}
                            sideChatOffered={sideChatsOffered}
                            sideChatDisabledReason={sideChatDisabledReason}
                            splitArenaContext={
                              !embedded &&
                              !isBtwThread &&
                              activeProject &&
                              activeProjectCwd &&
                              isGitRepo &&
                              gitStatusQuery.data?.refName
                                ? {
                                    projectId: activeProject.id,
                                    projectCwd: activeProjectCwd,
                                    baseBranch: gitStatusQuery.data.refName,
                                  }
                                : null
                            }
                            onFreshSession={
                              freshSessionCommandAvailable ? armFreshSessionStable : undefined
                            }
                            onUsageLimitsCommand={
                              usageLimitsOffered &&
                              usageLimitsKey !== null &&
                              !composerHasNonPromptContent
                                ? openUsageLimits
                                : undefined
                            }
                            environmentUnavailable={activeEnvironmentUnavailableState}
                            activePendingApproval={activePendingApproval}
                            pendingApprovals={pendingApprovals}
                            onHeldRequestIdsChange={onHeldRequestIdsChange}
                            onRespondToApproval={onRespondToApprovalStable}
                            pendingUserInputs={pendingUserInputs}
                            activePendingIsResponding={activePendingIsResponding}
                            respondingRequestIds={respondingRequestIds}
                            runtimeMode={runtimeMode}
                            defaultRuntimeMode={defaultRuntimeMode}
                            btwMode={isBtwThread}
                            btwParentRuntimeModeCeiling={btwParentRuntimeModeCeiling}
                            isChiefWorkspace={
                              isChiefWorkspaceProject(activeProject) ||
                              activeThread.id.startsWith("chief-main-")
                            }
                            lockedProvider={modelPickerLockedProvider}
                            providerStatuses={providerStatuses as ServerProvider[]}
                            providerCatalogKnown={serverConfig !== null}
                            activeProjectDefaultModelSelection={activeProjectDefaultModelSelection}
                            activeThreadModelSelection={activeThread?.modelSelection}
                            activeProjectId={activeProject?.id ?? null}
                            projectName={activeProject?.title}
                            compactThreadUnavailable={compactThreadUnavailable}
                            compactDisabled={compactDisabled}
                            resolvedTheme={resolvedTheme}
                            settings={settings}
                            keybindings={keybindings}
                            getShortcutContext={getShortcutContextStable}
                            terminalOpen={Boolean(terminalUiState.terminalOpen)}
                            gitCwd={gitCwd}
                            pullRequestProjectId={
                              supportsPullRequests ? (activeProject?.id ?? null) : null
                            }
                            pullRequestRepository={
                              supportsPullRequests ? activeProjectRepository : null
                            }
                            threadPullRequests={(activeThreadShell ?? activeThread)?.pullRequests}
                            onComposerOverlayHeightChange={publishComposerOverlayHeightStable}
                            permissionsShownInStrip={false}
                            promptRef={promptRef}
                            composerImagesRef={composerImagesRef}
                            composerFilesRef={composerFilesRef}
                            composerTerminalContextsRef={composerTerminalContextsRef}
                            onPageScrollKeyDown={onComposerPageScrollKeyDownStable}
                            onPageScrollKeyUp={onComposerPageScrollKeyUpStable}
                            onPageScrollRelease={onComposerPageScrollReleaseStable}
                            onCompactContext={onComposerCompactContextStable}
                            onSend={onComposerSendStable}
                            captureDetachedSend={captureDetachedSend}
                            onResume={onComposerResumeStable}
                            onInterrupt={onInterruptStable}
                            onSelectActivePendingUserInputOption={
                              onSelectActivePendingUserInputOptionStable
                            }
                            onAdvanceActivePendingUserInput={onAdvanceActivePendingUserInputStable}
                            onDismissActivePendingUserInput={onDismissUserInputStable}
                            onPreviousActivePendingUserInputQuestion={
                              onPreviousActivePendingUserInputQuestionStable
                            }
                            onChangeActivePendingUserInputCustomAnswer={
                              onChangeActivePendingUserInputCustomAnswer
                            }
                            onProviderModelSelect={onProviderModelSelectStable}
                            onOpenProviderSetup={openProviderSetupStable}
                            getModelDisabledReason={getModelDisabledReason}
                            handleRuntimeModeChange={handleRuntimeModeChangeStable}
                            focusComposer={focusComposerStable}
                            scheduleComposerFocus={scheduleComposerFocusStable}
                            setThreadError={setThreadError}
                            onExpandImage={onExpandTimelineImageStable}
                            onFileOpen={openFileAttachmentStable}
                            editingQueuedAttachments={queuedRunEdit.editingAttachments}
                            onRemoveEditingQueuedAttachment={queuedRunEdit.removeEditingAttachment}
                            hasPinnedQueueAbove={hasQueuedTurns}
                            contextWindow={activeContextWindow}
                          />
                        )}
                      </div>
                    </ComposerSurface.Host>
                    {!composerMounted ? (
                      <div className="min-h-0">
                        <div
                          data-terminal-open={terminalUiState.terminalOpen ? "true" : undefined}
                          className="relative z-0"
                        >
                          {showComposerContextStrip && (
                            <div className="pointer-events-auto">
                              <BranchToolbar
                                forceNewWorktree={multipleModelSelections !== null}
                                ref={branchToolbarRef}
                                environmentId={activeThread.environmentId}
                                threadId={activeThread.id}
                                projectId={activeThread.projectId}
                                worktreePath={activeThread.worktreePath}
                                isServerThread={isServerThread}
                                showGitControls={
                                  isGitRepo || worktreeRepositoryChoices.tracksGitRepositories
                                }
                                showBranchControls={isGitRepo}
                                {...(routeKind === "draft" && draftId ? { draftId } : {})}
                                onEnvModeChange={onEnvModeChangeStable}
                                startFromOrigin={startFromOrigin}
                                onStartFromOriginChange={onStartFromOriginChange}
                                envMode={envMode}
                                {...(canOverrideServerThreadEnvMode
                                  ? {
                                      activeThreadBranchOverride: activeThreadBranch,
                                      onActiveThreadBranchOverrideChange:
                                        setPendingServerThreadBranch,
                                    }
                                  : {})}
                                envLocked={envLocked}
                                onComposerFocusRequest={scheduleComposerFocusStable}
                                {...(canCheckoutPullRequestIntoThread
                                  ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                                  : {})}
                                {...(canChangeEnvironment
                                  ? { onEnvironmentChange: onEnvironmentChangeStable }
                                  : {})}
                                autoEnvironmentLabel={autoEnvironmentLabel}
                                onAutoEnvironment={
                                  draftId &&
                                  !envLocked &&
                                  canAutoBalanceEnvironments &&
                                  loadBalancingSettings.loadBalancingEnabled
                                    ? onAutoEnvironmentStable
                                    : undefined
                                }
                                availableEnvironments={logicalProjectEnvironments}
                                trailing={
                                  !hiddenThread ? (
                                    <ComposerLiveTelemetryStrip
                                      threadId={activeThreadId ?? threadId}
                                      contextWindow={activeContextWindow}
                                      providerStatuses={providerStatuses}
                                      selectedModelId={
                                        reportedModelSelection?.model ??
                                        activeThread?.modelSelection?.model ??
                                        null
                                      }
                                      selectedProvider={selectedProvider ?? null}
                                    />
                                  ) : undefined
                                }
                              />
                            </div>
                          )}
                          {!showComposerContextStrip && !embedded && !hiddenThread ? (
                            <div className="pointer-events-auto">
                              <ComposerSurface.ContextStrip className="justify-end text-xs">
                                <ComposerLiveTelemetryStrip
                                  threadId={activeThreadId ?? threadId}
                                  contextWindow={activeContextWindow}
                                  providerStatuses={providerStatuses}
                                  selectedModelId={
                                    reportedModelSelection?.model ??
                                    activeThread?.modelSelection?.model ??
                                    null
                                  }
                                  selectedProvider={selectedProvider ?? null}
                                />
                              </ComposerSurface.ContextStrip>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </ComposerSurface.Shell>
                  {isDraftHeroState &&
                  composerBannerItems.some((item) => item !== projectCloneBannerItem) ? (
                    // Out of flow, like the headline, so a notice never moves the centered composer.
                    // Short windows pin the composer to the bottom, where an out-of-flow notice
                    // would fall off-screen, so there it takes space and lifts the composer.
                    <div className="absolute inset-x-0 top-full flex flex-col gap-1 pt-4 [@media(max-height:34rem)]:static">
                      <ComposerBannerStack
                        items={
                          projectCloneBannerItem === null
                            ? composerBannerItems
                            : composerBannerItems.filter((item) => item !== projectCloneBannerItem)
                        }
                        detached
                      />
                    </div>
                  ) : null}
                </div>
                <div
                  aria-hidden
                  className="h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
                />
              </div>
            </div>
          </div>
        </div>

        {canOperatePreview &&
        activeThreadRef &&
        activeEnvironmentServerBrowser &&
        ownsRightPanel ? (
          <PreviewSessionSync threadRef={activeThreadRef} />
        ) : null}
        {activeThreadRef && shownPreviewMiniPlayer && ownsRightPanel ? (
          <ThreadPreviewMiniPlayer
            key={`${activeThreadKey}:${previewMiniPlayerSourceKey(shownPreviewMiniPlayer.source)}`}
            threadRef={activeThreadRef}
            miniPlayer={shownPreviewMiniPlayer}
          />
        ) : null}

        {embedded ? null : (
          <>
            <BranchRestoreConfirmHost
              threadKey={activeThreadKey}
              threadBranch={localCheckoutBranchMismatch?.threadBranch ?? ""}
              canWriteSourceControl={canWriteSourceControl}
              onConfirm={handleSwitchCheckoutToThreadStable}
            />

            {threadPanelOpen && !rightPanelMaximized ? (
              <Suspense fallback={null}>
                <SessionOverviewPanel
                  key={`${activeThread.environmentId}:${activeThread.id}`}
                  floating
                  paneId={currentPaneId}
                  onBeforePanelAction={inSplitWorkspace ? focusOwnPaneStable : undefined}
                  onCollapse={
                    inSplitWorkspace && currentPaneId
                      ? () => {
                          useRightPanelStore.getState().setPaneOverviewOpen(currentPaneId, false);
                        }
                      : undefined
                  }
                  topInsetPx={isThreadFindActive ? THREAD_FIND_BAR_RESERVED_HEIGHT : 0}
                  bottomClearancePx={floatingOverviewComposerHeight}
                  containerHeightPx={floatingOverviewCanvasHeight}
                  forceNewWorktree={multipleModelSelections !== null}
                  environmentId={activeThread.environmentId}
                  threadId={activeThread.id}
                  projectId={activeThread.projectId}
                  worktreePath={activeThread.worktreePath}
                  isServerThread={isServerThread}
                  {...(draftId ? { draftId } : {})}
                  composerDraftTarget={composerDraftTarget}
                  activeProjectName={activeProject?.title}
                  activeProjectScripts={activeProject ? activeProjectScripts : undefined}
                  preferredScriptId={
                    activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
                  }
                  keybindings={keybindings}
                  availableEditors={availableEditors}
                  showOpenInPicker={showOpenInPicker}
                  openInShortcutEnabled={
                    !(
                      rightPanelOpen &&
                      renderedRightPanelSurface?.kind === "file" &&
                      renderedRightPanelSurface.attachment === undefined
                    )
                  }
                  gitCwd={gitStatusCwd}
                  workspaceMutationId={workspaceRevision.revision}
                  isGitRepo={isGitRepo}
                  envLocked={envLocked}
                  availableEnvironments={logicalProjectEnvironments}
                  autoEnvironmentLabel={autoEnvironmentLabel}
                  onAutoEnvironment={
                    draftId &&
                    !envLocked &&
                    canAutoBalanceEnvironments &&
                    loadBalancingSettings.loadBalancingEnabled
                      ? onAutoEnvironmentStable
                      : undefined
                  }
                  {...(canChangeEnvironment
                    ? { onEnvironmentChange: onEnvironmentChangeStable }
                    : {})}
                  onEnvModeChange={onEnvModeChangeStable}
                  envMode={envMode}
                  {...(canOverrideServerThreadEnvMode
                    ? {
                        activeThreadBranchOverride: activeThreadBranch,
                        onActiveThreadBranchOverrideChange: setPendingServerThreadBranch,
                      }
                    : {})}
                  startFromOrigin={startFromOrigin}
                  onStartFromOriginChange={onStartFromOriginChange}
                  {...(canCheckoutPullRequestIntoThread
                    ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                    : {})}
                  onComposerFocusRequest={scheduleComposerFocusStable}
                  {...(isServerThread && isGitRepo
                    ? {
                        onOpenChanges: openChangesFromThreadPanelStable,
                        onOpenDiffReview: openChangesFromThreadPanelStable,
                      }
                    : {})}
                  {...(activeProject
                    ? {
                        onOpenFiles: addFilesSurfaceStable,
                        onOpenFile: openFileSurfaceStable,
                      }
                    : {})}
                  {...(continuationSource || continueInTerminalPlan
                    ? {
                        onContinueInTerminal: continuationSource
                          ? () => setContinuationDialogOpen(true)
                          : handleContinueInTerminalStable,
                      }
                    : {})}
                  {...(continueInTerminalPlan
                    ? { continueInTerminalLabel: continueInTerminalPlan.command }
                    : {})}
                  agentAuxEntry={agentAux.overviewEntry}
                  onOpenAgentAux={agentAux.openAuxPanel}
                  {...(sideChat.available ? { onOpenSideChat: sendSideChatStable } : {})}
                  readModelSelection={readCurrentModelSelectionStable}
                  sideChatAvailable={sideChat.available}
                  sideChatDisabledReason={sideChatDisabledReason}
                  onRunProjectScript={runProjectScriptStable}
                  onAddProjectScript={saveProjectScriptStable}
                  onUpdateProjectScript={updateProjectScriptStable}
                  onDeleteProjectScript={deleteProjectScriptStable}
                  usage={{
                    providerInstanceId: activeProviderInstanceId,
                    model: activeUsageModel,
                    providers: providerStatuses,
                    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
                    contextWindow: activeContextWindow,
                  }}
                />
              </Suspense>
            ) : null}

            <PullRequestThreadDialogHost
              threadKey={activeThreadKey}
              environmentId={activeThread.environmentId}
              threadId={activeThread.id}
              cwd={activeProject?.workspaceRoot ?? null}
              onPrepared={handlePreparedPullRequestThreadStable}
            />
          </>
        )}
      </ThreadFindCanvas>
      <ChatWidthDragHandles
        stageRef={mainCanvasStageRef}
        widthPx={chatWidthController.widthPx}
        settingMode={settings.chatWidth}
        overviewOpen={threadPanelOpen && !rightPanelMaximized}
        onCommitWidthPx={chatWidthController.commitWidthPx}
        disabled={embedded || rightPanelMaximized}
      />
    </>
  );

  const stageWidthStyle = embedded
    ? undefined
    : ({
        "--pmx-chat-content-max-width": chatWidthController.maxWidthCss,
        "--chat-content-max-width": chatWidthController.maxWidthCss,
        ...(floatingOverviewComposerHeight > 0
          ? { "--pmx-composer-height": `${floatingOverviewComposerHeight}px` }
          : {}),
      } as CSSProperties);

  const content = (
    <div
      ref={setWorkspaceLayoutElement}
      data-chat-view-thread-id={activeThread.id}
      data-chat-view-pane-id={currentPaneId ?? undefined}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 overflow-hidden",
        embedded
          ? "bg-transparent"
          : "bg-sidebar [[data-pmx-glass='1']_&]:bg-transparent [[data-pmx-wallpaper='1']_&]:bg-transparent [[data-pmx-wallpaper-visible='1']_&]:bg-transparent",
      )}
    >
      {unifiedSingleTopbarControls}
      {embedded ? null : (
        <>
          {ownsRightPanel ? (
            <DeviceSetupDialogHost
              threadKey={activeThreadKey}
              threadRef={activeThreadRef}
              state={deviceState}
            />
          ) : null}
          <AgentSessionContinuationDialog
            open={continuationDialogOpen}
            onOpenChange={setContinuationDialogOpen}
            source={continuationSource}
            sourceInstanceId={activeProviderInstanceId}
            cwd={activeContinueCwd}
            candidates={continuationCandidates}
            onLaunchInTerminal={handleLaunchContinuationInTerminalStable}
          />
        </>
      )}
      {!topbarPortal.managed && rightPanelControlsAtRoot && ownsRightPanel
        ? panelLayoutControls
        : null}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-col overflow-x-hidden",
          rightPanelMaximized ? "w-0 flex-none" : "flex-1",
        )}
        data-chat-column-maximized-away={rightPanelMaximized ? "true" : "false"}
        data-chat-column
        inert={rightPanelMaximized}
        onMouseUp={preventMiddleClickPasteOutsideEditable}
      >
        {/* Only render standalone fallback header when ChatView is mounted outside WorkspaceSplitContainer (e.g. isolated tests). */}
        {embedded || topbarPortal.managed ? null : (
          <header
            data-chat-header
            data-pmx-glass-zone="shellFrame"
            className={cn(
              "relative bg-background [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
              isElectron
                ? cn(
                    "drag-region flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center px-3 sm:px-5",
                    reserveTitleBarControlInset &&
                      !inlineRightPanelOwnsTitleBar &&
                      "wco:pr-(--workspace-native-controls-inset)",
                  )
                : "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            )}
          >
            {isElectron && rightPanelControlsAtRoot ? (
              <span
                aria-hidden
                className="pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] h-[var(--workspace-topbar-height)] w-28 [-webkit-app-region:no-drag]"
              />
            ) : null}
            {!rightPanelControlsAtRoot && !rightPanelControlsInPanel ? panelLayoutControls : null}
            {inlineRightPanelOwnsTitleBar ? threadPanelHeaderControl : null}
            <ChatHeader
              activeThreadEnvironmentId={activeThread.environmentId}
              activeThreadId={activeThread.id}
              isServerThread={isServerThread}
              activeThreadTitle={activeThread.title}
              activeThreadLinkOrigin={activeThreadShell?.linkOrigin?.label ?? null}
              activeWorkspaceId={activeThread.workspaceId ?? draftThread?.workspaceId ?? null}
              activeProject={activeProject ?? null}
              parentThreadLink={headerParentThreadLink}
              onOpenThread={onOpenRelatedThreadStable}
              rightPanelOpen={inlineRightPanelOwnsTitleBar}
              onNewThreadInProject={handleNewThreadInActiveProjectStable}
              {...(activeDraftLogicalProjectKey
                ? { onOpenProjectSettings: handleOpenDraftProjectSettingsStable }
                : {})}
              {...(threadFindEnabled ? { onFindInThread: openThreadFindStable } : {})}
            />
            {continuationHeaderControls}
            <PrismuxTopbarControls
              overviewOpen={threadPanelOpen}
              overviewPresentation={threadPanelPresentation}
              overviewShortcutLabel={panelToggleControlProps.threadPanelShortcutLabel}
              onToggleOverview={toggleThreadPanelStable}
              wallpaperOpen={rightPanelOpen && activeRightPanelSurface?.kind === "wallpaper"}
              wallpaperAvailable={activeThreadRef !== null}
              inlineRightPanelOwnsTitleBar={inlineRightPanelOwnsTitleBar}
              onToggleWallpaper={toggleWallpaperSurfaceStable}
              onOpenChiefSettings={openChiefSettingsStable}
            />
          </header>
        )}

        {!embedded && !rightPanelMaximized ? (
          <PrismuxStageFrame
            rightPanelOpen={inlineRightPanelOwnsTitleBar}
            innerRef={mainCanvasStageRef}
            innerStyle={stageWidthStyle}
            innerClassName="flex-col"
          >
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-row">
              {chatStageInnerContent}
            </div>
            <ChatTerminalDrawers
              activeThreadKey={activeThreadKey}
              activeTerminalOpen={Boolean(terminalUiState.terminalOpen)}
              composerHeight={composerReservedHeight}
              launchContext={activeTerminalLaunchContext ?? null}
              splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
              splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
              newShortcutLabel={newTerminalShortcutLabel ?? undefined}
              closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
              keybindings={keybindings}
              onAddTerminalContext={addTerminalContextToDraftStable}
              onAskBtwTerminalContext={canStartSideChat ? askTerminalContextInBtwStable : undefined}
            />
          </PrismuxStageFrame>
        ) : (
          <div
            ref={mainCanvasStageRef}
            style={stageWidthStyle}
            className="relative flex min-h-0 min-w-0 flex-1 flex-col"
          >
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-row">
              {chatStageInnerContent}
            </div>
            {embedded ? null : (
              <ChatTerminalDrawers
                activeThreadKey={activeThreadKey}
                activeTerminalOpen={Boolean(terminalUiState.terminalOpen)}
                composerHeight={composerReservedHeight}
                launchContext={activeTerminalLaunchContext ?? null}
                splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
                splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
                newShortcutLabel={newTerminalShortcutLabel ?? undefined}
                closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
                keybindings={keybindings}
                onAddTerminalContext={addTerminalContextToDraftStable}
                onAskBtwTerminalContext={
                  canStartSideChat ? askTerminalContextInBtwStable : undefined
                }
              />
            )}
          </div>
        )}
      </div>

      {rightPanelPresent && activeThreadRef && ownsRightPanel ? (
        <ChatRightPanel
          sheet={shouldUsePlanSidebarSheet}
          workspaceLayoutElement={workspaceLayoutElement}
          widthStorageKey={`prismux:preview-panel-width:${activeThreadKey}`}
          sheetAnimationDurationMs={panelAnimationsActive ? panelAnimationDurationMs : 0}
          onCloseSheet={closePreviewPanelStable}
          open={rightPanelOpen}
          keybindings={keybindings}
          getShortcutContext={getShortcutContextStable}
          maximized={rightPanelMaximized}
          layoutControls={
            rightPanelOpen ? (
              <div className="mr-px flex items-center gap-1">
                <RightPanelMaximizeControl
                  maximized={rightPanelMaximized}
                  onToggle={toggleRightPanelMaximizedStable}
                />
                {panelToggleControls}
              </div>
            ) : null
          }
          surfaces={renderedRightPanelSurfaces}
          environmentId={activeThreadRef.environmentId}
          activeSurfaceId={renderedRightPanelSurface?.id ?? null}
          pendingSurfaceIds={pendingFileSurfaceIds}
          previewSessions={activePreviewState.sessions}
          desktopByTabId={activePreviewState.desktopByTabId}
          previewRuntimeTabId={resolvePreviewRuntimeTabId}
          terminalLabelsById={activeTerminalLabelsById}
          onActivate={activateRightPanelSurfaceStable}
          onCloseSurface={closeRightPanelSurfaceStable}
          onOpenInMainView={openSurfaceInMainView}
          onRenameDevice={(surfaceId, title) => {
            if (activeThreadRef)
              useRightPanelStore.getState().renameDevice(activeThreadRef, surfaceId, title);
          }}
          onCloseOtherSurfaces={closeOtherRightPanelSurfacesStable}
          onCloseSurfacesToRight={closeRightPanelSurfacesToRightStable}
          onCloseAllSurfaces={closeAllRightPanelSurfacesStable}
          onMoveSurface={moveRightPanelSurfaceStable}
          onCopyFilePath={copyRightPanelFilePathStable}
          onAddBrowser={() => createBrowserSurface()}
          onAddBrowserInProfile={createBrowserSurfaceStable}
          onDuplicateBrowser={duplicateBrowserSurfaceStable}
          onAddTerminal={addTerminalSurfaceStable}
          onAddDiff={addDiffSurfaceStable}
          onAddFiles={addFilesSurfaceStable}
          onAddSessionAssets={addSessionAssetsSurfaceStable}
          onAddPullRequest={addPullRequestSurfaceStable}
          onAddPullRequests={addPullRequestsSurfaceStable}
          onAddDevice={addDeviceSurfaceStable}
          onAddWallpaper={addWallpaperSurfaceStable}
          onAddSideChat={openSideChatSurfaceStable}
          browserAvailable={canOperatePreview && browserAvailable}
          terminalAvailable={activeProject !== null && canOperateTerminal}
          diffAvailable={isServerThread && diffAvailable}
          filesAvailable={activeProject !== null}
          sessionAssetsAvailable={activeThreadRef !== null}
          pullRequestAvailable={activeThreadRef !== null}
          pullRequestsAvailable={activeThreadRef !== null}
          deviceAvailable={activeThreadRef !== null}
          wallpaperAvailable={activeThreadRef !== null}
          sideChatAvailable={activeThreadRef !== null}
          sideChatDisabledReason={sideChatDisabledReason}
        >
          {rightPanelContent}
        </ChatRightPanel>
      ) : null}

      <RevertConfirmHost
        threadKey={routeThreadKey}
        environmentId={environmentId}
        taskFolderPath={activeThreadWorktreePath}
        projection={serverProjection}
        worktreePath={activeThread?.worktreePath ?? null}
        onConfirm={onConfirmRevertStable}
      />
      {ownsRightPanel ? <LinkPullRequestDialogHost /> : null}
      <ThreadVisitWatermark threadRef={routeThreadRef} />
      <ExpandedImageDialogHost threadKey={routeThreadKey} />
      {ownsGlobalSideEffects ? (
        <FloatingResourceWindowHost
          environmentId={activeThread.environmentId}
          threadRef={activeThreadRef}
          cwd={activeWorkspaceRoot}
          projectName={activeProject?.title ?? null}
          projectId={activeProject?.id}
          composerDraftTarget={composerDraftTarget}
          keybindings={keybindings}
          availableEditors={availableEditors}
          workspaceMutationId={workspaceMutationId}
          onDockUrl={(floatingWin) => {
            if (!activeThreadRef || !floatingWin.url) return;
            void openUrlInPreview({
              threadRef: activeThreadRef,
              url: floatingWin.url,
              openPreview: openFloatingPreviewUrl,
            });
          }}
        />
      ) : null}
    </div>
  );
  return (
    <FileMetadataThreadProvider
      threadRef={activeThreadRef}
      cwd={activeWorkspaceRoot}
      checkpoints={serverProjection?.checkpoints}
      checkpointScopes={serverProjection?.checkpointScopes}
    >
      {content}
    </FileMetadataThreadProvider>
  );
}

// Chromium on Linux pastes PRIMARY into the focused editable unless the middle mouseup is cancelled.
function preventMiddleClickPasteOutsideEditable(event: ReactMouseEvent) {
  if (event.button !== 1 || isEditableFocused(event.target)) return;
  event.preventDefault();
}

function PreviewSessionSync(props: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(props.threadRef);
  return null;
}
