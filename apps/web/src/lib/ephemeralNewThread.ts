import type { ScopedProjectRef, ScopedThreadRef, ThreadId } from "@prismux/core-contracts";

import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import {
  getLiveComposerDraftStateLookup,
  isEphemeralDraftTab,
  useWorkspaceTabsStore,
} from "../components/workspace/workspaceTabsStore";
import {
  composerDraftHasUserContent,
  DraftId,
  isEphemeralDraftSession,
  useComposerDraftStore,
  type DraftThreadEnvMode,
} from "../composerDraftStore";
import { threadHasUsedTerminal } from "../state/terminalSessions";
import type { ThreadRouteTarget } from "../threadRoutes";

export function isEphemeralNewSessionDraft(draftId: DraftId): boolean {
  const store = useComposerDraftStore.getState();
  return isEphemeralDraftSession(store.getDraftSession(draftId), store.getComposerDraft(draftId));
}

/**
 * Decides whether leaving `/draft/$draftId` should destroy an untouched ephemeral new-session draft.
 * - Preserves background ephemeral drafts when opening modal overlays (`/settings`, `/usage`).
 * - Preserves the draft when the router target is still the same draft (e.g. React StrictMode remount).
 * - Destroys on leaving for any existing server thread, another draft, or non-modal page.
 */
export function shouldDestroyEphemeralDraftOnRouteLeave(input: {
  readonly leavingDraftId: DraftId;
  readonly nextPathname: string;
  readonly nextRouteTarget: ThreadRouteTarget | null;
}): boolean {
  if (isAppModalPage(input.nextPathname)) {
    return false;
  }
  if (
    input.nextRouteTarget?.kind === "draft" &&
    input.nextRouteTarget.draftId === input.leavingDraftId
  ) {
    return false;
  }
  return true;
}

/**
 * Destroys a single ephemeral new-session draft & its workspace tab ONLY if it is still untouched
 * (no user text, files, images, attachments, contexts, and not promoted).
 * Returns `true` if either the draft session or its ephemeral tab was destroyed.
 */
export function destroyEphemeralNewSessionIfUnused(draftId: DraftId): boolean {
  const draftStore = useComposerDraftStore.getState();
  const session = draftStore.getDraftSession(draftId);
  const composerDraft = draftStore.getComposerDraft(draftId);
  const promotedRedirect = draftStore.getPromotedDraftRedirect(draftId);

  if (
    promotedRedirect ||
    session?.promotedTo ||
    composerDraftHasUserContent(composerDraft) ||
    (session && threadHasUsedTerminal(session.environmentId, session.threadId))
  ) {
    return false;
  }

  const tabsStore = useWorkspaceTabsStore.getState();
  const lookup = getLiveComposerDraftStateLookup();
  const hasEphemeralTab = Object.values(tabsStore.tabs).some(
    (tab) => tab.kind === "draft" && tab.draftId === draftId && isEphemeralDraftTab(tab, lookup),
  );
  const isEphemeralSession = isEphemeralDraftSession(session, composerDraft);

  if (!isEphemeralSession && !hasEphemeralTab) {
    return false;
  }

  // Only remove the tab first while lookup still sees session.ephemeral === true,
  // then clear the draft session from composerDraftStore.
  const removedTabs = tabsStore.purgeEphemeralDraftTabs({
    draftIds: [draftId],
    lookup,
  });
  if (isEphemeralSession) {
    draftStore.clearDraftThread(draftId);
  }
  return isEphemeralSession || removedTabs.length > 0;
}

/**
 * Atomically destroys all untouched ephemeral new-session drafts and their corresponding
 * workspace tabs (e.g. when the user selects any existing conversation).
 * Never removes regular drafts, solidified drafts with user content, or server thread tabs.
 */
export function purgeAllEphemeralNewSessions(options?: {
  readonly excludeDraftIds?: ReadonlyArray<DraftId> | ReadonlySet<string> | undefined;
}): ReadonlyArray<DraftId> {
  const draftStore = useComposerDraftStore.getState();
  const tabsStore = useWorkspaceTabsStore.getState();
  const lookup = getLiveComposerDraftStateLookup();

  // Step 1: Purge empty ephemeral tabs while draftStore still holds session.ephemeral metadata.
  tabsStore.purgeEphemeralDraftTabs({
    excludeDraftIds: options?.excludeDraftIds,
    lookup,
  });

  // Step 2: Purge empty ephemeral draft sessions & logical project mappings from composerDraftStore.
  return draftStore.purgeEphemeralDrafts({
    excludeDraftIds: options?.excludeDraftIds,
  });
}

/**
 * Reclaims all untouched empty placeholder new sessions & tabs (both auto-created `ephemeral`
 * drafts and empty unpinned placeholder draft/agent tabs with no typed text or attachments)
 * when switching to an existing server conversation.
 */
