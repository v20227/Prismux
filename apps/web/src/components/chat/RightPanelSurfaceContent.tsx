import { useGT } from "gt-react";
import type {
  ChatFileAttachment,
  EditorId,
  EnvironmentId,
  IssueTrackerKind,
  PreviewAnnotationPayload,
  ProjectId,
  ResolvedKeybindingsConfig,
  ScopedThreadRef,
  ThreadId,
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@prismux/core-contracts";
import { scopedThreadKey } from "@prismux/client-runtime/environment";
import { lazy, Suspense } from "react";
import {
  LinkedItemsEmptySurface,
  PullRequestEmptySurface,
  SideChatEmptySurface,
  type ExistingBtwSideThreadItem,
} from "./RightPanelEmptySurfaces";
import SideThreadPane from "./SideThreadPane";
import type { ComposerImageAttachment, DraftId } from "../../composerDraftStore";
import type { ShortcutMatchContext } from "../../keybindings";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import type { PersistentThreadTerminalPanelProps } from "../PersistentThreadTerminals";
import { pullRequestPanelContext } from "../pullRequest/pullRequestDetail.logic";
import { PullRequestDetailGhost } from "../pullRequest/PullRequestGhosts";
import { PullRequestsUnavailableState } from "../pullRequest/PullRequestsUnavailableState";
import { useDeviceSupportEnabled } from "~/state/device";
import type { AgentAuxViewModel } from "../../prismux/agentAux/agentAux.logic";
import type { SessionAssetsProjectionLike } from "../assets/sessionAssets.logic";
import type { ResolvedProposedPlan } from "./planReview.logic";

const LinkedThreadPane = lazy(() =>
  import("./LinkedThreadPane").then((module) => ({ default: module.LinkedThreadPane })),
);
const PersistentThreadTerminalPanel = lazy(() =>
  import("../PersistentThreadTerminals").then((module) => ({
    default: module.PersistentThreadTerminalPanel,
  })),
);
const IssueDetailPanel = lazy(() =>
  import("../issue/IssueDetailPanel").then((module) => ({ default: module.IssueDetailPanel })),
);
const PullRequestDetailPanel = lazy(() =>
  import("../pullRequest/PullRequestDetailPanel").then((module) => ({
    default: module.PullRequestDetailPanel,
  })),
);
const ThreadPullRequestsPanel = lazy(() =>
  import("../pullRequest/ThreadPullRequestsPanel").then((module) => ({
    default: module.ThreadPullRequestsPanel,
  })),
);
const PrismuxWallpaperQuickPanel = lazy(() =>
  import("../../prismux/PrismuxWallpaperQuickPanel").then((module) => ({
    default: module.PrismuxWallpaperQuickPanel,
  })),
);
const AgentAuxPanel = lazy(() =>
  import("../../prismux/agentAux/AgentAuxPanel").then((module) => ({
    default: module.AgentAuxPanel,
  })),
);
const SessionAssetsPanel = lazy(() =>
  import("../assets/SessionAssetsPanel").then((module) => ({
    default: module.SessionAssetsPanel,
  })),
);
const PlanReviewPanel = lazy(() =>
  import("./PlanReviewPanel").then((module) => ({
    default: module.PlanReviewPanel,
  })),
);
const PreviewPanel = lazy(() =>
  import("../preview/PreviewPanel").then((module) => ({ default: module.PreviewPanel })),
);
const DiffPanel = lazy(() => import("../DiffPanel"));
const DevicePanel = lazy(() =>
  import("../device/DevicePanel").then((module) => ({ default: module.DevicePanel })),
);
const FilePreviewPanel = lazy(() => import("../files/FilePreviewPanel"));

function DeviceSurfaceGate(props: {
  readonly threadRef: ScopedThreadRef;
  readonly surface: Extract<RightPanelSurface, { kind: "device" }>;
  readonly visible: boolean;
  readonly onClose: () => void;
}) {
  const deviceSupportEnabled = useDeviceSupportEnabled(props.threadRef.environmentId);
  if (!deviceSupportEnabled) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
        <p className="font-medium text-foreground">手机与移动设备模拟器已关闭</p>
        <p>请前往「设置 → 浏览器与设备」开启移动设备支持后使用。</p>
      </div>
    );
  }
  return (
    <Suspense fallback={null}>
      <DevicePanel
        mode="embedded"
        threadRef={props.threadRef}
        key={props.surface.id}
        surface={props.surface}
        visible={props.visible}
        onDismissSetup={props.onClose}
      />
    </Suspense>
  );
}

type RightPanelTerminalProps = Omit<
  PersistentThreadTerminalPanelProps,
  "visible" | "threadRef" | "surface"
>;

