import { scopeProjectRef, scopeThreadRef } from "@prismux/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@prismux/core-contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_PRIMARY_PANE_ID,
  useWorkspaceTabsStore,
} from "../components/workspace/workspaceTabsStore";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  closeWorkspaceTabsForThread,
  destroyEphemeralNewSessionIfUnused,
  openEphemeralNewSession,
  purgeAllEphemeralNewSessions,
  reclaimUnusedPlaceholderSessions,
  shouldDestroyEphemeralDraftOnRouteLeave,
} from "./ephemeralNewThread";

const ENV_LOCAL = EnvironmentId.make("env-local");
const PROJECT_A = ProjectId.make("proj-a");
const PROJECT_SCRATCH = ProjectId.make("proj-scratch");
const PROJECT_A_REF = scopeProjectRef(ENV_LOCAL, PROJECT_A);
const PROJECT_SCRATCH_REF = scopeProjectRef(ENV_LOCAL, PROJECT_SCRATCH);
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");

function resetStores() {
  useWorkspaceTabsStore.getState().resetWorkspace();
  const draftState = useComposerDraftStore.getState();
  for (const draftId of Object.keys(draftState.draftThreadsByThreadKey)) {
    draftState.clearDraftThread(DraftId.make(draftId));
  }
}

describe("ephemeralNewThread", () => {
  beforeEach(() => {
    resetStores();
  });

  it("destroys both draft and tab when leaving an untouched ephemeral new session, but keeps solidified or regular drafts", () => {
    const draftStore = useComposerDraftStore.getState();
    const tabsStore = useWorkspaceTabsStore.getState();
    const ephemeralUnused = DraftId.make("draft-ephemeral-unused");
    const ephemeralTyped = DraftId.make("draft-ephemeral-typed");
    const regularEmpty = DraftId.make("draft-regular-empty");

    draftStore.setLogicalProjectDraftThreadId("logical:unused", PROJECT_A_REF, ephemeralUnused, {
      threadId: ThreadId.make("thread-unused"),
      ephemeral: true,
      preservePreviousDraft: true,
    });
    const unusedTabId = tabsStore.openTab({
      kind: "draft",
      title: "新会话",
      draftId: ephemeralUnused,
      ephemeral: true,
      reuseExisting: false,
    });

    draftStore.setLogicalProjectDraftThreadId("logical:typed", PROJECT_A_REF, ephemeralTyped, {
      threadId: ThreadId.make("thread-typed"),
      ephemeral: true,
      preservePreviousDraft: true,
    });
    const typedTabId = tabsStore.openTab({
      kind: "draft",
      title: "新会话",
      draftId: ephemeralTyped,
      ephemeral: true,
      reuseExisting: false,
    });
    // User enters content -> solidifies automatically.
    useComposerDraftStore.getState().setPrompt(ephemeralTyped, "帮我检查路由跳转");

    draftStore.setLogicalProjectDraftThreadId("logical:regular", PROJECT_A_REF, regularEmpty, {
      threadId: ThreadId.make("thread-regular"),
      preservePreviousDraft: true,
    });
    const regularTabId = tabsStore.openTab({
      kind: "draft",
      title: "Codex",
      draftId: regularEmpty,
      reuseExisting: false,
    });

    expect(destroyEphemeralNewSessionIfUnused(ephemeralUnused)).toBe(true);
    expect(useComposerDraftStore.getState().getDraftSession(ephemeralUnused)).toBeNull();
    expect(useWorkspaceTabsStore.getState().tabs[unusedTabId]).toBeUndefined();

    // Solidified draft (with user input) MUST NOT be destroyed.
    expect(destroyEphemeralNewSessionIfUnused(ephemeralTyped)).toBe(false);
    expect(useComposerDraftStore.getState().getDraftSession(ephemeralTyped)).not.toBeNull();
    expect(useComposerDraftStore.getState().getComposerDraft(ephemeralTyped)?.prompt).toBe(
      "帮我检查路由跳转",
    );
    expect(useWorkspaceTabsStore.getState().tabs[typedTabId]).toBeDefined();

    // Regular non-ephemeral draft MUST NOT be destroyed.
    expect(destroyEphemeralNewSessionIfUnused(regularEmpty)).toBe(false);
    expect(useComposerDraftStore.getState().getDraftSession(regularEmpty)).not.toBeNull();
    expect(useWorkspaceTabsStore.getState().tabs[regularTabId]).toBeDefined();
  });

  it("purges all untouched ephemeral drafts and tabs atomically when selecting an existing thread", () => {
    const draftStore = useComposerDraftStore.getState();
    const tabsStore = useWorkspaceTabsStore.getState();
    const eph1 = DraftId.make("draft-eph-1");
    const eph2 = DraftId.make("draft-eph-2");

    draftStore.setLogicalProjectDraftThreadId("logical:1", PROJECT_A_REF, eph1, {
      threadId: ThreadId.make("thread-eph-1"),
      ephemeral: true,
      preservePreviousDraft: true,
    });
    draftStore.setLogicalProjectDraftThreadId("logical:2", PROJECT_A_REF, eph2, {
      threadId: ThreadId.make("thread-eph-2"),
      ephemeral: true,
      preservePreviousDraft: true,
    });
    const serverTab = tabsStore.openTab({
      kind: "thread",
      title: "已有会话",
      environmentId: ENV_LOCAL,
      threadId: THREAD_A,
      reuseExisting: false,
    });
    const ephTab1 = tabsStore.openTab({
      kind: "draft",
      title: "新会话",
      draftId: eph1,
      ephemeral: true,
      reuseExisting: false,
    });
    const ephTab2 = tabsStore.openTab({
      kind: "draft",
      title: "新会话",
      draftId: eph2,
      ephemeral: true,
      reuseExisting: false,
    });

    const purged = purgeAllEphemeralNewSessions({ excludeDraftIds: [eph2] });
    expect(purged).toEqual([eph1]);
    expect(useComposerDraftStore.getState().getDraftSession(eph1)).toBeNull();
    expect(useWorkspaceTabsStore.getState().tabs[ephTab1]).toBeUndefined();
    expect(useComposerDraftStore.getState().getDraftSession(eph2)).not.toBeNull();
    expect(useWorkspaceTabsStore.getState().tabs[ephTab2]).toBeDefined();
    expect(useWorkspaceTabsStore.getState().tabs[serverTab]).toBeDefined();

    const purgedRest = purgeAllEphemeralNewSessions();
    expect(purgedRest).toEqual([eph2]);
    expect(useComposerDraftStore.getState().getDraftSession(eph2)).toBeNull();
    expect(useWorkspaceTabsStore.getState().tabs[ephTab2]).toBeUndefined();
    expect(useWorkspaceTabsStore.getState().panes[DEFAULT_PRIMARY_PANE_ID]?.tabIds).toEqual([
      serverTab,
    ]);
  });

  it("decides route-leave destruction safely (keeps modal overlays and same-draft StrictMode remounts)", () => {
    const leavingDraftId = DraftId.make("draft-eph-route");

    expect(
      shouldDestroyEphemeralDraftOnRouteLeave({
        leavingDraftId,
        nextPathname: "/settings/appearance",
        nextRouteTarget: null,
      }),
    ).toBe(false);
    expect(
      shouldDestroyEphemeralDraftOnRouteLeave({
        leavingDraftId,
        nextPathname: "/usage",
        nextRouteTarget: null,
      }),
    ).toBe(false);
    expect(
      shouldDestroyEphemeralDraftOnRouteLeave({
        leavingDraftId,
        nextPathname: `/draft/${leavingDraftId}`,
        nextRouteTarget: { kind: "draft", draftId: leavingDraftId },
      }),
    ).toBe(false);
    expect(
      shouldDestroyEphemeralDraftOnRouteLeave({
        leavingDraftId,
        nextPathname: `/${ENV_LOCAL}/${THREAD_A}`,
        nextRouteTarget: {
          kind: "server",
          threadRef: scopeThreadRef(ENV_LOCAL, THREAD_A),
        },
      }),
    ).toBe(true);
    expect(
      shouldDestroyEphemeralDraftOnRouteLeave({
        leavingDraftId,
        nextPathname: "/workspace-board",
        nextRouteTarget: null,
      }),
    ).toBe(true);
  });

  it("opens an ephemeral new session when the primary pane becomes empty and guarantees a visible ephemeral tab", async () => {
    const openedDraftId = DraftId.make("draft-after-close");
    const openedThreadId = ThreadId.make("thread-after-close");
    const handleNewThread = vi.fn(async (projectRef, opts) => {
      useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, openedDraftId, {
        threadId: openedThreadId,
        ephemeral: opts?.ephemeral,
      });
      return { draftId: openedDraftId, threadId: openedThreadId };
    });
    const onFallbackHome = vi.fn();

    const opened = await openEphemeralNewSession({
      preferredProjectRef: PROJECT_A_REF,
      handleNewThread,
      onFallbackHome,
    });

    expect(opened).toEqual({ draftId: openedDraftId, threadId: openedThreadId });
    expect(handleNewThread).toHaveBeenCalledWith(PROJECT_A_REF, {
      replace: true,
      ephemeral: true,
    });
    expect(onFallbackHome).not.toHaveBeenCalled();

    // Auto-created ephemeral new sessions intentionally stay out of the top tab bar until
    // the user actually types in the composer or sends a command.
    const tabsState = useWorkspaceTabsStore.getState();
    const primaryPane = tabsState.panes[DEFAULT_PRIMARY_PANE_ID]!;
    expect(primaryPane.tabIds).toHaveLength(0);
    expect(useComposerDraftStore.getState().getDraftSession(openedDraftId)?.ephemeral).toBe(true);

    // Scratch fallback path when preferredProjectRef is null.
    useWorkspaceTabsStore.getState().resetWorkspace();
    handleNewThread.mockClear();
    await openEphemeralNewSession({
      preferredProjectRef: null,
      resolveFallbackProject: async () => ({ projectRef: PROJECT_SCRATCH_REF, fromScratch: true }),
      handleNewThread,
      onFallbackHome,
    });
    expect(handleNewThread).toHaveBeenCalledWith(PROJECT_SCRATCH_REF, {
      replace: true,
      ephemeral: true,
      envMode: "local",
    });

    // Falls back to home when no project is available.
    handleNewThread.mockClear();
    await openEphemeralNewSession({
      preferredProjectRef: null,
      resolveFallbackProject: async () => null,
      handleNewThread,
      onFallbackHome,
    });
    expect(onFallbackHome).toHaveBeenCalledOnce();
  });

  it("closes unpinned tabs for a settled thread while respecting pinned tabs unless forced", () => {
    const store = useWorkspaceTabsStore.getState();
    const refA = scopeThreadRef(ENV_LOCAL, THREAD_A);
    const refB = scopeThreadRef(ENV_LOCAL, THREAD_B);
    const tabA = store.openTab({
      kind: "thread",
      title: "会话 A",
      environmentId: ENV_LOCAL,
      threadId: THREAD_A,
    });
    const tabB = store.openTab({
      kind: "thread",
      title: "置顶会话 B",
      environmentId: ENV_LOCAL,
      threadId: THREAD_B,
      pinned: true,
    });

    expect(closeWorkspaceTabsForThread(refA)).toEqual([tabA]);
    expect(useWorkspaceTabsStore.getState().tabs[tabA]).toBeUndefined();
    expect(closeWorkspaceTabsForThread(refB)).toEqual([]);
    expect(useWorkspaceTabsStore.getState().tabs[tabB]).toBeDefined();
    expect(closeWorkspaceTabsForThread(refB, { includePinned: true })).toEqual([tabB]);
    expect(useWorkspaceTabsStore.getState().tabs[tabB]).toBeUndefined();
  });

  it("does not activate an adjacent Pi sibling tab when closing a settled AGY tab with activateFallback: false", () => {
    const store = useWorkspaceTabsStore.getState();
    const piRef = scopeThreadRef(ENV_LOCAL, THREAD_A);
    const agyRef = scopeThreadRef(ENV_LOCAL, THREAD_B);
    const piTabId = store.openTab({
      kind: "thread",
      title: "Pi 会话",
      providerId: "pi",
      environmentId: ENV_LOCAL,
      threadId: THREAD_A,
    });
    const agyTabId = store.openTab({
      kind: "thread",
      title: "AGY 会话",
      providerId: "antigravity",
      environmentId: ENV_LOCAL,
      threadId: THREAD_B,
    });
    expect(useWorkspaceTabsStore.getState().panes[DEFAULT_PRIMARY_PANE_ID]?.activeTabId).toBe(
      agyTabId,
    );

    // Settling AGY while landing on an ephemeral draft MUST deactivate activeTabId to null
    // instead of briefly activating the adjacent Pi tab.
    expect(closeWorkspaceTabsForThread(agyRef, { activateFallback: false })).toEqual([agyTabId]);
    const paneAfter = useWorkspaceTabsStore.getState().panes[DEFAULT_PRIMARY_PANE_ID];
    expect(paneAfter?.tabIds).toEqual([piTabId]);
    expect(paneAfter?.activeTabId).toBeNull();
    // Clean up Pi tab
    expect(closeWorkspaceTabsForThread(piRef)).toEqual([piTabId]);
  });

  it("closes last tab into an ephemeral new session, then destroys it cleanly when switching to an existing thread (or preserves it if user typed)", async () => {
    const store = useWorkspaceTabsStore.getState();
    const firstThreadTab = store.openTab({
      kind: "thread",
      title: "会话 A",
      environmentId: ENV_LOCAL,
      threadId: THREAD_A,
    });
    // Closing the sole tab empties the primary pane -> land on ephemeral new session.
    store.closeTab(firstThreadTab, DEFAULT_PRIMARY_PANE_ID);
    expect(useWorkspaceTabsStore.getState().panes[DEFAULT_PRIMARY_PANE_ID]?.tabIds).toEqual([]);

    const ephDraft1 = DraftId.make("draft-close-last-1");
    const ephThread1 = ThreadId.make("thread-close-last-1");
    const makeHandler = (draftId: DraftId, threadId: ThreadId) =>
      vi.fn(async (projectRef, opts) => {
        useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, draftId, {
          threadId,
          ephemeral: opts?.ephemeral,
        });
        return { draftId, threadId };
      });

    await openEphemeralNewSession({
      preferredProjectRef: PROJECT_A_REF,
      handleNewThread: makeHandler(ephDraft1, ephThread1),
      onFallbackHome: vi.fn(),
    });
    expect(useComposerDraftStore.getState().getDraftSession(ephDraft1)?.ephemeral).toBe(true);
    // Untouched auto-created new session does NOT create a top tab bar placeholder.
    expect(useWorkspaceTabsStore.getState().panes[DEFAULT_PRIMARY_PANE_ID]?.tabIds).toHaveLength(0);

    // User clicks existing Thread B without typing -> ephemeral draft is destroyed cleanly!
    reclaimUnusedPlaceholderSessions();
    const threadBTab = useWorkspaceTabsStore.getState().syncRouteTarget({
      target: { kind: "server", threadRef: scopeThreadRef(ENV_LOCAL, THREAD_B) },
      title: "已有会话 B",
    })!;
    expect(useComposerDraftStore.getState().getDraftSession(ephDraft1)).toBeNull();
    expect(useWorkspaceTabsStore.getState().panes[DEFAULT_PRIMARY_PANE_ID]?.tabIds).toEqual([
      threadBTab,
    ]);

    // Also verify switching to an existing thread reclaims untouched non-ephemeral placeholder draft tabs.
    const manualEmptyDraft = DraftId.make("draft-manual-empty-1");
    useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_A_REF, manualEmptyDraft, {
      threadId: ThreadId.make("thread-manual-empty-1"),
    });
    const manualEmptyTab = useWorkspaceTabsStore.getState().openTab({
      kind: "draft",
      title: "Antigravity",
      draftId: manualEmptyDraft,
    });
    expect(useWorkspaceTabsStore.getState().tabs[manualEmptyTab]).toBeDefined();
    reclaimUnusedPlaceholderSessions();
    expect(useWorkspaceTabsStore.getState().tabs[manualEmptyTab]).toBeUndefined();
    expect(useComposerDraftStore.getState().getDraftSession(manualEmptyDraft)).toBeNull();

    // Now close Thread B (last tab again), land on ephemeral draft 2, type text -> solidifies & enters tab bar!
    useWorkspaceTabsStore.getState().closeTab(threadBTab, DEFAULT_PRIMARY_PANE_ID);
    const ephDraft2 = DraftId.make("draft-close-last-2");
    const ephThread2 = ThreadId.make("thread-close-last-2");
    await openEphemeralNewSession({
      preferredProjectRef: PROJECT_A_REF,
      handleNewThread: makeHandler(ephDraft2, ephThread2),
      onFallbackHome: vi.fn(),
    });
    expect(useWorkspaceTabsStore.getState().panes[DEFAULT_PRIMARY_PANE_ID]?.tabIds).toHaveLength(0);
    useComposerDraftStore.getState().setPrompt(ephDraft2, "已输入的新需求");
    const draft2TabId = useWorkspaceTabsStore.getState().syncRouteTarget({
      target: { kind: "draft", draftId: ephDraft2 },
      title: "新会话",
    })!;
    expect(draft2TabId).not.toBe("");

    // Switching to Thread A MUST preserve the solidified draft (user typed content) and its tab!
    reclaimUnusedPlaceholderSessions();
    const threadATab = useWorkspaceTabsStore.getState().syncRouteTarget({
      target: { kind: "server", threadRef: scopeThreadRef(ENV_LOCAL, THREAD_A) },
      title: "已有会话 A",
    })!;
    expect(useComposerDraftStore.getState().getDraftSession(ephDraft2)).not.toBeNull();
    expect(useComposerDraftStore.getState().getDraftSession(ephDraft2)?.ephemeral).toBeUndefined();
    expect(useWorkspaceTabsStore.getState().tabs[draft2TabId]).toBeDefined();
    expect(useWorkspaceTabsStore.getState().panes[DEFAULT_PRIMARY_PANE_ID]?.tabIds).toEqual([
      draft2TabId,
      threadATab,
    ]);
  });
});