export function reclaimUnusedPlaceholderSessions(options?: {
  readonly excludeDraftIds?: ReadonlyArray<DraftId> | ReadonlySet<string> | undefined;
}): ReadonlyArray<DraftId> {
  const draftStore = useComposerDraftStore.getState();
  const tabsStore = useWorkspaceTabsStore.getState();
  const lookup = getLiveComposerDraftStateLookup();
  const excludeSet = options?.excludeDraftIds ? new Set<string>(options.excludeDraftIds) : null;

  // Step 1: Remove both ephemeral tabs and untouched unpinned empty draft/agent placeholder tabs.
  tabsStore.purgeEphemeralDraftTabs({
    excludeDraftIds: options?.excludeDraftIds,
    includeUnusedDrafts: true,
    lookup,
  });

  // Step 2: Purge ephemeral draft sessions first, then clear any remaining untouched empty drafts.
  const purged = new Set<DraftId>(
    draftStore.purgeEphemeralDrafts({
      excludeDraftIds: options?.excludeDraftIds,
    }),
  );

  const latestDraftStore = useComposerDraftStore.getState();
  for (const draftKey of Object.keys(latestDraftStore.draftThreadsByThreadKey)) {
    const draftId = DraftId.make(draftKey);
    if (excludeSet?.has(draftId) || purged.has(draftId)) continue;
    const session = latestDraftStore.getDraftSession(draftId);
    if (!session || session.promotedTo) continue;
    if (latestDraftStore.getPromotedDraftRedirect(draftId)) continue;
    if (composerDraftHasUserContent(latestDraftStore.getComposerDraft(draftId))) continue;
    if (threadHasUsedTerminal(session.environmentId, session.threadId)) continue;
    latestDraftStore.clearDraftThread(draftId);
    purged.add(draftId);
  }

  return [...purged];
}

export interface OpenEphemeralNewSessionInput {
  readonly preferredProjectRef?: ScopedProjectRef | null | undefined;
  readonly resolveFallbackProject?:
    | (() => Promise<{
        readonly projectRef: ScopedProjectRef;
        readonly fromScratch: boolean;
      } | null>)
    | undefined;
  readonly handleNewThread: (
    projectRef: ScopedProjectRef,
    options?: {
      readonly envMode?: DraftThreadEnvMode;
      readonly replace?: boolean;
      readonly ephemeral?: boolean;
    },
  ) => Promise<{ readonly draftId: DraftId; readonly threadId: ThreadId } | null>;
  readonly onFallbackHome: () => unknown;
}

/**
 * Opens an ephemeral (`ephemeral: true`) new-session view in the preferred or fallback/scratch
 * project and guarantees the primary workspace pane holds the ephemeral tab cleanly.
 */
export async function openEphemeralNewSession(
  input: OpenEphemeralNewSessionInput,
): Promise<{ readonly draftId: DraftId; readonly threadId: ThreadId } | null> {
  const resolved = input.preferredProjectRef
    ? { projectRef: input.preferredProjectRef, fromScratch: false }
    : ((await input.resolveFallbackProject?.()) ?? null);

  if (!resolved) {
    await input.onFallbackHome();
    return null;
  }

  const { projectRef, fromScratch } = resolved;
  const opened = await input
    .handleNewThread(projectRef, {
      replace: true,
      ephemeral: true,
      ...(fromScratch ? { envMode: "local" as const } : {}),
    })
    .catch(() => null);

  if (!opened) {
    await input.onFallbackHome();
    return null;
  }

  // Auto-created ephemeral new sessions intentionally stay out of the top tab bar until
  // the user actually types in the composer or sends a command.
  return opened;
}

/**
 * Closes open workspace tabs bound to a settled, archived, or deleted server thread.
 * Respects pinned tabs unless `includePinned: true` is passed (e.g. archive/delete).
 * Pass `activateFallback: false` when landing on an ephemeral new session so closing
 * the settled tab never flashes or activates an adjacent sibling tab (e.g. another agent).
 */
export function closeWorkspaceTabsForThread(
  threadRef: ScopedThreadRef,
  options?: {
    readonly includePinned?: boolean | undefined;
    readonly activateFallback?: boolean | undefined;
  },
): ReadonlyArray<string> {
  return useWorkspaceTabsStore.getState().closeThreadTabs(threadRef, options);
}

/**
 * 一次性原子关闭多个已删除线程对应的标签页与空分屏，用于工作区/分支删除时即时卸载对应 ChatView。
 */
export function closeWorkspaceTabsForThreads(
  threadRefs: ReadonlyArray<ScopedThreadRef>,
  options?: { readonly includePinned?: boolean | undefined },
): ReadonlyArray<string> {
  if (threadRefs.length === 0) return [];
  return useWorkspaceTabsStore.getState().closeThreadsAndPanes({
    threadRefs,
    includePinned: options?.includePinned ?? true,
  });
}
