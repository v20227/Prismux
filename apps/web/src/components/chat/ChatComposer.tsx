import { copySnapshot } from "./copySnapshot";
import { VoiceInputSetup } from "./VoiceInputSetup";
import { useComposerTypingGuard } from "./useComposerTypingGuard";
import { insertAttachmentReferencesForDraft } from "./composerAttachmentReferences";
import type { ComposerAttachmentInsertion } from "../composerAttachmentInsertion";
import { DESKTOP_PASTE_AS_TEXT_EVENT } from "../../lib/desktopPasteAsText";
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";
import {
  resolveCompatibleRuntimeMode,
  runtimeModeConfig,
  resolveRuntimeModeOptions,
  runtimeModeDenial,
} from "./runtimeModeConfig";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useRightPanelStore } from "~/rightPanelStore";
import { importPastedComposerText, readPastedComposerContext } from "../composerInlineTokenPaste";
import {
  questionAttachmentDraftId,
  trackOpenQuestionAttachmentDraft,
  useQuestionAttachmentPreparation,
} from "../../questionAttachments";
import type {
  KeybindingCommand,
  AssistantCitation,
  ResponseContextRecord,
  ChatAttachment as ContractChatAttachment,
  ChatFileAttachment,
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderApprovalDecision,
  PreviewAnnotationPayload,
  ThreadContextRecord,
  EnvironmentContextRecord,
  ResolvedKeybindingsConfig,
  RuntimeMode,
  RuntimeRequestId,
  ScopedThreadRef,
  ServerProvider,
  ThreadId,
} from "@prismux/core-contracts";
import { explainApprovalOperation } from "@prismux/core-shared/approvalGuide";
import {
  extractChiefSecretaryName,
  isChiefWorkspaceCwd,
} from "@prismux/core-shared/chiefExtremeRiskGuard";
import { ComposerPendingApprovalCard } from "./ComposerPendingApprovalCard";
import {
  EnvironmentRequestInvalidError,
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  ProviderDriverKind,
  ProviderInstanceId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
} from "@prismux/core-contracts";
import type { ContextWindowSnapshot } from "@prismux/client-runtime/state/context-window";
import type { EnvironmentConnectionPresentation } from "@prismux/client-runtime/connection";
import { settlePromise, squashAtomCommandFailure } from "@prismux/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { formatComposerModelMention } from "@prismux/client-runtime/composer-model-mentions";
import { isPasteAsTextShortcut } from "@prismux/client-runtime/text-paste";
import { scopedThreadKey, scopeThreadRef } from "@prismux/client-runtime/environment";
import { serializeComposerFileLink } from "@prismux/core-shared/composerTrigger";
import { type FolderDropTarget, folderDropTarget, resolveDroppedFolderPath } from "./folderDrop";
import { splitTransferredFiles } from "./workspaceFileDrop";
import { createModelSelection, normalizeModelSlug } from "@prismux/core-shared/model";
import { USAGE_LIMITS_COMMAND } from "@prismux/core-shared/usageLimits";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  memo,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { flushSync } from "react-dom";
import {
  clampCollapsedComposerCursor,
  type ComposerTrigger,
  type ComposerSubmissionIntent,
  collapseExpandedComposerCursor,
  composerRequiresModifier,
  composerSubmissionIntentForKey,
  composerStateAtPromptEnd,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  formatAssistantCitationForComposer,
  isPathSuggestionCurrent,
  extendReplacementRangeForTrailingSpace,
  replaceTextRange,
} from "../../composer-logic";
import { deriveComposerSendState, getAntigravitySendBlockReason } from "../ChatView.logic";
import { threadHasStarted } from "../../lib/chatThreadActions";
import {
  dataTransferHasComposerMention,
  makeComposerMentionDragHandlers,
} from "./composerMentionDrag";
import { serializeComposerImages } from "./composerImagePersistence";
import {
  isInsideCollapsedComposerControls,
  isInsideRestingComposerControlScope,
  markOpenToEffort,
  markOpenToPermissions,
} from "./composerEventScope";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftId,
  composerFileNeedsReattach,
  composerDraftHasUserContent,
  composerTargetKey,
  readComposerDraftPrompt,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../../threadRoutes";
