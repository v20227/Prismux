import { thrownErrorMessage } from "@prismux/client-runtime/errors";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@prismux/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@prismux/client-runtime/state/runtime";
import { canSnooze, threadWokeAt } from "@prismux/client-runtime/state/thread-settled";
import { threadRuntimeCanArchive } from "@prismux/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  type ScopedThreadRef,
  ThreadId,
  sessionGrantsScope,
} from "@prismux/core-contracts";
import { resolveWorktreeCleanup } from "@prismux/core-shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";
import { useRouter } from "@tanstack/react-router";

import { pinOrderKeyBetween } from "../components/Sidebar.logic";
import { isChiefProtectedThread } from "../components/sidebar/sidebarWorkspaceGrouping";
import {
  collectDelegatedChildThreadRefs,
  groupDelegatedChildThreadsByParent,
} from "../components/sidebar/delegatedThreadTree.logic";
import { useComposerDraftStore } from "../composerDraftStore";
import { closeWorkspaceTabsForThread } from "../lib/ephemeralNewThread";
import {
  navigateToEphemeralNewSession,
  resolvePostSettleModelSelection,
} from "../settleAndAdvance";
import { environmentSession, readEnvironmentScope } from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../state/server";
import { isScratchProject } from "@prismux/client-runtime/state/projects";
import { orchestrationEnvironment } from "../state/orchestration";
import { projectEnvironment } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { vcsEnvironment } from "../state/vcs";
import { useNewThreadHandler } from "./useHandleNewThread";
import { refreshArchivedThreadsForEnvironment } from "../lib/archivedThreadsState";
import { releaseComposerDraftUploads } from "../lib/composerDraftUploads";
import { announce } from "../lib/announce";
import { m } from "../i18n/messages";
import { readLocalApi } from "../localApi";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readEnvironmentThreadRefs,
  readProject,
  readProjectWorkspaces,
  readThreadShell,
  readThreadShells,
} from "../state/entities";
import { clearDraftSendState } from "../components/chat/draftSendState";
import { disarmFreshSession } from "../components/chat/freshSessionArms";
import { clearProjectFileQueryDataForWorkspace } from "../components/files/projectFilesQueryState";
import { clearThreadTerminalFocus } from "../lib/terminalFocus";
import { useUiStateStore } from "../uiStateStore";
import { useDiffPanelStore } from "../diffPanelStore";
import { usePreviewMiniPlayerStore } from "../previewMiniPlayerStore";
import { clearThreadPreviewState } from "../previewStateStore";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { formatWorktreePathForDisplay, getOrphanedWorktreePathForThread } from "../worktreeCleanup";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useClientSettings } from "./useSettings";
import * as ThreadUndo from "@prismux/client-runtime/state/thread-undo";
import { showThreadUndoNotice } from "./showThreadUndoNotice";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";

export class ThreadChiefProtectedError extends Schema.TaggedError<ThreadChiefProtectedError>()(
  "ThreadChiefProtectedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "Chief Secretary is a permanent system session and cannot be settled, pinned, snoozed, archived, or deleted.",
      ),
    );
  }
}

export class ThreadArchiveBlockedError extends Schema.TaggedError<ThreadArchiveBlockedError>()(
  "ThreadArchiveBlockedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(msg("Cannot archive while the provider is active."));
  }
}

export class ThreadSettlementUnsupportedError extends Schema.TaggedError<ThreadSettlementUnsupportedError>()(
  "ThreadSettlementUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "This environment's server does not support settling yet. Update the server to use Settle.",
      ),
    );
  }
}

export class ThreadSnoozeUnsupportedError extends Schema.TaggedError<ThreadSnoozeUnsupportedError>()(
  "ThreadSnoozeUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "This environment's server does not support snoozing yet. Update the server to use Snooze.",
      ),
    );
  }
}

export class ThreadSnoozeBlockedError extends Schema.TaggedError<ThreadSnoozeBlockedError>()(
  "ThreadSnoozeBlockedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg("This thread is waiting on you. Respond to the pending request before snoozing it."),
    );
  }
}

function topOfPinnedRunOrderKey(): string | undefined {
  let firstKey: string | null = null;
  for (const shell of readThreadShells()) {
    if (shell.pinnedAt == null || shell.pinOrderKey == null) continue;
    if (firstKey === null || shell.pinOrderKey < firstKey) firstKey = shell.pinOrderKey;
  }
  return pinOrderKeyBetween(null, firstKey) ?? undefined;
}

export class ThreadAutoSettleOptOutUnsupportedError extends Schema.TaggedError<ThreadAutoSettleOptOutUnsupportedError>()(
  "ThreadAutoSettleOptOutUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "This environment's server does not support turning auto-settle off per thread yet. Update the server to use it.",
      ),
    );
  }
}

export class ThreadPinningUnsupportedError extends Schema.TaggedError<ThreadPinningUnsupportedError>()(
  "ThreadPinningUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg("This environment's server does not support pinning yet. Update the server to use Pin."),
    );
  }
}

export class ThreadPinReorderUnsupportedError extends Schema.TaggedError<ThreadPinReorderUnsupportedError>()(
  "ThreadPinReorderUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "This environment's server does not support reordering pinned threads yet. Update the server to reorder pins.",
      ),
    );
  }
}

export class ThreadActiveReorderUnsupportedError extends Schema.TaggedError<ThreadActiveReorderUnsupportedError>()(
  "ThreadActiveReorderUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(msg("Update this environment's server to reorder active threads."));
  }
}

async function requestThreadUnpinConfirmation(input: {
  enabled: boolean;
  title: string | null;
  confirm: ((message: string) => Promise<boolean>) | null;
}) {
  const { confirm } = input;
  if (!input.enabled || confirm === null) {
    return AsyncResult.success(true);
  }

  return settlePromise(() =>
    confirm(
      [
        input.title === null
          ? m(msg('Unpin thread "this thread"?'))
          : m(msg('Unpin thread "{title}"?', { title: input.title })),
        m(msg("This will move the thread out of your pinned section.")),
      ].join("\n"),
    ),
  );
}

