import { scopeThreadRef, scopedThreadKey } from "@prismux/client-runtime/environment";
import type {
  EnvironmentThreadShell,
  EnvironmentWorkspace,
} from "@prismux/client-runtime/state/models";
import {
  primaryWorkspaceId,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
  type WorkspaceId,
  type WorkspaceKind,
} from "@prismux/core-contracts";
import { formatModelSlugName } from "@prismux/core-shared/model";
import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import { formatChiefWorkspaceCapsuleTitle } from "../../prismux/chiefMention";
import { getTriggerDisplayModelName, type ModelEsque } from "../chat/providerIconUtils";
import { resolveSidebarRowStatus, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { DEFAULT_PRIMARY_WORKSPACE_TITLES } from "./orcaProjects/orcaProjectsCopy";

/**
 * Shared HTML5 DnD MIME & CustomEvent bridge between the Orca Compact Sidebar
 * (`SidebarThreadRow`) and the recursive Split Anything workspace (`WorkspaceSplitContainer`).
 * Keep strictly aligned with `#646` Section 4.B.
 */
export const PRISMUX_SPLIT_ITEM_MIME = "application/x-prismux-split-item" as const;
export const PRISMUX_SPLIT_DRAG_EVENT = "prismux:split-drag" as const;
export const PRISMUX_SIDEBAR_PROJECT_DRAG_MIME = "application/x-prismux-sidebar-project" as const;
export const PRISMUX_SIDEBAR_HOST_DRAG_MIME = "application/x-prismux-sidebar-host" as const;

export type SidebarDropPlacement = "before" | "after";

export function computeSidebarDropPlacement(
  clientY: number,
  rectTop: number,
  rectHeight: number,
): SidebarDropPlacement {
  if (!Number.isFinite(rectHeight) || rectHeight <= 0) return "before";
  return clientY >= rectTop + rectHeight / 2 ? "after" : "before";
}

export function canReorderSidebarProject(input: {
  readonly pinned: boolean;
  readonly pinnedCount: number;
}): boolean {
  // Single pinned project stays locked in place; 2+ pinned projects can reorder strictly
  // within the pinned zone. Unpinned projects always remain draggable (preserving their
  // leading grip slot, alignment gap, and drag feedback), while drops onto pinned projects
  // remain blocked by `canDropSidebarProject`.
  return input.pinned ? input.pinnedCount > 1 : true;
}

export function canDropSidebarProject(
  dragged: {
    readonly projectKey: string;
    readonly environmentId: string;
    readonly pinned?: boolean | undefined;
  },
  target: {
    readonly projectKey: string;
    readonly environmentId: string;
    readonly pinned?: boolean | undefined;
  },
  hostGrouped: boolean,
): boolean {
  if (!dragged.projectKey || !target.projectKey) return false;
  if (Boolean(dragged.pinned) !== Boolean(target.pinned)) return false;
  if (dragged.projectKey === target.projectKey) return false;
  if (hostGrouped && dragged.environmentId !== target.environmentId) return false;
  return true;
}

export function canDropSidebarHost(draggedHostId: string, targetHostId: string): boolean {
  return Boolean(draggedHostId && targetHostId && draggedHostId !== targetHostId);
}

export function computeAdjacentMoveTarget(
  ids: readonly string[],
  itemId: string,
  direction: "up" | "down",
): { readonly targetId: string; readonly placement: SidebarDropPlacement } | null {
  const index = ids.indexOf(itemId);
  if (index < 0) return null;
  if (direction === "up") {
    const prevId = ids[index - 1];
    return prevId !== undefined ? { targetId: prevId, placement: "before" } : null;
  }
  const nextId = ids[index + 1];
  return nextId !== undefined ? { targetId: nextId, placement: "after" } : null;
}

export interface SidebarThreadSplitDragPayload {
  readonly kind: "sidebar-thread";
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly providerId?: string | null;
  readonly instanceId?: ProviderInstanceId | null;
}

export interface PrismuxSplitDragEventDetail {
  readonly active: boolean;
  readonly payload: SidebarThreadSplitDragPayload | null;
}

export function dispatchSidebarSplitDragEvent(
  active: boolean,
  payload: SidebarThreadSplitDragPayload | null,
): void {
  if (typeof window === "undefined" || typeof CustomEvent === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<PrismuxSplitDragEventDetail>(PRISMUX_SPLIT_DRAG_EVENT, {
      detail: { active, payload },
    }),
  );
}

/**
 * Normalizes any model slug or catalog entry into a clean Title-Case short name
 * (`6.2 Astra`, `6 Astra`, `Fable 5.2`, `Opus 5.5`, `4 Neon`, `Grok 4.7`) —
 * never leaking raw lowercase hyphenated slugs or routing gateway prefixes.
 */
export function resolveSidebarModelShortName(input: {
  readonly modelSlug: string;
  readonly selectedModel?: ModelEsque | null | undefined;
  readonly driverKind?: ProviderDriverKind | null | undefined;
}): string {
  const rawSlug = input.modelSlug.trim();
  const candidate = input.selectedModel
    ? getTriggerDisplayModelName(input.selectedModel, input.driverKind).trim()
    : formatModelSlugName(rawSlug).trim();

  if (!candidate) {
    return formatModelSlugName(rawSlug) || rawSlug;
  }

  // Guard against catalog entries whose display name is still a raw lowercase slug or prefixed wire id.
  if (
    /^(?:[a-z0-9._-]+\/)+[a-z0-9._-]+$/i.test(candidate) ||
    /^(?:gpt|claude|gemini|grok|opus|sonnet|haiku|fable|deepseek|qwen|glm)[-_]/i.test(candidate) ||
    /^[a-z0-9]+(?:[-_][a-z0-9.]+)+$/.test(candidate)
  ) {
    const normalized = formatModelSlugName(candidate).trim();
    if (normalized) return normalized;
  }

  return candidate;
}

import {
  isChiefWorkspacePath,
  isChiefWorkspaceProject,
} from "@prismux/core-shared/chiefWorkspacePath";

export { isChiefWorkspacePath, isChiefWorkspaceProject };

/**
 * Single source of truth for Chief Secretary protected threads whose lifecycle
 * (settle, pin, snooze, archive, delete, rename, title regeneration, worktree/branch switching)
 * must remain locked across keyboard shortcuts, menus, command palette, and underlying mutations.
 */
export function isChiefProtectedThread(input: {
  readonly threadId?: string | null | undefined;
  readonly project?: Parameters<typeof isChiefWorkspaceProject>[0];
  readonly projectCwd?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
}): boolean {
  if (typeof input.threadId === "string" && input.threadId.startsWith("chief-main-")) {
    return true;
  }
  if (input.project && isChiefWorkspaceProject(input.project)) {
    return true;
  }
  if (typeof input.projectCwd === "string" && isChiefWorkspacePath(input.projectCwd)) {
    return true;
  }
  if (typeof input.worktreePath === "string" && isChiefWorkspacePath(input.worktreePath)) {
    return true;
  }
  return false;
}

export const PRIMARY_WORKTREE_SENTINEL = "__primary__" as const;

export function isChiefWorkspaceGroup(
  group:
    | {
        readonly workspaceRoot?: string | null | undefined;
        readonly memberProjects?: ReadonlyArray<{
          readonly id?: string | null | undefined;
          readonly workspaceRoot?: string | null | undefined;
          readonly cwd?: string | null | undefined;
        }>;
      }
    | null
    | undefined,
): boolean {
  if (!group) return false;
  if (isChiefWorkspacePath(group.workspaceRoot)) {
    return true;
  }
  return Boolean(group.memberProjects?.some((member) => isChiefWorkspaceProject(member)));
}

export { formatChiefWorkspaceCapsuleTitle };

export type SidebarWorkspaceStatus = "working" | "attention" | "failed" | "ready" | "idle";

export interface SidebarWorkspaceGroup<
  TThread extends EnvironmentThreadShell = EnvironmentThreadShell,
> {
  readonly workspaceKey: string;
  readonly workspaceId: WorkspaceId | null;
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly kind: WorkspaceKind;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly title: string;
  readonly isPrimary: boolean;
  readonly isSelected: boolean;
  readonly status: SidebarWorkspaceStatus;
  readonly threads: readonly TThread[];
  readonly latestActivityMs: number;
}

const GENERIC_DEFAULT_BRANCHES = new Set(["main", "master", "develop", "dev", "head"]);
const OPAQUE_WORKTREE_BASENAME_PATTERN = /^(?:prismux|t3)[-_][0-9a-f]{6,}$/i;

export function isDefaultLikeWorkspaceBranch(branch: string | null | undefined): boolean {
  const trimmed = branch?.trim();
  if (!trimmed) return true;
  const leaf = extractBranchLeaf(trimmed).toLowerCase();
  return trimmed.toLowerCase() === leaf && GENERIC_DEFAULT_BRANCHES.has(leaf);
}

function normalizeWorkspacePathForMatch(rawPath: string | null | undefined): string | null {
  if (!rawPath) return null;
  const cleaned = rawPath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleaned) return null;
  return cleaned.toLowerCase();
}

