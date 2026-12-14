import {
  countThreadsByArchiveCategory,
  EnvironmentId,
  resolveThreadArchiveCategory,
  type OrchestrationV2ArchiveCategory,
  type OrchestrationV2ArchiveCategoryCounts,
  type OrchestrationV2ArchivedShellSnapshot,
  type OrchestrationV2DelegatedFrom,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ThreadId,
} from "@prismux/core-contracts";
import * as Arr from "effect/Array";
import { pipe } from "effect/Function";
import * as Order from "effect/Order";
import { AsyncResult, Atom } from "effect/reactivity";

import { threadKey } from "./entities.ts";
import { hiddenThreadKeys, type TagFilteredEnvironment } from "./threadTagFilter.ts";

export interface ArchivedSnapshotEntry {
  readonly environmentId: EnvironmentId;
  readonly snapshot: OrchestrationV2ArchivedShellSnapshot;
}

export interface ArchivedThreadSnapshotsState {
  readonly snapshots: ReadonlyArray<ArchivedSnapshotEntry>;
  readonly error: string | null;
  readonly isLoading: boolean;
}

const ARCHIVED_THREADS_ENVIRONMENT_KEY_SEPARATOR = "\u001f";
const environmentIdOrder = Order.String as Order.Order<EnvironmentId>;

export function makeArchivedThreadsEnvironmentKey(
  environmentIds: ReadonlyArray<EnvironmentId>,
): string {
  return pipe(environmentIds, Arr.sort(environmentIdOrder), (sortedEnvironmentIds) =>
    sortedEnvironmentIds.join(ARCHIVED_THREADS_ENVIRONMENT_KEY_SEPARATOR),
  );
}

function parseArchivedThreadsEnvironmentKey(key: string): ReadonlyArray<EnvironmentId> {
  if (key.length === 0) {
    return [];
  }
  return pipe(
    key.split(ARCHIVED_THREADS_ENVIRONMENT_KEY_SEPARATOR),
    Arr.map((environmentId) => EnvironmentId.make(environmentId)),
  );
}

export function createArchivedThreadSnapshotsAtomFamily<E>(options: {
  readonly getSnapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2ArchivedShellSnapshot, E>>;
  readonly hiddenThreadTagsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<string> | null>;
  /** Live threads the tag filter hides, so archived children of hidden parents stay hidden. */
  readonly hiddenThreadKeysAtom: Atom.Atom<ReadonlySet<string>>;
  /** Live threads, so archived children of loaded, visible parents stay visible. */
  readonly liveThreadRefsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  /** Whether any connected environment hides tags, including ones outside this archive's scope. */
  readonly anyEnvironmentHidingAtom: Atom.Atom<boolean>;
  readonly labelPrefix: string;
}) {
  return Atom.family((environmentKey: string) =>
    Atom.make((get): ArchivedThreadSnapshotsState => {
      const snapshots: ArchivedSnapshotEntry[] = [];
      const environments: TagFilteredEnvironment[] = [];
      let error: string | null = null;
      let isLoading = false;

      for (const environmentId of parseArchivedThreadsEnvironmentKey(environmentKey)) {
        const result = get(options.getSnapshotAtom(environmentId));
        isLoading ||= result.waiting;

        const snapshot = AsyncResult.getOrElse(result, () => null);
        if (snapshot !== null) {
          snapshots.push({ environmentId, snapshot });
        }
        // A page that has not arrived still counts, so its tags apply to children elsewhere.
        environments.push({
          environmentId,
          threads: snapshot?.threads ?? [],
          hiddenTags: get(options.hiddenThreadTagsAtom(environmentId)),
        });

        if (error === null && result._tag === "Failure") {
          error = "Failed to load archived threads.";
        }
      }

      // One pass over every environment's page, so archived tasks follow parents archived elsewhere.
      // Any connected machine may hide an unloaded parent, so the global flag decides, not the scope.
      const hidingAnywhere = get(options.anyEnvironmentHidingAtom);
      const hidden = hiddenThreadKeys(
        environments,
        get(options.hiddenThreadKeysAtom),
        hidingAnywhere ? new Set(get(options.liveThreadRefsAtom).map(threadKey)) : undefined,
        hidingAnywhere,
      );
      if (hidden.size === 0) return { snapshots, error, isLoading };
      return {
        snapshots: snapshots.map(({ environmentId, snapshot }) => {
          const filteredThreads = snapshot.threads.filter(
            (thread) => !hidden.has(threadKey({ environmentId, threadId: thread.id })),
          );
          return {
            environmentId,
            snapshot: {
              ...snapshot,
              threads: filteredThreads,
              ...(snapshot.countsByCategory === undefined
                ? {}
                : { countsByCategory: countThreadsByArchiveCategory(filteredThreads) }),
            },
          };
        }),
        error,
        isLoading,
      };
    }).pipe(Atom.withLabel(`${options.labelPrefix}:${environmentKey}`)),
  );
}