export async function navigateAfterThreadDeletion(navigate: () => Promise<void>) {
  const result = await settlePromise(navigate);
  if (result._tag === "Failure") {
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Thread deleted, but navigation failed")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
  }
}

function useMarkThreadUnread() {
  const markThreadUnreadMutation = useAtomCommand(threadEnvironment.markUnread, {
    reportFailure: false,
  });
  const markThreadUnreadLocal = useUiStateStore((state) => state.markThreadUnread);
  return (target: ScopedThreadRef) => {
    if (readEnvironmentServerConfigLoaded(target.environmentId)) {
      void markThreadUnreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
      return;
    }
    const thread = readThreadShell(target);
    markThreadUnreadLocal(scopedThreadKey(target), thread?.latestRun?.completedAt);
  };
}

export function useAcknowledgeThreadWoke() {
  const visitThreadMutation = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadVisited = useUiStateStore((state) => state.markThreadVisited);
  return (target: ScopedThreadRef, wokeAt: string) => {
    if (readEnvironmentServerConfigLoaded(target.environmentId)) {
      void visitThreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId, visitedAt: wokeAt },
      });
      return;
    }
    markThreadVisited(scopedThreadKey(target), wokeAt);
  };
}

// These Undos restore a thread's place in the list, which archiving or deleting it ends.
const LIST_PLACEMENT_UNDO_KINDS = ["settle", "snooze", "pin"];

function expireThreadUndos(target: ScopedThreadRef, kinds: readonly string[]) {
  for (const kind of kinds) ThreadUndo.invalidate(kind, scopedThreadKey(target));
}

function clearDeletedThreadPanelState(ref: ScopedThreadRef) {
  const threadKey = scopedThreadKey(ref);
  clearThreadPreviewState(ref);
  clearDraftSendState(threadKey);
  clearThreadTerminalFocus(ref);
  disarmFreshSession(threadKey);
  useRightPanelStore.getState().removeThread(ref);
  useDiffPanelStore.getState().removeThread(ref);
  usePreviewMiniPlayerStore.getState().removeThread(ref);
}

function isChiefProtectedTarget(target: ScopedThreadRef): boolean {
  const thread = readThreadShell(target);
  const project = thread
    ? readProject(scopeProjectRef(target.environmentId, thread.projectId))
    : null;
  return isChiefProtectedThread({
    threadId: target.threadId,
    project,
    worktreePath: thread?.worktreePath,
  });
}

function chiefProtectedFailure(target: ScopedThreadRef) {
  if (!isChiefProtectedTarget(target)) return null;
  return AsyncResult.failure(
    Cause.fail(
      new ThreadChiefProtectedError({
        environmentId: target.environmentId,
        threadId: target.threadId,
      }),
    ),
  );
}

/** A No project thread that already has its own folder, on a server that can promote it. */
export function canTurnThreadIntoProject(threadRef: ScopedThreadRef): boolean {
  if (isChiefProtectedTarget(threadRef)) {
    return false;
  }
  const thread = readThreadShell(threadRef);
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(threadRef.environmentId);
  if (!thread?.worktreePath || config?.environment.capabilities.threadProjectFromScratch !== true) {
    return false;
  }
  const project = readProject({
    environmentId: threadRef.environmentId,
    projectId: thread.projectId,
  });
  return project !== null && isScratchProject(project, config.scratchWorkspaceRoot);
}

function threadOperationFailure(target: ScopedThreadRef) {
  return readEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope)
    ? null
    : AsyncResult.failure(
        Cause.fail(
          new EnvironmentAuthorizationError({
            message: m(msg("This connection cannot change threads.")),
            requiredScope: AuthOrchestrationOperateScope,
          }),
        ),
      );
}

export interface ArchiveThreadsBatchOptions {
  /** Number of additional older settled threads not yet loaded into the current sidebar page. */
  readonly hiddenSettledCount?: number | undefined;
  /** Optional pre-collected delegated child thread refs to archive alongside the primary targets. */
  readonly childTargets?: ReadonlyArray<ScopedThreadRef> | undefined;
  /** Skip the confirmation dialog (useful for tests or callers that already confirmed). */
  readonly skipConfirm?: boolean | undefined;
}

export interface ArchiveThreadsBatchResult {
  readonly cancelled: boolean;
  readonly archived: ReadonlyArray<ScopedThreadRef>;
  readonly skippedRunningCount: number;
  readonly skippedUnauthorizedCount: number;
  readonly failed: ReadonlyArray<{
    readonly threadRef: ScopedThreadRef;
    readonly error: unknown;
  }>;
}

