import {
  EnvironmentId,
  type OrchestrationV2ArchivedShellSnapshot,
  type ScopedThreadRef,
  ThreadId,
} from "@prismux/core-contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  buildArchivedThreadTree,
  computeArchivedCategoryCounts,
  createArchivedThreadSnapshotsAtomFamily,
  groupArchivedSwarmByParent,
  makeArchivedThreadsEnvironmentKey,
  matchesArchivedThreadSearch,
  type ArchivedThreadItemLike,
} from "./archivedThreads.ts";
import { v2Project, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

it("does not expose an archived snapshot failure message", () => {
  const environmentId = EnvironmentId.make("env-sensitive");
  const snapshotsAtom = createArchivedThreadSnapshotsAtomFamily<Error>({
    getSnapshotAtom: () =>
      Atom.make(
        AsyncResult.failure<OrchestrationV2ArchivedShellSnapshot, Error>(
          Cause.fail(new Error("credential=secret-value")),
        ),
      ),
    hiddenThreadTagsAtom: () => Atom.make(null),
    hiddenThreadKeysAtom: Atom.make((): ReadonlySet<string> => new Set()),
    liveThreadRefsAtom: Atom.make((): ReadonlyArray<ScopedThreadRef> => []),
    anyEnvironmentHidingAtom: Atom.make(false),
    labelPrefix: "test:archived-thread-snapshots",
  });
  const registry = AtomRegistry.make();

  expect(registry.get(snapshotsAtom(makeArchivedThreadsEnvironmentKey([environmentId])))).toEqual({
    snapshots: [],
    error: "Failed to load archived threads.",
    isLoading: false,
  });

  registry.dispose();
});

describe("archived delegated tasks follow their parent on another machine", () => {
  const parentEnvironmentId = EnvironmentId.make("env-parent");
  const taskEnvironmentId = EnvironmentId.make("env-task");
  const parentId = ThreadId.make("thread-parent");
  const page = (
    threads: OrchestrationV2ArchivedShellSnapshot["threads"],
  ): OrchestrationV2ArchivedShellSnapshot => ({
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [v2Project],
    threads,
  });
  const taskPage = page([
    {
      ...v2ThreadShell,
      id: ThreadId.make("thread-task"),
      delegatedFrom: { environmentId: parentEnvironmentId, threadId: parentId, title: "p" },
    },
  ]);
  const archivedTaggedParent = page([{ ...v2ThreadShell, id: parentId, tags: ["private"] }]);

  it.each([
    { name: "archived tagged parent", parentPage: archivedTaggedParent, live: false, tasks: 0 },
    { name: "live visible parent", parentPage: page([]), live: true, tasks: 1 },
    { name: "parent page not loaded yet", parentPage: null, live: false, tasks: 0 },
    { name: "archive scoped to the task's machine", parentPage: undefined, live: false, tasks: 0 },
    {
      name: "only a third machine hides tags",
      parentPage: page([]),
      live: false,
      tasks: 0,
      parentTags: null,
    },
  ])("$name", ({ parentPage, live, tasks, parentTags = ["private"] }) => {
    const snapshotsAtom = createArchivedThreadSnapshotsAtomFamily<Error>({
      getSnapshotAtom: (environmentId) =>
        Atom.make(
          environmentId === taskEnvironmentId
            ? AsyncResult.success(taskPage)
            : parentPage === null || parentPage === undefined
              ? AsyncResult.initial<OrchestrationV2ArchivedShellSnapshot, Error>(true)
              : AsyncResult.success(parentPage),
        ),
      hiddenThreadTagsAtom: (environmentId) =>
        Atom.make(environmentId === parentEnvironmentId ? parentTags : null),
      hiddenThreadKeysAtom: Atom.make((): ReadonlySet<string> => new Set()),
      liveThreadRefsAtom: Atom.make((): ReadonlyArray<ScopedThreadRef> =>
        live ? [{ environmentId: parentEnvironmentId, threadId: parentId }] : [],
      ),
      // The parent's machine hides tags; a scoped archive learns that only from this flag.
      anyEnvironmentHidingAtom: Atom.make(true),
      labelPrefix: "test:archived-thread-snapshots",
    });
    const registry = AtomRegistry.make();
    const { snapshots } = registry.get(
      snapshotsAtom(
        makeArchivedThreadsEnvironmentKey(
          parentPage === undefined ? [taskEnvironmentId] : [parentEnvironmentId, taskEnvironmentId],
        ),
      ),
    );
    const taskSnapshot = snapshots.find((entry) => entry.environmentId === taskEnvironmentId);
    expect(taskSnapshot?.snapshot.threads.length).toBe(tasks);
    registry.dispose();
  });
});

describe("categorized archiving helpers", () => {
  const envId = EnvironmentId.make("env-local");
  const parentId = ThreadId.make("thread-parent");
  const child1Id = ThreadId.make("thread-child-1");
  const child2Id = ThreadId.make("thread-child-2");
  const orphanChildId = ThreadId.make("thread-orphan-child");
  const scheduledId = ThreadId.make("thread-scheduled");
  const sideChatId = ThreadId.make("thread-side-chat");

  const makeItem = (
    id: ThreadId,
    overrides: Partial<ArchivedThreadItemLike> = {},
  ): ArchivedThreadItemLike => ({
    environmentId: envId,
    id,
    title: id,
    branch: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    delegatedFrom: null,
    creationSource: "web",
    archivedAt: "2026-04-20T01:00:00.000Z",
    createdAt: "2026-04-20T00:00:00.000Z",
    ...overrides,
  });

  const parent = makeItem(parentId, { title: "Main Feature", branch: "feat/archive" });
  const child1 = makeItem(child1Id, {
    title: "Worker 1",
    lineage: { parentThreadId: parentId, relationshipToParent: "subagent", rootThreadId: parentId },
    archivedAt: "2026-04-20T02:00:00.000Z",
  });
  const child2 = makeItem(child2Id, {
    title: "Worker 2",
    lineage: { parentThreadId: parentId, relationshipToParent: "subagent", rootThreadId: parentId },
    archivedAt: "2026-04-20T03:00:00.000Z",
  });
  const orphanChild = makeItem(orphanChildId, {
    title: "Orphan Worker",
    lineage: {
      parentThreadId: ThreadId.make("thread-live-parent"),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make("thread-live-parent"),
    },
    delegatedFrom: {
      environmentId: envId,
      threadId: ThreadId.make("thread-live-parent"),
      title: "Active Parent",
    },
    archivedAt: "2026-04-20T04:00:00.000Z",
  });
  const scheduled = makeItem(scheduledId, {
    title: "Nightly Audit",
    creationSource: "server",
  });
  const sideChat = makeItem(sideChatId, {
    title: "Quick Question",
    lineage: {
      parentThreadId: parentId,
      relationshipToParent: "fork",
      rootThreadId: parentId,
      sideChat: true,
    },
  });

  it("computes category counts accurately", () => {
    expect(
      computeArchivedCategoryCounts([parent, child1, child2, orphanChild, scheduled, sideChat]),
    ).toEqual({
      all: 6,
      conversation: 1,
      swarm_subagent: 3,
      scheduled: 1,
      side_chat: 1,
    });
  });

  it("nests archived subagents under their archived parent while keeping orphan subagents visible", () => {
    const tree = buildArchivedThreadTree([
      parent,
      child1,
      child2,
      orphanChild,
      scheduled,
      sideChat,
    ]);
    expect(tree.map((item) => item.thread.id)).toEqual([
      parentId,
      orphanChildId,
      scheduledId,
      sideChatId,
    ]);
    expect(tree[0]!.children.map((child) => child.id)).toEqual([child2Id, child1Id]);
    expect(tree[1]!.category).toBe("swarm_subagent");
    expect(tree[1]!.children).toEqual([]);
  });

  it("groups archived swarm subagents by parent conversation and supports search matching", () => {
    const parentTitles = new Map([[`${envId}\u0000${parentId}`, "Main Feature"]]);
    const groups = groupArchivedSwarmByParent([child1, child2, orphanChild], parentTitles);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.parentTitle).toBe("Active Parent");
    expect(groups[0]!.children.map((c) => c.id)).toEqual([orphanChildId]);
    expect(groups[1]!.parentTitle).toBe("Main Feature");
    expect(groups[1]!.children.map((c) => c.id)).toEqual([child2Id, child1Id]);

    expect(matchesArchivedThreadSearch(parent, "feat/archive")).toBe(true);
    expect(matchesArchivedThreadSearch(orphanChild, "active parent")).toBe(true);
    expect(matchesArchivedThreadSearch(scheduled, "missing")).toBe(false);
  });
});