interface RightPanelPullRequestProps {
  readonly capabilityKnown: boolean;
  readonly supported: boolean;
  readonly isServerThread?: boolean;
  readonly projectId: ProjectId | null;
  readonly pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  readonly linkedPullRequest: ThreadLinkedPullRequest | null;
  readonly branchPullRequest: ThreadLinkedPullRequest | null | undefined;
  readonly onBack: (() => void) | undefined;
  readonly onOpenLinkedItems?: (() => void) | undefined;
}

interface RightPanelSideChatProps {
  readonly canStart: boolean;
  readonly disabledReason: string | null;
  readonly onStart?: (() => void) | undefined;
  readonly onQuickAsk?: ((question: string) => Promise<boolean> | boolean | void) | undefined;
  readonly isServerThread?: boolean | undefined;
  readonly existingSideThreads?: ReadonlyArray<ExistingBtwSideThreadItem> | undefined;
  readonly onOpenExistingSideThread?: ((threadId: ThreadId) => void) | undefined;
}

interface RightPanelFileProps {
  readonly projectId?: ProjectId | undefined;
  readonly projectName: string | null;
  readonly workspaceRoot: string | undefined;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly pendingSurfaceIds: ReadonlySet<string>;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onPendingChange: (relativePath: string, pending: boolean) => void;
}

interface RightPanelAgentAuxProps {
  readonly model: AgentAuxViewModel | null;
  readonly isLoading?: boolean;
  readonly onRefresh?: () => void;
  readonly onOpenChildThread?: (threadId: ThreadId) => void;
}

interface RightPanelSessionAssetsProps {
  readonly isServerThread: boolean;
  readonly projection: SessionAssetsProjectionLike | null;
  readonly workspaceRoot: string | undefined;
  readonly onOpenFile?: ((relativePath: string) => void) | undefined;
  readonly onOpenAttachment?: ((attachment: ChatFileAttachment) => void) | undefined;
  readonly onCopyPath?: ((path: string) => void) | undefined;
}

interface RightPanelPlanReviewProps {
  readonly plan: ResolvedProposedPlan | null;
  readonly cwd: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly isWorking?: boolean;
  readonly isExecuting?: boolean;
  readonly canOperate?: boolean;
  readonly onExecutePlan?: ((plan: ResolvedProposedPlan) => void | Promise<void>) | undefined;
}