export function useThreadActions() {
  const archiveThreadMutation = useOrchestrationCommand(threadEnvironment.archive, {
    reportFailure: false,
  });
  const unarchiveThreadMutation = useOrchestrationCommand(threadEnvironment.unarchive, {
    reportFailure: false,
  });
  const deleteThreadMutation = useOrchestrationCommand(threadEnvironment.delete, {
    reportFailure: false,
  });
  const settleThreadMutation = useOrchestrationCommand(threadEnvironment.settle, {
    reportFailure: false,
  });
  const unsettleThreadMutation = useOrchestrationCommand(threadEnvironment.unsettle, {
    reportFailure: false,
  });
  const pinThreadMutation = useOrchestrationCommand(threadEnvironment.pin, {
    reportFailure: false,
  });
  const unpinThreadMutation = useOrchestrationCommand(threadEnvironment.unpin, {
    reportFailure: false,
  });
  const setThreadAutoSettleMutation = useOrchestrationCommand(threadEnvironment.setAutoSettle, {
    reportFailure: false,
  });
  const reorderPinnedThreadMutation = useOrchestrationCommand(threadEnvironment.reorderPin, {
    reportFailure: false,
  });
  const reorderActiveThreadMutation = useOrchestrationCommand(threadEnvironment.reorderActive, {
    reportFailure: false,
  });
  const snoozeThreadMutation = useOrchestrationCommand(threadEnvironment.snooze, {
    reportFailure: false,
  });
  const unsnoozeThreadMutation = useOrchestrationCommand(threadEnvironment.unsnooze, {
    reportFailure: false,
  });
  const markThreadUnread = useMarkThreadUnread();
  const createProjectFromThread = useAtomCommand(projectEnvironment.createFromThread, {
    reportFailure: false,
  });
  const stopThreadSession = useOrchestrationCommand(threadEnvironment.stopSession);
  const removeWorktree = useAtomCommand(vcsEnvironment.removeWorktree, {
    reportFailure: false,
  });
  const loadSessionState = useAtomQueryRunner(environmentSession.sessionStateAtom, {
    reportFailure: false,
  });
  const loadWorktreeThreadIds = useAtomQueryRunner(orchestrationEnvironment.worktreeThreadIds, {
    reportFailure: false,
    refresh: true,
  });
  const loadThreadFamily = useAtomQueryRunner(orchestrationEnvironment.threadFamily, {
    reportFailure: false,
    refresh: true,
  });
  const refreshVcsStatus = useAtomCommand(vcsEnvironment.refreshStatus, {
    reportFailure: false,
  });
  const confirmThreadDelete = useClientSettings((settings) => settings.confirmThreadDelete);
  const confirmThreadUnpin = useClientSettings((settings) => settings.confirmThreadUnpin);
  const clearComposerDraftForThread = useComposerDraftStore((store) => store.clearDraftThread);
  const clearProjectDraftThreadById = useComposerDraftStore(
    (store) => store.clearProjectDraftThreadById,
  );
  const clearTerminalUiState = useTerminalUiStateStore((state) => state.clearTerminalUiState);
  const markThreadVisited = useUiStateStore((state) => state.markThreadVisited);
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();

  const resolveThreadTarget = (target: ScopedThreadRef) => {
    const thread = readThreadShell(target);
    if (!thread) {
      return null;
    }
    return {
      thread,
      threadRef: target,
    };
  };
  const getCurrentRouteThreadRef = () => {
    const currentRouteParams = router.state.matches[router.state.matches.length - 1]?.params ?? {};
    return resolveThreadRouteRef(currentRouteParams);
  };

  const unarchiveThread = async (target: ScopedThreadRef, opts: { navigate?: boolean } = {}) => {
    ThreadUndo.invalidate("archive", scopedThreadKey(target));
    const result = await unarchiveThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    });
    if (result._tag === "Failure") {
      return result;
    }
    refreshArchivedThreadsForEnvironment(target.environmentId);
    if (opts.navigate) {
      return settlePromise(() =>
        router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(target),
        }),
      );
    }
    return result;
  };

  const archiveThread = async (target: ScopedThreadRef, opts: { onArchived?: () => void } = {}) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    const resolved = resolveThreadTarget(target);
    if (!resolved) return AsyncResult.success(undefined);
    const { thread, threadRef } = resolved;
    if (!threadRuntimeCanArchive(thread.runtime)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadArchiveBlockedError({
            environmentId: threadRef.environmentId,
            threadId: threadRef.threadId,
          }),
        ),
      );
    }

    const requestingRouteHref = router.state.location.href;
    const currentRouteThreadRef = getCurrentRouteThreadRef();
    const shouldNavigateToDraft =
      currentRouteThreadRef?.threadId === threadRef.threadId &&
      currentRouteThreadRef.environmentId === threadRef.environmentId;
    const action = ThreadUndo.begin("archive", scopedThreadKey(threadRef));
    const archiveResult = await archiveThreadMutation({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    if (archiveResult._tag === "Failure") {
      action.finish();
      return archiveResult;
    }
    expireThreadUndos(threadRef, LIST_PLACEMENT_UNDO_KINDS);
    const wokeAt = threadWokeAt(thread, { now: new Date().toISOString() });
    if (wokeAt !== null) {
      markThreadVisited(scopedThreadKey(threadRef), wokeAt);
    }
    // Server cascades thread.archive to delegated children; align client cleanup identically to batch archive.
    const loadedShells = readThreadShells();
    const delegatedByParent =
      loadedShells.length > 0 ? groupDelegatedChildThreadsByParent(loadedShells) : null;
    const cascadedChildRefs =
      delegatedByParent && delegatedByParent.size > 0
        ? collectDelegatedChildThreadRefs(scopedThreadKey(threadRef), delegatedByParent)
        : [];
    for (const childRef of cascadedChildRefs) {
      expireThreadUndos(childRef, LIST_PLACEMENT_UNDO_KINDS);
      const childShell = readThreadShell(childRef);
      const childWokeAt = childShell
        ? threadWokeAt(childShell, { now: new Date().toISOString() })
        : null;
      if (childWokeAt !== null) {
        markThreadVisited(scopedThreadKey(childRef), childWokeAt);
      }
      closeWorkspaceTabsForThread(childRef, { includePinned: true });
    }
    refreshArchivedThreadsForEnvironment(threadRef.environmentId);
    opts.onArchived?.();
    showThreadUndoNotice({
      action: "Archived",
      claim: action,
      undo: () => unarchiveThread(threadRef, { navigate: shouldNavigateToDraft }),
      failureTitle: m(msg("Failed to undo archive")),
    });

    if (shouldNavigateToDraft && router.state.location.href === requestingRouteHref) {
      const preservedModelSelection = resolvePostSettleModelSelection(thread.modelSelection);
      const navigationResult = await settlePromise(() =>
        handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId), {
          replace: true,
          ephemeral: true,
          ...(preservedModelSelection ? { modelSelection: preservedModelSelection } : {}),
        }),
      );
      closeWorkspaceTabsForThread(threadRef, { includePinned: true, activateFallback: false });
      if (navigationResult._tag === "Failure") {
        return navigationResult;
      }
      return archiveResult;
    }

    closeWorkspaceTabsForThread(threadRef, { includePinned: true });
    return archiveResult;
  };

  const archiveThreadsBatch = async (
    targets: ReadonlyArray<ScopedThreadRef>,
    opts: ArchiveThreadsBatchOptions = {},
  ): Promise<ArchiveThreadsBatchResult> => {
    const seenKeys = new Set<string>();
    const archivableParents: Array<{
      readonly threadRef: ScopedThreadRef;
      readonly thread: NonNullable<ReturnType<typeof readThreadShell>>;
      readonly isChild: false;
    }> = [];
    let skippedRunningCount = 0;
    let skippedUnauthorizedCount = 0;

    for (const target of targets) {
      const key = scopedThreadKey(target);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const resolved = resolveThreadTarget(target);
      if (!resolved) continue;
      if (isChiefProtectedTarget(target)) continue;
      if (!threadRuntimeCanArchive(resolved.thread.runtime)) {
        skippedRunningCount += 1;
        continue;
      }
      if (!readEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope)) {
        skippedUnauthorizedCount += 1;
        continue;
      }
      archivableParents.push({
        threadRef: resolved.threadRef,
        thread: resolved.thread,
        isChild: false,
      });
    }

    if (archivableParents.length === 0) {
      return {
        cancelled: false,
        archived: [],
        skippedRunningCount,
        skippedUnauthorizedCount,
        failed: [],
      };
    }

    const loadedShells = readThreadShells();
    const delegatedByParent =
      loadedShells.length > 0 ? groupDelegatedChildThreadsByParent(loadedShells) : null;
    const candidateChildRefs: ScopedThreadRef[] = [...(opts.childTargets ?? [])];
    if (delegatedByParent && delegatedByParent.size > 0) {
      for (const parent of archivableParents) {
        candidateChildRefs.push(
          ...collectDelegatedChildThreadRefs(scopedThreadKey(parent.threadRef), delegatedByParent),
        );
      }
    }

    const archivableChildren: Array<{
      readonly threadRef: ScopedThreadRef;
      readonly thread: NonNullable<ReturnType<typeof readThreadShell>>;
      readonly isChild: true;
    }> = [];
    for (const childRef of candidateChildRefs) {
      const key = scopedThreadKey(childRef);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const resolved = resolveThreadTarget(childRef);
      if (!resolved) continue;
      if (!threadRuntimeCanArchive(resolved.thread.runtime)) {
        skippedRunningCount += 1;
        continue;
      }
      if (!readEnvironmentScope(childRef.environmentId, AuthOrchestrationOperateScope)) {
        skippedUnauthorizedCount += 1;
        continue;
      }
      archivableChildren.push({
        threadRef: resolved.threadRef,
        thread: resolved.thread,
        isChild: true,
      });
    }

    const localApi = readLocalApi();
    const hiddenSettledCount = Math.max(0, opts.hiddenSettledCount ?? 0);
    if (!opts.skipConfirm && localApi) {
      const confirmLines = [
        hiddenSettledCount > 0
          ? m(
              msg(
                "{count, plural, one {Archive the {count} currently loaded settled thread? ({hidden} older unloaded threads will remain.)} other {Archive the {count} currently loaded settled threads? ({hidden} older unloaded threads will remain.)}}",
                { count: archivableParents.length, hidden: hiddenSettledCount },
              ),
            )
          : m(
              msg(
                "{count, plural, one {Archive {count} settled thread?} other {Archive all {count} settled threads?}}",
                { count: archivableParents.length },
              ),
            ),
        m(msg("You can restore them later in Settings → Projects & Archive.")),
        ...(archivableChildren.length > 0
          ? [
              m(
                msg(
                  "{count, plural, one {Also archives {count} delegated subagent thread.} other {Also archives {count} delegated subagent threads.}}",
                  { count: archivableChildren.length },
                ),
              ),
            ]
          : []),
      ];
      const confirmed = await settlePromise(() =>
        localApi.dialogs.confirm(confirmLines.join("\n")),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) {
        return {
          cancelled: true,
          archived: [],
          skippedRunningCount,
          skippedUnauthorizedCount,
          failed: [],
        };
      }
    }

    const requestingRouteHref = router.state.location.href;
    const currentRouteThreadRef = getCurrentRouteThreadRef();
    const executionEntries = [...archivableChildren, ...archivableParents];
    const archivedEntries: Array<{
      readonly threadRef: ScopedThreadRef;
      readonly thread: NonNullable<ReturnType<typeof readThreadShell>>;
      readonly isChild: boolean;
    }> = [];
    const failed: Array<{ readonly threadRef: ScopedThreadRef; readonly error: unknown }> = [];

    for (const entry of executionEntries) {
      const latestShell = readThreadShell(entry.threadRef) ?? entry.thread;
      if (!threadRuntimeCanArchive(latestShell.runtime)) {
        skippedRunningCount += 1;
        continue;
      }
      if (!readEnvironmentScope(entry.threadRef.environmentId, AuthOrchestrationOperateScope)) {
        skippedUnauthorizedCount += 1;
        continue;
      }

      const result = await archiveThreadMutation({
        environmentId: entry.threadRef.environmentId,
        input: { threadId: entry.threadRef.threadId },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) {
          break;
        }
        failed.push({
          threadRef: entry.threadRef,
          error: squashAtomCommandFailure(result),
        });
        continue;
      }
      archivedEntries.push({
        threadRef: entry.threadRef,
        thread: latestShell,
        isChild: entry.isChild,
      });
    }

    if (archivedEntries.length > 0) {
      const nowIso = new Date().toISOString();
      const affectedEnvironments = new Set<EnvironmentId>();
      let archivedCurrentEntry: (typeof archivedEntries)[number] | null = null;

      for (const entry of archivedEntries) {
        affectedEnvironments.add(entry.threadRef.environmentId);
        expireThreadUndos(entry.threadRef, LIST_PLACEMENT_UNDO_KINDS);
        ThreadUndo.invalidate("archive", scopedThreadKey(entry.threadRef));
        const wokeAt = threadWokeAt(entry.thread, { now: nowIso });
        if (wokeAt !== null) {
          markThreadVisited(scopedThreadKey(entry.threadRef), wokeAt);
        }
        if (
          currentRouteThreadRef !== null &&
          currentRouteThreadRef.environmentId === entry.threadRef.environmentId &&
          currentRouteThreadRef.threadId === entry.threadRef.threadId
        ) {
          archivedCurrentEntry = entry;
        }
      }

      for (const environmentId of affectedEnvironments) {
        refreshArchivedThreadsForEnvironment(environmentId);
      }

      if (archivedCurrentEntry && router.state.location.href === requestingRouteHref) {
        await settlePromise(() =>
          handleNewThread(
            scopeProjectRef(
              archivedCurrentEntry.thread.environmentId,
              archivedCurrentEntry.thread.projectId,
            ),
            { replace: true, ephemeral: true },
          ),
        );
      }

      for (const entry of archivedEntries) {
        closeWorkspaceTabsForThread(entry.threadRef, { includePinned: true });
      }

      const archivedParentCount = archivedEntries.filter((entry) => !entry.isChild).length;
      const archivedChildCount = archivedEntries.length - archivedParentCount;
      const summaryCount = archivedParentCount > 0 ? archivedParentCount : archivedEntries.length;
      const batchClaims = archivedEntries.map((entry) => ({
        entry,
        claim: ThreadUndo.begin("archive", scopedThreadKey(entry.threadRef)),
      }));
      let undoTriggered = false;

      const undoBatch = async () => {
        const activeClaims = batchClaims.filter(({ claim }) => claim.isCurrent());
        for (const { claim } of activeClaims) {
          claim.finish();
        }
        if (activeClaims.length === 0) return;

        const restoredEnvs = new Set<EnvironmentId>();
        let restoredCount = 0;
        let restoredCurrentRef: ScopedThreadRef | null = null;
        let firstUndoError: unknown = null;

        await Promise.all(
          activeClaims.map(async ({ entry }) => {
            const result = await unarchiveThreadMutation({
              environmentId: entry.threadRef.environmentId,
              input: { threadId: entry.threadRef.threadId },
            });
            if (result._tag === "Success") {
              restoredCount += 1;
              restoredEnvs.add(entry.threadRef.environmentId);
              if (
                archivedCurrentEntry &&
                archivedCurrentEntry.threadRef.environmentId === entry.threadRef.environmentId &&
                archivedCurrentEntry.threadRef.threadId === entry.threadRef.threadId
              ) {
                restoredCurrentRef = entry.threadRef;
              }
            } else if (!isAtomCommandInterrupted(result)) {
              if (firstUndoError === null || firstUndoError === undefined) {
                firstUndoError = squashAtomCommandFailure(result);
              }
            }
          }),
        );

        for (const environmentId of restoredEnvs) {
          refreshArchivedThreadsForEnvironment(environmentId);
        }

        if (restoredCurrentRef !== null) {
          const targetRef: ScopedThreadRef = restoredCurrentRef;
          await settlePromise(() =>
            router.navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(targetRef),
            }),
          );
        }

        if (restoredCount > 0) {
          announce(
            m(
              msg(
                "Undid archive of {count, plural, one {{count} thread} other {{count} threads}}",
                { count: restoredCount },
              ),
            ),
          );
        }

        if (firstUndoError !== null) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: m(msg("Failed to undo archive")),
              description: thrownErrorMessage(firstUndoError, m) ?? m(msg("An error occurred.")),
            }),
          );
        }
      };

      const toastId = toastManager.add({
        type: "success",
        title: m(
          msg(
            "{count, plural, one {Archived {count} settled thread} other {Archived {count} settled threads}}",
            { count: summaryCount },
          ),
        ),
        ...(archivedChildCount > 0
          ? {
              description: m(
                msg(
                  "{count, plural, one {Includes {count} delegated subagent thread.} other {Includes {count} delegated subagent threads.}}",
                  { count: archivedChildCount },
                ),
              ),
            }
          : {}),
        actionProps: {
          children: m(msg("Undo")),
          onClick: () => {
            if (undoTriggered) return;
            undoTriggered = true;
            toastManager.close(toastId);
            void undoBatch();
          },
        },
        data: {
          onClose: () => {
            for (const { claim } of batchClaims) {
              claim.finish();
            }
          },
        },
      });
    }

    if (failed.length > 0) {
      const firstMessage = thrownErrorMessage(failed[0]!.error, m) ?? m(msg("An error occurred."));
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(
            msg(
              "{count, plural, one {Failed to archive {count} thread} other {Failed to archive {count} threads}}",
              { count: failed.length },
            ),
          ),
          description:
            failed.length > 1
              ? m(
                  msg("{message} (+{more} more)", {
                    message: firstMessage,
                    more: failed.length - 1,
                  }),
                )
              : firstMessage,
        }),
      );
    }

    return {
      cancelled: false,
      archived: archivedEntries.map((entry) => entry.threadRef),
      skippedRunningCount,
      skippedUnauthorizedCount,
      failed,
    };
  };

  const deleteThread = async (
    target: ScopedThreadRef,
    opts: { deletedThreadKeys?: ReadonlySet<string> } = {},
  ) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const resolved = resolveThreadTarget(target);
    if (!resolved) {
      let threads = readEnvironmentThreadRefs(target.environmentId).flatMap((ref) => {
        const shell = readThreadShell(ref);
        return shell === null ? [] : [{ id: shell.id, lineage: shell.lineage }];
      });
      if (
        appAtomRegistry.get(environmentServerConfigsAtom).get(target.environmentId)
          ?.shellThreadFamilies
      ) {
        const family = await loadThreadFamily({
          environmentId: target.environmentId,
          input: { threadId: target.threadId },
        });
        if (family._tag === "Success") threads = [...family.value.threads];
      }
      const result = await deleteThreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
      if (result._tag === "Success") {
        for (const ref of [
          target,
          ...threads
            .filter(
              (entry) =>
                entry.lineage.sideChat === true && entry.lineage.parentThreadId === target.threadId,
            )
            .map((entry) => scopeThreadRef(target.environmentId, entry.id)),
        ]) {
          releaseComposerDraftUploads(ref);
          clearComposerDraftForThread(ref);
          if (ref !== target) clearDeletedThreadPanelState(ref);
        }
        expireThreadUndos(target, [...LIST_PLACEMENT_UNDO_KINDS, "archive"]);
        refreshArchivedThreadsForEnvironment(target.environmentId);
        clearTerminalUiState(target);
        clearDeletedThreadPanelState(target);
        closeWorkspaceTabsForThread(target, { includePinned: true });
      }
      return result;
    }
    const { thread, threadRef } = resolved;
    const threads = readEnvironmentThreadRefs(threadRef.environmentId).flatMap((ref) => {
      const shell = readThreadShell(ref);
      return shell === null ? [] : [shell];
    });
    const threadProject = readProject({
      environmentId: threadRef.environmentId,
      projectId: thread.projectId,
    });
    const deletedIds =
      opts.deletedThreadKeys && opts.deletedThreadKeys.size > 0
        ? new Set<ThreadId>(
            [...opts.deletedThreadKeys].flatMap((threadKey) => {
              const ref = parseScopedThreadKey(threadKey);
              return ref && ref.environmentId === threadRef.environmentId ? [ref.threadId] : [];
            }),
          )
        : undefined;
    // Deleting a thread also deletes its side chats, which share its worktree.
    const removedIds = new Set<ThreadId>(deletedIds);
    for (const entry of threads) {
      if (entry.lineage.sideChat === true && entry.lineage.parentThreadId === threadRef.threadId) {
        removedIds.add(entry.id);
      }
    }
    const survivingThreads = threads.filter(
      (entry) => entry.id === threadRef.threadId || !removedIds.has(entry.id),
    );
    const environmentConfig = appAtomRegistry
      .get(environmentServerConfigsAtom)
      .get(threadRef.environmentId);
    let orphanedWorktreePath = getOrphanedWorktreePathForThread(
      survivingThreads,
      threadRef.threadId,
    );
    // First-class persisted workspaces own their worktree lifecycle; deleting a single
    // session inside an active workspace must keep the workspace (and its worktree) intact.
    if (orphanedWorktreePath !== null) {
      const normalizedOrphan = orphanedWorktreePath
        .trim()
        .replaceAll("\\", "/")
        .replace(/\/+$/, "")
        .toLowerCase();
      const ownsPersistedWorkspace = readProjectWorkspaces({
        environmentId: threadRef.environmentId,
        projectId: thread.projectId,
      }).some(
        (workspace) =>
          workspace.kind !== "primary" &&
          workspace.lifecycle !== "swarm_worker" &&
          workspace.archivedAt == null &&
          workspace.worktreePath !== null &&
          workspace.worktreePath.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() ===
            normalizedOrphan,
      );
      if (ownsPersistedWorkspace) {
        orphanedWorktreePath = null;
      }
    }
    // A shell that leaves idle subagent children out cannot prove nobody else uses the worktree,
    // so the server's list decides. A failed read keeps the worktree.
    if (orphanedWorktreePath !== null && environmentConfig?.shellThreadFamilies === true) {
      const occupants = await loadWorktreeThreadIds({
        environmentId: threadRef.environmentId,
        input: { worktreePath: orphanedWorktreePath },
      });
      if (
        occupants._tag !== "Success" ||
        occupants.value.threadIds.some(
          (threadId) => threadId !== threadRef.threadId && !removedIds.has(threadId),
        )
      ) {
        orphanedWorktreePath = null;
      }
    }
    const displayWorktreePath = orphanedWorktreePath
      ? formatWorktreePathForDisplay(orphanedWorktreePath)
      : null;
    const localApi = readLocalApi();
    let canDeleteWorktree = false;
    if (
      orphanedWorktreePath !== null &&
      threadProject !== null &&
      !isScratchProject(threadProject, environmentConfig?.scratchWorkspaceRoot) &&
      localApi
    ) {
      const sessionResult = await loadSessionState(threadRef.environmentId);
      const permissionFailure = threadOperationFailure(threadRef);
      if (permissionFailure) return permissionFailure;
      canDeleteWorktree =
        sessionResult._tag === "Success" &&
        sessionGrantsScope(sessionResult.value, AuthSourceControlWriteScope);
    }
    let shouldDeleteWorktree = false;
    const environmentSettings = environmentConfig?.settings;
    const automaticWorktreeCleanup = environmentSettings
      ? resolveWorktreeCleanup(environmentSettings, thread.projectId).worktreeOnDelete
      : false;
    if (canDeleteWorktree && localApi && !automaticWorktreeCleanup) {
      const confirmationResult = await settlePromise(() =>
        localApi.dialogs.confirm(
          [
            m(msg("This thread is the only one linked to this worktree:")),
            displayWorktreePath ?? orphanedWorktreePath,
            "",
            m(msg("Delete the worktree too?")),
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmationResult._tag === "Failure") {
        return confirmationResult;
      }
      shouldDeleteWorktree = confirmationResult.value;
    }

    if (thread.runtime !== null) {
      await stopThreadSession({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      });
    }

    const currentRouteThreadRef = getCurrentRouteThreadRef();
    const shouldNavigateToFallback =
      currentRouteThreadRef?.threadId === threadRef.threadId &&
      currentRouteThreadRef.environmentId === threadRef.environmentId;
    let navigatedDuringDelete = false;
    // The missing-thread redirect and the index draft replace this entry; any other history
    // action while the delete is pending is the user's own choice, which must win.
    const stopWatchingHistory = router.history.subscribe(({ action }) => {
      if (action.type !== "REPLACE") navigatedDuringDelete = true;
    });
    const deleteResult = await deleteThreadMutation({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }).finally(stopWatchingHistory);
    if (deleteResult._tag === "Failure") {
      return deleteResult;
    }
    expireThreadUndos(threadRef, [...LIST_PLACEMENT_UNDO_KINDS, "archive"]);
    refreshArchivedThreadsForEnvironment(threadRef.environmentId);
    releaseComposerDraftUploads(threadRef);
    clearComposerDraftForThread(threadRef);
    // The server deletes the thread's side chats with it.
    for (const entry of threads) {
      if (entry.lineage.sideChat !== true || entry.lineage.parentThreadId !== threadRef.threadId) {
        continue;
      }
      const sideChatRef = scopeThreadRef(threadRef.environmentId, entry.id);
      releaseComposerDraftUploads(sideChatRef);
      clearComposerDraftForThread(sideChatRef);
      clearDeletedThreadPanelState(sideChatRef);
    }
    clearProjectDraftThreadById(
      scopeProjectRef(threadRef.environmentId, thread.projectId),
      threadRef,
    );
    clearTerminalUiState(threadRef);
    clearDeletedThreadPanelState(threadRef);
    if (orphanedWorktreePath !== null) {
      clearProjectFileQueryDataForWorkspace(threadRef.environmentId, orphanedWorktreePath);
    }

    if (shouldNavigateToFallback && !navigatedDuringDelete) {
      await navigateAfterThreadDeletion(() =>
        navigateToEphemeralNewSession(
          threadProject
            ? {
                kind: "ephemeral-new-session",
                projectRef: scopeProjectRef(threadRef.environmentId, thread.projectId),
              }
            : { kind: "index" },
          {
            handleNewThread,
            navigateToIndex: () => router.navigate({ to: "/", replace: true }),
            closeThreadTab: (ref) =>
              closeWorkspaceTabsForThread(ref, { includePinned: true, activateFallback: false }),
          },
          {
            replace: true,
            closedThreadRef: threadRef,
            modelSelection: thread.modelSelection,
          },
        ),
      );
    } else {
      closeWorkspaceTabsForThread(threadRef, { includePinned: true });
    }

    if (!shouldDeleteWorktree || !orphanedWorktreePath || !threadProject) {
      return deleteResult;
    }

    // 线程已删除且路由已切走，物理 worktree 清理与 VCS 刷新放入后台非阻塞执行，避免卡死删除交互
    const canWriteScm = readEnvironmentScope(threadRef.environmentId, AuthSourceControlWriteScope);
    const cleanupWorktreePath = orphanedWorktreePath;
    const cleanupProjectRoot = threadProject.workspaceRoot;
    void (async () => {
      const removeResult = canWriteScm
        ? await removeWorktree({
            environmentId: threadRef.environmentId,
            input: {
              cwd: cleanupProjectRoot,
              path: cleanupWorktreePath,
              force: true,
            },
          })
        : AsyncResult.failure(
            Cause.fail(
              new EnvironmentAuthorizationError({
                message: m(msg("This connection can no longer remove worktrees.")),
                requiredScope: AuthSourceControlWriteScope,
              }),
            ),
          );
      const refreshResult =
        removeResult._tag === "Success"
          ? await refreshVcsStatus({
              environmentId: threadRef.environmentId,
              input: { cwd: cleanupProjectRoot },
            })
          : null;
      const cleanupFailure =
        removeResult._tag === "Failure"
          ? removeResult
          : refreshResult?._tag === "Failure"
            ? refreshResult
            : null;
      if (cleanupFailure) {
        const removalFailed = removeResult._tag === "Failure";
        const error = squashAtomCommandFailure(cleanupFailure);
        const message = thrownErrorMessage(error, m) ?? m(msg("An error occurred."));
        console.error("Worktree cleanup failed after thread deletion", {
          threadId: threadRef.threadId,
          projectCwd: cleanupProjectRoot,
          worktreePath: cleanupWorktreePath,
          error,
        });
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: removalFailed
              ? m(msg("Failed to delete worktree"))
              : m(msg("Worktree deleted, but Git status refresh failed")),
            description: removalFailed
              ? m(
                  msg("Could not remove {path}. {message}", {
                    path: displayWorktreePath ?? cleanupWorktreePath,
                    message,
                  }),
                )
              : message,
          }),
        );
        // Cleanup has its own toast; reporting its failure would falsely imply deletion failed.
      }
    })();
    return deleteResult;
  };

  const unsettleThread = async (target: ScopedThreadRef, restoreUnsettledAt?: string | null) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSettlementUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    ThreadUndo.invalidate("settle", scopedThreadKey(target));
    // reason "user" pins active until real activity, suppressing auto-settle.
    return unsettleThreadMutation({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        reason: "user",
        ...(restoreUnsettledAt === undefined ? {} : { restoreUnsettledAt }),
      },
    });
  };

  const setThreadAutoSettle = async (target: ScopedThreadRef, enabled: boolean) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    if (!readEnvironmentSupportsAutoSettleOptOut(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadAutoSettleOptOutUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    return setThreadAutoSettleMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, enabled },
    });
  };

  const sendPin = async (target: ScopedThreadRef, opts: { orderKey?: string } = {}) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadPinningUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    const orderKey = opts.orderKey ?? topOfPinnedRunOrderKey();
    ThreadUndo.invalidate("pin", scopedThreadKey(target));
    // Pinning clears snooze, so older Settled or Snoozed undos would fight this pin.
    ThreadUndo.invalidate("settle", scopedThreadKey(target));
    ThreadUndo.invalidate("snooze", scopedThreadKey(target));
    return pinThreadMutation({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        ...(orderKey !== undefined ? { orderKey } : {}),
      },
    });
  };

  const pinThread = async (target: ScopedThreadRef, opts: { orderKey?: string } = {}) => {
    const result = await sendPin(target, opts);
    if (result._tag === "Success") announce(m(msg("Pinned 1 thread")));
    return result;
  };

  const unpinThread = async (target: ScopedThreadRef) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadPinningUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    const thread = readThreadShell(target);
    const undoPlan = ThreadUndo.planThreadUndo("unpin", thread);
    const action = ThreadUndo.begin("pin", scopedThreadKey(target));
    const result = await unpinThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    });
    if (result._tag === "Success" && action.isCurrent()) {
      showThreadUndoNotice({
        action: "Unpinned",
        claim: action,
        undo: () => runUndoPlan(target, undoPlan),
        failureTitle: m(msg("Failed to undo unpin")),
      });
    } else {
      action.finish();
    }
    return result;
  };

  const settleThread = async (target: ScopedThreadRef) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSettlementUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    const resolved = resolveThreadTarget(target);
    // oxlint-disable-next-line react/purity -- runs in an event handler (oxc#27309)
    const nowIso = new Date().toISOString();
    const wokeAt = resolved ? threadWokeAt(resolved.thread, { now: nowIso }) : null;
    const undoPlan = ThreadUndo.planThreadUndo("settle", resolved?.thread);
    // An older unpin/snooze Undo would re-pin or re-snooze, and the server
    // treats either as a promotion that un-settles; settling supersedes them.
    ThreadUndo.invalidate("pin", scopedThreadKey(target));
    ThreadUndo.invalidate("snooze", scopedThreadKey(target));
    const action = ThreadUndo.begin("settle", scopedThreadKey(target));
    const result = await settleThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    });
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    if (wokeAt !== null) {
      markThreadVisited(scopedThreadKey(target), wokeAt);
    }
    showThreadUndoNotice({
      action: "Settled",
      claim: action,
      undo: () => runUndoPlan(target, undoPlan),
      failureTitle: m(msg("Failed to undo settle")),
    });
    return result;
  };

  const confirmAndUnpinThread = async (target: ScopedThreadRef) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const localApi = readLocalApi();
    const resolved = resolveThreadTarget(target);
    const confirmationResult = await requestThreadUnpinConfirmation({
      enabled: confirmThreadUnpin,
      title: resolved?.thread.title ?? null,
      confirm: localApi ? (message) => localApi.dialogs.confirm(message) : null,
    });
    if (confirmationResult._tag === "Failure") {
      return confirmationResult;
    }
    if (!confirmationResult.value) {
      return AsyncResult.success(undefined);
    }
    return unpinThread(target);
  };

  const reorderPinnedThread = async (target: ScopedThreadRef, orderKey: string) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadPinReorderUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    ThreadUndo.invalidate("pin", scopedThreadKey(target));
    return reorderPinnedThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, orderKey },
    });
  };

  const reorderActiveThread = async (target: ScopedThreadRef, orderKey: string) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadActiveReorderUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    return reorderActiveThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, orderKey },
    });
  };

  const unsnoozeThread = async (target: ScopedThreadRef) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSnoozeUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    ThreadUndo.invalidate("snooze", scopedThreadKey(target));
    return unsnoozeThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, reason: "user" },
    });
  };

  const snoozeThread = async (target: ScopedThreadRef, snoozedUntil: string) => {
    const chiefFailure = chiefProtectedFailure(target);
    if (chiefFailure) return chiefFailure;
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSnoozeUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    const resolved = resolveThreadTarget(target);
    // oxlint-disable-next-line react/purity -- runs in an event handler (oxc#27309)
    if (resolved && !canSnooze(resolved.thread, { now: new Date().toISOString() })) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSnoozeBlockedError({
            environmentId: resolved.threadRef.environmentId,
            threadId: resolved.threadRef.threadId,
          }),
        ),
      );
    }
    const action = ThreadUndo.begin("snooze", scopedThreadKey(target));
    const result = await snoozeThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, snoozedUntil },
    });
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    showThreadUndoNotice({
      action: "Snoozed",
      claim: action,
      undo: () => runUndoPlan(target, ThreadUndo.planThreadUndo("snooze")),
      failureTitle: m(msg("Failed to wake thread")),
    });
    return result;
  };

  const runUndoPlan = (target: ScopedThreadRef, plan: ThreadUndo.ThreadUndoPlan) =>
    ThreadUndo.executeThreadUndo(
      plan,
      async (step) => {
        switch (step.action) {
          case "unsettle":
            return unsettleThread(target, step.restoreUnsettledAt);
          case "unsnooze":
            return unsnoozeThread(target);
          case "pin":
            return sendPin(target, step.orderKey === undefined ? {} : { orderKey: step.orderKey });
          case "reorderActive":
            return reorderActiveThread(target, step.orderKey);
          case "snooze":
            return snoozeThreadMutation({
              environmentId: target.environmentId,
              input: { threadId: target.threadId, snoozedUntil: step.snoozedUntil },
            });
        }
      },
      (result) => result._tag === "Success",
    );

  const confirmAndDeleteThread = async (target: ScopedThreadRef, knownTitle?: string) => {
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const localApi = readLocalApi();
    const resolved = resolveThreadTarget(target);

    if (confirmThreadDelete && localApi) {
      const title = resolved?.thread.title ?? knownTitle ?? null;
      const confirmationResult = await settlePromise(() =>
        localApi.dialogs.confirm(
          [
            title === null
              ? m(msg('Delete thread "this thread"?'))
              : m(msg('Delete thread "{title}"?', { title })),
            m(msg("This permanently clears conversation history for this thread.")),
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmationResult._tag === "Failure") {
        return confirmationResult;
      }
      if (!confirmationResult.value) {
        return AsyncResult.success(undefined);
      }
    }

    return deleteThread(target);
  };

  return {
    archiveThread,
    archiveThreadsBatch,
    unarchiveThread,
    deleteThread,
    confirmAndDeleteThread,
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    setThreadAutoSettle,
    turnThreadIntoProject: (target: ScopedThreadRef) =>
      createProjectFromThread({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      }),
  };
}