export type ArchivedThreadCategoryFilter = "all" | OrchestrationV2ArchiveCategory;

export interface ArchivedThreadItemLike {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly branch: string | null;
  readonly lineage: OrchestrationV2ThreadShell["lineage"];
  readonly delegatedFrom?: OrchestrationV2DelegatedFrom | null | undefined;
  readonly creationSource?: OrchestrationV2ThreadShell["creationSource"] | undefined;
  readonly archiveCategory?: OrchestrationV2ArchiveCategory | undefined;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly source?:
    | Pick<
        OrchestrationV2ThreadShell,
        "archiveCategory" | "lineage" | "delegatedFrom" | "creationSource"
      >
    | undefined;
}

export interface ArchivedThreadTreeItem<T extends ArchivedThreadItemLike> {
  readonly thread: T;
  readonly category: OrchestrationV2ArchiveCategory;
  readonly children: ReadonlyArray<T>;
}

export interface ArchivedSwarmParentGroup<T extends ArchivedThreadItemLike> {
  readonly groupKey: string;
  readonly parentTitle: string;
  readonly parentThreadId: ThreadId | null;
  readonly environmentId: EnvironmentId;
  readonly children: ReadonlyArray<T>;
  readonly latestArchivedAt: string;
}

/** Resolves the canonical archive category for a presented or raw archived thread. */
export function resolveArchivedThreadCategory(
  thread: Pick<
    ArchivedThreadItemLike,
    "archiveCategory" | "lineage" | "delegatedFrom" | "creationSource" | "source"
  >,
): OrchestrationV2ArchiveCategory {
  return resolveThreadArchiveCategory(thread.source ?? thread);
}

/** Computes per-category archived thread counts for filter badges. */
export function computeArchivedCategoryCounts(
  threads: ReadonlyArray<
    Pick<
      ArchivedThreadItemLike,
      "archiveCategory" | "lineage" | "delegatedFrom" | "creationSource" | "source"
    >
  >,
): OrchestrationV2ArchiveCategoryCounts {
  return countThreadsByArchiveCategory(threads.map((thread) => thread.source ?? thread));
}

/** Returns the canonical scoped thread key matching `archivedThreadParentKey`. */
export function archivedThreadSelfKey(
  thread: Pick<ArchivedThreadItemLike, "environmentId" | "id">,
): string {
  return threadKey({ environmentId: thread.environmentId, threadId: thread.id });
}

/** Returns the scoped parent key for an archived child thread, or null if top-level. */
export function archivedThreadParentKey(
  thread: Pick<ArchivedThreadItemLike, "environmentId" | "lineage" | "delegatedFrom">,
): string | null {
  if (thread.delegatedFrom != null) {
    return threadKey({
      environmentId: thread.delegatedFrom.environmentId,
      threadId: thread.delegatedFrom.threadId,
    });
  }
  if (thread.lineage.parentThreadId !== null) {
    return threadKey({
      environmentId: thread.environmentId,
      threadId: thread.lineage.parentThreadId,
    });
  }
  return null;
}

/** Tests whether an archived thread matches a case-insensitive search query. */
export function matchesArchivedThreadSearch(
  thread: Pick<ArchivedThreadItemLike, "id" | "title" | "branch" | "delegatedFrom">,
  rawQuery: string,
  extra?: {
    readonly projectTitle?: string;
    readonly parentTitle?: string | null;
  },
): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (query.length === 0) return true;
  const fields = [
    thread.title,
    thread.id,
    thread.branch ?? "",
    thread.delegatedFrom?.title ?? "",
    extra?.projectTitle ?? "",
    extra?.parentTitle ?? "",
  ];
  return fields.some((field) => field.toLowerCase().includes(query));
}