import { resolveBtwRuntimeMode } from "./btwMode";
import { ComposerStashBadge } from "./ComposerStashBadge";
import { ComposerStashMenu } from "./ComposerStashMenu";
import { useComposerTriggerState } from "./useComposerTriggerState";
import { useComposerMenuItems } from "./useComposerMenuItems";
import { useComposerMultilinePrompt } from "./useComposerMultilinePrompt";
import {
  reconcileAttachmentContextReferences,
  useRetainedContextPayloads,
} from "./composerContextUndo";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerSurface } from "./ComposerSurface";
import { CollapsedComposerPromptPreview } from "./CollapsedComposerPromptPreview";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";
import {
  attachmentsToReleaseOnUploadCapabilityLoss,
  composerOtherFilesForPresentation,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  isPreviewableComposerVideo,
  isImageOnlyClipboardHtml,
  shouldHandleComposerAttachmentPaste,
} from "./composerAttachmentFiles";
import {
  releaseAttachmentUpload,
  releaseDraftAttachment,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { attachmentUploadBlockReason } from "../../lib/attachmentUploadState";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import { useDictationSubmissionShortcut } from "../../speech/useDictationSubmissionShortcut";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { ComposerSpeechButton, ComposerSpeechRecordingPill } from "./ComposerSpeechButton";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import {
  formatShortcutLabel,
  formatShortcutLabelsForCommand,
  shortcutLabelForCommand,
  type ShortcutMatchContext,
} from "../../keybindings";
import {
  type TerminalContextDraft,
  type TerminalContextSelection,
} from "../../lib/terminalContext";
import {
  formatComposerContextReference,
  threadContextRecord,
  toKindScopedComposerContextId,
} from "@prismux/core-shared/composerContextReferences";
import {
  shouldUseCompactComposerPrimaryActions,
  shouldUseCompactComposerFooter,
} from "../composerFooterLayout";
import {
  type ComposerCitationCommentRequest,
  type ComposerPromptEditorHandle,
  ComposerPromptEditorTiptap as ComposerPromptEditor,
} from "../ComposerPromptEditorTiptap";
import {
  ComposerContextActionsContext,
  composerContextRecordsFromDraft,
} from "../composerContextPresentation";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import {
  collectInlineContextIds,
  type ComposerContextReference,
  ensureInlineContextReferences,
  formatInlineContextReference,
  insertInlineContextReference,
  inlineContextReferenceReplacement,
} from "~/lib/composerContextReferences";
import {
  attachmentContextRecord,
  uploadedAttachmentContextRecord,
  previewAnnotationContextId,
  previewAnnotationContextRecord,
  reviewCommentContextId,
  reviewCommentContextReference,
  reviewCommentContextRecord,
  terminalContextReference,
  terminalContextRecord,
  threadContextReference,
  environmentContextRecord,
  environmentContextReference,
} from "~/lib/composerContextRecords";
import { rememberCopiedComposerAttachments } from "~/lib/copiedComposerAttachments";
import { useThreadContextDrop, threadContextDropTargetProps } from "./threadContextDrag";
import { droppedThreadContextRecord } from "./threadContextDrop.logic";
import { readThreadShell } from "~/state/entities";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ThreadQueueWorkflowState } from "@prismux/client-runtime/state/thread-workflows";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { encodeComposerContextFragment } from "@prismux/core-shared/composerContextClipboard";
import type {
  ComposerContextRecord,
  OrchestrationV2Run,
  ThreadPullRequestLink,
} from "@prismux/core-contracts";
import { threadContextAttachment } from "~/lib/threadContextAttachment";
import {
  type ComposerCommandItem,
  ComposerCommandMenu,
  composerSuggestionOptionId,
} from "./ComposerCommandMenu";
import {
  ComposerAttachButton,
  ComposerAttachmentFileList,
  ComposerAttachmentMediaRow,
  ComposerFilePreviewDialog,
  ComposerQueuedAttachmentRow,
  ComposerRestingImagePreviews,
} from "./ComposerAttachmentStrip";
import { CollapsedComposerStopAction, ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { ComposerFooterModeControls, ComposerFooterPrimaryActions } from "./ComposerFooterControls";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { resolveComposerMenuActiveItemId } from "./composerMenuHighlight";
import { buildPullRequestReferenceContext } from "../pullRequest/pullRequestDetail.logic";
import { getComposerPromptInjectionState, getComposerReasoningStep } from "./composerProviderState";
import { readPromptUltrathink } from "./TraitsPicker";
import { shouldPersistStickyModelForTarget } from "../../lib/ephemeralDraftIsolation";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";
import {
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "./ExpandedImagePreview";
import { cn, isMacPlatform, randomUUID } from "~/lib/utils";
import {
  getComposerPromptLengthValidationMessage,
  getComposerSubmissionValidationMessage,
  isComposerSubmissionBlocked,
  submitComposerDraft,
} from "./composerSubmission";
import { ComposerPromptLengthValidation } from "./ComposerPromptLengthValidation";
import { pendingDraftWork } from "./pendingDraftWork";
import { importComposerThreadAttachment } from "./composerThreadImport";
import { observeResize } from "~/lib/observeResize";

const isEnvironmentRequestInvalidError = Schema.is(EnvironmentRequestInvalidError);
import { toastManager } from "../ui/toast";
import { m as resolveMessage } from "../../i18n/messages";
import {
  ArrowRightIcon,
  BuildingIcon,
  GitMergeIcon,
  Loader2Icon,
  PlayIcon,
  ReplyIcon,
  SwordsIcon,
} from "lucide-react";
import { SplitArenaLaunchDialog } from "../workspace/SplitArenaLaunchDialog";
import {
  arenaThreadKey,
  findActiveArenaForThread,
  formatArenaBranchSuffix,
  useSplitArenaStore,
} from "../workspace/splitArenaStore";
import { useSplitArenaActions } from "../workspace/useSplitArenaActions";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useNavigate } from "@tanstack/react-router";
import { assistantCitationLabel } from "@prismux/core-shared/assistantCitations";
import { assistantCitationNavigation } from "../../lib/assistantCitationNavigation";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { useManagedPolicy } from "../../state/managedPolicy";
import { hasProviderSetup } from "./ProviderStatusBanner";
import { type AppModelOption, getAppModelOptionsForInstance } from "../../modelSelection";
import type { UnifiedSettings } from "@prismux/core-contracts/settings";
import { isVideoAttachment, type SessionPhase, type Thread } from "../../types";
import { type ComposerPromptHistoryPosition } from "./composerPromptHistory";
import { usePendingUserInputDraft } from "./usePendingThreadRequests";
import type { PendingApproval, PendingUserInput, TimelineEntry } from "../../session-logic";
import {
  composerRunsDraftLocally,
  type ComposerDispatchMode,
} from "@prismux/client-runtime/state/composer-dispatch";
import {
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@prismux/client-runtime/providerSkills";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { Kbd } from "../ui/kbd";
import { useSoftwareKeyboardOpen } from "../../hooks/useSoftwareKeyboardOpen";
import { useStableCallback } from "../../hooks/useStableCallback";
import { usePanelAnimationSettings } from "../../panelAnimations";
import { readEnvironmentScope, readPreparedConnection } from "../../state/session";
import type { ReviewCommentContext } from "../../reviewCommentContext";
import { useComposerRestingTransition } from "./useComposerRestingTransition";
import { ComposerCommandMenuLayer } from "./ComposerCommandMenuLayer";
import { ComposerMascotRoofStage } from "./ComposerMascotRoofStage";
import { ComposerSeasonalPropStage } from "~/prismux/seasonal/ComposerSeasonalPropStage";
import { ComposerSeasonalFrameOverlay } from "~/prismux/seasonal/ComposerSeasonalFrameOverlay";
import { shouldHideComposerMascot } from "./composerMascotFsm";
import { useWorkspaceSplitPane } from "../workspace/WorkspaceTopbarPortalContext";
import { useRestingComposerControlsLayout } from "./useRestingComposerControlsLayout";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import { useComposerProviderModel } from "./useComposerProviderModel";
import { useComposerImageGroups } from "./useComposerImageGroups";
import { useComposerStash } from "./useComposerStash";
import { useComposerContextImport } from "./useComposerContextImport";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";
import {
  cancelHeldComposerSend,
  countPreparingComposerImages,
  useComposerSendHeld,
  usePreparingComposerImages,
  useSubmitAfterPreparingImages,
} from "./preparingComposerImages";
import { HELD_COMPOSER_SEND_BANNER_ID } from "./ComposerHeldSendBanner";
import { ComposerControlsBar } from "./ComposerControlsBar";
import {
  ComposerLiveTelemetryStrip,
  shouldWrapComposerTelemetryRow,
} from "./ComposerLiveTelemetryStrip";
import { ComposerWorkspaceLocationBar } from "./ComposerWorkspaceLocationBar";
import { ComposerCollaboratorsPopover } from "./ComposerCollaboratorsPopover";
import type { ComposerCollaboratorSelection } from "./composerCollaborators.logic";
import { useComposerDraftCollaborators } from "../../composerDraftStore";
import {
  canSteerEmptyQueuedRuns,
  classifyWindowEscapeStopTarget,
  composerCommandKeyHandler,
  createEscapeStopSequence,
  DOUBLE_ESCAPE_STOP_WINDOW_MS,
  filterSteerableQueuedRuns,
  hasComposerTopAttachmentStrip,
  resolveSafeComposerDispatchMode,
  shouldAutoResumeOnEmptyEnter,
} from "./composerCommandKey";
import { promptSuggestionToAccept, usePromptSuggestion } from "./usePromptSuggestion";
import { useFreshSessionArmed } from "./freshSessionArms";

const ORCA_COMPOSER_PLACEHOLDER = msg("Ask anything, @ to mention files, / for commands");

const EMPTY_QUEUE_WORKFLOW_ATOM = Atom.make<ThreadQueueWorkflowState | null>(null).pipe(
  Atom.withLabel("chat-composer-queue-workflow:empty"),
);

const ACTIVE_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

function consumePasteAsTextShortcut(deadline: { current: number }): boolean {
  const armed = Date.now() <= deadline.current;
  deadline.current = 0;
  return armed;
}

export interface ChatComposerHandle {
  focusAtEnd: () => void;
  focusAt: (cursor: number) => void;
  addDroppedFiles: (files: File[]) => void;
  addDroppedFolders: (folders: File[]) => void;
  hasPendingAttachments: () => boolean;
  insertTextAtEnd: (
    text: string,
    options?: { ensureLeadingBoundary?: boolean; clipboardData?: DataTransfer },
  ) => boolean;
  pasteTextAtEnd: (text: string, options?: { bypassAutoAttachment?: boolean }) => boolean;
  citeAssistantText: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => boolean;
  replyToResponse: (response: ResponseContextRecord) => boolean;
  openModelPicker: () => void;
  stepReasoningEffort: (direction: 1 | -1) => void;
  toggleModelPicker: () => void;
  openControl: (command: KeybindingCommand) => void;
  isModelPickerOpen: () => boolean;
  isCaretAtStart: () => boolean;
  compactContext: () => void;
  readSnapshot: () => {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  };
  resetCursorState: (options?: {
    cursor?: number;
    prompt?: string;
    detectTrigger?: boolean;
  }) => void;
  addTerminalContext: (selection: TerminalContextSelection) => void;
  getSendContext: () => {
    answeringPendingUserInput: boolean;
    prompt: string;
    images: ComposerImageAttachment[];
    files: ComposerFileAttachment[];
    terminalContexts: TerminalContextDraft[];
    previewAnnotations: PreviewAnnotationPayload[];
    reviewComments: ReviewCommentContext[];
    threadContexts: ThreadContextRecord[];
    environmentContexts: EnvironmentContextRecord[];
    selectedPromptEffort: string | null;
    selectedModelSelection: ModelSelection;
    multipleModelSelections: ReadonlyArray<ModelSelection> | null;
    providerAvailable: boolean;
    selectedProvider: ProviderDriverKind;
    selectedModel: string;
    selectedProviderModels: ReadonlyArray<ServerProvider["models"][number]>;
    shownPendingApprovalIds: ReadonlyArray<RuntimeRequestId>;
    collaborators: ReadonlyArray<ComposerCollaboratorSelection>;
  };
  validateProviderInput: (providerInput: string) => boolean;
  setMultipleModelSelections: (selections: ReadonlyArray<ModelSelection>) => void;
}

export interface ChatComposerProps {
  composerDraftTarget: ScopedThreadRef | DraftId;
  environmentId: EnvironmentId;
  canOperateThread: boolean;
  attachmentUploadsCapabilityKnown: boolean;
  supportsAttachmentUploads: boolean;
  supportsQuestionAttachments: boolean;
  maxFileAttachmentBytes: number | null;
  routeKind: "server" | "draft";
  routeThreadRef: ScopedThreadRef;
  draftId: DraftId | null;
  multipleModelSelections: ReadonlyArray<ModelSelection> | null;
  supportsMultipleModels: boolean;
  onMultipleModelSelectionsChange: React.Dispatch<
    React.SetStateAction<ReadonlyArray<ModelSelection> | null>
  >;

  activeThreadId: ThreadId | null;
  activeThread: Thread | undefined;
  activeThreadRuns: ReadonlyArray<OrchestrationV2Run>;
  contextWindow?: ContextWindowSnapshot | null | undefined;
  promptHistoryEntries: ReadonlyArray<TimelineEntry>;
  forceExpandedOnMobile: boolean;
  projectSelectionRequired: boolean;

  phase: SessionPhase;
  canInterrupt: boolean;
  isSendBusy: boolean;
  canResume: boolean;
  isRevertingCheckpoint?: boolean;
  sendDisabledReason: string | null;
  isPreparingWorktree: boolean;
  canSteer: boolean;
  bannerItems: readonly ComposerBannerStackItem[];
  resumeCompactionTokens: number | null;
  keepFullHistory: boolean;
  onToggleKeepFullHistory: () => void;
  onUsageLimitsCommand?: (() => void) | undefined;
  onOpenExtensionsSidebar?: (() => void) | undefined;
  sideChatAvailable?: boolean;
  sideChatOffered?: boolean;
  sideChatDisabledReason?: string | null;
  /** Enables Split Arena multi-model comparison button in the composer toolbar. */
  splitArenaContext?: {
    readonly projectId: ProjectId;
    readonly projectCwd: string;
    readonly baseBranch: string;
  } | null;
  /** Arms a fresh session for the next message; absent where `/clear` is unavailable. */
  onFreshSession?: (() => void) | undefined;
  environmentUnavailable: {
    readonly label: string;
    readonly connection: EnvironmentConnectionPresentation;
  } | null;

  activePendingApproval: PendingApproval | null;
  pendingApprovals: PendingApproval[];
  onHeldRequestIdsChange: (requestIds: ReadonlySet<string>) => void;
  onRespondToApproval?: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
  isChiefWorkspace?: boolean;
  pendingUserInputs: PendingUserInput[];
  activePendingIsResponding: boolean;
  respondingRequestIds: RuntimeRequestId[];

  runtimeMode: RuntimeMode;
  defaultRuntimeMode?: RuntimeMode;
  /** Dedicated simplified composer layout for BTW side-question drawers. */
  btwMode?: boolean | undefined;
  /** Parent thread permission ceiling for BTW side-question tabs (inherits parent mode without escalating). */
  btwParentRuntimeModeCeiling?: RuntimeMode | undefined;
  /** Legacy read-only lock badge override (prefer `btwMode` + `btwParentRuntimeModeCeiling`). */
  readOnlyBtwLock?: boolean | undefined;

  lockedProvider: ProviderDriverKind | null;
  providerStatuses: ServerProvider[];
  providerCatalogKnown: boolean;
  activeProjectDefaultModelSelection: ModelSelection | null | undefined;
  activeThreadModelSelection: ModelSelection | null | undefined;
  reportedModelSelection?: ModelSelection | null;
  activeProjectId: ProjectId | null;
  projectName?: string | undefined;

  compactThreadUnavailable: boolean;
  compactDisabled: boolean;

  resolvedTheme: "light" | "dark";
  settings: UnifiedSettings;
  keybindings: ResolvedKeybindingsConfig;
  getShortcutContext: (eventTarget: EventTarget | null) => ShortcutMatchContext;
  terminalOpen: boolean;
  gitCwd: string | null;
  pullRequestProjectId: ProjectId | null;
  pullRequestRepository: string | null;
  threadPullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  onComposerOverlayHeightChange: (height: number) => void;
  /** The new-thread strip names the permissions, so the controls row hides its chip. */
  permissionsShownInStrip: boolean;

  promptRef: React.RefObject<string>;
  composerImagesRef: React.RefObject<ComposerImageAttachment[]>;
  composerFilesRef: React.RefObject<ComposerFileAttachment[]>;
  composerTerminalContextsRef: React.RefObject<TerminalContextDraft[]>;
  composerRef: React.RefObject<ChatComposerHandle | null>;
  onPageScrollKeyDown: (key: "PageUp" | "PageDown") => void;
  onPageScrollKeyUp: (key: string) => void;
  onPageScrollRelease: () => void;

  editingQueuedAttachments: ReadonlyArray<{
    readonly attachment: ContractChatAttachment;
    readonly url: string | null;
  }> | null;
  onRemoveEditingQueuedAttachment: (attachmentId: string) => void;
  /** True while the pinned message queue dock sits directly above the composer. */
  hasPinnedQueueAbove?: boolean;

  onCompactContext: (instructions?: string) => void;
  onSend: (
    e?: { preventDefault: () => void },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
  ) => void;
  captureDetachedSend?: () => (
    e?: { preventDefault: () => void },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
    directAnnotation?: {
      annotation: PreviewAnnotationPayload;
      image: ComposerImageAttachment | null;
    },
    detachedOverride?: {
      readonly prompt: string;
      readonly sendContext: ReturnType<ChatComposerHandle["getSendContext"]>;
    },
  ) => void;
  onResume: () => void;
  onInterrupt: () => void;
  onSelectActivePendingUserInputOption: (questionId: string, optionValue: string) => void;
  onAdvanceActivePendingUserInput: () => void;
  onDismissActivePendingUserInput: (requestId: RuntimeRequestId) => void;
  onPreviousActivePendingUserInputQuestion: () => void;
  onChangeActivePendingUserInputCustomAnswer: (
    questionId: string,
    value: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
  ) => void;

  onProviderModelSelect: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: { focusComposer?: boolean },
  ) => void;
  onOpenProviderSetup: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;

  focusComposer: () => void;
  scheduleComposerFocus: () => void;
  setThreadError: (threadId: ThreadId | null, error: string | null) => void;
  onExpandImage: (preview: ExpandedImagePreview) => void;
  onFileOpen: (attachment: ChatFileAttachment) => void;
}

const NO_PROVIDER_SKILLS: ServerProvider["skills"] = [];
const NO_PROVIDER_SLASH_COMMANDS: ServerProvider["slashCommands"] = [];

export const ChatComposer = memo(function ChatComposer(props: ChatComposerProps) {
  const gt = useGT();
  const locale = useLocale();
  const isZh = typeof locale === "string" && locale.toLowerCase().startsWith("zh");
  const m = useMessages();
  const {
    composerDraftTarget,
    environmentId,
    canOperateThread,
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    supportsQuestionAttachments,
    maxFileAttachmentBytes,
    routeKind,
    routeThreadRef,
    draftId,
    multipleModelSelections,
    supportsMultipleModels,
    onMultipleModelSelectionsChange: setMultipleModelSelections,
    activeThreadId,
    activeThread,
    activeThreadRuns,
    promptHistoryEntries,
    forceExpandedOnMobile,
    projectSelectionRequired,
    phase,
    canInterrupt,
    isSendBusy,
    canResume,
    isRevertingCheckpoint = false,
    sendDisabledReason: externalSendDisabledReason,
    isPreparingWorktree,
    canSteer,
    environmentUnavailable,
    activePendingApproval: incomingPendingApproval,
    pendingApprovals,
    onHeldRequestIdsChange,
    onRespondToApproval,
    isChiefWorkspace: isChiefWorkspaceProp,
    pendingUserInputs: incomingPendingUserInputs,
    activePendingIsResponding: incomingPendingIsResponding,
    respondingRequestIds,
    runtimeMode,
    lockedProvider,
    providerStatuses,
    providerCatalogKnown,
    activeProjectDefaultModelSelection,
    activeThreadModelSelection,
    reportedModelSelection,
    activeProjectId,
    projectName,
    compactThreadUnavailable,
    compactDisabled,
    resolvedTheme,
    settings,
    keybindings,
    getShortcutContext,
    terminalOpen,
    gitCwd,
    pullRequestProjectId,
    pullRequestRepository,
    threadPullRequests,
    onComposerOverlayHeightChange,
    promptRef,
    composerRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    onPageScrollKeyDown,
    onPageScrollKeyUp,
    onPageScrollRelease,
    onCompactContext,
    onSend,
    captureDetachedSend,
    onResume,
    onInterrupt,
    onSelectActivePendingUserInputOption,
    onAdvanceActivePendingUserInput,
    onDismissActivePendingUserInput,
    onPreviousActivePendingUserInputQuestion,
    onChangeActivePendingUserInputCustomAnswer,
    onProviderModelSelect,
    onOpenProviderSetup,
    getModelDisabledReason,
    handleRuntimeModeChange,
    focusComposer,
    scheduleComposerFocus,
    setThreadError,
    onExpandImage,
    onFileOpen,
    editingQueuedAttachments,
    onRemoveEditingQueuedAttachment,
  } = props;
  const {
    activePendingProgress: incomingPendingProgress,
    activePendingResolvedAnswers,
    activePendingDraftAnswers,
    activePendingQuestionIndex,
  } = usePendingUserInputDraft({
    environmentId,
    activeThreadId,
    activePendingUserInput: incomingPendingUserInputs[0] ?? null,
    supportsQuestionAttachments,
  });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  const {
    heldRequestIds,
    onDraftChange: onTypingGuardDraftChange,
    onFocus: onTypingGuardFocus,
    onBlur: onTypingGuardBlur,
    onSend: onTypingGuardSend,
  } = useComposerTypingGuard(composerDraftTargetKey, [
    ...pendingApprovals.map((request) => request.requestId),
    ...incomingPendingUserInputs.map((request) => request.requestId),
  ]);
  // A layout effect so the timeline never paints a held approval as answerable.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- publishes held requests to the timeline without lifting per-keystroke typing state
  useLayoutEffect(() => {
    onHeldRequestIdsChange(heldRequestIds);
  }, [heldRequestIds, onHeldRequestIdsChange]);
  const activePendingApproval =
    incomingPendingApproval && !heldRequestIds.has(incomingPendingApproval.requestId)
      ? incomingPendingApproval
      : null;
  const holdingUserInput = incomingPendingUserInputs[0]
    ? heldRequestIds.has(incomingPendingUserInputs[0].requestId)
    : false;
  const pendingUserInputs = holdingUserInput ? [] : incomingPendingUserInputs;
  const activePendingProgress = holdingUserInput ? null : incomingPendingProgress;
  const activePendingIsResponding = !holdingUserInput && incomingPendingIsResponding;
  const isLiteralPendingAnswer = activePendingProgress?.activeQuestion?.initialAnswer !== undefined;
  const isEditingQueuedMessage = editingQueuedAttachments !== null;
  const applyThreadModelPick = useApplyThreadModelPick();
  const composerDraft = useComposerThreadDraft(composerDraftTarget);
  const composerDraftTargetKeyRef = useRef("");
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- publishes the committed draft target key to a ref read by async handlers
  useLayoutEffect(() => {
    composerDraftTargetKeyRef.current = composerDraftTargetKey;
  });
  const questionAttachmentTarget =
    pendingUserInputs[0] && activePendingProgress?.activeQuestion
      ? questionAttachmentDraftId(
          environmentId,
          activeThreadId!,
          pendingUserInputs[0].requestId,
          activePendingProgress.activeQuestion.id,
        )
      : null;
  const attachmentDraftTarget = questionAttachmentTarget ?? composerDraftTarget;
  const attachmentDraft = useComposerThreadDraft(attachmentDraftTarget);
  const questionTakesSnapShots =
    supportsQuestionAttachments &&
    activePendingProgress?.activeQuestion?.allowCustomAnswer !== false &&
    !activePendingIsResponding;
  const questionRequest = pendingUserInputs[0];
  // Publish eligibility before async captures can observe a question the UI has already closed.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- registers the open question's attachment draft in the module tracker before async captures read it
  useLayoutEffect(() => {
    if (!questionAttachmentTarget || !questionRequest || !questionTakesSnapShots) return;
    return trackOpenQuestionAttachmentDraft(routeThreadRef, {
      draftId: questionAttachmentTarget,
      requestKeys: questionRequest.questions.map((question) =>
        questionAttachmentDraftId(
          environmentId,
          activeThreadId!,
          questionRequest.requestId,
          question.id,
        ),
      ),
    });
  }, [
    activeThreadId,
    environmentId,
    questionAttachmentTarget,
    questionRequest,
    questionTakesSnapShots,
    routeThreadRef,
  ]);
  const attachmentTargetKey = composerTargetKey(attachmentDraftTarget);
  // Reject async imports after a draft switch.
  const attachmentTargetKeyRef = useRef(attachmentTargetKey);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- publishes the committed attachment target key to a ref so async imports reject after a draft switch
  useLayoutEffect(() => {
    attachmentTargetKeyRef.current = attachmentTargetKey;
  });
  const composerMountedRef = useRef(true);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- tracks unmount so an awaited folder conversion cannot write into ChatView's reused promptRef
  useLayoutEffect(() => {
    composerMountedRef.current = true;
    return () => {
      composerMountedRef.current = false;
    };
  }, []);
  const questionPreparations = useQuestionAttachmentPreparation((state) => state.counts);
  const prompt = composerDraft.prompt;
  const composerImages = attachmentDraft.images;
  const composerFiles = attachmentDraft.files;
  const inlineFileIdSet = (() => {
    if (questionAttachmentTarget) return new Set<string>();
    const contextIds = new Set(collectInlineContextIds(prompt));
    return new Set(
      composerFiles
        .filter((file) => contextIds.has(toKindScopedComposerContextId("file", file.id)))
        .map((file) => file.id),
    );
  })();
  const composerVideos = composerFiles.filter((file) =>
    isPreviewableComposerVideo(file, environmentId),
  );
  const composerOtherFiles = composerOtherFilesForPresentation(
    composerFiles,
    environmentId,
    inlineFileIdSet,
  );
  const composerTerminalContexts = composerDraft.terminalContexts;
  const composerPreviewAnnotations = composerDraft.previewAnnotations;
  const composerReviewComments = composerDraft.reviewComments;
  const composerThreadContexts = attachmentDraft.threadContexts;
  const composerEnvironmentContexts = composerDraft.environmentContexts;
  const {
    pendingSnapShotAnimations,
    pendingSnapShotIds,
    uncommittedSnapShotIds,
    standaloneComposerImages,
  } = useComposerImageGroups(attachmentDraftTarget, composerImages, composerPreviewAnnotations);
  const allPreparingComposerImages = usePreparingComposerImages(attachmentTargetKey);
  const preparingComposerImages = allPreparingComposerImages.filter((image) => !image.hidden);
  // A message send waits for these itself; an answer waits in the composer below.
  const messageHasPreparingImages =
    questionAttachmentTarget === null && allPreparingComposerImages.length > 0;
  const composerSendHeld = useComposerSendHeld(composerDraftTargetKey);
  const cancelHeldSend = () => cancelHeldComposerSend(composerDraftTargetKey);
  const handleMultipleModelSelectionsChangeStable = useStableCallback(
    (next: React.SetStateAction<ReadonlyArray<ModelSelection> | null>) => {
      cancelHeldSend();
      setMultipleModelSelections(next);
    },
  );
  const nonPersistedComposerImageIds = attachmentDraft.nonPersistedImageIds;
  const uploadsByImageId = useAttachmentUploadStore((state) => state.uploadsByImageId);
  const openPrLink = useOpenPrLink(routeThreadRef);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const previewFile = composerFiles.find((file) => file.id === previewFileId);
  const composerContextActions = {
    environmentId,
    cwd: gitCwd ?? undefined,
    projectId: activeProjectId ?? undefined,
    expandImage: (imageId: string) => {
      const preview = buildExpandedImagePreview(
        composerImages,
        imageId,
        copyComposerSnapshotStable,
      );
      if (preview) onExpandImage(preview);
    },
    openFile: setPreviewFileId,
    openMention: (path: string) => useRightPanelStore.getState().openFile(routeThreadRef, path),
    expandVideo: (fileId: string) => {
      const file = composerFiles.find((candidate) => candidate.id === fileId);
      if (!file || !isVideoAttachment(file)) return;
      const localPreview = buildExpandedImagePreview([file], file.id);
      if (localPreview) {
        onExpandImage(localPreview);
        return;
      }
      if (file.uploadedAttachmentId === undefined || file.uploadEnvironmentId !== environmentId) {
        return;
      }
      const persistedPreview = buildAttachmentVideoPreview(environmentId, {
        type: "file",
        id: file.uploadedAttachmentId,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      });
      if (persistedPreview) onExpandImage(persistedPreview);
    },
    openPullRequest: (event: React.MouseEvent<HTMLElement>, url: string) => {
      openPrLink(event, url);
    },
  };
  const composerContextRecords = composerContextRecordsFromDraft({
    terminalContexts: composerTerminalContexts,
    reviewComments: composerReviewComments,
    previewAnnotations: composerPreviewAnnotations,
    threadContexts: composerThreadContexts,
    environmentContexts: composerEnvironmentContexts,
    images: composerImages,
    files: composerFiles,
    uploadsByImageId,
  });
  const needsReattachFileCount = composerFiles.filter(composerFileNeedsReattach).length;
  const fileStagingLimit = fileAttachmentStagingLimit({
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    maxFileAttachmentBytes,
  });
  const fileCapabilityBlockReason = fileAttachmentCapabilityBlockReason(
    {
      files: composerFiles,
      attachmentUploadsCapabilityKnown,
      supportsAttachmentUploads,
      maxFileAttachmentBytes,
    },
    m,
  );
  const attachmentBlockReason =
    (questionAttachmentTarget &&
    !supportsQuestionAttachments &&
    (composerImages.length > 0 || composerFiles.length > 0)
      ? gt("Update this server to send files with question answers")
      : null) ??
    fileCapabilityBlockReason ??
    (supportsAttachmentUploads
      ? needsReattachFileCount > 0
        ? needsReattachFileCount === 1
          ? gt("Attach the interrupted file again or remove it")
          : gt("Attach the interrupted files again or remove them")
        : // A plain send waits for its uploads. Answers and approval redirects need them first.
          questionAttachmentTarget ||
            pendingApprovals.some((approval) => !heldRequestIds.has(approval.requestId))
          ? attachmentUploadBlockReason(
              {
                imageIds: [...composerImages, ...composerFiles].map((attachment) => attachment.id),
                uploadsByImageId,
                environmentId,
              },
              m,
            )
          : null
      : null);
  const composerCollaborators = useComposerDraftCollaborators(composerDraftTarget);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const addComposerDraftImages = useComposerDraftStore((store) => store.addImages);
  const removeComposerDraftImage = useComposerDraftStore((store) => store.removeImage);
  const addComposerDraftFiles = useComposerDraftStore((store) => store.addFiles);
  const removeComposerDraftFile = useComposerDraftStore((store) => store.removeFile);
  const insertComposerDraftTerminalContext = useComposerDraftStore(
    (store) => store.insertTerminalContext,
  );
  const setComposerDraftTerminalContexts = useComposerDraftStore(
    (store) => store.setTerminalContexts,
  );
  const removeComposerDraftPreviewAnnotation = useComposerDraftStore(
    (store) => store.removePreviewAnnotation,
  );
  const removeComposerDraftReviewComment = useComposerDraftStore(
    (store) => store.removeReviewComment,
  );
  const clearComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.clearPersistedAttachments,
  );
  const syncComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.syncPersistedAttachments,
  );
  const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);
  const setComposerDraftReplyTo = useComposerDraftStore((store) => store.setReplyTo);
  const navigate = useNavigate();

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- starts or releases server attachment uploads as upload capability, limits and draft attachments change
  useEffect(() => {
    if (!attachmentUploadsCapabilityKnown) {
      return;
    }
    if (!supportsAttachmentUploads) {
      // Reconnect or version skew can hide upload support; retain hydrated uploads.
      for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss([
        ...composerImages,
        ...composerFiles,
      ])) {
        releaseAttachmentUpload(attachment.id);
      }
      return;
    }
    if (!canOperateThread) return;
    const invalidFiles =
      maxFileAttachmentBytes === null
        ? composerFiles
        : composerFiles.filter((file) => file.sizeBytes > maxFileAttachmentBytes);
    for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss(invalidFiles)) {
      releaseAttachmentUpload(attachment.id);
    }
    const uploadableFiles =
      maxFileAttachmentBytes === null
        ? []
        : composerFiles.filter((file) => file.sizeBytes <= maxFileAttachmentBytes);
    const uploadableAttachments = [...composerImages, ...uploadableFiles];
    for (const attachment of uploadableAttachments) {
      if (attachment.type === "file" && composerFileNeedsReattach(attachment)) {
        continue;
      }
      startAttachmentUpload({
        environmentId,
        image: attachment,
        draftTarget: attachmentDraftTarget,
      });
    }
  }, [
    attachmentUploadsCapabilityKnown,
    attachmentDraftTarget,
    canOperateThread,
    composerFiles,
    composerImages,
    environmentId,
    maxFileAttachmentBytes,
    supportsAttachmentUploads,
  ]);

  const {
    providerInstanceEntries,
    selectedProviderEntry,
    lockedContinuationGroupKey,
    unavailableProviderInstanceId,
    selectedInstanceId,
    selectedProvider,
    selectedProviderModels,
    composerModelOptions,
    selectedModel,
    composerProviderState,
  } = useComposerProviderModel({
    providerStatuses,
    settings,
    activeProjectId,
    threadRef: composerDraftTarget,
    threadModelSelection: activeThreadModelSelection,
    projectModelSelection: activeProjectDefaultModelSelection,
    promptInjectionState: getComposerPromptInjectionState(prompt),
    threadStarted: threadHasStarted(activeThread),
    candidateInstanceIds: [
      activeThread?.runtime?.providerInstanceId,
      activeThreadModelSelection?.instanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId:
      activeThread?.runtime?.providerInstanceId ?? activeThreadModelSelection?.instanceId,
  });
  const noProviderAvailable =
    selectedProviderEntry === undefined && multipleModelSelections === null;
  const providerCatalogPending = noProviderAvailable && !providerCatalogKnown;
  const showProviderUnavailable = noProviderAvailable && !providerCatalogPending;
  const providerSetupInstanceId = noProviderAvailable
    ? (unavailableProviderInstanceId ??
      (lockedProvider === null
        ? providerInstanceEntries.find((entry) => hasProviderSetup(entry.snapshot))?.instanceId
        : undefined))
    : undefined;
  // Called before the derivation below: a hook between it and its uses stops React Compiler
  // from caching the mode options, and the footer then re-renders on every keystroke.
  const managedPolicy = useManagedPolicy(environmentId);
  const { modes: compatibleRuntimeModes, mode: compatibleRuntimeMode } =
    resolveCompatibleRuntimeMode(
      runtimeMode,
      selectedProviderEntry?.snapshot.supportedRuntimeModes,
    );
  // Modes above an administrator's ceiling stay listed, disabled with the reason.
  const compatibleRuntimeModeOptions = resolveRuntimeModeOptions(
    compatibleRuntimeModes,
    managedPolicy,
    m,
  );
  // A thread or draft already above the ceiling would be refused; offer the broadest mode left.
  const runtimeModeCeilingDenial = runtimeModeDenial(managedPolicy, compatibleRuntimeMode, m);
  const runtimeModeCeilingFallback =
    runtimeModeCeilingDenial === undefined
      ? undefined
      : clampManagedRuntimeMode(managedPolicy, compatibleRuntimeMode, compatibleRuntimeModes);

  const providerSendBlockReason = getAntigravitySendBlockReason(
    selectedProviderEntry?.snapshot,
    selectedModel,
    m,
  );
  const sendDisabledReason =
    externalSendDisabledReason ??
    (multipleModelSelections?.length === 0 ? gt("Select at least one model.") : null) ??
    (activePendingProgress
      ? attachmentBlockReason
      : (attachmentBlockReason ??
        runtimeModeCeilingDenial ??
        (multipleModelSelections === null ? providerSendBlockReason : null)));
  const isSendDisabled = sendDisabledReason !== null;
  const selectedProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const selectedProviderSkills = selectedProviderStatus
    ? resolveProviderSkillsForCwd(selectedProviderStatus, gitCwd)
    : NO_PROVIDER_SKILLS;
  const selectedProviderSlashCommands = selectedProviderStatus
    ? resolveProviderSlashCommandsForCwd(selectedProviderStatus, gitCwd)
    : NO_PROVIDER_SLASH_COMMANDS;
  const { refresh: refreshWorkspaceSnapshotOnTyping, scanning: workspaceSkillsScanning } =
    useProviderWorkspaceSnapshotRefresh({
      environmentId,
      gitCwd,
      instanceId: selectedProviderEntry?.instanceId,
    });

  const selectedPromptEffort = composerProviderState.promptEffort;
  const selectedModelOptionsForDispatch = composerProviderState.modelOptionsForDispatch;
  const selectedModelSelection: ModelSelection = createModelSelection(
    selectedInstanceId,
    selectedModel,
    selectedModelOptionsForDispatch,
  );
  const selectedModelForPicker = selectedModel;
  const modelOptionsByInstance = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>();
  for (const entry of providerInstanceEntries) {
    modelOptionsByInstance.set(
      entry.instanceId,
      getAppModelOptionsForInstance(
        settings,
        entry,
        entry.instanceId === selectedInstanceId ? selectedModelForPicker : null,
      ),
    );
  }

  const selectedModelForPickerWithCustomFallback = (() => {
    const currentOptions = modelOptionsByInstance.get(selectedInstanceId) ?? [];
    return currentOptions.some((option) => option.slug === selectedModelForPicker)
      ? selectedModelForPicker
      : (normalizeModelSlug(selectedModelForPicker, selectedProvider) ?? selectedModelForPicker);
  })();

  const [composerCursor, setComposerCursor] = useState(() => {
    const value = isLiteralPendingAnswer ? (activePendingProgress?.customAnswer ?? prompt) : prompt;
    return collapseExpandedComposerCursor(value, value.length, isLiteralPendingAnswer);
  });
  const {
    trigger: composerTrigger,
    setTrigger: setComposerTrigger,
    followCaret: followComposerCaret,
    resolveTrigger: resolveComposerTrigger,
    dismissTrigger: dismissComposerTrigger,
    resetTrigger: resetComposerTrigger,
  } = useComposerTriggerState(() =>
    isLiteralPendingAnswer ? null : detectComposerTrigger(prompt, prompt.length),
  );
  const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<string | null>(null);
  const composerSuggestionId = useId();
  const composerSuggestionListId = `${composerSuggestionId}-${encodeURIComponent(draftId ?? activeThreadId ?? "new")}-suggestions`;
  const promptHistoryPositionRef = useRef<{
    targetKey: string;
    position: ComposerPromptHistoryPosition;
  } | null>(null);
  const [composerHighlightedSearchKey, setComposerHighlightedSearchKey] = useState<string | null>(
    null,
  );
  const [isDragOverComposer, setIsDragOverComposer] = useState(false);
  const [isComposerFooterCompact, setIsComposerFooterCompact] = useState(false);
  const [isComposerPrimaryActionsCompact, setIsComposerPrimaryActionsCompact] = useState(false);
  const [isComposerTelemetryWrapped, setIsComposerTelemetryWrapped] = useState(false);
  const [isComposerModelPickerOpen, setIsComposerModelPickerOpen] = useState(false);
  const [splitArenaDialogOpen, setSplitArenaDialogOpen] = useState(false);
  const [splitArenaInitialPrompt, setSplitArenaInitialPrompt] = useState("");
  const activeArenaThreadRef = activeThreadId
    ? scopeThreadRef(environmentId, activeThreadId)
    : null;
  const arenaSessionsById = useSplitArenaStore((state) => state.sessionsById);
  const activeArenaMembership = findActiveArenaForThread(arenaSessionsById, activeArenaThreadRef);
  const { busyKey: arenaBusyKey, adoptCompetitor: adoptArenaCompetitor } = useSplitArenaActions();
  const isBtwComposer = props.btwMode === true || props.readOnlyBtwLock === true;
  const splitArenaAvailable =
    props.splitArenaContext !== null && props.splitArenaContext !== undefined && !isBtwComposer;
  const openSplitArenaDialog = (seedPrompt?: string) => {
    if (!splitArenaAvailable) return;
    setSplitArenaInitialPrompt(seedPrompt ?? promptRef.current);
    setSplitArenaDialogOpen(true);
  };
  const isMobileViewport = useMediaQuery("max-sm");
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const [composerSubmissionError, setComposerSubmissionError] = useState<string | null>(null);
  const [providerInputSubmissionError, setProviderInputSubmissionError] = useState<string | null>(
    null,
  );
  const [composerMenuAnchor, setComposerMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [hasWrappedPrompt, observeWrappedPrompt] = useComposerMultilinePrompt();
  const hasMultilinePrompt = prompt.includes("\n") || hasWrappedPrompt;
  // A pending question stays expanded: its card moves into the banner dock,
  // so collapsing would leave the surface empty and squashed beneath it.
  const isComposerCollapsedMobile =
    isMobileViewport &&
    !forceExpandedOnMobile &&
    !isComposerFocused &&
    !hasMultilinePrompt &&
    pendingUserInputs.length === 0;

  const composerEditorRef = useRef<ComposerPromptEditorHandle>(null);
  const pasteAsTextShortcutUntilRef = useRef(0);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const composerSurfaceRef = useRef<HTMLDivElement>(null);
  const providerInputRejectedRef = useRef(false);
  const composerSelectLockRef = useRef(false);
  const composerMenuItemsRef = useRef<ComposerCommandItem[]>([]);
  const activeComposerMenuItemRef = useRef<ComposerCommandItem | null>(null);
  const composerBlurFrameRef = useRef<number | null>(null);
  const mobileComposerExpandFrameRef = useRef<number | null>(null);
  const mobileComposerExpandReleaseFrameRef = useRef<number | null>(null);
  const mobileComposerExpandInFlightRef = useRef(false);
  const pendingThreadImportsRef = useRef<Map<string, number>>(new Map());
  const isRevertingCheckpointRef = useRef(isRevertingCheckpoint);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- publishes the committed checkpoint revert flag to a ref read by async handlers
  useLayoutEffect(() => {
    isRevertingCheckpointRef.current = isRevertingCheckpoint;
  });

  const backgroundThread = use(BackgroundThreadContext);
  const hiddenThread = use(HiddenThreadContext);
  const splitPane = useWorkspaceSplitPane();
  const inVisibleSplitPane = splitPane.inSplit && splitPane.paneId !== null;
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- subscribes to keydown, window blur and the desktop paste-as-text event to arm plain-text paste
  useEffect(() => {
    // A background composer listens on its own form, so it never hears the main composer's keys.
    const target: EventTarget | null = backgroundThread ? composerFormRef.current : window;
    if (target === null) return;
    const armPasteAsTextShortcut = () => {
      // Electron's menu action can precede paste; browsers deliver keydown first.
      pasteAsTextShortcutUntilRef.current = Date.now() + 1_000;
    };
    const onKeyDown = (event: Event) => {
      if (
        event instanceof KeyboardEvent &&
        event.target instanceof Node &&
        composerFormRef.current?.contains(event.target) &&
        isPasteAsTextShortcut(event, isMacPlatform(navigator.platform))
      ) {
        armPasteAsTextShortcut();
      }
    };
    const onBlur = () => {
      pasteAsTextShortcutUntilRef.current = 0;
    };
    const onDesktopPasteAsText = () => {
      const activeElement = document.activeElement;
      const blocksPasteToFocus =
        activeElement instanceof Element &&
        activeElement.closest(
          'input, textarea, select, button, a[href], summary, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="button"], [role="menuitem"], [role="option"]',
        ) !== null;
      // A background composer takes no paste-to-focus, so it arms only for its own focus.
      if (
        (activeElement instanceof Node && composerFormRef.current?.contains(activeElement)) ||
        (!blocksPasteToFocus && !backgroundThread)
      ) {
        armPasteAsTextShortcut();
      }
    };
    target.addEventListener(DESKTOP_PASTE_AS_TEXT_EVENT, onDesktopPasteAsText);
    target.addEventListener("keydown", onKeyDown, true);
    // An arm lasts a second, so a background composer can skip the window blur reset.
    if (!backgroundThread) window.addEventListener("blur", onBlur);
    return () => {
      target.removeEventListener(DESKTOP_PASTE_AS_TEXT_EVENT, onDesktopPasteAsText);
      target.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [backgroundThread]);

  const composerSendState = deriveComposerSendState({
    prompt,
    imageCount: composerImages.length + composerFiles.length,
    existingAttachmentCount: editingQueuedAttachments?.length ?? 0,
    terminalContexts: composerTerminalContexts,
    elementContextCount:
      composerPreviewAnnotations.length +
      composerReviewComments.length +
      composerThreadContexts.length +
      composerEnvironmentContexts.length,
  });
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const [slashSkillsExpanded, setSlashSkillsExpanded] = useState(false);
  if (composerTriggerKind !== "slash-command" && slashSkillsExpanded) {
    setSlashSkillsExpanded(false);
  }
  const compactSlashCommandAvailable =
    composerTrigger?.kind === "slash-command" &&
    prompt.slice(0, composerTrigger.rangeStart).trim() === "" &&
    !compactThreadUnavailable &&
    prompt.slice(composerTrigger.rangeEnd).trim() === "" &&
    composerImages.length + composerFiles.length === 0 &&
    composerDraft.persistedAttachments.length === 0 &&
    composerTerminalContexts.length === 0 &&
    composerPreviewAnnotations.length === 0 &&
    composerReviewComments.length === 0;
  const linkedEnvironments = useLinkedEnvironments(environmentId);
  const {
    items: composerMenuItems,
    isLoading: isComposerMenuLoading,
    emptyState: composerMenuEmptyState,
  } = useComposerMenuItems({
    prompt,
    composerTrigger,
    environmentId,
    linkedEnvironments,
    gitCwd,
    activeThreadId,
    pullRequestProjectId,
    pullRequestRepository,
    threadPullRequests,
    sideChatAvailable: props.sideChatAvailable === true,
    sideChatOffered: props.sideChatOffered ?? props.sideChatAvailable === true,
    sideChatDisabledReason: props.sideChatDisabledReason ?? null,
    freshSessionAvailable: props.onFreshSession !== undefined,
    compactSlashCommandAvailable,
    selectedProvider,
    selectedProviderDisplayName: selectedProviderEntry?.displayName,
    selectedProviderSkills,
    selectedProviderSlashCommands,
    showSkillsInSlashMenu: settings.showSkillsInSlashMenu,
    slashSkillsExpanded,
    workspaceSkillsScanning,
    questionAttachmentTarget,
    modelMentions: { instanceEntries: providerInstanceEntries, modelOptionsByInstance },
  });

  const composerMenuOpen = Boolean(composerTrigger);
  const composerMenuSearchKey = composerTrigger
    ? `${composerSuggestionListId}:${selectedProviderEntry?.instanceId ?? selectedProvider}:${gitCwd ?? ""}:${composerTrigger.kind}:${composerTrigger.query.trim().toLowerCase()}`
    : null;
  const activeComposerMenuItemId = resolveComposerMenuActiveItemId({
    items: composerMenuItems,
    highlightedItemId: composerHighlightedItemId,
    currentSearchKey: composerMenuSearchKey,
    highlightedSearchKey: composerHighlightedSearchKey,
  });
  const activeComposerMenuItem =
    composerMenuItems.find((item) => item.id === activeComposerMenuItemId) ?? null;

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- publishes committed composer menu state to refs read by editor key handlers
  useLayoutEffect(() => {
    composerMenuItemsRef.current = composerMenuItems;
    activeComposerMenuItemRef.current = activeComposerMenuItem;
  });

  const isComposerApprovalState = activePendingApproval !== null;
  // Normal follow-ups during an active run always queue without interrupting (preventing
  // legacy persisted `"steer"` settings from hijacking plain Enter). Only declining visible
  // pending approvals redirects the waiting turn directly.
  const hasVisiblePendingApproval = pendingApprovals.some(
    (approval) => !heldRequestIds.has(approval.requestId),
  );
  const followUpBehavior: "queue" | "steer" = hasVisiblePendingApproval ? "steer" : "queue";
  const composerSuggestionsVisible = composerMenuOpen;
  const composerSuggestionListVisible = composerSuggestionsVisible && composerMenuItems.length > 0;
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const isChoiceOnlyPendingQuestion =
    activePendingProgress?.activeQuestion?.allowCustomAnswer === false;
  const visiblePendingApprovalCount = pendingApprovals.filter(
    (approval) => !heldRequestIds.has(approval.requestId),
  ).length;
  const isChiefWorkspace = isChiefWorkspaceProp ?? isChiefWorkspaceCwd(gitCwd);
  const chiefWorkspaceMode =
    isChiefWorkspace && !isBtwComposer
      ? { secretaryName: extractChiefSecretaryName(projectName) }
      : undefined;
  const handleEffectiveRuntimeModeChange = (mode: RuntimeMode) => {
    if (chiefWorkspaceMode) return;
    if (props.btwParentRuntimeModeCeiling) {
      handleRuntimeModeChange(
        resolveBtwRuntimeMode(props.btwParentRuntimeModeCeiling, { requestedRuntimeMode: mode }),
      );
      return;
    }
    handleRuntimeModeChange(mode);
  };
  const showComposerApprovalCard =
    activePendingApproval !== null && onRespondToApproval !== undefined;
  const activePendingApprovalExtremeRisk =
    activePendingApproval !== null &&
    explainApprovalOperation({
      detail: activePendingApproval.detail,
      reason: activePendingApproval.reason,
      requestKind: activePendingApproval.requestKind,
      appName: activePendingApproval.appName,
      isChiefWorkspace,
    }).level === "danger";
  const showComposerTopDrawer = pendingUserInputs.length > 0 || showComposerApprovalCard;
  const showCollapsedMobilePromptRow = isComposerCollapsedMobile;
  const showComposerAttachAction =
    fileStagingLimit !== null &&
    (!activePendingProgress ||
      (supportsQuestionAttachments &&
        activePendingProgress.activeQuestion?.allowCustomAnswer !== false));
  const composerFooterHasWideActions = activePendingProgress !== null;

  const editPromptFromTraits = (edit: (prompt: string) => string) => {
    const currentPrompt = getComposerDraft(composerDraftTarget)?.prompt ?? "";
    const nextPrompt = edit(currentPrompt);
    if (nextPrompt === currentPrompt) return;
    if (nextPrompt === promptRef.current) {
      scheduleComposerFocus();
      return;
    }
    promptRef.current = nextPrompt;
    setComposerDraftPrompt(composerDraftTarget, nextPrompt);
    const nextCursor = collapseExpandedComposerCursor(nextPrompt, nextPrompt.length);
    setComposerCursor(nextCursor);
    setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
    scheduleComposerFocus();
  };
  const editPromptFromTraitsStable = useStableCallback(editPromptFromTraits);
  const promptUltrathink = readPromptUltrathink(prompt);

  const [inlineRestingControlsHost, setInlineRestingControlsHost] = useState<HTMLDivElement | null>(
    null,
  );
  const {
    controlsRef: restingComposerControlsRef,
    attachControls: attachRestingComposerControls,
    hiddenBlockCount: restingControlsHiddenBlockCount,
    iconOnlyBlockCount: restingControlsIconOnlyBlockCount,
    controlsVisible: restingControlsVisible,
  } = useRestingComposerControlsLayout(inlineRestingControlsHost);
  const {
    attachControls: attachExpandedComposerControls,
    hiddenBlockCount: expandedControlsHiddenBlockCount,
    iconOnlyBlockCount: expandedControlsIconOnlyBlockCount,
  } = useRestingComposerControlsLayout(null, true);
  const pendingPrimaryAction = activePendingProgress
    ? {
        questionIndex: activePendingProgress.questionIndex,
        isLastQuestion: activePendingProgress.isLastQuestion,
        canAdvance:
          activePendingProgress.canAdvance &&
          !attachmentBlockReason &&
          !(questionPreparations[attachmentTargetKey] ?? 0),
        isResponding: activePendingIsResponding,
        isComplete: Boolean(activePendingResolvedAnswers),
      }
    : null;
  const hasMessageToSend = composerSendState.hasSendableContent || messageHasPreparingImages;
  const showResumeAction =
    canResume &&
    !composerDraftHasUserContent(composerDraft) &&
    !messageHasPreparingImages &&
    !isEditingQueuedMessage;
  const collapsedComposerPrimaryActionDisabled =
    phase === "running" ||
    isSendBusy ||
    composerSendHeld ||
    isSendDisabled ||
    noProviderAvailable ||
    projectSelectionRequired ||
    environmentUnavailable !== null ||
    (!hasMessageToSend && !showResumeAction);
  const collapsedComposerPrimaryActionLabel = composerSendHeld
    ? gt("Sending when ready")
    : showResumeAction
      ? gt("Resume thread")
      : props.resumeCompactionTokens !== null && !props.keepFullHistory
        ? gt("Open composer to compact and send")
        : gt("Send message");
  const showMobilePendingAnswerActions = false;

  const setPrompt = (nextPrompt: string) => {
    setComposerDraftPrompt(composerDraftTarget, nextPrompt);
  };

  const addComposerImage = (image: ComposerImageAttachment) =>
    addComposerDraftImages(attachmentDraftTarget, [image]);

  const addComposerImagesToDraft = (images: ComposerImageAttachment[]) =>
    addComposerDraftImages(attachmentDraftTarget, images);

  const addComposerFilesToDraft = (files: ComposerFileAttachment[]) =>
    addComposerDraftFiles(attachmentDraftTarget, files, {
      appendReference: questionAttachmentTarget === null,
    });

  const removeComposerImageFromDraft = (imageId: string) => {
    if (questionAttachmentTarget && activePendingIsResponding) return;
    releaseAttachmentUpload(imageId);
    removeComposerDraftImage(attachmentDraftTarget, imageId);
  };

  const removeComposerFileFromDraft = (fileId: string) => {
    if (questionAttachmentTarget && activePendingIsResponding) return;
    // Hydrated uploads use persisted attachment ids, not queue keys.
    const file = composerFilesRef.current.find((candidate) => candidate.id === fileId);
    if (file) {
      releaseDraftAttachment(file);
    } else {
      releaseAttachmentUpload(fileId);
    }
    removeComposerDraftFile(attachmentDraftTarget, fileId);
  };

  const addComposerDraftReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const addComposerDraftPreviewAnnotation = useComposerDraftStore(
    (store) => store.addPreviewAnnotation,
  );
  const addComposerDraftThreadContexts = useComposerDraftStore((store) => store.addThreadContexts);
  const setComposerDraftThreadContexts = useComposerDraftStore((store) => store.setThreadContexts);
  const addComposerDraftEnvironmentContexts = useComposerDraftStore(
    (store) => store.addEnvironmentContexts,
  );
  const setComposerDraftEnvironmentContexts = useComposerDraftStore(
    (store) => store.setEnvironmentContexts,
  );
  const buildContextClipboardFragment = (contextIds: ReadonlyArray<string>): string | null => {
    const wanted = new Set(contextIds);
    const copiedFiles = new Map<string, File>();
    for (const annotation of composerPreviewAnnotations) {
      if (
        wanted.has(previewAnnotationContextId(annotation.id)) &&
        composerImages.some((image) => image.id === annotation.id)
      ) {
        wanted.add(toKindScopedComposerContextId("image", annotation.id));
      }
    }
    const records: ComposerContextRecord[] = [
      ...composerTerminalContexts
        .filter((c) => wanted.has(terminalContextReference(c).contextId))
        .map(terminalContextRecord),
      ...composerThreadContexts.filter((record) => wanted.has(record.contextId)),
      ...composerEnvironmentContexts.filter((record) => wanted.has(record.contextId)),
      ...composerReviewComments
        .filter((c) => wanted.has(reviewCommentContextId(c.id)))
        .map(reviewCommentContextRecord),
      ...composerPreviewAnnotations
        .filter((a) => wanted.has(previewAnnotationContextId(a.id)))
        .map((annotation) =>
          previewAnnotationContextRecord(annotation, {
            screenshotContextId: composerImages.some((image) => image.id === annotation.id)
              ? annotation.id
              : undefined,
          }),
        ),
      ...[...composerImages, ...composerFiles]
        .filter((attachment) =>
          wanted.has(toKindScopedComposerContextId(attachment.type, attachment.id)),
        )
        .flatMap((attachment) => {
          const record =
            uploadedAttachmentContextRecord(attachment, uploadsByImageId[attachment.id]) ??
            (attachment.file
              ? attachmentContextRecord({ attachment, attachmentId: attachment.id })
              : null);
          if (!record) return [];
          if (attachment.file) copiedFiles.set(record.attachmentId, attachment.file);
          return [
            record.kind === "image" && attachment.type === "image" && attachment.source
              ? { ...record, source: attachment.source }
              : record,
          ];
        }),
    ];
    if (records.length === 0) return null;
    const fragment = encodeComposerContextFragment({
      version: 1,
      source: { environmentId, ...(activeThread ? { threadId: activeThread.id } : {}) },
      records,
    });
    if (fragment) rememberCopiedComposerAttachments(environmentId, copiedFiles);
    return fragment;
  };
  const copyComposerSnapshot = async (imageId: string) => {
    const image = composerImages.find((candidate) => candidate.id === imageId);
    if (!image) throw new Error(gt("Snapshot is no longer available."));
    const contextId = toKindScopedComposerContextId("image", image.id);
    const fragment = buildContextClipboardFragment([contextId]);
    if (!fragment || !image.previewUrl) throw new Error(gt("The snapshot is not ready to copy."));
    await copySnapshot(
      image.previewUrl,
      formatComposerContextReference({ kind: "image", contextId, label: image.name }),
      fragment,
    );
  };
  const copyComposerSnapshotStable = useStableCallback(copyComposerSnapshot);
  const buildContextClipboardFragmentStable = useStableCallback(buildContextClipboardFragment);
  const {
    loadThreadTranscript,
    countReservedAttachments,
    countReservedAttachmentsStable,
    importContextRecords,
    importContextFragment,
    importContextFragmentStable,
  } = useComposerContextImport({
    environmentId,
    linkedEnvironments,
    activeThread,
    activeThreadId,
    composerDraftTarget,
    attachmentDraftTarget,
    attachmentTargetKey,
    attachmentTargetKeyRef,
    questionAttachmentTarget,
    pendingUserInputs,
    composerContextRecords,
    composerImages,
    composerFilesRef,
    promptRef,
    pendingThreadImportsRef,
    addComposerFilesToDraft,
  });

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- keeps the shared prompt ref in step with the committed draft prompt for imperative handlers
  useEffect(() => {
    if (isLiteralPendingAnswer) return;
    promptRef.current = prompt;
  }, [isLiteralPendingAnswer, prompt, promptRef]);
  const [cursorClampedFor, setCursorClampedFor] = useState({ prompt, isLiteralPendingAnswer });
  if (
    cursorClampedFor.prompt !== prompt ||
    cursorClampedFor.isLiteralPendingAnswer !== isLiteralPendingAnswer
  ) {
    setCursorClampedFor({ prompt, isLiteralPendingAnswer });
    if (!isLiteralPendingAnswer) {
      setComposerCursor((existing) => clampCollapsedComposerCursor(prompt, existing));
    }
  }

  if (composerSubmissionError !== null) {
    const nextError = getComposerPromptLengthValidationMessage(prompt, m);
    if (nextError !== composerSubmissionError) {
      setComposerSubmissionError(nextError);
    }
  }

  const providerInputInputs = [
    composerPreviewAnnotations,
    composerReviewComments,
    composerTerminalContexts,
    prompt,
    selectedModel,
    selectedPromptEffort,
    selectedProvider,
  ] as const;
  const [providerInputValidatedFor, setProviderInputValidatedFor] = useState(providerInputInputs);
  if (providerInputInputs.some((value, index) => value !== providerInputValidatedFor[index])) {
    setProviderInputValidatedFor(providerInputInputs);
    setProviderInputSubmissionError(null);
  }

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- keeps the shared images ref in step with committed draft images for async handlers
  useEffect(() => {
    composerImagesRef.current = composerImages;
  }, [composerImages, composerImagesRef]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- keeps the shared files ref in step with committed draft files for async handlers
  useEffect(() => {
    composerFilesRef.current = composerFiles;
  }, [composerFiles, composerFilesRef]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- keeps the shared terminal contexts ref in step with committed draft contexts for async handlers
  useEffect(() => {
    composerTerminalContextsRef.current = composerTerminalContexts;
  }, [composerTerminalContexts, composerTerminalContextsRef]);

  const resolvedHighlightedItemId = composerMenuOpen ? activeComposerMenuItemId : null;
  const resolvedHighlightedSearchKey = composerMenuOpen ? composerMenuSearchKey : null;
  if (composerHighlightedItemId !== resolvedHighlightedItemId) {
    setComposerHighlightedItemId(resolvedHighlightedItemId);
  }
  if (composerHighlightedSearchKey !== resolvedHighlightedSearchKey) {
    setComposerHighlightedSearchKey(resolvedHighlightedSearchKey);
  }

  const lastSyncedPendingInputRef = useRef<{
    requestId: string | null;
    questionId: string | null;
  } | null>(null);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- moves the prompt ref and caret to the end when the pending question or its answer changes externally
  useEffect(() => {
    const nextCustomAnswer = activePendingProgress?.customAnswer;
    if (typeof nextCustomAnswer !== "string") {
      if (lastSyncedPendingInputRef.current !== null) {
        promptRef.current = prompt;
        const { cursor, trigger } = composerStateAtPromptEnd(prompt);
        setComposerCursor(cursor);
        resetComposerTrigger(trigger);
      }
      lastSyncedPendingInputRef.current = null;
      return;
    }

    const nextRequestId = activePendingUserInput?.requestId ?? null;
    const nextQuestionId = activePendingProgress?.activeQuestion?.id ?? null;
    const questionChanged =
      lastSyncedPendingInputRef.current?.requestId !== nextRequestId ||
      lastSyncedPendingInputRef.current?.questionId !== nextQuestionId;
    const textChangedExternally = promptRef.current !== nextCustomAnswer;

    lastSyncedPendingInputRef.current = {
      requestId: nextRequestId,
      questionId: nextQuestionId,
    };

    if (!questionChanged && !textChangedExternally) {
      return;
    }

    promptRef.current = nextCustomAnswer;
    const { cursor, trigger } = composerStateAtPromptEnd(nextCustomAnswer, isLiteralPendingAnswer);
    setComposerCursor(cursor);
    resetComposerTrigger(trigger);
    setComposerHighlightedItemId(null);
  }, [
    activePendingProgress?.customAnswer,
    activePendingProgress?.activeQuestion?.id,
    isLiteralPendingAnswer,
    activePendingUserInput?.requestId,
    prompt,
    promptRef,
    resetComposerTrigger,
  ]);

  const composerSessionKey = `${draftId ?? ""}:${activeThreadId ?? ""}:${isLiteralPendingAnswer}`;
  const [shownComposerSessionKey, setShownComposerSessionKey] = useState(composerSessionKey);
  if (shownComposerSessionKey !== composerSessionKey) {
    setShownComposerSessionKey(composerSessionKey);
    setComposerHighlightedItemId(null);
    setComposerHighlightedSearchKey(null);
    setComposerSubmissionError(null);
    setProviderInputSubmissionError(null);
    const pendingAnswer = activePendingProgress?.customAnswer;
    const { cursor, trigger } = composerStateAtPromptEnd(
      typeof pendingAnswer === "string" ? pendingAnswer : prompt,
      isLiteralPendingAnswer,
    );
    setComposerCursor(cursor);
    resetComposerTrigger(trigger);
    setIsDragOverComposer(false);
  }

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- observes composer form resizes to switch the footer and primary actions between compact layouts
  useLayoutEffect(() => {
    const composerForm = composerFormRef.current;
    if (!composerForm) return;
    const measureCompactLayouts = () => {
      const composerFormWidth = composerForm.clientWidth;
      const options = { hasWideActions: composerFooterHasWideActions };
      setIsComposerFooterCompact(shouldUseCompactComposerFooter(composerFormWidth));
      setIsComposerPrimaryActionsCompact(
        shouldUseCompactComposerFooter(composerFormWidth, options) &&
          shouldUseCompactComposerPrimaryActions(composerFormWidth, options),
      );
      setIsComposerTelemetryWrapped(shouldWrapComposerTelemetryRow(composerFormWidth));
    };

    measureCompactLayouts();
    return observeResize(composerForm, measureCompactLayouts);
  }, [composerFooterHasWideActions]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- reads draft images as data URLs and persists them to the draft store, dropping stale results on cleanup
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (composerImages.length === 0) {
        clearComposerDraftPersistedAttachments(attachmentDraftTarget);
        return;
      }
      const getPersistedAttachmentsForThread = () =>
        getComposerDraft(attachmentDraftTarget)?.persistedAttachments ?? [];
      try {
        const currentPersistedAttachments = getPersistedAttachmentsForThread();
        const serialized = await serializeComposerImages(
          composerImages,
          currentPersistedAttachments,
        );
        if (cancelled) return;
        syncComposerDraftPersistedAttachments(attachmentDraftTarget, serialized);
      } catch {
        const currentImageIds = new Set(composerImages.map((image) => image.id));
        const fallbackPersistedAttachments = getPersistedAttachmentsForThread();
        const fallbackPersistedIds: Array<string> = [];
        for (const attachment of fallbackPersistedAttachments) {
          if (currentImageIds.has(attachment.id)) {
            fallbackPersistedIds.push(attachment.id);
          }
        }
        const fallbackPersistedIdSet = new Set(fallbackPersistedIds);
        const fallbackAttachments = fallbackPersistedAttachments.filter((attachment) =>
          fallbackPersistedIdSet.has(attachment.id),
        );
        if (cancelled) return;
        syncComposerDraftPersistedAttachments(attachmentDraftTarget, fallbackAttachments);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    attachmentDraftTarget,
    clearComposerDraftPersistedAttachments,
    composerImages,
    getComposerDraft,
    syncComposerDraftPersistedAttachments,
  ]);

  const retainedContextPayloads = useRetainedContextPayloads(composerDraftTargetKey);

  const onPromptChange = (
    nextPrompt: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    contextIds: string[],
    textChanged: boolean,
  ) => {
    refreshWorkspaceSnapshotOnTyping();
    const trigger = cursorAdjacentToMention
      ? null
      : detectComposerTrigger(nextPrompt, expandedCursor);
    const updateTrigger = textChanged ? setComposerTrigger : followComposerCaret;
    if (activePendingProgress?.activeQuestion && pendingUserInputs.length > 0) {
      if (activePendingProgress.activeQuestion.allowCustomAnswer === false) return;
      setComposerCursor(nextCursor);
      updateTrigger(trigger);
      onChangeActivePendingUserInputCustomAnswer(
        activePendingProgress.activeQuestion.id,
        nextPrompt,
        nextCursor,
        expandedCursor,
        cursorAdjacentToMention,
      );
      return;
    }
    onTypingGuardDraftChange();
    promptRef.current = nextPrompt;
    setPrompt(nextPrompt);
    if (promptHistoryPositionRef.current?.position.recalled !== nextPrompt) {
      promptHistoryPositionRef.current = null;
    }
    const referenced = new Set(contextIds);
    const retained = retainedContextPayloads;

    const liveTerminalIds = new Set<string>(
      composerTerminalContexts.map((context) => terminalContextReference(context).contextId),
    );
    const restoredTerminals = [...referenced].flatMap((contextId) => {
      if (liveTerminalIds.has(contextId)) return [];
      const context = retained.terminals.get(contextId);
      return context ? [context] : [];
    });
    const nextTerminals = [
      ...composerTerminalContexts.filter((context) =>
        referenced.has(terminalContextReference(context).contextId),
      ),
      ...restoredTerminals,
    ];
    for (const context of composerTerminalContexts) {
      const contextId = terminalContextReference(context).contextId;
      if (!referenced.has(contextId)) retained.terminals.set(contextId, context);
    }
    if (nextTerminals.length !== composerTerminalContexts.length || restoredTerminals.length > 0) {
      setComposerDraftTerminalContexts(composerDraftTarget, nextTerminals);
    }

    const liveThreadIds = new Set<string>(composerThreadContexts.map((record) => record.contextId));
    const restoredThreads = [...referenced].flatMap((contextId) => {
      if (liveThreadIds.has(contextId)) return [];
      const record = retained.threads.get(contextId);
      return record ? [record] : [];
    });
    const nextThreads = [
      ...composerThreadContexts.filter((record) => referenced.has(record.contextId)),
      ...restoredThreads,
    ];
    for (const record of composerThreadContexts) {
      if (!referenced.has(record.contextId)) retained.threads.set(record.contextId, record);
    }
    if (nextThreads.length !== composerThreadContexts.length || restoredThreads.length > 0) {
      setComposerDraftThreadContexts(composerDraftTarget, nextThreads);
    }

    const liveEnvironmentIds = new Set<string>(
      composerEnvironmentContexts.map((record) => record.contextId),
    );
    const restoredEnvironments = [...referenced].flatMap((contextId) => {
      if (liveEnvironmentIds.has(contextId)) return [];
      const record = retained.environments.get(contextId);
      return record ? [record] : [];
    });
    const nextEnvironments = [
      ...composerEnvironmentContexts.filter((record) => referenced.has(record.contextId)),
      ...restoredEnvironments,
    ];
    for (const record of composerEnvironmentContexts) {
      if (!referenced.has(record.contextId)) retained.environments.set(record.contextId, record);
    }
    if (
      nextEnvironments.length !== composerEnvironmentContexts.length ||
      restoredEnvironments.length > 0
    ) {
      setComposerDraftEnvironmentContexts(composerDraftTarget, nextEnvironments);
    }

    for (const comment of composerReviewComments) {
      const contextId = reviewCommentContextId(comment.id);
      if (!referenced.has(contextId)) {
        retained.reviewComments.set(contextId, comment);
        removeComposerDraftReviewComment(composerDraftTarget, comment.id);
      }
    }
    const liveReviewIds = new Set<string>(
      composerReviewComments.map((comment) => reviewCommentContextId(comment.id)),
    );
    for (const contextId of referenced) {
      if (liveReviewIds.has(contextId)) continue;
      const comment = retained.reviewComments.get(contextId);
      if (comment) {
        addComposerDraftReviewComment(composerDraftTarget, comment, { appendReference: false });
      }
    }

    const attachmentChanges = reconcileAttachmentContextReferences({
      referencedContextIds: referenced,
      files: composerFiles,
      images: composerImages,
      previewAnnotations: composerPreviewAnnotations,
      retained: retainedContextPayloads,
    });
    for (const annotationId of attachmentChanges.annotationIdsToRemove) {
      removeComposerDraftPreviewAnnotation(composerDraftTarget, annotationId);
    }
    for (const restored of attachmentChanges.annotationsToRestore) {
      if (restored.image) addComposerDraftImages(attachmentDraftTarget, [restored.image]);
      addComposerDraftPreviewAnnotation(composerDraftTarget, restored.annotation, {
        appendReference: false,
      });
    }
    for (const fileId of attachmentChanges.filesToRemove) {
      removeComposerDraftFile(attachmentDraftTarget, fileId);
    }
    if (attachmentChanges.filesToRestore.length > 0) {
      addComposerDraftFiles(attachmentDraftTarget, attachmentChanges.filesToRestore);
    }
    setComposerCursor(nextCursor);
    updateTrigger(trigger);
  };
  const onPromptChangeStable = useStableCallback(onPromptChange);

  const applyPromptReplacement = (
    rangeStart: number,
    rangeEnd: number,
    replacement: string,
    options?: {
      expectedText?: string;
      expandedCursorAfterReplace?: number;
      focusEditorAfterReplace?: boolean;
      citationComment?: {
        start: number;
        sourceAnchor: AssistantCitationSourceAnchor;
        insertedSpaces: ComposerCitationCommentRequest["insertedSpaces"];
      };
    },
  ): boolean => {
    if (
      activePendingUserInput &&
      activePendingProgress?.activeQuestion?.allowCustomAnswer === false
    ) {
      return false;
    }
    const currentText = promptRef.current;
    const safeStart = Math.max(0, Math.min(currentText.length, rangeStart));
    const safeEnd = Math.max(safeStart, Math.min(currentText.length, rangeEnd));
    if (
      options?.expectedText !== undefined &&
      currentText.slice(safeStart, safeEnd) !== options.expectedText
    ) {
      return false;
    }
    const next = replaceTextRange(promptRef.current, rangeStart, rangeEnd, replacement);
    const nextCursor = collapseExpandedComposerCursor(
      next.text,
      options?.expandedCursorAfterReplace ?? next.cursor,
      isLiteralPendingAnswer,
    );
    const nextExpandedCursor = expandCollapsedComposerCursor(
      next.text,
      nextCursor,
      isLiteralPendingAnswer,
    );
    if (options?.citationComment) {
      composerEditorRef.current?.requestCitationComment({
        previousValue: currentText,
        value: next.text,
        citationStart: options.citationComment.start,
        sourceAnchor: options.citationComment.sourceAnchor,
        insertedSpaces: options.citationComment.insertedSpaces,
      });
    }
    promptRef.current = next.text;
    const activePendingQuestion = activePendingProgress?.activeQuestion;
    if (activePendingQuestion && activePendingUserInput) {
      onChangeActivePendingUserInputCustomAnswer(
        activePendingQuestion.id,
        next.text,
        nextCursor,
        nextExpandedCursor,
        isLiteralPendingAnswer,
      );
    } else {
      setPrompt(next.text);
      onTypingGuardDraftChange();
    }
    setComposerCursor(nextCursor);
    setComposerTrigger(
      isLiteralPendingAnswer ? null : detectComposerTrigger(next.text, nextExpandedCursor),
    );
    if (options?.focusEditorAfterReplace !== false) {
      window.requestAnimationFrame(() => {
        if (promptRef.current !== next.text) return;
        composerEditorRef.current?.focusAt(nextCursor);
      });
    }
    return true;
  };
  const applyPromptReplacementStable = useStableCallback(applyPromptReplacement);

  const readComposerSnapshot = (): {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  } => {
    const editorSnapshot = composerEditorRef.current?.readSnapshot();
    if (editorSnapshot) {
      return editorSnapshot;
    }
    return {
      value: promptRef.current,
      cursor: composerCursor,
      expandedCursor: expandCollapsedComposerCursor(
        promptRef.current,
        composerCursor,
        isLiteralPendingAnswer,
      ),
      contextIds: isLiteralPendingAnswer ? [] : collectInlineContextIds(promptRef.current),
    };
  };
  const readComposerSnapshotStable = useStableCallback(readComposerSnapshot);

  const dictationDisabled =
    !canOperateThread ||
    environmentUnavailable !== null ||
    projectSelectionRequired ||
    isComposerApprovalState ||
    activePendingIsResponding ||
    activePendingProgress?.activeQuestion?.allowCustomAnswer === false;
  const speechInput = useEnvironmentSpeechInput({
    environmentId,
    projectId: activeProjectId,
    projectName,
    ownerKey: questionAttachmentTarget ?? composerDraftTargetKey,
    disabled: dictationDisabled,
    label: activeThread?.title ?? null,
    presented: !hiddenThread,
    // A question's answer lives only in this composer, so only the thread draft outlives it.
    persistentDraft: questionAttachmentTarget
      ? undefined
      : {
          readStoredText: () => readComposerDraftPrompt(composerDraftTarget),
          commitStoredText: (text) => {
            const live = resolveLiveComposerDraftTarget(composerDraftTarget);
            if (live !== null) setComposerDraftPrompt(live, text);
          },
          // The route, not the draft target: a queued-message edit has a draft id but no route.
          open: () =>
            void (routeKind === "draft" && typeof composerDraftTarget === "string"
              ? navigate({
                  to: "/draft/$draftId",
                  params: buildDraftThreadRouteParams(composerDraftTarget),
                })
              : navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(routeThreadRef),
                })),
        },
    readDraft: () => {
      const snapshot = readComposerSnapshot();
      return {
        text: snapshot.value,
        selection: composerEditorRef.current?.readSelectionRange() ?? {
          start: snapshot.expandedCursor,
          end: snapshot.expandedCursor,
        },
      };
    },
    commitDraft: (text, selection) => {
      const snapshot = readComposerSnapshot();
      const applied = applyPromptReplacement(0, snapshot.value.length, text, {
        expectedText: snapshot.value,
        focusEditorAfterReplace: false,
      });
      if (!applied) return;
      const cursor = collapseExpandedComposerCursor(text, selection.start, isLiteralPendingAnswer);
      setComposerCursor(cursor);
      window.requestAnimationFrame(() => composerEditorRef.current?.focusAt(cursor));
    },
  });
  const { blocksSubmission: voiceInputActive, submitAfterDictation } = speechInput;
  // A compact footer gives the dictation capsule the whole row beside the send button.
  const dictationTakesFooter = isComposerFooterCompact && speechInput.state.phase !== "idle";
  const submissionTarget = activePendingProgress ? "pending-user-input" : "provider-turn";
  const submissionBlocked = isComposerSubmissionBlocked({
    submissionTarget,
    noProviderAvailable,
    sendDisabledReason,
    attachmentBlockReason,
    environmentUnavailable: environmentUnavailable !== null,
  });
  const submitAfterPreparingImages = useSubmitAfterPreparingImages(
    attachmentTargetKey,
    submissionBlocked,
  );
  // The pending Submit button follows the answer's own blockers, matching submitComposer.
  const primaryActionSendDisabledReason =
    (activePendingProgress ? attachmentBlockReason : sendDisabledReason) ??
    (speechInput.preparing ? gt("Preparing voice input") : null);
  const primaryActionEnvironmentUnavailable =
    environmentUnavailable !== null ||
    (!activePendingProgress && (noProviderAvailable || projectSelectionRequired));
  const dictationShortcutLabel = useDictationShortcut({
    keybindings,
    speech: speechInput,
    disabled: dictationDisabled,
    terminalOpen,
    modelPickerOpen: isComposerModelPickerOpen,
    ...(backgroundThread ? { targetRef: composerFormRef } : {}),
  });

  const resolveActiveComposerTrigger = (): {
    snapshot: { value: string; cursor: number; expandedCursor: number };
    trigger: ComposerTrigger | null;
  } => {
    const snapshot = readComposerSnapshot();
    return {
      snapshot,
      trigger: isLiteralPendingAnswer
        ? null
        : resolveComposerTrigger(detectComposerTrigger(snapshot.value, snapshot.expandedCursor)),
    };
  };

  const { onUsageLimitsCommand } = props;
  const onSelectComposerItem = (item: ComposerCommandItem) => {
    if (composerSelectLockRef.current) return;
    composerSelectLockRef.current = true;
    window.requestAnimationFrame(() => {
      composerSelectLockRef.current = false;
    });
    const { snapshot, trigger } = resolveActiveComposerTrigger();
    if (!trigger) return;
    if (item.type === "skill-group-toggle") {
      setSlashSkillsExpanded((expanded) => !expanded);
      setComposerHighlightedItemId(item.id);
      setComposerHighlightedSearchKey(composerMenuSearchKey);
      return;
    }
    if (item.type === "path") {
      if (!isPathSuggestionCurrent(item.searchTarget, trigger, environmentId, gitCwd)) return;
      const replacement = `${serializeComposerFileLink(item.path)} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "slash-command") {
      if (item.command === "compact") {
        if (!compactSlashCommandAvailable) {
          const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
            expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          });
          if (applied) setComposerHighlightedItemId(null);
          toastManager.add({
            type: "warning",
            title: gt("Nothing to compact yet"),
            description: gt("Send a message first before compacting context with /compact."),
          });
          return;
        }
        const replacement = "/compact ";
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        const applied = applyPromptReplacement(
          trigger.rangeStart,
          replacementRangeEnd,
          replacement,
          { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
        );
        if (applied) setComposerHighlightedItemId(null);
        return;
      }
      if (item.command === "plan") {
        const replacement = "/plan ";
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        const applied = applyPromptReplacement(
          trigger.rangeStart,
          replacementRangeEnd,
          replacement,
          { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
        );
        if (applied) setComposerHighlightedItemId(null);
        return;
      }
      if (item.command === "clear") {
        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
        });
        if (applied) {
          setComposerHighlightedItemId(null);
          props.onFreshSession?.();
        }
        return;
      }
      if (item.command === "side" || item.command === "btw") {
        if (props.sideChatDisabledReason) return;
        const replacement = `/${item.command} `;
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        const applied = applyPromptReplacement(
          trigger.rangeStart,
          replacementRangeEnd,
          replacement,
          { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
        );
        if (applied) setComposerHighlightedItemId(null);
        return;
      }
      if (item.command === "browser") {
        const replacement =
          item.browserDispatchMode === "ego-skill"
            ? `$${item.egoBrowserSkillName ?? "ego-browser"} `
            : item.browserDispatchMode === "ego-command"
              ? `/${item.egoBrowserSkillName ?? "ego-browser"} `
              : "/browser ";
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        const applied = applyPromptReplacement(
          trigger.rangeStart,
          replacementRangeEnd,
          replacement,
          { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
        );
        if (applied) setComposerHighlightedItemId(null);
        return;
      }
      return;
    }
    if (item.type === "provider-slash-command") {
      if (item.command.name === USAGE_LIMITS_COMMAND.name && onUsageLimitsCommand) {
        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          focusEditorAfterReplace: false,
        });
        if (applied) {
          setComposerHighlightedItemId(null);
          onUsageLimitsCommand();
        }
        return;
      }
      const replacement = `/${item.command.name} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "skill") {
      const replacement = `$${item.skill.name} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "pull-request") {
      if (
        trigger.kind !== "pull-request" ||
        !composerMenuItemsRef.current.some((candidate) => candidate.id === item.id)
      ) {
        return;
      }
      const comment = buildPullRequestReferenceContext(item.pullRequest);
      const replacement = `${formatInlineContextReference(
        reviewCommentContextReference(comment),
      )} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftReviewComment(composerDraftTarget, comment, {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "thread") {
      if (trigger.kind !== "path") return;
      const shell = readThreadShell(item.thread);
      if (!shell) return;
      const record = threadContextRecord(item.thread, shell.title);
      const replacement = `${formatInlineContextReference(threadContextReference(record))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftThreadContexts(attachmentDraftTarget, [record], {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "model") {
      if (trigger.kind !== "path") return;
      const replacement = `${formatComposerModelMention(item.instanceId, item.model)} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "environment") {
      if (trigger.kind !== "path") return;
      const record = environmentContextRecord(item.environmentId, item.label);
      const replacement = `${formatInlineContextReference(environmentContextReference(record))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftEnvironmentContexts(composerDraftTarget, [record], {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
  };
  const onSelectComposerItemStable = useStableCallback(onSelectComposerItem);

  const onComposerMenuItemHighlighted = (itemId: string | null) => {
    setComposerHighlightedItemId(itemId);
    setComposerHighlightedSearchKey(composerMenuSearchKey);
  };
  const onComposerMenuItemHighlightedStable = useStableCallback(onComposerMenuItemHighlighted);

  const nudgeComposerMenuHighlight = (key: "ArrowDown" | "ArrowUp") => {
    if (composerMenuItems.length === 0) return;
    const highlightedIndex = composerMenuItems.findIndex(
      (item) => item.id === composerHighlightedItemId,
    );
    const normalizedIndex = highlightedIndex >= 0 ? highlightedIndex : key === "ArrowDown" ? -1 : 0;
    const offset = key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      (normalizedIndex + offset + composerMenuItems.length) % composerMenuItems.length;
    const nextItem = composerMenuItems[nextIndex];
    setComposerHighlightedItemId(nextItem?.id ?? null);
  };

  const blurMobileComposerAfterSend = () => {
    if (!isSoftwareKeyboardOpen) return;
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
      composerBlurFrameRef.current = null;
    }
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) {
      activeElement.blur();
    }
    setIsComposerFocused(false);
  };

  const shouldBlurMobileComposerOnSubmit = () => {
    if (!isSoftwareKeyboardOpen) return false;
    if (isSendBusy || submissionBlocked || environmentUnavailable !== null || phase === "running") {
      return false;
    }
    if (activePendingProgress) {
      return activePendingProgress.isLastQuestion && Boolean(activePendingResolvedAnswers);
    }
    return hasMessageToSend;
  };

  const submitComposerRef = useRef<
    (
      dispatchMode?: ComposerDispatchMode,
      submissionIntent?: ComposerSubmissionIntent,
      options?: { readonly afterDictation?: boolean },
    ) => void
  >(() => {});
  const activeServerThreadRef =
    routeKind === "server" && activeThreadId !== null
      ? scopeThreadRef(environmentId, activeThreadId)
      : null;
  // Narrow queue workflow subscription: zero re-renders on streaming text, tool calls, or turn items.
  const queueWorkflow = useAtomValue(
    activeServerThreadRef !== null
      ? environmentThreadDetails.queueWorkflowAtom(activeServerThreadRef)
      : EMPTY_QUEUE_WORKFLOW_ATOM,
  );
  const hasLiveServerRun =
    queueWorkflow?.activeRun != null ||
    activeThreadRuns.some((run) => ACTIVE_RUN_STATUSES.has(run.status));
  const isThreadRunning = phase === "running" || phase === "connecting" || hasLiveServerRun;
  const submitComposer = (
    event?: { preventDefault: () => void },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
    options?: { readonly afterDictation?: boolean },
  ) => {
    if (voiceInputActive && !options?.afterDictation) {
      event?.preventDefault();
      const queuedOwnerKey = attachmentTargetKey;
      const capturedDraftTarget = composerDraftTarget;
      const resolvedDispatchMode =
        dispatchMode ??
        resolveSafeComposerDispatchMode({
          running: isThreadRunning,
          alternateModifier: false,
          activeTurnDefault: followUpBehavior,
          canSteer,
        });
      const capturedDetachedSend =
        questionAttachmentTarget === null ? (captureDetachedSend?.() ?? null) : null;
      const capturedSendContext =
        capturedDetachedSend !== null ? (composerRef.current?.getSendContext() ?? null) : null;
      const capturedSubmissionTarget = submissionTarget;
      submitAfterDictation((transcribedText) => {
        const stillLive =
          composerMountedRef.current && attachmentTargetKeyRef.current === queuedOwnerKey;
        if (stillLive) {
          submitComposerRef.current(dispatchMode, submissionIntent, { afterDictation: true });
          return;
        }
        if (
          !capturedDetachedSend ||
          !capturedSendContext ||
          pendingDraftWork.has(queuedOwnerKey) ||
          countPreparingComposerImages(queuedOwnerKey) > 0
        ) {
          return;
        }
        const liveTarget = resolveLiveComposerDraftTarget(capturedDraftTarget);
        const latestDraft =
          liveTarget !== null
            ? useComposerDraftStore.getState().getComposerDraft(liveTarget)
            : null;
        submitComposerDraft({
          prompt: transcribedText,
          submissionTarget: capturedSubmissionTarget,
          event: undefined,
          onSend: (sendEvent) => {
            capturedDetachedSend(sendEvent, resolvedDispatchMode, submissionIntent, undefined, {
              prompt: transcribedText,
              sendContext: {
                ...capturedSendContext,
                ...(latestDraft
                  ? {
                      images: latestDraft.images,
                      files: latestDraft.files,
                      terminalContexts: latestDraft.terminalContexts,
                      previewAnnotations: latestDraft.previewAnnotations,
                      reviewComments: latestDraft.reviewComments,
                      threadContexts: latestDraft.threadContexts,
                      environmentContexts: latestDraft.environmentContexts,
                    }
                  : {}),
                prompt: transcribedText,
              },
            });
            return true;
          },
        });
      });
      return false;
    }
    if (submissionBlocked || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      event?.preventDefault();
      return false;
    }
    if (composerSendHeld) {
      event?.preventDefault();
      return false;
    }
    // Sending now would leave a still-compressing image out of the answer, so wait for it.
    if (
      activeThreadId &&
      questionAttachmentTarget &&
      submitAfterPreparingImages(() => submitComposerRef.current(dispatchMode, submissionIntent))
    ) {
      event?.preventDefault();
      return false;
    }
    if (pendingDraftWork.has(attachmentTargetKey)) {
      event?.preventDefault();
      toastManager.add({
        type: "info",
        title: gt("Still bringing attached context into this message."),
        description: gt("Send again once its chip resolves."),
      });
      return false;
    }
    if (
      shouldAutoResumeOnEmptyEnter({
        showResumeAction,
        isQueueHeld: queueWorkflow?.isHeld === true,
        hasActivePendingProgress: Boolean(activePendingProgress),
        hasMessageToSend,
        trimmedPromptLength: promptRef.current.trim().length,
      })
    ) {
      event?.preventDefault();
      if (isSendBusy || environmentUnavailable !== null) return false;
      onResume();
      return true;
    }
    const submission = submitComposerDraft({
      prompt: promptRef.current,
      submissionTarget,
      event,
      onSend: (sendEvent) => {
        providerInputRejectedRef.current = false;
        onSend(
          sendEvent,
          dispatchMode ??
            resolveSafeComposerDispatchMode({
              running: isThreadRunning,
              alternateModifier: false,
              activeTurnDefault: followUpBehavior,
              canSteer,
            }),
          submissionIntent,
        );
        return !providerInputRejectedRef.current;
      },
    });
    setComposerSubmissionError(submission.validationMessage);
    if (!submission.didDispatch) return false;
    onTypingGuardSend();
    if (shouldBlurMobileComposerOnSubmit()) {
      blurMobileComposerAfterSend();
    }
    return true;
  };
  const submitComposerStable = useStableCallback(submitComposer);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- publishes the committed submission handler to the asynchronous dictation completion
  useLayoutEffect(() => {
    submitComposerRef.current = (mode, intent, options) =>
      submitComposerStable(undefined, mode, intent, options);
  }, [submitComposerStable]);
  useDictationSubmissionShortcut({
    enabled: voiceInputActive && !speechInput.preparing,
    formRef: composerFormRef,
    onKeyDown: (event) => {
      const intent = composerSubmissionIntentForKey({
        event,
        keybindings,
        context: getShortcutContext(event.target),
        isSoftwareKeyboardOpen,
        isDraftThread: routeKind === "draft",
        isRunning: isThreadRunning,
        sendShortcut: settings.sendShortcut,
        prompt: promptRef.current,
      });
      if (!intent) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      submitComposer(
        undefined,
        resolveSafeComposerDispatchMode({
          running: isThreadRunning,
          alternateModifier: intent === "alternate",
          canSteer,
          activeTurnDefault: followUpBehavior,
        }),
        intent,
      );
    },
  });
  const handleSubmitMessage = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const running = isThreadRunning;
    const alternateModifier = event.metaKey || event.ctrlKey || event.altKey;
    submitComposer(
      event,
      resolveSafeComposerDispatchMode({
        running,
        alternateModifier,
        activeTurnDefault: followUpBehavior,
        canSteer,
      }),
      running && alternateModifier ? "alternate" : undefined,
    );
  };
  const handleSubmitMessageStable = useStableCallback(handleSubmitMessage);
  const handleAlternateSubmitMessage = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const running = isThreadRunning;
    submitComposer(
      event,
      resolveSafeComposerDispatchMode({
        running,
        alternateModifier: true,
        activeTurnDefault: followUpBehavior,
        canSteer,
      }),
      running ? "alternate" : undefined,
    );
  };
  const handleAlternateSubmitMessageStable = useStableCallback(handleAlternateSubmitMessage);
  const promoteQueuedRun = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const queuedRuns = queueWorkflow?.queuedRuns;
  const steerableQueuedRuns = filterSteerableQueuedRuns(
    queuedRuns ?? [],
    queueWorkflow?.promoteSkipsCompaction,
  );
  const steerableQueuedCount = steerableQueuedRuns.length;
  const steerQueueInFlightRef = useRef(false);
  const steerQueuedMessages = () => {
    const nextSteerable = steerableQueuedRuns[0];
    if (
      routeKind !== "server" ||
      activeThreadId === null ||
      !canSteer ||
      !queueWorkflow?.canPromoteToSteer ||
      queueWorkflow.activeRun === null ||
      isEditingQueuedMessage ||
      isSendBusy ||
      composerSendHeld ||
      Boolean(activePendingProgress) ||
      isComposerApprovalState ||
      nextSteerable === undefined ||
      steerQueueInFlightRef.current
    ) {
      return false;
    }
    const targetRunId = queueWorkflow.activeRun.id;
    steerQueueInFlightRef.current = true;
    void Promise.resolve()
      .then(async () => {
        await promoteQueuedRun({
          environmentId,
          input: {
            threadId: activeThreadId,
            queuedRunId: nextSteerable.run.id,
            targetRunId,
          },
        });
      })
      .finally(() => {
        steerQueueInFlightRef.current = false;
      });
    return true;
  };
  const steerQueuedMessagesStable = useStableCallback(steerQueuedMessages);
  const [escStopArmed, setEscStopArmed] = useState(false);
  const [escStopSequence] = useState(() =>
    createEscapeStopSequence({
      windowMs: DOUBLE_ESCAPE_STOP_WINDOW_MS,
      onArmedChange: setEscStopArmed,
    }),
  );
  const escStopRunKey = `${environmentId}:${activeThreadId ?? "draft"}:${activeThread?.runtime?.activeRunId ?? "none"}`;
  const resetEscapeStopStable = useStableCallback(() => {
    if (escStopSequence.isArmed()) {
      escStopSequence.reset();
    }
  });
  const triggerEscapeStopPress = () => {
    if (!canInterrupt || !canOperateThread || hiddenThread) {
      if (escStopSequence.isArmed()) escStopSequence.reset();
      return false;
    }
    const outcome = escStopSequence.press({ runKey: escStopRunKey });
    if (outcome === "stop") {
      void onInterrupt();
    }
    return true;
  };
  const triggerEscapeStopPressStable = useStableCallback(triggerEscapeStopPress);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- resets armed double-Escape stop window when the active run or interrupt eligibility changes
  useEffect(() => {
    if ((!canInterrupt || escStopRunKey.length > 0) && escStopSequence.isArmed()) {
      escStopSequence.reset();
    }
  }, [canInterrupt, escStopRunKey, escStopSequence]);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- clears the double-Escape expiry timer on composer unmount
  useEffect(() => () => escStopSequence.dispose(), [escStopSequence]);
  const submitCitationAndSend = () => {
    return submitComposer(
      undefined,
      resolveSafeComposerDispatchMode({
        running: isThreadRunning,
        alternateModifier: false,
        activeTurnDefault: followUpBehavior,
        canSteer,
      }),
    );
  };
  const submitCitationAndSendStable = useStableCallback(submitCitationAndSend);
  // A question took the editor while a citation comment was
  // unsaved. Keep the comment in the prompt that comes back afterward.
  const saveCitationDraftToPrompt = (replacedValue: string, savedValue: string) => {
    if (replacedValue !== prompt) return;
    if (promptRef.current === replacedValue) promptRef.current = savedValue;
    setPrompt(savedValue);
  };
  const saveCitationDraftToPromptStable = useStableCallback(saveCitationDraftToPrompt);
  const compactThreadContext = () => {
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      compactDisabled ||
      noProviderAvailable ||
      activePendingApproval !== null ||
      pendingUserInputs.length > 0 ||
      phase === "running" ||
      isSendBusy ||
      !activeThreadId
    ) {
      return;
    }
    onCompactContext();
  };
  const compactThreadContextStable = useStableCallback(compactThreadContext);
  const expandMobileComposer = () => {
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
      composerBlurFrameRef.current = null;
    }
    if (mobileComposerExpandFrameRef.current !== null) {
      window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
    }
    if (mobileComposerExpandReleaseFrameRef.current !== null) {
      window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
    }
    mobileComposerExpandInFlightRef.current = true;
    setIsComposerFocused(true);
    mobileComposerExpandFrameRef.current = window.requestAnimationFrame(() => {
      mobileComposerExpandFrameRef.current = null;
      composerEditorRef.current?.focusAtEnd();
      mobileComposerExpandReleaseFrameRef.current = window.requestAnimationFrame(() => {
        mobileComposerExpandReleaseFrameRef.current = null;
        mobileComposerExpandInFlightRef.current = false;
      });
    });
  };
  const expandMobileComposerStable = useStableCallback(expandMobileComposer);

  // Escape dismisses the suggestion so Tab moves focus again.
  const { suggestion: promptSuggestion, dismiss: dismissPromptSuggestion } = usePromptSuggestion(
    environmentId,
    activeThread,
    activeThreadRuns,
  );
  // After /clear the next message starts a fresh session that cannot see what the suggestion refers to.
  const freshSessionArmed = useFreshSessionArmed(scopedThreadKey(routeThreadRef));
  // Offered only where the default placeholder would show, so it never hides a pending question.
  const offeredPromptSuggestion =
    phase !== "running" &&
    !isSendBusy &&
    !freshSessionArmed &&
    !speechInput.freezesEditor &&
    composerContextRecords.size === 0 &&
    !isComposerApprovalState &&
    !activePendingProgress &&
    !projectSelectionRequired &&
    !showProviderUnavailable
      ? promptSuggestion
      : null;

  const onComposerCommandKey = (key: string, event: KeyboardEvent, isTaskItem?: boolean) => {
    if (key === "Escape" && composerSendHeld && !event.isComposing) {
      resetEscapeStopStable();
      cancelHeldSend();
      return true;
    }
    if (key !== "Escape" && escStopSequence.isArmed()) {
      resetEscapeStopStable();
    }
    return composerCommandKeyHandler({
      keybindings,
      getShortcutContext,
      sendShortcut: settings.sendShortcut,
      routeKind,
      phase,
      hasActiveRun: hasLiveServerRun,
      canSteer,
      followUpBehavior,
      isSoftwareKeyboardOpen,
      isLiteralPendingAnswer,
      pendingUserInputs,
      promptHistoryEntries,
      promptHistoryPositionRef,
      composerDraftTarget,
      promptRef,
      composerImagesRef,
      composerFilesRef,
      composerTerminalContextsRef,
      composerPreviewAnnotations,
      composerReviewComments,
      hasReplyTo: (composerDraft?.replyTo ?? null) !== null,
      hasThreadContexts: composerThreadContexts.length > 0,
      hasEnvironmentContexts: composerEnvironmentContexts.length > 0,
      hasPreparingImages: messageHasPreparingImages,
      composerEditorRef,
      composerMenuItemsRef,
      activeComposerMenuItemRef,
      setComposerDraftPrompt,
      setComposerDraftThreadContexts,
      setComposerDraftEnvironmentContexts,
      setComposerCursor,
      setComposerTrigger,
      setComposerHighlightedItemId,
      dismissComposerTrigger,
      nudgeComposerMenuHighlight,
      onSelectComposerItem,
      resolveActiveComposerTrigger,
      readComposerSnapshot,
      applyPromptReplacement,
      submitComposer,
      onSteerQueuedMessages: steerQueuedMessagesStable,
      onEscapeWhenIdle: () => triggerEscapeStopPressStable(),
      onResetEscapeStop: resetEscapeStopStable,
      promptSuggestion: offeredPromptSuggestion,
      dismissPromptSuggestion,
    })(key, event, isTaskItem);
  };

  const {
    stashQueue,
    isStashMenuOpen,
    setIsStashMenuOpen,
    stashPulseKey,
    restoreStashEntryStable,
    deleteStashEntryStable,
    toggleStashMenuStable,
  } = useComposerStash({
    environmentId,
    composerDraftTarget,
    promptRef,
    readAttachmentDraft: () => ({
      images: composerImagesRef.current,
      files: composerFilesRef.current,
    }),
    readTerminalContexts: () => composerTerminalContextsRef.current,
    routeThreadRef,
    projectSelectionRequired,
    pendingUserInputs,
    activePendingProgress,
    prompt,
    composerMenuOpen,
    isComposerCollapsedMobile,
    composerPreviewAnnotations,
    composerReviewComments,
    composerThreadContexts,
    attachmentTargetKey,
    isComposerDraftTargetOpen: (key) => composerDraftTargetKeyRef.current === key,
    composerEditorRef,
    isRevertingCheckpoint: () => isRevertingCheckpointRef.current,
    pendingThreadImportsRef,
    setComposerCursor,
    setComposerTrigger,
    importContextRecords,
    expandMobileComposer: expandMobileComposerStable,
  });
  const hasBlockingComposerTopDrawer = pendingUserInputs.length > 0;
  const composerControlsCollapsed = isComposerCollapsedMobile;
  // The collapsed mobile web composer keeps a second controls row inside the card.
  const showInlineRestingControls = isComposerCollapsedMobile;
  const composerControlsHidden = showInlineRestingControls && !restingControlsVisible;
  if (composerControlsHidden && isComposerModelPickerOpen) {
    setIsComposerModelPickerOpen(false);
  }
  const collapsedComposerImagePreviews =
    standaloneComposerImages.length > 0 ? (
      <ComposerRestingImagePreviews
        images={standaloneComposerImages}
        allImages={composerImages}
        resolvedTheme={resolvedTheme}
        onExpandImage={onExpandImage}
        onCopySnapshot={copyComposerSnapshotStable}
        onShowMore={expandMobileComposer}
      />
    ) : null;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const composerMainSurfaceRef = useComposerRestingTransition(
    composerControlsCollapsed,
    restingComposerControlsRef,
    onComposerOverlayHeightChange,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const restingHiddenBlockCount = showInlineRestingControls
    ? restingControlsHiddenBlockCount
    : composerControlsCollapsed
      ? 0
      : expandedControlsHiddenBlockCount;
  const iconOnlyBlockCount = showInlineRestingControls
    ? restingControlsIconOnlyBlockCount
    : composerControlsCollapsed
      ? 0
      : expandedControlsIconOnlyBlockCount;
  const composerControls = (
    <ComposerControlsBar
      environmentId={environmentId}
      workspaceCwd={gitCwd}
      routeKind={routeKind}
      routeThreadRef={routeThreadRef}
      draftId={draftId}
      selectedProvider={selectedProvider}
      selectedInstanceId={selectedInstanceId}
      selectedModel={selectedModel}
      selectedProviderModels={selectedProviderModels}
      composerModelOptions={composerModelOptions}
      reportedModelSelection={reportedModelSelection}
      promptUltrathink={promptUltrathink}
      onPromptEdit={editPromptFromTraitsStable}
      compatibleRuntimeMode={compatibleRuntimeMode}
      defaultRuntimeMode={props.defaultRuntimeMode}
      compatibleRuntimeModeOptions={compatibleRuntimeModeOptions}
      readOnlyBtwLock={props.readOnlyBtwLock}
      btwModeCeiling={props.btwParentRuntimeModeCeiling}
      chiefWorkspaceMode={chiefWorkspaceMode}
      handleRuntimeModeChange={handleEffectiveRuntimeModeChange}
      composerControlsCollapsed={composerControlsCollapsed}
      effortDisplay={settings.effortDisplay}
      permissionsShownInStrip={
        props.permissionsShownInStrip || (!composerControlsCollapsed && !showProviderUnavailable)
      }
      composerControlsHidden={composerControlsHidden}
      restingHiddenBlockCount={restingHiddenBlockCount}
      iconOnlyBlockCount={iconOnlyBlockCount}
      showProviderUnavailable={showProviderUnavailable}
      providerSetupInstanceId={providerSetupInstanceId}
      onOpenProviderSetup={onOpenProviderSetup}
      providerCatalogPending={providerCatalogPending}
      isSendBusy={isSendBusy}
      multipleModelsEnabled={!isBtwComposer && routeKind === "draft" && supportsMultipleModels}
      multipleModelSelections={multipleModelSelections}
      onMultipleModelSelectionsChange={handleMultipleModelSelectionsChangeStable}
      selectedModelSelection={selectedModelSelection}
      onProviderModelSelect={onProviderModelSelect}
      activeThreadModelSelection={activeThreadModelSelection}
      selectedModelForPickerWithCustomFallback={selectedModelForPickerWithCustomFallback}
      lockedProvider={lockedProvider}
      lockedContinuationGroupKey={lockedContinuationGroupKey}
      providerInstanceEntries={providerInstanceEntries}
      keybindings={keybindings}
      modelOptionsByInstance={modelOptionsByInstance}
      terminalOpen={terminalOpen}
      modelPickerOpen={isComposerModelPickerOpen}
      onModelPickerOpenChange={setIsComposerModelPickerOpen}
      modelPickerIconClassName={composerProviderState.modelPickerIconClassName}
      getModelDisabledReason={getModelDisabledReason}
    />
  );
  // An open question owns the space above the composer. Only a machine problem,
  // which is why an answer could not go through, stays beside it.
  const replyTo = composerDraft?.replyTo ?? null;
  const draftRunsLocally = composerRunsDraftLocally({
    text: prompt,
    holdsOnlyText:
      composerImages.length + composerFiles.length === 0 &&
      composerSendState.sendableTerminalContexts.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0 &&
      composerThreadContexts.length === 0 &&
      composerEnvironmentContexts.length === 0 &&
      replyTo === null,
    sideChat: props.sideChatAvailable === true || (props.sideChatDisabledReason ?? null) !== null,
    usageLimits: props.onUsageLimitsCommand !== undefined,
    codexFeedback: selectedProvider === "codex" && multipleModelSelections === null,
    freshSession: props.onFreshSession !== undefined,
  });
  const replyBannerItems: readonly ComposerBannerStackItem[] = replyTo
    ? [
        {
          id: "reply-to",
          variant: "default",
          icon: <ReplyIcon />,
          title: replyTo.subagents
            ? gt("Replying to {titles}", {
                titles: replyTo.subagents.map((subagent) => subagent.title).join(", "),
              })
            : gt("Replying to", { $context: "banner title; the message being replied to follows" }),
          description: (
            <button
              type="button"
              className="cursor-pointer hover:text-foreground"
              onClick={() => {
                const { citation } = replyTo;
                const source = readThreadShell(
                  scopeThreadRef(citation.environmentId, citation.threadId),
                );
                void navigate(assistantCitationNavigation(citation, source));
              }}
            >
              {assistantCitationLabel(replyTo.citation)}
            </button>
          ),
          dismissLabel: gt("Cancel reply"),
          onDismiss: () => setComposerDraftReplyTo(composerDraftTarget, null),
        },
      ]
    : [];
  const bannerItems: readonly ComposerBannerStackItem[] =
    runtimeModeCeilingDenial === undefined || activePendingProgress
      ? [...props.bannerItems, ...replyBannerItems]
      : [
          ...props.bannerItems,
          ...replyBannerItems,
          {
            id: "managed-runtime-mode",
            variant: "warning",
            icon: <BuildingIcon />,
            title: runtimeModeCeilingDenial,
            ...(runtimeModeCeilingFallback === undefined
              ? {}
              : {
                  actions: (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => handleRuntimeModeChange(runtimeModeCeilingFallback)}
                    >
                      <T>
                        Switch to{" "}
                        <Var>{m(runtimeModeConfig[runtimeModeCeilingFallback].label)}</Var>
                      </T>
                    </Button>
                  ),
                }),
          },
        ];
  const shelfItems = hasBlockingComposerTopDrawer
    ? bannerItems.filter(
        (item) =>
          item.id === HELD_COMPOSER_SEND_BANNER_ID ||
          (item.group === "environment" &&
            (item.variant === "error" || item.variant === "warning")),
      )
    : bannerItems;

  const insertComposerText = (
    text: string,
    position: "cursor" | "end",
    options?: {
      ensureLeadingBoundary?: boolean;
      citationCommentAnchor?: AssistantCitationSourceAnchor;
      clipboardData?: DataTransfer;
    },
  ): boolean => {
    if (
      text.length === 0 ||
      activePendingIsResponding ||
      (pendingUserInputs.length > 0 && !activePendingProgress?.activeQuestion) ||
      projectSelectionRequired ||
      speechInput.freezesEditor ||
      (options?.citationCommentAnchor && !composerEditorRef.current)
    ) {
      return false;
    }
    if (options?.clipboardData) {
      text = importPastedComposerText(options.clipboardData, importContextFragment);
    }
    const prompt = promptRef.current;
    const cursor = position === "cursor" ? readComposerSnapshot().expandedCursor : prompt.length;
    const needsLeadingSpace =
      (options?.ensureLeadingBoundary ?? false) &&
      cursor > 0 &&
      !/\s/.test(prompt[cursor - 1] ?? "");
    const rangeEnd = extendReplacementRangeForTrailingSpace(prompt, cursor, text);
    return applyPromptReplacement(
      cursor,
      rangeEnd,
      needsLeadingSpace ? ` ${text}` : text,
      options?.citationCommentAnchor
        ? {
            citationComment: {
              start: cursor + (needsLeadingSpace ? 1 : 0),
              sourceAnchor: options.citationCommentAnchor,
              insertedSpaces: { before: needsLeadingSpace, after: rangeEnd === cursor },
            },
            focusEditorAfterReplace: false,
          }
        : undefined,
    );
  };
  const insertComposerTextStable = useStableCallback(insertComposerText);

  const insertAttachmentReferences = (
    references: ReadonlyArray<ComposerContextReference>,
    selection?: { start: number; end: number },
    pendingInsertion?: ComposerAttachmentInsertion,
  ): boolean => {
    if (references.length === 0) return false;
    // Question answers carry attachments beside the answer, never as chips. Falling back to
    // the thread prompt here would hide the file behind a reference the question never shows.
    if (questionAttachmentTarget) return false;
    return insertAttachmentReferencesForDraft({
      target: composerDraftTarget,
      liveAttachmentTargetKey: attachmentTargetKeyRef.current,
      references,
      insertReferences: () => {
        if (pendingInsertion?.insert(references)) return true;
        if (selection) {
          const edit = inlineContextReferenceReplacement(promptRef.current, selection, references);
          return applyPromptReplacementStable(edit.start, edit.end, edit.text);
        }
        const text = references.map(formatInlineContextReference).join(" ");
        const inserted = insertComposerTextStable(`${text} `, "cursor", {
          ensureLeadingBoundary: true,
        });
        if (!inserted) {
          setPrompt(ensureInlineContextReferences(promptRef.current, references));
        }
        return true;
      },
    });
  };

  const { addComposerAttachments, removeComposerImage, foldPastedText } =
    useComposerAttachmentIntake({
      activeThreadId,
      activePendingProgress,
      activePendingIsResponding,
      pendingUserInputs,
      supportsQuestionAttachments,
      isLiteralPendingAnswer,
      projectSelectionRequired,
      questionAttachmentTarget,
      attachmentTargetKey,
      fileStagingLimit,
      promptRef,
      composerImagesRef,
      composerFilesRef,
      composerEditorRef,
      isRevertingCheckpointRef,
      setThreadError,
      countReservedAttachments,
      addComposerImage,
      addComposerImagesToDraft,
      addComposerFilesToDraft,
      removeComposerImageFromDraft,
      insertAttachmentReferences,
    });

  const onComposerCommandKeyStable = useStableCallback(onComposerCommandKey);
  const isPathQueryActiveStable = useStableCallback(
    () => resolveActiveComposerTrigger().trigger?.kind === "path",
  );

  const insertComposerTextAtEnd: ChatComposerHandle["insertTextAtEnd"] = (text, options) => {
    const inserted = insertComposerText(text, "end", options);
    if (inserted && isComposerCollapsedMobile) {
      // Reveal the mobile editor before its focus frame.
      expandMobileComposer();
    }
    return inserted;
  };
  const insertComposerTextAtEndStable = useStableCallback(insertComposerTextAtEnd);

  const insertComposerFolders = async (
    folders: File[],
    target: FolderDropTarget,
    draftKey: string,
  ) => {
    const bridge = window.desktopBridge;
    for (const folder of folders) {
      const droppedPath = resolveDroppedFolderPath(folder, bridge?.getPathForFile);
      const path =
        droppedPath === null || typeof target === "string"
          ? droppedPath
          : ((await bridge
              ?.toLocalBackendPath(target.wslBackendId, droppedPath)
              .catch(() => null)) ?? null);
      // ChatView is reused across threads, so a slow conversion must not land in the next draft.
      if (!composerMountedRef.current || attachmentTargetKeyRef.current !== draftKey) return;
      if (path === null) {
        toastManager.add({
          type: "error",
          title: gt('Couldn\'t get the path of "{name}"', { name: folder.name }),
          description: gt("Type the folder path with @ instead."),
        });
        continue;
      }
      const inserted = insertComposerTextAtEndStable(`${serializeComposerFileLink(path)} `, {
        ensureLeadingBoundary: true,
      });
      if (!inserted) {
        toastManager.add({
          type: "error",
          title: gt("Unable to add folder"),
          description: gt("The composer is busy; try again once it is ready."),
        });
        break;
      }
    }
    focusComposer();
  };

  const addComposerFolders = (folders: File[]) => {
    const target = folderDropTarget({
      localEnvironmentDisabled: isLocalEnvironmentDisabled(),
      environmentId,
      primaryEnvironmentId,
      connection: readPreparedConnection(environmentId),
      isDesktopRenderer: window.desktopBridge !== undefined,
      primaryRunsInWsl:
        window.desktopBridge
          ?.getLocalEnvironmentBootstraps()
          .some(
            (bootstrap) =>
              bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID &&
              typeof bootstrap.runningDistro === "string",
          ) === true,
    });
    if (target === "remote") {
      toastManager.add({
        type: "error",
        title: gt("Folders can only be referenced on a server running on this computer"),
      });
      return;
    }
    const draftKey = attachmentTargetKeyRef.current;
    // Hold send until every conversion lands, or the folder misses the message.
    pendingDraftWork.begin(draftKey);
    void insertComposerFolders(folders, target, draftKey).finally(() =>
      pendingDraftWork.end(draftKey),
    );
  };
  const addComposerFoldersStable = useStableCallback(addComposerFolders);

  const onComposerPaste = (event: React.ClipboardEvent<HTMLElement>) => {
    const { files, folders } = splitTransferredFiles(event.clipboardData);
    const plainText = event.clipboardData.getData("text/plain");
    const bypassAutoAttachment = consumePasteAsTextShortcut(pasteAsTextShortcutUntilRef);
    const pastedContext =
      !isLiteralPendingAnswer &&
      (readPastedComposerContext(event.clipboardData)?.records.length ?? 0) > 0;
    if (
      folders.length > 0 ||
      (!pastedContext &&
        activeThreadId &&
        files.length > 0 &&
        shouldHandleComposerAttachmentPaste({
          files,
          plainText,
          bypassAutoAttachment,
          htmlIsOnlyImage:
            plainText.length > 0 &&
            isImageOnlyClipboardHtml(event.clipboardData.getData("text/html")),
        }))
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (folders.length > 0) addComposerFoldersStable(folders);
      if (files.length > 0) {
        void addComposerAttachments(files, { skipImageInlineChip: bypassAutoAttachment });
      }
      return;
    }

    if (pastedContext) return;
    if (!foldPastedText(plainText, bypassAutoAttachment)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  };
  // The editor is memoized; fresh closures here re-render it on every parent
  // render, which during a stream is every delta.
  const onComposerPasteStable = useStableCallback(onComposerPaste);
  const insertContextReferencesAtCaret = (
    references: ReadonlyArray<ComposerContextReference>,
  ): boolean =>
    insertComposerText(`${references.map(formatInlineContextReference).join(" ")} `, "cursor", {
      ensureLeadingBoundary: true,
    });
  const insertContextReferencesAtCaretStable = useStableCallback(insertContextReferencesAtCaret);
  const setContextInsertionHandler = useComposerDraftStore(
    (store) => store.setContextInsertionHandler,
  );
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- registers this composer's context insertion handler in the draft store for the current target
  useEffect(() => {
    return setContextInsertionHandler(composerDraftTarget, insertContextReferencesAtCaretStable);
  }, [composerDraftTarget, insertContextReferencesAtCaretStable, setContextInsertionHandler]);

  // Capture drops before the editor; mention handlers own native propagation and moves.
  const composerMentionDragHandlers = makeComposerMentionDragHandlers({
    insertMentionAtEnd: (text) =>
      insertComposerTextAtEndStable(text, { ensureLeadingBoundary: true }),
    insertPullRequestAtEnd: (pullRequest) => {
      const comment = buildPullRequestReferenceContext(pullRequest);
      const inserted = insertComposerTextAtEndStable(
        `${formatInlineContextReference(reviewCommentContextReference(comment))} `,
        { ensureLeadingBoundary: true },
      );
      if (inserted) {
        addComposerDraftReviewComment(composerDraftTarget, comment, { appendReference: false });
      }
      return inserted;
    },
    setDragActive: setIsDragOverComposer,
    onInsertRejected: () => {
      toastManager.add({
        type: "error",
        title: gt("Unable to add to chat"),
        description: gt("The composer is busy; try again once it is ready."),
      });
    },
  });

  const attachDroppedThreadFile = useEffectEvent((file: File) => addComposerAttachments([file]));
  const importDroppedThread = useEffectEvent(
    async (ref: ScopedThreadRef, isActive: () => boolean) => {
      const targetKey = attachmentTargetKey;
      pendingDraftWork.begin(targetKey);
      const loadingToast = toastManager.add({
        type: "loading",
        title: gt("Loading thread context…"),
        data: { threadRef: routeThreadRef, hideCopyButton: true },
      });
      const importResult = await settlePromise(() =>
        importComposerThreadAttachment({
          targetKey,
          pendingImports: pendingThreadImportsRef.current,
          countReservedAttachments: countReservedAttachmentsStable,
          load: async () => {
            const result = await loadThreadTranscript({
              environmentId: ref.environmentId,
              input: { threadId: ref.threadId },
            });
            if (result._tag !== "Success") {
              throw squashAtomCommandFailure(result);
            }
            return threadContextAttachment(ref.environmentId, result.value);
          },
          isActive,
          attach: attachDroppedThreadFile,
          onLimitReached: () => {
            if (activeThreadId) {
              setThreadError(
                activeThreadId,
                gt(
                  "{count, plural, one {You can attach up to {count} files per message.} other {You can attach up to {count} files per message.}}",
                  {
                    count: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
                  },
                ),
              );
            }
          },
        }),
      );
      if (importResult._tag === "Failure" && isActive()) {
        const error = squashAtomCommandFailure(importResult);
        toastManager.add({
          type: "error",
          title: gt("Unable to read the dropped thread"),
          description:
            isEnvironmentRequestInvalidError(error) &&
            error.reason === "thread_transcript_too_large"
              ? gt("This thread exceeds the attachment size limit. Try a shorter thread.")
              : gt("Check that its environment is connected and up to date, then try again."),
        });
      }
      toastManager.close(loadingToast);
      pendingDraftWork.end(targetKey);
    },
  );

  useThreadContextDrop(composerFormRef, environmentId, attachmentTargetKey, (refs, isActive) => {
    const records = refs.flatMap((ref) => {
      // The agent reads a linked machine's thread itself, like the `@` picker's; any other
      // machine's comes in as its transcript.
      if (ref.environmentId !== environmentId && !linkedEnvironments.has(ref.environmentId)) {
        void importDroppedThread(
          ref,
          () => isActive() && attachmentTargetKeyRef.current === attachmentTargetKey,
        );
        return [];
      }
      const record = droppedThreadContextRecord(ref, readThreadShell(ref));
      return record ? [record] : [];
    });
    if (records.length === 0) return;
    if (questionAttachmentTarget !== null) {
      const canAnswer =
        canOperateThread &&
        !activePendingIsResponding &&
        activePendingProgress?.activeQuestion?.allowCustomAnswer !== false;
      const text = `${records
        .map((record) => formatInlineContextReference(threadContextReference(record)))
        .join(" ")} `;
      const snapshot = readComposerSnapshotStable();
      const cursor = snapshot.expandedCursor;
      const leadingSpace = cursor > 0 && !/\s/.test(snapshot.value[cursor - 1] ?? "");
      const inserted =
        canAnswer &&
        applyPromptReplacementStable(
          cursor,
          extendReplacementRangeForTrailingSpace(snapshot.value, cursor, text),
          leadingSpace ? ` ${text}` : text,
        );
      if (!inserted) {
        toastManager.add({
          type: "error",
          title: gt("Unable to add thread"),
          description: gt("The composer is busy; try again once it is ready."),
        });
        return;
      }
      addComposerDraftThreadContexts(questionAttachmentTarget, records, {
        appendReference: false,
      });
      if (isComposerCollapsedMobile) expandMobileComposerStable();
    } else {
      addComposerDraftThreadContexts(composerDraftTarget, records);
    }
  });

  const onComposerMentionDragLeaveCapture = (event: React.DragEvent<HTMLFormElement>) => {
    if (!dataTransferHasComposerMention(event.dataTransfer.types)) return;
    event.stopPropagation();
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    setIsDragOverComposer(false);
  };

  // Escape can cancel without dragleave; clear highlights on bubbling dragend.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- window dragend listener clears the drop highlight when a drag is cancelled without dragleave
  useEffect(() => {
    if (!isDragOverComposer) return;
    const onWindowDragEnd = () => {
      setIsDragOverComposer(false);
    };
    window.addEventListener("dragend", onWindowDragEnd);
    return () => window.removeEventListener("dragend", onWindowDragEnd);
  }, [isDragOverComposer]);
  const handleInterruptPrimaryAction = () => {
    resetEscapeStopStable();
    void onInterrupt();
  };
  const handleInterruptPrimaryActionStable = useStableCallback(handleInterruptPrimaryAction);
  const onWindowEscapeKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape") {
      if (escStopSequence.isArmed()) resetEscapeStopStable();
      return;
    }
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      if (escStopSequence.isArmed()) resetEscapeStopStable();
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const hasOpenOverlay =
      document.querySelector(
        '[role="dialog"], [role="alertdialog"], [data-slot="dialog-popup"], [data-slot="menu-popup"], [data-slot="popover-popup"], [data-slot="select-popup"]',
      ) !== null;
    const disposition = classifyWindowEscapeStopTarget({
      target,
      composerForm: composerFormRef.current,
      hasOpenOverlay,
      isBlockedByComposerState:
        composerSendHeld ||
        composerMenuOpen ||
        isStashMenuOpen ||
        getShortcutContext(event.target).terminalFocus,
    });
    if (disposition === "ignore") {
      return;
    }
    if (disposition === "reset") {
      if (escStopSequence.isArmed()) resetEscapeStopStable();
      return;
    }
    event.preventDefault();
    triggerEscapeStopPressStable();
  });
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- DSH-aligned double-Escape force-interrupt listener when focus is outside modals and terminals
  useEffect(() => {
    if (!canInterrupt || !canOperateThread || hiddenThread) return;
    window.addEventListener("keydown", onWindowEscapeKeyDown);
    return () => window.removeEventListener("keydown", onWindowEscapeKeyDown);
  }, [canInterrupt, canOperateThread, hiddenThread]);
  const scheduleComposerCollapseCheck = () => {
    if (!isMobileViewport || mobileComposerExpandInFlightRef.current) {
      return;
    }
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
    }
    composerBlurFrameRef.current = window.requestAnimationFrame(() => {
      composerBlurFrameRef.current = null;
      if (mobileComposerExpandInFlightRef.current) {
        return;
      }
      const composerSurface = composerSurfaceRef.current;
      const composerForm = composerFormRef.current;
      const activeElement = document.activeElement;
      if (isInsideRestingComposerControlScope(activeElement)) {
        return;
      }
      if (
        activeElement instanceof Node &&
        ((composerSurface && composerSurface.contains(activeElement)) ||
          (composerForm && composerForm.contains(activeElement)))
      ) {
        return;
      }
      setIsComposerFocused(false);
    });
  };
  const scheduleComposerCollapseCheckStable = useStableCallback(scheduleComposerCollapseCheck);

  // Question dismissal unmounts focused controls without firing blur.
  const activePendingUserInputRequestId = activePendingUserInput?.requestId ?? null;
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- schedules the collapse check after a dismissed question unmounts focused controls without a blur
  useEffect(() => {
    if (activePendingUserInputRequestId !== null) return;
    scheduleComposerCollapseCheckStable();
  }, [activePendingUserInputRequestId, scheduleComposerCollapseCheckStable]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- cancels pending blur and mobile expand animation frames when the composer unmounts
  useEffect(() => {
    return () => {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
      }
      if (mobileComposerExpandFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
      }
      if (mobileComposerExpandReleaseFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
      }
    };
  }, []);

  const openModelPicker = () => {
    if (composerControlsHidden) {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
        composerBlurFrameRef.current = null;
      }
      setIsComposerFocused(true);
    }
    setIsComposerModelPickerOpen(true);
  };
  const openModelPickerStable = useStableCallback(openModelPicker);

  useImperativeHandle(
    composerRef,
    () => ({
      focusAtEnd: () => {
        composerEditorRef.current?.focusAtEnd();
      },
      focusAt: (cursor: number) => {
        composerEditorRef.current?.focusAt(cursor);
      },
      addDroppedFiles: (files: File[]) => {
        void addComposerAttachments(files).then((inserted) => {
          if (!inserted) focusComposer();
        });
      },
      addDroppedFolders: addComposerFoldersStable,
      hasPendingAttachments: () =>
        countPreparingComposerImages(attachmentTargetKey) > 0 ||
        pendingDraftWork.has(attachmentTargetKey),
      insertTextAtEnd: insertComposerTextAtEndStable,
      pasteTextAtEnd: (text: string, options) => {
        if (speechInput.freezesEditor) return false;
        const shortcutArmed = consumePasteAsTextShortcut(pasteAsTextShortcutUntilRef);
        const bypassAutoAttachment = options?.bypassAutoAttachment === true || shortcutArmed;
        const promptLength = promptRef.current.length;
        if (
          !foldPastedText(text, bypassAutoAttachment, {
            start: promptLength,
            end: promptLength,
          })
        ) {
          return false;
        }
        focusComposer();
        return true;
      },
      citeAssistantText: (citation, sourceAnchor) =>
        insertComposerTextStable(
          formatAssistantCitationForComposer(citation, citation.comment),
          "cursor",
          { ensureLeadingBoundary: true, citationCommentAnchor: sourceAnchor },
        ),
      replyToResponse: (response) => {
        // An open question owns the composer, and its answer would not carry the reply.
        if (pendingUserInputs.length > 0 || projectSelectionRequired) return false;
        setComposerDraftReplyTo(composerDraftTarget, response);
        focusComposer();
        return true;
      },
      openModelPicker: openModelPickerStable,
      stepReasoningEffort: (direction) => {
        if (noProviderAvailable || pendingUserInputs.length > 0 || isEditingQueuedMessage) {
          return;
        }
        const change = getComposerReasoningStep({
          provider: selectedProvider,
          instanceId: selectedInstanceId,
          model: selectedModel,
          models: selectedProviderModels,
          modelOptions: composerModelOptions?.[selectedInstanceId],
          reportedModelSelection,
          prompt: promptRef.current,
          cursor: readComposerSnapshotStable().expandedCursor,
          direction,
        });
        if (!change) return;
        const draftStoreState = useComposerDraftStore.getState();
        draftStoreState.setProviderModelOptions(
          composerDraftTarget,
          selectedProvider,
          change.modelOptions,
          {
            instanceId: selectedInstanceId,
            model: selectedModel,
            persistSticky: shouldPersistStickyModelForTarget(composerDraftTarget, draftStoreState),
          },
        );
        applyThreadModelPick(composerDraftTarget);
        if (change.prompt !== promptRef.current) {
          applyPromptReplacementStable(0, promptRef.current.length, change.prompt, {
            expandedCursorAfterReplace: change.cursor,
          });
        }
      },
      toggleModelPicker: () => {
        if (isComposerModelPickerOpen) {
          setIsComposerModelPickerOpen(false);
        } else {
          openModelPickerStable();
        }
      },
      openControl: (command) => {
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
          composerBlurFrameRef.current = null;
        }
        flushSync(() => setIsComposerFocused(true));
        const shell = composerFormRef.current?.closest('[data-slot="composer-shell"]');
        const trigger = Array.from(
          shell?.querySelectorAll<HTMLButtonElement>(
            `button[data-composer-shortcut~="${command}"]:not(:disabled)`,
          ) ?? [],
        ).find(
          (element) =>
            !element.closest("[inert]") && element.checkVisibility({ visibilityProperty: true }),
        );
        if (!trigger) return;
        trigger.focus({ preventScroll: true });
        if (command === "composer.mode") markOpenToPermissions(trigger);
        if (command === "composer.effort") markOpenToEffort(trigger);
        trigger.click();
      },
      compactContext: compactThreadContextStable,
      isModelPickerOpen: () => isComposerModelPickerOpen,
      isCaretAtStart: () => {
        const range = composerEditorRef.current?.readSelectionRange();
        return range !== undefined && range.start === 0 && range.end === 0;
      },
      readSnapshot: () => {
        return readComposerSnapshotStable();
      },
      resetCursorState: (options?: {
        cursor?: number;
        prompt?: string;
        detectTrigger?: boolean;
      }) => {
        const promptForState = options?.prompt ?? promptRef.current;
        const cursor = clampCollapsedComposerCursor(
          promptForState,
          options?.cursor ?? 0,
          isLiteralPendingAnswer,
        );
        setComposerHighlightedItemId(null);
        setComposerCursor(cursor);
        resetComposerTrigger(
          options?.detectTrigger && !isLiteralPendingAnswer
            ? detectComposerTrigger(
                promptForState,
                expandCollapsedComposerCursor(promptForState, cursor),
              )
            : null,
        );
      },
      addTerminalContext: (selection: TerminalContextSelection) => {
        if (!activeThread) return;
        // Answers are plain text, so a terminal excerpt cannot ride along with one. Writing it
        // to the thread draft instead would hide it until the question closes.
        if (activePendingProgress) {
          toastManager.add({
            type: "info",
            title: resolveMessage(msg("Terminal output can't be added to a question answer.")),
            description: resolveMessage(
              msg("Answer or dismiss the question first, then add it to chat."),
            ),
          });
          return;
        }
        const snapshot = readComposerSnapshotStable();
        const context = {
          id: randomUUID(),
          threadId: activeThread.id,
          createdAt: new Date().toISOString(),
          ...selection,
        };
        const insertion = insertInlineContextReference(
          snapshot.value,
          snapshot.expandedCursor,
          terminalContextReference(context),
        );
        const nextCollapsedCursor = collapseExpandedComposerCursor(
          insertion.prompt,
          insertion.cursor,
        );
        const inserted = insertComposerDraftTerminalContext(
          composerDraftTarget,
          insertion.prompt,
          context,
          composerTerminalContexts.length,
        );
        if (!inserted) return;
        promptRef.current = insertion.prompt;
        setComposerCursor(nextCollapsedCursor);
        setComposerTrigger(detectComposerTrigger(insertion.prompt, insertion.cursor));
        window.requestAnimationFrame(() => {
          composerEditorRef.current?.focusAt(nextCollapsedCursor);
        });
      },
      getSendContext: () => ({
        answeringPendingUserInput: activePendingProgress !== null,
        shownPendingApprovalIds: pendingApprovals
          .map((approval) => approval.requestId)
          .filter((requestId) => !heldRequestIds.has(requestId)),
        prompt: promptRef.current,
        images: composerImagesRef.current,
        files: composerFilesRef.current,
        terminalContexts: composerTerminalContextsRef.current,
        previewAnnotations: composerPreviewAnnotations,
        reviewComments: composerReviewComments,
        threadContexts: composerThreadContexts,
        environmentContexts: composerEnvironmentContexts,
        selectedPromptEffort,
        selectedModelSelection,
        multipleModelSelections:
          routeKind === "draft" && multipleModelSelections !== null
            ? multipleModelSelections.map((selection) =>
                selection.instanceId === selectedModelSelection.instanceId &&
                selection.model === selectedModelSelection.model
                  ? selectedModelSelection
                  : selection,
              )
            : null,
        providerAvailable:
          multipleModelSelections !== null ||
          (!noProviderAvailable && providerSendBlockReason === null),
        selectedProvider,
        selectedModel,
        selectedProviderModels,
        collaborators: composerCollaborators,
      }),
      setMultipleModelSelections,
      validateProviderInput: (providerInput: string) => {
        const validationMessage = getComposerSubmissionValidationMessage({
          prompt: promptRef.current,
          providerInput,
          submissionTarget: "provider-turn",
        });
        providerInputRejectedRef.current = validationMessage !== null;
        setProviderInputSubmissionError(validationMessage);
        return validationMessage === null;
      },
    }),
    [
      activeThread,
      addComposerAttachments,
      addComposerFoldersStable,
      foldPastedText,
      composerDraftTarget,
      composerModelOptions,
      isEditingQueuedMessage,
      composerCursor,
      activePendingProgress,
      pendingApprovals,
      heldRequestIds,
      composerTerminalContexts,
      insertComposerDraftTerminalContext,
      setComposerDraftReplyTo,
      insertComposerTextStable,
      insertComposerTextAtEndStable,
      promptRef,
      composerImagesRef,
      composerFilesRef,
      composerTerminalContextsRef,
      composerPreviewAnnotations,
      composerReviewComments,
      composerThreadContexts,
      composerEnvironmentContexts,
      focusComposer,
      environmentId,
      primaryEnvironmentId,
      isLiteralPendingAnswer,
      pendingUserInputs.length,
      projectSelectionRequired,
      speechInput.freezesEditor,
      applyPromptReplacementStable,
      isComposerModelPickerOpen,
      openModelPickerStable,
      readComposerSnapshotStable,
      resetComposerTrigger,
      setComposerTrigger,
      selectedModel,
      selectedInstanceId,
      reportedModelSelection,
      selectedModelSelection,
      multipleModelSelections,
      setMultipleModelSelections,
      routeKind,
      noProviderAvailable,
      providerSendBlockReason,
      selectedPromptEffort,
      selectedProvider,
      selectedProviderModels,
      composerCollaborators,
      compactThreadContextStable,
    ],
  );

  // Built outside the form's JSX so typing, which rebuilds that JSX, leaves them cached.
  const composerAttachmentMediaRow =
    !isComposerCollapsedMobile &&
    (uncommittedSnapShotIds.length > 0 ||
      composerVideos.length > 0 ||
      standaloneComposerImages.length > 0 ||
      preparingComposerImages.length > 0) ? (
      <ComposerAttachmentMediaRow
        images={composerImages}
        expandedImages={standaloneComposerImages}
        preparingImages={preparingComposerImages}
        videos={composerVideos}
        pendingSnapShotAnimations={pendingSnapShotAnimations}
        pendingSnapShotIds={pendingSnapShotIds}
        uncommittedSnapShotIds={uncommittedSnapShotIds}
        nonPersistedImageIds={nonPersistedComposerImageIds}
        snapShotAnimations={settings.snapShotAnimations}
        supportsAttachmentUploads={supportsAttachmentUploads}
        maxFileAttachmentBytes={maxFileAttachmentBytes}
        environmentId={environmentId}
        attachmentDraftTarget={attachmentDraftTarget}
        canOperateThread={canOperateThread}
        onCopySnapshot={copyComposerSnapshotStable}
        onExpandImage={onExpandImage}
        onFileOpen={onFileOpen}
        onRemoveImage={removeComposerImage}
        onRemoveFile={removeComposerFileFromDraft}
      />
    ) : null;
  const composerAttachmentFileList =
    !isComposerCollapsedMobile && composerOtherFiles.length > 0 ? (
      <ComposerAttachmentFileList
        files={composerOtherFiles}
        resolvedTheme={resolvedTheme}
        supportsAttachmentUploads={supportsAttachmentUploads}
        maxFileAttachmentBytes={maxFileAttachmentBytes}
        fileStagingLimit={fileStagingLimit}
        environmentId={environmentId}
        attachmentDraftTarget={attachmentDraftTarget}
        canOperateThread={canOperateThread}
        onPreviewFile={setPreviewFileId}
        onRemoveFile={removeComposerFileFromDraft}
      />
    ) : null;
  const composerAttachButton = showComposerAttachAction ? (
    <ComposerAttachButton
      addComposerAttachments={addComposerAttachments}
      focusComposer={focusComposer}
    />
  ) : null;
  const requiresModifierToSend = composerRequiresModifier(settings.sendShortcut, prompt);
  const primarySendShortcutLabel = requiresModifierToSend
    ? formatShortcutLabel({
        key: "enter",
        modKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      })
    : formatShortcutLabel({
        key: "enter",
        modKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      });
  const alternateShortcutLabel = formatShortcutLabelsForCommand(
    keybindings,
    "composer.sendAlternate",
    {
      context: {
        composerFocus: true,
        draftThreadRoute: routeKind === "draft",
        turnRunning: true,
        composerRequiresModifier: requiresModifierToSend,
      },
    },
  );
  const stopShortcutLabel = formatShortcutLabelsForCommand(keybindings, "thread.stop", {
    context: {
      composerFocus: true,
      draftThreadRoute: routeKind === "draft",
      turnRunning: true,
    },
  });
  const isTurnRunningForComposer = isThreadRunning && !draftRunsLocally;
  const latestMascotThreadRun = activeThreadRuns.reduce<(typeof activeThreadRuns)[number] | null>(
    (latest, run) => (latest === null || run.ordinal >= latest.ordinal ? run : latest),
    null,
  );
  const canSteerEmptyQueue = canSteerEmptyQueuedRuns({
    routeKind,
    isTurnRunning: isTurnRunningForComposer,
    canSteer,
    canPromoteToSteer: queueWorkflow?.canPromoteToSteer === true,
    hasActiveRun: queueWorkflow?.activeRun != null,
    steerableQueuedCount,
    isEditingQueuedMessage,
    isSendBusy,
    isSendHeld: composerSendHeld,
    hasPendingProgress: Boolean(activePendingProgress),
    isComposerApprovalState,
    hasMessageToSend,
  });
  const stopPlaceholderSuffix = stopShortcutLabel
    ? isZh
      ? `，${stopShortcutLabel} 中断`
      : `, ${stopShortcutLabel} to stop`
    : "";
  const runningIdlePlaceholder =
    isTurnRunningForComposer && !isEditingQueuedMessage
      ? canSteerEmptyQueue && alternateShortcutLabel
        ? isZh
          ? `按 ${alternateShortcutLabel} 立即插话发送队首排队消息（共 ${steerableQueuedCount} 条）`
          : `Press ${alternateShortcutLabel} to steer next queued message (${steerableQueuedCount})`
        : followUpBehavior === "queue"
          ? alternateShortcutLabel && canSteer
            ? isZh
              ? `运行中：${primarySendShortcutLabel} 排队不打断，${alternateShortcutLabel} 立即发送${stopPlaceholderSuffix}`
              : `Running: ${primarySendShortcutLabel} to queue, ${alternateShortcutLabel} to send now${stopPlaceholderSuffix}`
            : isZh
              ? `运行中：${primarySendShortcutLabel} 加入待发队列（不打断）${stopPlaceholderSuffix}`
              : `Running: ${primarySendShortcutLabel} to queue without interrupting${stopPlaceholderSuffix}`
          : alternateShortcutLabel && canSteer
            ? isZh
              ? `运行中：${primarySendShortcutLabel} 立即发送，${alternateShortcutLabel} 排队不打断${stopPlaceholderSuffix}`
              : `Running: ${primarySendShortcutLabel} to steer, ${alternateShortcutLabel} to queue${stopPlaceholderSuffix}`
            : null
      : null;

  return (
    <>
      <form
        ref={composerFormRef}
        onSubmit={submitComposerStable}
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            composerSendHeld &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            cancelHeldSend();
          }
        }}
        onFocusCapture={(event) => {
          const activeElement = event.target;
          if (
            activeElement instanceof Element &&
            activeElement.closest('[data-testid="composer-editor"]')
          ) {
            onTypingGuardFocus();
          }
          if (composerControlsCollapsed && isInsideRestingComposerControlScope(activeElement)) {
            return;
          }
          if (isInsideCollapsedComposerControls(activeElement)) {
            return;
          }
          if (composerBlurFrameRef.current !== null) {
            window.cancelAnimationFrame(composerBlurFrameRef.current);
            composerBlurFrameRef.current = null;
          }
          setIsComposerFocused(true);
        }}
        onBlurCapture={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('[data-testid="composer-editor"]')
          ) {
            onTypingGuardBlur();
          }
          scheduleComposerCollapseCheck();
        }}
        onDragEnterCapture={(event) => {
          if (isInsideRestingComposerControlScope(event.target)) return;
          composerMentionDragHandlers.onDragEnter(event);
        }}
        onDragOverCapture={(event) => {
          if (isInsideRestingComposerControlScope(event.target)) return;
          composerMentionDragHandlers.onDragOver(event);
        }}
        onDragLeaveCapture={(event) => {
          if (isInsideRestingComposerControlScope(event.target)) return;
          onComposerMentionDragLeaveCapture(event);
        }}
        onDropCapture={(event) => {
          if (isInsideRestingComposerControlScope(event.target)) return;
          composerMentionDragHandlers.onDrop(event);
        }}
        className="mx-auto w-full min-w-0 max-w-[var(--pmx-chat-content-max-width,var(--chat-content-max-width,960px))]"
        data-chat-composer-form="true"
        {...threadContextDropTargetProps()}
      >
        <ComposerBanner.Dock>
          <ComposerBanner.Column>
            <ComposerBannerStack items={shelfItems} />
            {showComposerTopDrawer ? (
              <ComposerBanner.Attachment className="will-change-[transform,opacity] transition-[opacity,transform] duration-[180ms] ease-[cubic-bezier(0.32,0.72,0,1)] starting:translate-y-1.5 starting:opacity-0 motion-reduce:transition-none motion-reduce:starting:translate-y-0">
                <ComposerBanner.Root
                  data-chat-composer-top-drawer="true"
                  variant={
                    showComposerApprovalCard
                      ? activePendingApprovalExtremeRisk
                        ? "error"
                        : "warning"
                      : "info"
                  }
                >
                  {showComposerApprovalCard && activePendingApproval && onRespondToApproval ? (
                    <ComposerPendingApprovalCard
                      approval={activePendingApproval}
                      pendingCount={visiblePendingApprovalCount}
                      isResponding={
                        activePendingIsResponding ||
                        respondingRequestIds.includes(activePendingApproval.requestId)
                      }
                      canOperateThread={canOperateThread}
                      isChiefWorkspace={isChiefWorkspace}
                      onRespondToApproval={onRespondToApproval}
                    />
                  ) : null}
                  {pendingUserInputs.length > 0 ? (
                    <ComposerPendingUserInputPanel
                      pendingUserInputs={pendingUserInputs}
                      cwd={gitCwd ?? undefined}
                      threadRef={routeThreadRef}
                      disabled={
                        !canOperateThread ||
                        primaryActionEnvironmentUnavailable ||
                        primaryActionSendDisabledReason !== null
                      }
                      respondingRequestIds={
                        activePendingIsResponding && activePendingUserInput
                          ? [...respondingRequestIds, activePendingUserInput.requestId]
                          : respondingRequestIds
                      }
                      answers={activePendingDraftAnswers}
                      questionIndex={activePendingQuestionIndex}
                      canAdvance={pendingPrimaryAction?.canAdvance ?? false}
                      canSubmit={voiceInputActive || (pendingPrimaryAction?.isComplete ?? false)}
                      onToggleOption={onSelectActivePendingUserInputOption}
                      onAdvance={onAdvanceActivePendingUserInput}
                      onPreviousQuestion={onPreviousActivePendingUserInputQuestion}
                      onSubmitAnswer={() => {
                        submitComposer(undefined, "auto", "foreground");
                      }}
                      onDismiss={onDismissActivePendingUserInput}
                    />
                  ) : null}
                </ComposerBanner.Root>
              </ComposerBanner.Attachment>
            ) : null}
          </ComposerBanner.Column>
          <ComposerStashBadge
            count={stashQueue.length}
            menuOpen={isStashMenuOpen}
            pulseKey={stashPulseKey}
            onToggleMenu={toggleStashMenuStable}
          />
        </ComposerBanner.Dock>
        <div className="relative">
          <ComposerMascotRoofStage
            selectedModel={selectedModelForPickerWithCustomFallback || selectedModel || null}
            providerStatus={selectedProviderStatus}
            driverKind={selectedProvider ?? null}
            instanceId={selectedInstanceId ?? null}
            isWorking={isTurnRunningForComposer || isSendBusy}
            isWaiting={
              showComposerApprovalCard ||
              pendingUserInputs.length > 0 ||
              latestMascotThreadRun?.status === "waiting"
            }
            hasTopDrawerOverlap={
              showComposerTopDrawer || shelfItems.length > 0 || Boolean(props.hasPinnedQueueAbove)
            }
            latestRunId={latestMascotThreadRun?.id ?? null}
            latestRunStatus={latestMascotThreadRun?.status ?? null}
            promptLength={prompt.length}
            promptActive={prompt.trim().length > 0}
            onOpenExtensionsSidebar={props.onOpenExtensionsSidebar}
            hidden={
              isBtwComposer ||
              shouldHideComposerMascot({
                hiddenThread,
                backgroundThread,
                isComposerCollapsedMobile,
                inVisibleSplitPane,
              })
            }
          />
          <ComposerSeasonalPropStage
            hasTopDrawerOverlap={
              showComposerTopDrawer || shelfItems.length > 0 || Boolean(props.hasPinnedQueueAbove)
            }
            hidden={
              isBtwComposer ||
              shouldHideComposerMascot({
                hiddenThread,
                backgroundThread,
                isComposerCollapsedMobile,
                inVisibleSplitPane,
              })
            }
          />
          <ComposerSurface.Main
            ref={composerMainSurfaceRef}
            data-inline-resting-controls="true"
            data-pmx-composer-layout={isBtwComposer ? "btw" : "agy"}
            data-pmx-btw-composer={isBtwComposer ? "1" : undefined}
            data-pmx-composer-active={isTurnRunningForComposer || isSendBusy ? "1" : "0"}
            className={cn(
              isBtwComposer ? "rounded-2xl p-1" : "rounded-3xl p-1",
              composerProviderState.composerFrameClassName,
            )}
          >
            {/* 上方存在排队消息 / 抽屉 / 货架等叠层时，隐藏 Pet 与季节吉祥物以兼容排版，但保留季节/节气上下文堆条 */}
            <ComposerSeasonalFrameOverlay
              layer="roof"
              hideRoofBuildup={isBtwComposer || isComposerCollapsedMobile}
              compactOverlap={
                showComposerTopDrawer || shelfItems.length > 0 || Boolean(props.hasPinnedQueueAbove)
              }
            />
            {!isComposerCollapsedMobile && !isBtwComposer ? (
              <div
                data-pmx-composer-top-tray="1"
                className="relative z-[1] flex min-w-0 flex-wrap items-center justify-between gap-1 px-2 pb-1.5 pt-0.5 text-xs"
              >
                <ComposerWorkspaceLocationBar variant="top-tray" target={composerDraftTarget} />
                <div className="ms-auto flex shrink-0 items-center gap-1">
                  {activeArenaMembership !== null ? (
                    (() => {
                      const { arena, competitor } = activeArenaMembership;
                      const adoptKey = `adopt:${arenaThreadKey(competitor.threadRef)}`;
                      const isAdoptingThis = arenaBusyKey === adoptKey;
                      const branchSuffix = formatArenaBranchSuffix(competitor.branch);
                      return (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                data-composer-arena-adopt-button="true"
                                data-composer-arena-branch={branchSuffix}
                                disabled={arenaBusyKey !== null}
                                aria-label={gt("Adopt this branch")}
                                onClick={() => void adoptArenaCompetitor(arena, competitor)}
                                className="motion-press inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-diff-addition/45 bg-diff-addition/14 px-2 text-2xs font-medium text-foreground transition-colors outline-none hover:bg-diff-addition/24 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-diff-addition/40 active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {isAdoptingThis ? (
                                  <Loader2Icon
                                    className="size-3 shrink-0 animate-spin text-diff-addition"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <GitMergeIcon
                                    className="size-3 shrink-0 text-diff-addition"
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="whitespace-nowrap">
                                  {isAdoptingThis ? gt("Merging...") : gt("Adopt this branch")}
                                </span>
                              </button>
                            }
                          />
                          <TooltipPopup side="top">
                            {gt("Adopt {branch} into {base} and clean up other arena branches", {
                              branch: branchSuffix,
                              base: arena.baseBranch,
                            })}
                          </TooltipPopup>
                        </Tooltip>
                      );
                    })()
                  ) : splitArenaAvailable ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            data-composer-split-arena-button="true"
                            aria-label={gt("Split Arena (multi-model comparison)")}
                            onClick={() => openSplitArenaDialog(promptRef.current)}
                            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent text-foreground/78 transition-colors outline-none hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-foreground/25 dark:text-foreground/76 dark:hover:bg-white/10 dark:hover:text-foreground"
                          >
                            <SwordsIcon
                              className="size-3.5 shrink-0 opacity-75"
                              aria-hidden="true"
                            />
                          </button>
                        }
                      />
                      <TooltipPopup side="top">
                        {gt("Compare 2–4 models side by side in isolated Git worktrees")}
                      </TooltipPopup>
                    </Tooltip>
                  ) : null}
                  <ComposerCollaboratorsPopover
                    draftTarget={composerDraftTarget}
                    providerInstanceEntries={providerInstanceEntries}
                    modelOptionsByInstance={modelOptionsByInstance}
                    disabled={!canOperateThread}
                  />
                </div>
              </div>
            ) : null}
            <div
              ref={composerSurfaceRef}
              data-pmx-composer-inner-card="1"
              data-chat-composer-surface="true"
              data-chat-composer-mobile-collapsed={isComposerCollapsedMobile ? "true" : "false"}
              className={cn(
                "relative overflow-hidden rounded-[16px] transition-[background-color] duration-200",
                "in-data-[thread-context-over]:bg-accent/45 in-data-[thread-context-over]:ring-1 in-data-[thread-context-over]:ring-inset in-data-[thread-context-over]:ring-primary/70",
                isDragOverComposer ? "bg-accent/45 ring-1 ring-inset ring-primary/70" : null,
                projectSelectionRequired ? "opacity-75" : null,
                composerProviderState.composerSurfaceClassName,
              )}
            >
              <ComposerSeasonalFrameOverlay layer="frame" />
              <div className="relative z-[1]">
                {showCollapsedMobilePromptRow ? (
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <button
                      type="button"
                      data-chat-composer-transition-prompt="true"
                      className={cn(
                        "min-w-0 flex-1 truncate bg-transparent p-0 text-left text-sm focus:outline-none",
                        prompt.trim() ? "text-foreground" : "text-placeholder",
                      )}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={expandMobileComposerStable}
                      aria-label={gt("Expand composer")}
                    >
                      {prompt.trim() ? (
                        <CollapsedComposerPromptPreview
                          prompt={prompt}
                          skills={selectedProviderSkills}
                          contextRecords={composerContextRecords}
                          theme={resolvedTheme}
                        />
                      ) : showProviderUnavailable ? (
                        gt("Enable a provider in Settings")
                      ) : (
                        gt("Ask anything...")
                      )}
                    </button>
                    {collapsedComposerImagePreviews}
                    <CollapsedComposerStopAction
                      key={`${environmentId}:${activeThreadId ?? "new"}`}
                      canOperateThread={canOperateThread}
                      canInterrupt={canInterrupt}
                      runId={activeThread?.runtime?.activeRunId ?? null}
                      hasSendableContent={hasMessageToSend}
                      isEditingQueuedMessage={isEditingQueuedMessage}
                      stopShortcutLabel={stopShortcutLabel}
                      onInterrupt={handleInterruptPrimaryActionStable}
                    >
                      <button
                        type="button"
                        data-chat-composer-transition-actions="true"
                        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-message-action text-message-action-foreground hover:brightness-110 disabled:opacity-64"
                        style={
                          !collapsedComposerPrimaryActionDisabled
                            ? {
                                backgroundColor: "var(--pmx-accent, var(--message-action))",
                                color: "var(--pmx-accent-ink, var(--message-action-foreground))",
                              }
                            : undefined
                        }
                        disabled={collapsedComposerPrimaryActionDisabled}
                        aria-label={collapsedComposerPrimaryActionLabel}
                        aria-busy={composerSendHeld || isSendBusy || undefined}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (showResumeAction) onResume();
                          else if (props.resumeCompactionTokens !== null && !props.keepFullHistory)
                            expandMobileComposer();
                          else submitComposer();
                        }}
                      >
                        {composerSendHeld || isSendBusy ? (
                          <Spinner size="sm" aria-hidden="true" />
                        ) : showResumeAction ? (
                          <PlayIcon className="size-4 fill-current" aria-hidden="true" />
                        ) : (
                          <ArrowRightIcon
                            className="size-4"
                            aria-hidden="true"
                            data-composer-send-icon="arrow-right"
                          />
                        )}
                      </button>
                    </CollapsedComposerStopAction>
                  </div>
                ) : null}

                <div
                  ref={(node) => {
                    setComposerMenuAnchor(node);
                    const stopObserving = observeWrappedPrompt(node);
                    return () => {
                      setComposerMenuAnchor(null);
                      stopObserving?.();
                    };
                  }}
                  data-chat-composer-body="true"
                  className={cn(
                    "relative px-3.5 pb-1.5",
                    "pt-2.5 sm:pt-3",
                    isComposerCollapsedMobile && "hidden",
                  )}
                >
                  {isStashMenuOpen && !composerMenuOpen && (
                    <ComposerCommandMenuLayer anchor={composerMenuAnchor} canOverflowTop>
                      <ComposerStashMenu
                        composerFormRef={composerFormRef}
                        entries={stashQueue}
                        stashShortcutLabel={shortcutLabelForCommand(keybindings, "composer.stash", {
                          context: {
                            terminalFocus: false,
                            terminalOpen,
                            modelPickerOpen: false,
                          },
                        })}
                        onRestore={restoreStashEntryStable}
                        onDelete={deleteStashEntryStable}
                        onClose={() => setIsStashMenuOpen(false)}
                      />
                    </ComposerCommandMenuLayer>
                  )}

                  <div role="status" aria-atomic="true" className="sr-only">
                    {composerSuggestionsVisible && composerMenuItems.length === 0
                      ? isComposerMenuLoading
                        ? composerTriggerKind === "pull-request"
                          ? gt("Finding pull request...")
                          : composerTriggerKind === "skill" ||
                              composerTriggerKind === "slash-command"
                            ? gt("Searching workspace skills...")
                            : gt("Searching workspace files...")
                        : composerMenuEmptyState
                      : ""}
                  </div>
                  {composerSuggestionsVisible && (
                    <ComposerCommandMenuLayer anchor={composerMenuAnchor}>
                      <ComposerCommandMenu
                        listId={composerSuggestionListId}
                        items={composerMenuItems}
                        resolvedTheme={resolvedTheme}
                        isLoading={isComposerMenuLoading}
                        triggerKind={composerTriggerKind}
                        emptyStateText={composerMenuEmptyState}
                        activeItemId={activeComposerMenuItem?.id ?? null}
                        onHighlightedItemChange={onComposerMenuItemHighlightedStable}
                        onSelect={onSelectComposerItemStable}
                      />
                    </ComposerCommandMenuLayer>
                  )}

                  {hasComposerTopAttachmentStrip({
                    collapsedMobile: isComposerCollapsedMobile,
                    hasPendingUserInputs: pendingUserInputs.length > 0,
                    editingQueuedAttachmentCount: editingQueuedAttachments?.length ?? 0,
                    hasMediaRow: composerAttachmentMediaRow !== null,
                    hasFileList: composerAttachmentFileList !== null,
                  }) ? (
                    <div
                      data-composer-attachment-divider="true"
                      className="mb-2.5 border-b border-border/55 [&>*:last-child]:mb-2.5 [[data-pmx-glass='1']_&]:border-white/12"
                    >
                      {!isComposerCollapsedMobile &&
                        pendingUserInputs.length === 0 &&
                        editingQueuedAttachments !== null &&
                        editingQueuedAttachments.length > 0 && (
                          <ComposerQueuedAttachmentRow
                            attachments={editingQueuedAttachments}
                            onRemove={onRemoveEditingQueuedAttachment}
                          />
                        )}
                      {composerAttachmentMediaRow}
                      {composerAttachmentFileList}
                    </div>
                  ) : null}

                  <div
                    className={cn(
                      "relative transition-opacity duration-150",
                      composerSendHeld && "opacity-65",
                    )}
                  >
                    {previewFile ? (
                      <ComposerFilePreviewDialog
                        file={previewFile}
                        onRemove={removeComposerFileFromDraft}
                        onPreviewFileIdChange={setPreviewFileId}
                      />
                    ) : null}
                    <ComposerContextActionsContext value={composerContextActions}>
                      <ComposerPromptEditor
                        draftKey={composerDraftTargetKey}
                        // Switching threads lands focus here, so the label names the thread.
                        ariaLabel={
                          activeThread
                            ? gt("Message {title}", { title: activeThread.title })
                            : gt("Message", { $context: "noun, label of the message input" })
                        }
                        suggestionListId={composerSuggestionListId}
                        activeSuggestionId={
                          composerSuggestionListVisible && activeComposerMenuItem
                            ? composerSuggestionOptionId(
                                composerSuggestionListId,
                                activeComposerMenuItem.id,
                              )
                            : undefined
                        }
                        editorRef={composerEditorRef}
                        richTextEnabled={settings.composerRichTextEnabled}
                        literalText={isLiteralPendingAnswer}
                        isPathQueryActive={isPathQueryActiveStable}
                        value={activePendingProgress ? activePendingProgress.customAnswer : prompt}
                        cursor={composerCursor}
                        contextRecords={composerContextRecords}
                        buildContextClipboardFragment={buildContextClipboardFragmentStable}
                        importContextFragment={importContextFragmentStable}
                        skills={selectedProviderSkills}
                        className={cn(showMobilePendingAnswerActions && "max-sm:pb-12")}
                        onChange={onPromptChangeStable}
                        onCommandKeyDown={onComposerCommandKeyStable}
                        onPageScrollKeyDown={onPageScrollKeyDown}
                        onPageScrollKeyUp={onPageScrollKeyUp}
                        onPageScrollRelease={onPageScrollRelease}
                        onCitationSubmitAndSend={submitCitationAndSendStable}
                        onCitationDraftSave={saveCitationDraftToPromptStable}
                        onPaste={onComposerPasteStable}
                        placeholder={
                          isComposerApprovalState
                            ? activePendingApproval?.supportsFeedback
                              ? gt("Send feedback to decline this request")
                              : gt("Send a message to decline and redirect the agent")
                            : activePendingProgress
                              ? isChoiceOnlyPendingQuestion
                                ? gt("Choose an option above")
                                : activePendingProgress.activeQuestion?.options.length === 0
                                  ? gt("Type your answer")
                                  : gt(
                                      "Type your own answer, or leave this blank to use the selected option",
                                    )
                              : projectSelectionRequired
                                ? gt("Choose a project above to start a thread")
                                : showProviderUnavailable
                                  ? gt("Enable a provider in Settings to send a message")
                                  : (runningIdlePlaceholder ??
                                    offeredPromptSuggestion ??
                                    (isBtwComposer
                                      ? gt("Ask a side question, @ mention files, / commands")
                                      : m(ORCA_COMPOSER_PLACEHOLDER)))
                        }
                        placeholderSuffix={
                          offeredPromptSuggestion !== null ? (
                            // The placeholder ignores pointer events so clicks reach the editor; only this hint opts back in.
                            <button
                              type="button"
                              tabIndex={-1}
                              aria-label={gt("Use suggested prompt")}
                              className="pointer-events-auto ml-2 inline-flex cursor-pointer rounded align-[1px] [&:hover_kbd]:text-foreground"
                              onPointerDown={(event) => event.preventDefault()}
                              onClick={() => {
                                const accepted = promptSuggestionToAccept(
                                  offeredPromptSuggestion,
                                  promptRef.current,
                                );
                                if (accepted !== null) applyPromptReplacementStable(0, 0, accepted);
                              }}
                            >
                              <Kbd variant="outline">⇥ Tab</Kbd>
                            </button>
                          ) : undefined
                        }
                        disabled={
                          projectSelectionRequired ||
                          isChoiceOnlyPendingQuestion ||
                          activePendingIsResponding ||
                          speechInput.freezesEditor
                        }
                      />
                    </ComposerContextActionsContext>
                    {showMobilePendingAnswerActions ? (
                      <div
                        data-chat-composer-mobile-pending-actions="true"
                        className="absolute bottom-0 right-0 flex items-center justify-end gap-1"
                      >
                        <ComposerPrimaryActions
                          compact
                          canOperateThread={canOperateThread}
                          pendingAction={pendingPrimaryAction}
                          isRunning={false}
                          canInterrupt={false}
                          isSendBusy={isSendBusy}
                          sendDisabledReason={primaryActionSendDisabledReason}
                          isEnvironmentUnavailable={primaryActionEnvironmentUnavailable}
                          isPreparingWorktree={false}
                          hasSendableContent={false}
                          preserveComposerFocusOnPointerDown
                          onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                          onInterrupt={handleInterruptPrimaryActionStable}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>

                <ComposerPromptLengthValidation
                  message={providerInputSubmissionError ?? composerSubmissionError}
                />

                {speechInput.preview ? (
                  // column-reverse pins the scroll to the bottom; the single inner div keeps the text in normal order.
                  <div
                    aria-label={gt("Live transcription")}
                    className="mx-3 mb-3 flex max-h-32 flex-col-reverse overflow-y-auto rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap sm:mx-4"
                  >
                    <div>
                      <span>{speechInput.preview.committed}</span>
                      <span className="text-muted-foreground">{speechInput.preview.tentative}</span>
                    </div>
                  </div>
                ) : null}

                {isComposerCollapsedMobile && speechInput.state.phase === "idle" ? null : (
                  <div
                    data-chat-composer-footer="true"
                    data-composer-telemetry-wrapped={isComposerTelemetryWrapped ? "true" : "false"}
                    className={cn(
                      "flex min-w-0 flex-col gap-1 overflow-visible px-2.5 pb-2 pt-0.5",
                      pendingUserInputs.length > 0 && "pt-2",
                      showMobilePendingAnswerActions &&
                        speechInput.state.phase === "idle" &&
                        "hidden sm:flex",
                    )}
                  >
                    <div className="flex min-w-0 w-full flex-nowrap items-center justify-between gap-2">
                      {!dictationTakesFooter ? (
                        <div
                          data-chat-composer-actions="left"
                          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-clip"
                        >
                          {composerAttachButton}
                          <div
                            ref={attachExpandedComposerControls}
                            data-chat-composer-controls="footer"
                            data-chat-composer-footer-controls="true"
                            className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-x-clip [&_button]:max-w-full [&_button]:min-w-0"
                          >
                            {composerControls}
                          </div>
                        </div>
                      ) : null}
                      <div
                        data-chat-composer-actions="right"
                        data-chat-composer-transition-actions="true"
                        data-chat-composer-primary-actions-compact={
                          isComposerPrimaryActionsCompact ? "true" : "false"
                        }
                        className={cn(
                          "flex min-w-0 shrink-0 flex-nowrap items-center justify-end gap-1.5",
                          dictationTakesFooter && "flex-1",
                        )}
                      >
                        {!dictationTakesFooter && !isComposerTelemetryWrapped && !hiddenThread ? (
                          <ComposerLiveTelemetryStrip
                            placement="inline"
                            threadId={activeThreadId ?? routeThreadRef.threadId}
                            contextWindow={props.contextWindow ?? null}
                            providerStatuses={providerStatuses}
                            selectedModelId={reportedModelSelection?.model ?? selectedModel ?? null}
                            selectedProvider={selectedProvider ?? null}
                            className="ms-0"
                          />
                        ) : null}
                        {!dictationTakesFooter &&
                        !showProviderUnavailable &&
                        compatibleRuntimeModeOptions.length > 0 ? (
                          <ComposerFooterModeControls
                            runtimeMode={compatibleRuntimeMode}
                            runtimeModeOptions={compatibleRuntimeModeOptions}
                            size="sm"
                            hidden={dictationTakesFooter || composerControlsCollapsed}
                            accessDisplay="icon"
                            emphasized={compatibleRuntimeMode !== props.defaultRuntimeMode}
                            readOnlyBtwLock={props.readOnlyBtwLock === true}
                            btwModeCeiling={props.btwParentRuntimeModeCeiling}
                            chiefWorkspaceMode={chiefWorkspaceMode}
                            onRuntimeModeChange={handleEffectiveRuntimeModeChange}
                          />
                        ) : null}
                        <div
                          data-pmx-composer-primary-cluster="true"
                          className="inline-flex shrink-0 items-center gap-1.5"
                        >
                          <ComposerFooterPrimaryActions
                            // Stop state belongs to one thread; the composer stays mounted across threads.
                            key={`${environmentId}:${activeThreadId ?? "new"}`}
                            compact={isComposerPrimaryActionsCompact}
                            canOperateThread={canOperateThread}
                            pendingAction={pendingPrimaryAction}
                            hidePendingActionButtons={pendingUserInputs.length > 0}
                            isRunning={isTurnRunningForComposer}
                            canInterrupt={canInterrupt}
                            runId={activeThread?.runtime?.activeRunId ?? null}
                            followUpBehavior={followUpBehavior}
                            canSteer={canSteer}
                            sendShortcutLabel={primarySendShortcutLabel}
                            alternateShortcutLabel={alternateShortcutLabel}
                            stopShortcutLabel={stopShortcutLabel}
                            escStopArmed={escStopArmed}
                            queuedCount={canSteerEmptyQueue ? steerableQueuedCount : 0}
                            voiceInputActive={voiceInputActive}
                            isSendBusy={isSendBusy}
                            isSendHeld={composerSendHeld}
                            sendDisabledReason={primaryActionSendDisabledReason}
                            isEnvironmentUnavailable={primaryActionEnvironmentUnavailable}
                            isPreparingWorktree={isPreparingWorktree}
                            hasSendableContent={hasMessageToSend || voiceInputActive}
                            canResume={showResumeAction}
                            preserveComposerFocusOnPointerDown={isMobileViewport}
                            isEditingQueuedMessage={isEditingQueuedMessage}
                            onSubmitMessage={handleSubmitMessageStable}
                            onAlternateSubmitMessage={handleAlternateSubmitMessageStable}
                            onSteerQueuedMessages={
                              canSteerEmptyQueue ? steerQueuedMessagesStable : undefined
                            }
                            onResume={onResume}
                            onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                            onInterrupt={handleInterruptPrimaryActionStable}
                            compactBeforeSendTokens={props.resumeCompactionTokens}
                            hideCompactToggle={dictationTakesFooter}
                            keepFullHistory={props.keepFullHistory}
                            onToggleKeepFullHistory={props.onToggleKeepFullHistory}
                          >
                            {speechInput.available ? (
                              <>
                                <ComposerSpeechRecordingPill
                                  state={speechInput.state}
                                  progress={null}
                                  finishShortcutLabel={dictationShortcutLabel}
                                  cancelShortcutLabel="Esc"
                                  level={speechInput.level}
                                  recordingStartedAt={speechInput.recordingStartedAt}
                                  disabled={dictationDisabled}
                                  onStart={() => void speechInput.start()}
                                  onStop={() => void speechInput.stop()}
                                  onCancel={() => speechInput.cancel()}
                                  onSkipPostProcessing={() => speechInput.skipPostProcessing()}
                                />
                                <ComposerSpeechButton
                                  state={speechInput.state}
                                  shortcutLabel={dictationShortcutLabel}
                                  disabled={dictationDisabled}
                                  onStart={() => void speechInput.start()}
                                />
                              </>
                            ) : null}
                            <VoiceInputSetup
                              environmentId={speechInput.transcriptionEnvironmentId}
                              open={speechInput.setup.open}
                              step={speechInput.setup.step}
                              status={speechInput.status}
                              model={speechInput.setup.model}
                              language={speechInput.setup.language}
                              downloading={speechInput.setup.downloading}
                              error={speechInput.setup.error}
                              onOpenChange={speechInput.setup.setOpen}
                              onRetryCatalog={speechInput.setup.retryCatalog}
                              onDownload={() => void speechInput.setup.download()}
                              onCancelDownload={() => void speechInput.setup.cancelDownload()}
                              onStartRecording={() => void speechInput.setup.startRecording()}
                            />
                          </ComposerFooterPrimaryActions>
                        </div>
                      </div>
                    </div>
                    {!dictationTakesFooter && isComposerTelemetryWrapped && !hiddenThread ? (
                      <div
                        data-composer-telemetry-wrap-row="true"
                        className="flex min-w-0 w-full items-center justify-end overflow-x-clip border-t border-border/25 pt-1"
                      >
                        <ComposerLiveTelemetryStrip
                          placement="inline"
                          threadId={activeThreadId ?? routeThreadRef.threadId}
                          contextWindow={props.contextWindow ?? null}
                          providerStatuses={providerStatuses}
                          selectedModelId={reportedModelSelection?.model ?? selectedModel ?? null}
                          selectedProvider={selectedProvider ?? null}
                          className="ms-0"
                        />
                      </div>
                    ) : null}
                  </div>
                )}
                {showInlineRestingControls ? (
                  <div className="h-8">
                    <div
                      ref={setInlineRestingControlsHost}
                      className="absolute bottom-2 inset-x-4 min-w-0"
                    >
                      <div
                        ref={attachRestingComposerControls}
                        data-chat-composer-resting-controls="true"
                        aria-hidden={restingControlsVisible ? undefined : true}
                        inert={restingControlsVisible ? undefined : true}
                        className={cn(
                          "relative flex w-max min-w-0 max-w-full items-center gap-1 text-muted-foreground/70 [&_button]:text-xs!",
                          !restingControlsVisible && "invisible",
                        )}
                      >
                        {composerControls}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </ComposerSurface.Main>
        </div>
      </form>
      {splitArenaAvailable && props.splitArenaContext ? (
        <SplitArenaLaunchDialog
          open={splitArenaDialogOpen}
          onOpenChange={setSplitArenaDialogOpen}
          environmentId={environmentId}
          projectId={props.splitArenaContext.projectId}
          projectCwd={props.splitArenaContext.projectCwd}
          baseBranch={props.splitArenaContext.baseBranch}
          runtimeMode={compatibleRuntimeMode}
          initialPrompt={splitArenaInitialPrompt}
          currentModelSelection={selectedModelSelection}
          providerInstanceEntries={providerInstanceEntries}
          modelOptionsByInstance={modelOptionsByInstance}
          onLaunched={() => {
            setComposerDraftPrompt(composerDraftTarget, "");
            promptRef.current = "";
          }}
        />
      ) : null}
    </>
  );
});