function extractPathBasename(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return "";
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.at(-1)?.trim() ?? "";
}

function extractBranchLeaf(branch: string): string {
  const cleaned = branch.trim().replace(/^refs\/heads\//i, "");
  if (!cleaned) return "";
  const parts = cleaned.split("/").filter(Boolean);
  return parts.at(-1)?.trim() ?? cleaned;
}

export function resolveWorkspaceGroupKey(
  thread: Pick<EnvironmentThreadShell, "worktreePath" | "branch" | "workspaceId">,
): string {
  if (thread.workspaceId) {
    return String(thread.workspaceId);
  }
  const worktreeKey = thread.worktreePath?.trim();
  if (!worktreeKey) {
    // Primary workspace is unique per project regardless of branch switches.
    return PRIMARY_WORKTREE_SENTINEL;
  }
  return worktreeKey;
}

export function deriveWorkspaceCardTitle(input: {
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly projectDisplayName: string;
  readonly threads: ReadonlyArray<Pick<EnvironmentThreadShell, "title">>;
  readonly explicitTitle?: string | null | undefined;
  readonly isPrimary?: boolean | undefined;
}): string {
  const explicit = input.explicitTitle?.trim();
  const projectName = input.projectDisplayName.trim();
  if (explicit) {
    if (input.isPrimary) {
      if (DEFAULT_PRIMARY_WORKSPACE_TITLES.has(explicit.toLowerCase())) {
        return projectName || explicit;
      }
      return explicit;
    }
    return explicit;
  }

  if (input.isPrimary) {
    if (projectName) return projectName;
  }

  const trimmedWorktree = input.worktreePath?.trim() || null;
  const trimmedBranch = input.branch?.trim() || null;
  const branchLeaf = trimmedBranch ? extractBranchLeaf(trimmedBranch) : "";
  const hasFeatureBranch =
    branchLeaf.length > 0 && !GENERIC_DEFAULT_BRANCHES.has(branchLeaf.toLowerCase());

  if (trimmedWorktree !== null) {
    const basename = extractPathBasename(trimmedWorktree);
    if (basename.length > 0 && !OPAQUE_WORKTREE_BASENAME_PATTERN.test(basename)) {
      return basename;
    }
    if (input.threads.length === 1) {
      const onlyTitle = input.threads[0]?.title.trim();
      if (onlyTitle) return onlyTitle;
    }
    if (hasFeatureBranch) {
      return branchLeaf;
    }
  } else if (hasFeatureBranch && !input.isPrimary) {
    return branchLeaf;
  }

  if (projectName) return projectName;

  const firstTitle = input.threads[0]?.title.trim();
  return firstTitle || m(msg("Workspace"));
}

function resolveThreadActivityMs(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "updatedAt" | "createdAt">,
): number {
  const iso = thread.latestRun?.completedAt ?? thread.updatedAt ?? thread.createdAt;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resolveWorkspaceTimestampMs(
  workspace: Pick<EnvironmentWorkspace, "updatedAt" | "createdAt">,
): number {
  const parsed = Date.parse(workspace.updatedAt || workspace.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function resolveWorkspaceStatus(
  threads: readonly EnvironmentThreadShell[],
  localLastVisitedAtById: Readonly<Record<string, string | undefined>> = {},
): SidebarWorkspaceStatus {
  let sawAttention = false;
  let sawFailed = false;
  let sawReady = false;

  for (const thread of threads) {
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      localLastVisitedAtById[threadKey],
    );
    const rowStatus = resolveSidebarRowStatus({ ...thread, lastVisitedAt });
    if (rowStatus === "working" || rowStatus === "preparing") {
      return "working";
    }
    if (rowStatus === "approval" || rowStatus === "input" || rowStatus === "request") {
      sawAttention = true;
    } else if (rowStatus === "failed" || rowStatus === "limited") {
      sawFailed = true;
    } else if (rowStatus === "ready" && thread.latestRun !== null) {
      sawReady = true;
    }
  }

  if (sawAttention) return "attention";
  if (sawFailed) return "failed";
  if (sawReady) return "ready";
  return "idle";
}

/**
 * Partitions a project's threads into first-class Workspace Cards:
 * - When persisted workspaces are provided, every non-archived workspace (including the
 *   project's unique `primary` workspace and empty newly-created worktree/logical workspaces)
 *   renders as a durable card.
 * - Primary checkout threads (`worktreePath === null` with no logical workspace assignment)
 *   ALWAYS coalesce into the single unique `primary` workspace card regardless of branch.
 * - Primary workspace sorts first, followed by remaining workspaces by latest activity.
 */
export function groupProjectThreadsByWorkspace<
  TThread extends EnvironmentThreadShell = EnvironmentThreadShell,
>(
  threads: readonly TThread[],
  options: {
    readonly projectDisplayName: string;
    readonly activeThreadKey: string | null;
    readonly activeWorkspaceKey?: string | null | undefined;
    readonly localLastVisitedAtById?: Readonly<Record<string, string | undefined>> | undefined;
    readonly persistedWorkspaces?: readonly EnvironmentWorkspace[] | undefined;
    readonly environmentId?: EnvironmentId | undefined;
    readonly projectId?: ProjectId | undefined;
  },
): SidebarWorkspaceGroup<TThread>[] {
  const activePersisted = (options.persistedWorkspaces ?? []).filter(
    (workspace) => workspace.archivedAt === null,
  );
  if (threads.length === 0 && activePersisted.length === 0) return [];

  interface WorkspaceBucket {
    workspaceKey: string;
    workspaceId: WorkspaceId | null;
    environmentId: EnvironmentId | null;
    projectId: ProjectId | null;
    kind: WorkspaceKind;
    worktreePath: string | null;
    branch: string | null;
    explicitTitle: string | null;
    threads: TThread[];
    latestActivityMs: number;
    latestBranchActivityMs: number;
    firstOrder: number;
  }

  const buckets = new Map<string, WorkspaceBucket>();
  const bucketByWorkspaceId = new Map<string, WorkspaceBucket>();
  const bucketByWorktreePath = new Map<string, WorkspaceBucket>();
  let primaryBucket: WorkspaceBucket | null = null;
  let orderCursor = 0;

  const registerBucket = (bucket: WorkspaceBucket) => {
    buckets.set(bucket.workspaceKey, bucket);
    if (bucket.workspaceId) {
      bucketByWorkspaceId.set(String(bucket.workspaceId), bucket);
    }
    const normalizedPath = normalizeWorkspacePathForMatch(bucket.worktreePath);
    if (normalizedPath && !bucketByWorktreePath.has(normalizedPath)) {
      bucketByWorktreePath.set(normalizedPath, bucket);
    }
    if (bucket.kind === "primary" && primaryBucket === null) {
      primaryBucket = bucket;
    }
  };

  for (const workspace of activePersisted) {
    const isPrimary = workspace.kind === "primary";
    // Collapse any accidental duplicate primary records into the single canonical primary bucket.
    if (isPrimary && primaryBucket !== null) {
      bucketByWorkspaceId.set(String(workspace.id), primaryBucket);
      continue;
    }
    const scopedKey = `${workspace.environmentId}:${workspace.id}`;
    const bucket: WorkspaceBucket = {
      workspaceKey: scopedKey,
      workspaceId: workspace.id,
      environmentId: workspace.environmentId,
      projectId: workspace.projectId,
      kind: workspace.kind,
      worktreePath: workspace.worktreePath?.trim() || null,
      branch: workspace.branch?.trim() || null,
      explicitTitle: workspace.title.trim() || null,
      threads: [],
      latestActivityMs: resolveWorkspaceTimestampMs(workspace),
      latestBranchActivityMs: -1,
      firstOrder: orderCursor++,
    };
    registerBucket(bucket);
  }

  const ensurePrimaryBucket = (fallbackThread?: TThread): WorkspaceBucket => {
    if (primaryBucket) return primaryBucket;
    const envId = options.environmentId ?? fallbackThread?.environmentId ?? null;
    const projId = options.projectId ?? fallbackThread?.projectId ?? null;
    const primaryId = projId ? primaryWorkspaceId(projId) : null;
    const workspaceKey = envId && primaryId ? `${envId}:${primaryId}` : PRIMARY_WORKTREE_SENTINEL;
    const bucket: WorkspaceBucket = {
      workspaceKey,
      workspaceId: primaryId,
      environmentId: envId,
      projectId: projId,
      kind: "primary",
      worktreePath: null,
      branch: fallbackThread?.branch?.trim() || null,
      explicitTitle: null,
      threads: [],
      latestActivityMs: 0,
      latestBranchActivityMs: -1,
      firstOrder: orderCursor++,
    };
    registerBucket(bucket);
    return bucket;
  };

  for (const thread of threads) {
    const worktreePath = thread.worktreePath?.trim() || null;
    const normalizedPath = normalizeWorkspacePathForMatch(worktreePath);
    const branch = thread.branch?.trim() || null;
    const activityMs = resolveThreadActivityMs(thread);

    let bucket: WorkspaceBucket | undefined;
    if (thread.workspaceId) {
      bucket = bucketByWorkspaceId.get(String(thread.workspaceId));
    }
    if (!bucket && normalizedPath) {
      bucket = bucketByWorktreePath.get(normalizedPath);
    }
    if (!bucket && worktreePath === null) {
      bucket = ensurePrimaryBucket(thread);
    }
    if (!bucket) {
      const syntheticKey =
        thread.workspaceId && thread.environmentId
          ? `${thread.environmentId}:${thread.workspaceId}`
          : resolveWorkspaceGroupKey(thread);
      bucket = buckets.get(syntheticKey);
      if (!bucket) {
        bucket = {
          workspaceKey: syntheticKey,
          workspaceId: thread.workspaceId ?? null,
          environmentId: thread.environmentId,
          projectId: thread.projectId,
          kind: worktreePath ? "worktree" : "primary",
          worktreePath,
          branch,
          explicitTitle: null,
          threads: [],
          latestActivityMs: activityMs,
          latestBranchActivityMs: -1,
          firstOrder: orderCursor++,
        };
        registerBucket(bucket);
      }
    }

    bucket.threads.push(thread);
    if (activityMs > bucket.latestActivityMs) {
      bucket.latestActivityMs = activityMs;
    }
    if (branch && activityMs >= bucket.latestBranchActivityMs) {
      // Keep the most recent branch visible on the workspace card subtitle (especially for primary).
      if (bucket.kind === "primary" || !bucket.branch) {
        bucket.branch = branch;
        bucket.latestBranchActivityMs = activityMs;
      }
    }
  }

  const localVisited = options.localLastVisitedAtById ?? {};
  const entries = [...buckets.values()].map((bucket) => {
    const isPrimary = bucket.kind === "primary";
    const isSelectedByThread =
      options.activeThreadKey !== null &&
      bucket.threads.some(
        (thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) ===
          options.activeThreadKey,
      );
    const isSelectedByWorkspace =
      options.activeWorkspaceKey !== null &&
      options.activeWorkspaceKey !== undefined &&
      bucket.workspaceKey === options.activeWorkspaceKey;
    return {
      workspaceKey: bucket.workspaceKey,
      workspaceId: bucket.workspaceId,
      environmentId: bucket.environmentId,
      projectId: bucket.projectId,
      kind: bucket.kind,
      worktreePath: bucket.worktreePath,
      branch: bucket.branch,
      title: deriveWorkspaceCardTitle({
        worktreePath: bucket.worktreePath,
        branch: bucket.branch,
        projectDisplayName: options.projectDisplayName,
        threads: bucket.threads,
        explicitTitle: bucket.explicitTitle,
        isPrimary,
      }),
      isPrimary,
      isSelected: isSelectedByThread || isSelectedByWorkspace,
      status: resolveWorkspaceStatus(bucket.threads, localVisited),
      threads: bucket.threads,
      latestActivityMs: bucket.latestActivityMs,
      firstOrder: bucket.firstOrder,
    };
  });

  entries.sort((left, right) => {
    if (left.isPrimary !== right.isPrimary) return left.isPrimary ? -1 : 1;
    if (left.latestActivityMs !== right.latestActivityMs) {
      return right.latestActivityMs - left.latestActivityMs;
    }
    return left.firstOrder - right.firstOrder;
  });

  return entries.map(({ firstOrder: _ignored, ...group }) => group);
}

export interface SidebarHostDescriptor {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly hostname?: string | null | undefined;
  readonly machine: EnvironmentMachineKind;
  readonly isPrimary: boolean;
  readonly isConnected: boolean;
}

export interface SidebarHostFolderEntry<
  TFolder extends {
    readonly group: {
      readonly environmentId: EnvironmentId;
      readonly projectKey: string;
      readonly displayName: string;
    };
    readonly threads: readonly EnvironmentThreadShell[];
  },
> {
  readonly folder: TFolder;
  readonly workspaces: readonly SidebarWorkspaceGroup[];
}

export interface SidebarHostGroup<
  TFolder extends {
    readonly group: {
      readonly environmentId: EnvironmentId;
      readonly projectKey: string;
      readonly displayName: string;
    };
    readonly threads: readonly EnvironmentThreadShell[];
  },
> {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly hostname: string | null;
  readonly machine: EnvironmentMachineKind;
  readonly isPrimary: boolean;
  readonly isConnected: boolean;
  readonly workspaceCount: number;
  readonly folders: readonly SidebarHostFolderEntry<TFolder>[];
}

function normalizeDimmedHostname(
  label: string,
  hostname: string | null | undefined,
): string | null {
  const trimmed = hostname?.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === label.trim().toLowerCase()) return null;
  return trimmed;
}

/**
 * Groups sidebar project folders by host (`environmentId`), computing each project's
 * Orca Workspace Cards and summing the host's total workspace count for the capsule pill.
 */
export function groupProjectFoldersByHost<
  TFolder extends {
    readonly group: {
      readonly environmentId: EnvironmentId;
      readonly id?: ProjectId | undefined;
      readonly projectKey: string;
      readonly displayName: string;
    };
    readonly collapsed?: boolean | undefined;
    readonly threads: readonly EnvironmentThreadShell[];
    readonly hiddenThreads?: readonly EnvironmentThreadShell[];
  },
>(input: {
  readonly folders: readonly TFolder[];
  readonly hosts: readonly SidebarHostDescriptor[];
  readonly preferredHostOrder?: readonly string[] | undefined;
  readonly activeThreadKey: string | null;
  readonly activeWorkspaceKey?: string | null | undefined;
  readonly workspacesByProjectKey?:
    | ReadonlyMap<string, readonly EnvironmentWorkspace[]>
    | undefined;
  readonly localLastVisitedAtById?: Readonly<Record<string, string | undefined>> | undefined;
}): SidebarHostGroup<TFolder>[] {
  if (input.folders.length === 0) return [];

  const hostById = new Map<EnvironmentId, SidebarHostDescriptor>(
    input.hosts.map((host) => [host.environmentId, host] as const),
  );
  const hostOrder = new Map<EnvironmentId, number>(
    input.hosts.map((host, index) => [host.environmentId, index] as const),
  );
  const preferredHostIndex = new Map<string, number>();
  if (input.preferredHostOrder) {
    for (const [index, hostId] of input.preferredHostOrder.entries()) {
      if (hostId && !preferredHostIndex.has(hostId)) {
        preferredHostIndex.set(hostId, index);
      }
    }
  }

  const byEnv = new Map<
    EnvironmentId,
    {
      folders: SidebarHostFolderEntry<TFolder>[];
      workspaceCount: number;
    }
  >();

  for (const folder of input.folders) {
    const envId = folder.group.environmentId;
    const persistedWorkspaces = input.workspacesByProjectKey?.get(folder.group.projectKey);
    const allWorkspaces = groupProjectThreadsByWorkspace(folder.threads, {
      projectDisplayName: folder.group.displayName,
      activeThreadKey: input.activeThreadKey,
      activeWorkspaceKey: input.activeWorkspaceKey,
      localLastVisitedAtById: input.localLastVisitedAtById,
      persistedWorkspaces,
      environmentId: envId,
      projectId: folder.group.id,
    });
    // When a project folder is collapsed, fold away ALL workspace cards completely
    // (even if the active route thread or active draft workspace belongs to this project)
    // so opening a session never prevents collapsing its project.
    const visibleWorkspaces = folder.collapsed === true ? [] : allWorkspaces;

    // When a folder is collapsed, count workspaces across its hidden threads & persisted records so the host pill stays accurate.
    const countSourceThreads =
      folder.hiddenThreads && folder.hiddenThreads.length > 0
        ? [...folder.threads, ...folder.hiddenThreads]
        : folder.threads;
    const folderWorkspaceCount =
      countSourceThreads.length === folder.threads.length
        ? allWorkspaces.length
        : groupProjectThreadsByWorkspace(countSourceThreads, {
            projectDisplayName: folder.group.displayName,
            activeThreadKey: input.activeThreadKey,
            activeWorkspaceKey: input.activeWorkspaceKey,
            localLastVisitedAtById: input.localLastVisitedAtById,
            persistedWorkspaces,
            environmentId: envId,
            projectId: folder.group.id,
          }).length;

    const existing = byEnv.get(envId);
    if (existing) {
      existing.folders.push({ folder, workspaces: visibleWorkspaces });
      existing.workspaceCount += folderWorkspaceCount;
    } else {
      byEnv.set(envId, {
        folders: [{ folder, workspaces: visibleWorkspaces }],
        workspaceCount: folderWorkspaceCount,
      });
    }
  }

  const groups: SidebarHostGroup<TFolder>[] = [...byEnv.entries()].map(([environmentId, entry]) => {
    const descriptor = hostById.get(environmentId);
    const label = descriptor?.label ?? String(environmentId);
    return {
      environmentId,
      label,
      hostname: normalizeDimmedHostname(label, descriptor?.hostname),
      machine: descriptor?.machine ?? "server",
      isPrimary: descriptor?.isPrimary ?? false,
      isConnected: descriptor?.isConnected ?? true,
      workspaceCount: entry.workspaceCount,
      folders: entry.folders,
    };
  });

  groups.sort((left, right) => {
    const leftPref = preferredHostIndex.get(String(left.environmentId));
    const rightPref = preferredHostIndex.get(String(right.environmentId));
    if (leftPref !== undefined || rightPref !== undefined) {
      if (leftPref === undefined) return 1;
      if (rightPref === undefined) return -1;
      if (leftPref !== rightPref) return leftPref - rightPref;
    }
    if (left.isPrimary !== right.isPrimary) return left.isPrimary ? -1 : 1;
    const leftIdx = hostOrder.get(left.environmentId) ?? Number.MAX_SAFE_INTEGER;
    const rightIdx = hostOrder.get(right.environmentId) ?? Number.MAX_SAFE_INTEGER;
    if (leftIdx !== rightIdx) return leftIdx - rightIdx;
    return left.label.localeCompare(right.label);
  });

  return groups;
}