function compareArchivedDescending<
  T extends Pick<ArchivedThreadItemLike, "id" | "archivedAt" | "createdAt">,
>(left: T, right: T): number {
  const leftKey = left.archivedAt ?? left.createdAt;
  const rightKey = right.archivedAt ?? right.createdAt;
  return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
}

/** Nests archived swarm subagents under their archived parent conversations instead of flat dumping. */
export function buildArchivedThreadTree<T extends ArchivedThreadItemLike>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<ArchivedThreadTreeItem<T>> {
  const byKey = new Map<string, T>();
  const nonSubagentKeys = new Set<string>();
  for (const thread of threads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    byKey.set(key, thread);
    if (resolveArchivedThreadCategory(thread) !== "swarm_subagent") {
      nonSubagentKeys.add(key);
    }
  }

  const childrenByParentKey = new Map<string, Array<T>>();
  const attachedChildKeys = new Set<string>();

  for (const thread of threads) {
    if (resolveArchivedThreadCategory(thread) !== "swarm_subagent") continue;
    let currentKey = archivedThreadParentKey(thread);
    const visited = new Set<string>([
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    ]);
    let targetParentKey: string | null = null;
    while (currentKey !== null && !visited.has(currentKey)) {
      visited.add(currentKey);
      if (nonSubagentKeys.has(currentKey)) {
        targetParentKey = currentKey;
        break;
      }
      const ancestor = byKey.get(currentKey);
      if (ancestor === undefined) break;
      currentKey = archivedThreadParentKey(ancestor);
    }
    if (targetParentKey !== null) {
      const list = childrenByParentKey.get(targetParentKey) ?? [];
      list.push(thread);
      childrenByParentKey.set(targetParentKey, list);
      attachedChildKeys.add(
        threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      );
    }
  }

  const items: Array<ArchivedThreadTreeItem<T>> = [];
  for (const thread of threads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    if (attachedChildKeys.has(key)) continue;
    const children = (childrenByParentKey.get(key) ?? []).toSorted(compareArchivedDescending);
    items.push({
      thread,
      category: resolveArchivedThreadCategory(thread),
      children,
    });
  }
  return items;
}

/** Groups archived swarm subagent threads by their parent conversation for parent-grouped swarm view. */
export function groupArchivedSwarmByParent<T extends ArchivedThreadItemLike>(
  subagents: ReadonlyArray<T>,
  parentTitlesByKey?: ReadonlyMap<string, string>,
): ReadonlyArray<ArchivedSwarmParentGroup<T>> {
  const groups = new Map<
    string,
    {
      readonly groupKey: string;
      readonly parentTitle: string;
      readonly parentThreadId: ThreadId | null;
      readonly environmentId: EnvironmentId;
      readonly children: Array<T>;
    }
  >();

  for (const child of subagents) {
    const parentKey = archivedThreadParentKey(child);
    const groupKey = parentKey ?? `orphan:${child.environmentId}`;
    const existing = groups.get(groupKey);
    if (existing !== undefined) {
      existing.children.push(child);
      continue;
    }
    const parentThreadId = child.delegatedFrom?.threadId ?? child.lineage.parentThreadId;
    const environmentId = child.delegatedFrom?.environmentId ?? child.environmentId;
    const parentTitle =
      (parentKey !== null ? parentTitlesByKey?.get(parentKey) : undefined) ??
      child.delegatedFrom?.title ??
      (parentThreadId !== null ? `主对话 ${parentThreadId}` : "独立子代理");
    groups.set(groupKey, {
      groupKey,
      parentTitle,
      parentThreadId,
      environmentId,
      children: [child],
    });
  }

  return Array.from(groups.values(), (group) => {
    const sortedChildren = group.children.toSorted(compareArchivedDescending);
    const first = sortedChildren[0]!;
    return {
      ...group,
      children: sortedChildren,
      latestArchivedAt: first.archivedAt ?? first.createdAt,
    };
  }).toSorted(
    (left, right) =>
      right.latestArchivedAt.localeCompare(left.latestArchivedAt) ||
      left.groupKey.localeCompare(right.groupKey),
  );
}
