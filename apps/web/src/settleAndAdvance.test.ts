import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@prismux/client-runtime/environment";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@prismux/core-contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { DraftId } from "./composerDraftStore";
import { NO_PROVIDER_MODEL_SELECTION } from "./providerInstances";
import {
  navigateToEphemeralNewSession,
  planPostSettleNavigation,
  planPostSettleTarget,
  registerSettleAndAdvance,
  resolvePostSettleModelSelection,
  settleAndAdvance,
} from "./settleAndAdvance";

const envId = EnvironmentId.make("environment-local");
const projectRef = scopeProjectRef(envId, ProjectId.make("project-1"));
const fallbackProjectRef = scopeProjectRef(envId, ProjectId.make("project-fallback"));
const threadRef = scopeThreadRef(envId, ThreadId.make("thread-1"));
const otherThreadRef = scopeThreadRef(envId, ThreadId.make("thread-2"));

describe("settleAndAdvance", () => {
  it("keeps a remounted sidebar's handler when the old one unmounts late", () => {
    const settledBy: string[] = [];
    const unregisterOld = registerSettleAndAdvance(() => settledBy.push("old"));
    const unregisterNew = registerSettleAndAdvance(() => settledBy.push("new"));
    unregisterOld();

    expect(settleAndAdvance(threadRef)).toBe(true);
    expect(settledBy).toEqual(["new"]);
    unregisterNew();
    expect(settleAndAdvance(threadRef)).toBe(false);
  });

  it("plans an ephemeral new session instead of jumping to another old thread when settling the active thread", () => {
    const activeKey = scopedThreadKey(threadRef);
    const otherKey = scopedThreadKey(otherThreadRef);

    // Background settle stays on whatever thread the user is currently viewing.
    expect(
      planPostSettleTarget({
        threadKey: activeKey,
        currentRouteThreadKey: otherKey,
        threadProjectRef: projectRef,
      }),
    ).toEqual({ kind: "stay" });

    // Active settle ALWAYS lands on an ephemeral new session in the settled thread's project.
    expect(
      planPostSettleTarget({
        threadKey: activeKey,
        currentRouteThreadKey: activeKey,
        threadProjectRef: projectRef,
        fallbackProjectRef,
      }),
    ).toEqual({
      kind: "ephemeral-new-session",
      projectRef,
    });

    // Falls back to fallbackProjectRef when the settled thread has no live project.
    expect(
      planPostSettleTarget({
        threadKey: activeKey,
        currentRouteThreadKey: activeKey,
        threadProjectRef: null,
        fallbackProjectRef,
      }),
    ).toEqual({
      kind: "ephemeral-new-session",
      projectRef: fallbackProjectRef,
    });

    // Falls back to `/` index when no project is known at all.
    expect(
      planPostSettleTarget({
        threadKey: activeKey,
        currentRouteThreadKey: activeKey,
        threadProjectRef: null,
        fallbackProjectRef: null,
      }),
    ).toEqual({ kind: "index" });
  });

  it("navigates to an ephemeral new session on settle, closes the settled thread tab after opening, and falls back to index on error", async () => {
    const callOrder: string[] = [];
    const handleNewThread = vi.fn(async () => {
      callOrder.push("handleNewThread");
      return {
        draftId: DraftId.make("draft-post-settle"),
        threadId: ThreadId.make("thread-post-settle"),
      };
    });
    const navigateToIndex = vi.fn(() => {
      callOrder.push("navigateToIndex");
    });
    const closeThreadTab = vi.fn(() => {
      callOrder.push("closeThreadTab");
    });

    await navigateToEphemeralNewSession(
      { kind: "ephemeral-new-session", projectRef },
      { handleNewThread, navigateToIndex, closeThreadTab },
      { closedThreadRef: threadRef },
    );

    expect(handleNewThread).toHaveBeenCalledWith(projectRef, {
      replace: true,
      ephemeral: true,
    });
    expect(closeThreadTab).toHaveBeenCalledWith(threadRef);
    expect(navigateToIndex).not.toHaveBeenCalled();
    expect(callOrder).toEqual(["handleNewThread", "closeThreadTab"]);

    // Falls back to index if handleNewThread fails or returns null.
    handleNewThread.mockRejectedValueOnce(new Error("project gone"));
    await navigateToEphemeralNewSession(
      { kind: "ephemeral-new-session", projectRef },
      { handleNewThread, navigateToIndex, closeThreadTab },
    );
    expect(navigateToIndex).toHaveBeenCalledOnce();
  });

  it("creates a Sidebar-compatible post-settle thunk that returns null for background parks", async () => {
    const activeKey = scopedThreadKey(threadRef);
    const otherKey = scopedThreadKey(otherThreadRef);
    const handleNewThread = vi.fn(async () => ({
      draftId: DraftId.make("draft-thunk"),
      threadId: ThreadId.make("thread-thunk"),
    }));
    const navigateToIndex = vi.fn();

    expect(
      planPostSettleNavigation({
        threadKey: activeKey,
        currentRouteThreadKey: otherKey,
        threadProjectRef: projectRef,
        handleNewThread,
        navigateToIndex,
      }),
    ).toBeNull();

    const run = planPostSettleNavigation({
      threadKey: activeKey,
      currentRouteThreadKey: activeKey,
      threadProjectRef: projectRef,
      handleNewThread,
      navigateToIndex,
    });
    expect(run).toBeTypeOf("function");
    run!();
    await Promise.resolve();
    expect(handleNewThread).toHaveBeenCalledWith(projectRef, {
      replace: true,
      ephemeral: true,
    });
  });

  it("preserves the settled AGY provider/model (stripping reasoning effort) instead of flashing stale sticky Pi", async () => {
    const agySelection = {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "claude-opus-4-6-thinking",
      options: [{ id: "reasoningEffort", value: "high" }],
    };

    expect(resolvePostSettleModelSelection(NO_PROVIDER_MODEL_SELECTION)).toBeNull();
    expect(resolvePostSettleModelSelection(agySelection)).toEqual({
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "claude-opus-4-6-thinking",
    });

    const handleNewThread = vi.fn(async () => ({
      draftId: DraftId.make("draft-agy-settle"),
      threadId: ThreadId.make("thread-agy-settle"),
    }));
    const navigateToIndex = vi.fn();
    const closeThreadTab = vi.fn();

    await navigateToEphemeralNewSession(
      { kind: "ephemeral-new-session", projectRef },
      { handleNewThread, navigateToIndex, closeThreadTab },
      { closedThreadRef: threadRef, modelSelection: agySelection },
    );

    expect(handleNewThread).toHaveBeenCalledWith(projectRef, {
      replace: true,
      ephemeral: true,
      modelSelection: {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "claude-opus-4-6-thinking",
      },
    });
    expect(closeThreadTab).toHaveBeenCalledWith(threadRef);
  });
});