export function RightPanelSurfaceContent(props: {
  readonly surface: RightPanelSurface | null;
  readonly activeSurfaceId: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly configuredPreviewUrls: ReadonlyArray<string>;
  readonly workspaceMutationId: string | null;
  /** What the diff is read under, as the Changes totals are; see `useWorkspaceRevision`. */
  readonly workspaceRevision: string | null;
  readonly getShortcutContext: () => ShortcutMatchContext;
  readonly onSendAnnotation: (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => void;
  readonly onCloseSurface: (surface: RightPanelSurface) => void;
  readonly terminal: RightPanelTerminalProps;
  readonly pullRequest: RightPanelPullRequestProps;
  readonly sideChat?: RightPanelSideChatProps | undefined;
  readonly issuesSupported: boolean;
  readonly files: RightPanelFileProps;
  readonly sideChatParentPanel: SideChatParentPanel;
  readonly agentAux?: RightPanelAgentAuxProps | undefined;
  readonly sessionAssets?: RightPanelSessionAssetsProps | undefined;
  readonly planReview?: RightPanelPlanReviewProps | undefined;
}) {
  const { surface, threadRef, visible, onCloseSurface } = props;
  const gt = useGT();
  if (surface === null) return null;
  switch (surface.kind) {
    case "session-assets":
      return (
        <Suspense fallback={null}>
          <SessionAssetsPanel
            environmentId={props.environmentId}
            threadRef={threadRef}
            isServerThread={props.sessionAssets?.isServerThread ?? true}
            projection={props.sessionAssets?.projection ?? null}
            composerDraftTarget={props.composerDraftTarget}
            workspaceRoot={props.sessionAssets?.workspaceRoot ?? props.files.workspaceRoot}
            onOpenFile={props.sessionAssets?.onOpenFile ?? props.files.onOpenFile}
            onOpenAttachment={
              props.sessionAssets?.onOpenAttachment ??
              ((attachment) => {
                useRightPanelStore.getState().openAttachment(threadRef, attachment);
              })
            }
            onCopyPath={props.sessionAssets?.onCopyPath}
          />
        </Suspense>
      );
    case "plan":
      return (
        <Suspense fallback={null}>
          <PlanReviewPanel
            plan={props.planReview?.plan ?? null}
            artifactKind={surface.artifactKind ?? "plan"}
            walkthroughMarkdown={surface.walkthroughMarkdown}
            walkthroughTitle={surface.title}
            environmentId={props.environmentId}
            threadRef={threadRef}
            cwd={props.planReview?.cwd ?? props.files.workspaceRoot}
            workspaceRoot={props.planReview?.workspaceRoot ?? props.files.workspaceRoot}
            isWorking={props.planReview?.isWorking === true}
            isExecuting={props.planReview?.isExecuting === true}
            canOperate={props.planReview?.canOperate !== false}
            onExecutePlan={props.planReview?.onExecutePlan}
          />
        </Suspense>
      );
    case "preview":
      return (
        <Suspense fallback={null}>
          <PreviewPanel
            mode="embedded"
            threadRef={threadRef}
            tabId={surface.resourceId}
            configuredUrls={props.configuredPreviewUrls}
            visible={visible}
            onSendAnnotation={props.onSendAnnotation}
          />
        </Suspense>
      );
    case "terminal":
      return (
        <Suspense fallback={null}>
          <PersistentThreadTerminalPanel
            {...props.terminal}
            visible={visible}
            threadRef={threadRef}
            surface={surface}
          />
        </Suspense>
      );
    case "diff":
      return (
        <Suspense fallback={null}>
          <DiffPanel
            key={scopedThreadKey(threadRef)}
            mode="embedded"
            composerDraftTarget={props.composerDraftTarget}
            workspaceMutationId={props.workspaceRevision}
            visible={visible}
          />
        </Suspense>
      );
    case "pull-request": {
      const pullRequest = props.pullRequest;
      if (!pullRequest.capabilityKnown) return <PullRequestDetailGhost />;
      if (!pullRequest.supported) {
        return (
          <PullRequestsUnavailableState
            title={gt("Pull requests unavailable")}
            error={gt("Update this environment's Prismux server to browse pull requests.")}
          />
        );
      }
      return (
        <Suspense fallback={<PullRequestDetailGhost />}>
          <PullRequestDetailPanel
            getShortcutContext={props.getShortcutContext}
            shortcutsEnabled={visible && props.activeSurfaceId === surface.id}
            key={`${scopedThreadKey(threadRef)}:${surface.id}`}
            environmentId={
              (surface.environmentId as EnvironmentId | undefined) ?? props.environmentId
            }
            onSelectPullRequest={(reference) => {
              useRightPanelStore.getState().openPullRequest(threadRef, {
                ...(surface.environmentId === undefined
                  ? {}
                  : { environmentId: surface.environmentId }),
                projectId: reference.projectId,
                repository: reference.repository,
                number: reference.number,
                ...(reference.host ? { host: reference.host } : {}),
              });
            }}
            threadRef={threadRef}
            reference={{
              projectId: surface.projectId as ProjectId,
              ...(surface.host ? { host: surface.host } : {}),
              repository: surface.repository,
              number: surface.number,
            }}
            initialTab={surface.detailTab ?? "summary"}
            revealUrl={surface.revealUrl}
            onRevealSettled={(revealUrl) => {
              useRightPanelStore
                .getState()
                .settlePullRequestReveal(threadRef, surface.id, revealUrl);
            }}
            onTabChange={(tab) => {
              useRightPanelStore.getState().setPullRequestDetailTab(threadRef, surface.id, tab);
            }}
            context={pullRequestPanelContext(
              {
                projectId: pullRequest.projectId,
                pullRequests: pullRequest.pullRequests,
                linkedPullRequest: pullRequest.linkedPullRequest,
                branchPullRequest: pullRequest.branchPullRequest,
              },
              surface,
            )}
            composerDraftTarget={props.composerDraftTarget}
            onBack={pullRequest.onBack}
          />
        </Suspense>
      );
    }
    case "pull-request-empty":
      return (
        <PullRequestEmptySurface
          threadRef={threadRef}
          capabilityKnown={props.pullRequest.capabilityKnown}
          supported={props.pullRequest.supported}
          isServerThread={props.pullRequest.isServerThread !== false}
          onOpenLinkedItems={props.pullRequest.onOpenLinkedItems}
        />
      );
    case "issue":
      if (!props.pullRequest.capabilityKnown) return <PullRequestDetailGhost />;
      if (!props.issuesSupported) {
        return (
          <PullRequestsUnavailableState
            title={gt("Issues unavailable")}
            error={gt("Update this environment's Prismux server to browse issues.")}
          />
        );
      }
      return (
        <Suspense fallback={<PullRequestDetailGhost />}>
          <IssueDetailPanel
            key={`${surface.environmentId ?? props.environmentId}:${surface.id}`}
            environmentId={
              (surface.environmentId as EnvironmentId | undefined) ?? props.environmentId
            }
            reference={{
              projectId: surface.projectId as ProjectId,
              tracker: surface.tracker as IssueTrackerKind,
              ...(surface.host ? { host: surface.host } : {}),
              scope: surface.scope,
              key: surface.key,
            }}
            threadRef={threadRef}
            onSelectPullRequest={(reference) => {
              useRightPanelStore.getState().openPullRequest(threadRef, {
                ...(surface.environmentId === undefined
                  ? {}
                  : { environmentId: surface.environmentId }),
                projectId: reference.projectId,
                repository: reference.repository,
                number: reference.number,
                ...(reference.host ? { host: reference.host } : {}),
              });
            }}
            onSelectIssue={({ host, ...reference }) => {
              useRightPanelStore.getState().openIssue(threadRef, {
                ...(surface.environmentId === undefined
                  ? {}
                  : { environmentId: surface.environmentId }),
                ...reference,
                ...(host ? { host } : {}),
              });
            }}
          />
        </Suspense>
      );
    case "pull-requests":
      if (props.pullRequest.isServerThread === false) {
        return <LinkedItemsEmptySurface />;
      }
      return (
        <Suspense fallback={null}>
          <ThreadPullRequestsPanel threadRef={threadRef} />
        </Suspense>
      );
    case "thread":
      // Not lazy: revealing a suspended tiptap editor tears down its view and crashes the composer.
      return (
        <SideThreadPane
          key={surface.id}
          parentRef={threadRef}
          surface={surface}
          parentPanel={props.sideChatParentPanel}
          onClose={() => onCloseSurface(surface)}
        />
      );
    case "side-chat-empty":
      return (
        <SideChatEmptySurface
          canStart={props.sideChat?.canStart === true}
          disabledReason={props.sideChat?.disabledReason ?? null}
          onStart={props.sideChat?.onStart}
          onQuickAsk={props.sideChat?.onQuickAsk}
          threadRef={threadRef}
          isServerThread={props.sideChat?.isServerThread}
          existingSideThreads={props.sideChat?.existingSideThreads}
          onOpenExistingSideThread={props.sideChat?.onOpenExistingSideThread}
        />
      );
    case "linked-thread":
      return (
        <Suspense fallback={null}>
          <LinkedThreadPane
            key={surface.id}
            panelRef={threadRef}
            surface={surface}
            visible={visible && props.activeSurfaceId === surface.id}
          />
        </Suspense>
      );
    case "device":
      return (
        <DeviceSurfaceGate
          threadRef={threadRef}
          surface={surface}
          visible={visible}
          onClose={() => {
            props.onCloseSurface(surface);
            useRightPanelStore.getState().show(threadRef);
          }}
        />
      );
    case "wallpaper":
      return (
        <Suspense fallback={null}>
          <PrismuxWallpaperQuickPanel />
        </Suspense>
      );
    case "agent-aux":
      return (
        <Suspense fallback={null}>
          <AgentAuxPanel
            model={props.agentAux?.model ?? null}
            isLoading={props.agentAux?.isLoading === true}
            onRefresh={props.agentAux?.onRefresh}
            onOpenChildThread={props.agentAux?.onOpenChildThread}
          />
        </Suspense>
      );
    case "files":
    case "file": {
      const files = props.files;
      const attachment = surface.kind === "file" ? surface.attachment : undefined;
      if (!attachment && (files.projectName === null || !files.workspaceRoot)) return null;
      return (
        <Suspense fallback={null}>
          <FilePreviewPanel
            key={`${props.environmentId}:${
              attachment ? `attachment:${attachment.id}` : files.workspaceRoot
            }`}
            environmentId={props.environmentId}
            cwd={files.workspaceRoot ?? ""}
            projectName={files.projectName ?? ""}
            projectId={files.projectId}
            threadRef={threadRef}
            composerDraftTarget={props.composerDraftTarget}
            keybindings={props.keybindings}
            availableEditors={files.availableEditors}
            openInShortcutEnabled={visible}
            relativePath={surface.kind === "file" ? surface.relativePath : null}
            {...(attachment ? { attachment } : {})}
            revealLine={surface.kind === "file" ? (surface.revealLine ?? null) : null}
            revealRequestId={surface.kind === "file" ? surface.revealRequestId : 0}
            onOpenFile={files.onOpenFile}
            onNavigateFolder={(relativePath, folderTrail, keepSource) =>
              useRightPanelStore
                .getState()
                .navigateFolder(threadRef, surface.id, relativePath, folderTrail, keepSource)
            }
            folderTrail={surface.folderTrail}
            onPendingChange={files.onPendingChange}
            selectedFilePending={surface.kind === "file" && files.pendingSurfaceIds.has(surface.id)}
            workspaceMutationId={props.workspaceMutationId}
          />
        </Suspense>
      );
    }
  }
}
