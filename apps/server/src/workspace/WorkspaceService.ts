import {
  CommandId,
  EventId,
  type OrchestrationWorkspaceShell,
  primaryWorkspaceId,
  ProjectId,
  type Workspace,
  type WorkspaceCreatePayload,
  WorkspaceId,
  type WorkspaceMutation,
  WorkspaceMutationError,
  type WorkspaceUpdatePayload,
} from "@prismux/core-contracts";
import * as KeyedLock from "@prismux/core-shared/KeyedLock";
import { WORKTREE_BRANCH_PREFIX } from "@prismux/core-shared/git";
import { foldLatinDiacritics } from "@prismux/core-shared/path";
import * as IdAllocator from "@prismux/provider-core/server/IdAllocator";
import { randomUuidV4 } from "@prismux/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isChiefWorkspacePath } from "../chief/chiefWorkspace.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as WorkspaceStore from "../orchestration-v2/WorkspaceStore.ts";

export interface WorkspaceCreateInput extends WorkspaceCreatePayload {
  readonly commandId: CommandId;
  readonly workspaceId: WorkspaceId;
}

export interface WorkspaceUpdateInput extends WorkspaceUpdatePayload {
  readonly commandId: CommandId;
  readonly workspaceId: WorkspaceId;
}

export interface WorkspaceDeleteInput {
  readonly commandId: CommandId;
  readonly workspaceId: WorkspaceId;
  readonly removeWorktree?: boolean | undefined;
  readonly force?: boolean | undefined;
}

export interface WorkspaceResetPrimaryBranchInput {
  readonly workspaceId: WorkspaceId;
  readonly commandId?: CommandId | undefined;
  readonly requireNoActiveThreads?: boolean | undefined;
}

export type PrimaryWorkspaceBranchResetResult =
  | {
      readonly status: "switched";
      readonly workspace: Workspace;
      readonly previousBranch: string;
      readonly branch: string;
      readonly defaultBranch: string;
    }
  | {
      readonly status: "already_default";
      readonly workspace: Workspace;
      readonly branch: string;
      readonly defaultBranch: string;
    }
  | {
      readonly status: "dirty";
      readonly workspace: Workspace;
      readonly branch: string;
      readonly defaultBranch: string;
    }
  | {
      readonly status: "skipped";
      readonly reason:
        | "not_found"
        | "not_primary"
        | "chief_workspace"
        | "active_threads_remaining"
        | "not_git_repo"
        | "detached_head"
        | "no_default_branch";
      readonly branch: string | null;
      readonly defaultBranch: string | null;
    };

export class WorkspaceNotFoundError extends Schema.TaggedError<WorkspaceNotFoundError>()(
  "WorkspaceNotFoundError",
  { workspaceId: WorkspaceId },
) {
  override get message(): string {
    return `Workspace ${this.workspaceId} was not found.`;
  }
}

export class WorkspaceInvalidError extends Schema.TaggedError<WorkspaceInvalidError>()(
  "WorkspaceInvalidError",
  { workspaceId: WorkspaceId, detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class WorkspaceOperationError extends Schema.TaggedError<WorkspaceOperationError>()(
  "WorkspaceOperationError",
  {
    operation: Schema.Literals([
      "read-workspace",
      "read-project",
      "provision-worktree",
      "remove-worktree",
      "delete-threads",
      "reset-branch",
      "commit-workspace",
    ]),
    workspaceId: Schema.optional(WorkspaceId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const base = `Workspace operation '${this.operation}' failed${this.workspaceId === undefined ? "" : ` for ${this.workspaceId}`}.`;
    const detail =
      this.cause instanceof Error
        ? this.cause.message.trim()
        : typeof this.cause === "object" &&
            this.cause !== null &&
            "message" in this.cause &&
            typeof (this.cause as { readonly message?: unknown }).message === "string"
          ? (this.cause as { readonly message: string }).message.trim()
          : "";
    return detail.length > 0 && !detail.includes(base) ? `${base} ${detail}` : base;
  }
}

export type WorkspaceServiceError =
  | WorkspaceNotFoundError
  | WorkspaceInvalidError
  | WorkspaceOperationError;

function toWorkspace(row: WorkspaceStore.WorkspaceRow): Workspace {
  return {
    id: row.workspaceId,
    projectId: row.projectId,
    kind: row.kind,
    title: row.title,
    hasCustomTitle: row.hasCustomTitle,
    worktreePath: row.worktreePath,
    branch: row.branch,
    baseRef: row.baseRef,
    setupStatus: row.setupStatus,
    setupCompletedAt: row.setupCompletedAt,
    taskFolderRoot: row.taskFolderRoot,
    pinnedAt: row.pinnedAt,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function sanitizeBranchSegment(raw: string, preserveCase = false): string {
  const folded = foldLatinDiacritics(raw).trim();
  const normalized = preserveCase ? folded : folded.toLowerCase();
  const cleaned = normalized
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/-+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");
  if (cleaned.length === 0) return "";
  // Git forbids any ref path component ending in `.lock`.
  return cleaned.replace(/(?:\.lock)+$/gi, "").replace(/^[-._]+|[-._]+$/g, "");
}

function sanitizeBranchSlug(raw: string, preserveCase = false): string {
  const segments = raw
    .split("/")
    .map((segment) => sanitizeBranchSegment(segment, preserveCase))
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) return "";
  const joined = segments.join("/");
  if (joined.length <= 60) return joined;
  return joined
    .slice(0, 60)
    .split("/")
    .map((segment) => sanitizeBranchSegment(segment, preserveCase))
    .filter((segment) => segment.length > 0)
    .join("/");
}

function sanitizeBranchToken(raw: string): string {
  // Workspace IDs carry prefixes such as `ws:<uuid>`; strip the prefix so `:` never enters a Git ref.
  const withoutPrefix = raw.trim().replace(/^[a-z0-9_-]+:/i, "");
  const cleaned = withoutPrefix
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 8);
  if (cleaned.length > 0) return cleaned;
  const fallback = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 8);
  return fallback.length > 0 ? fallback : "worktree";
}

function resolveConflictFreeBranchName(
  baseBranch: string,
  existingBranches: ReadonlySet<string>,
  fallbackToken: string,
): string {
  const existingLower = Array.from(existingBranches, (refName) => refName.toLowerCase());
  const existingLowerSet = new Set(existingLower);
  const parts = baseBranch.split("/").filter((part) => part.length > 0);
  let resolved = "";

  for (const [index, part] of parts.entries()) {
    const isLast = index === parts.length - 1;
    const base = resolved.length > 0 ? `${resolved}/${part}` : part;
    const conflicts = (candidate: string): boolean => {
      const lower = candidate.toLowerCase();
      return (
        existingLowerSet.has(lower) ||
        (isLast && existingLower.some((refName) => refName.startsWith(`${lower}/`)))
      );
    };
    let candidate = base;
    if (conflicts(candidate)) {
      let found = false;
      for (let suffix = 2; suffix < 100; suffix += 1) {
        const next = `${base}-${suffix}`;
        if (!conflicts(next)) {
          candidate = next;
          found = true;
          break;
        }
      }
      if (!found) {
        candidate = `${base}-${fallbackToken}`;
      }
    }
    resolved = candidate;
  }

  return resolved;
}

function deriveWorktreeBranchName(
  title: string | undefined,
  requestedBranch: string | undefined,
  existingBranches: ReadonlySet<string>,
  fallbackToken: string,
): string {
  const safeToken = sanitizeBranchToken(fallbackToken);
  const explicit = requestedBranch ? sanitizeBranchSlug(requestedBranch, true) : "";
  if (explicit.length > 0) {
    return resolveConflictFreeBranchName(explicit, existingBranches, safeToken);
  }
  const slug = title ? sanitizeBranchSlug(title) : "";
  const baseName =
    slug.length > 0
      ? `${WORKTREE_BRANCH_PREFIX}/${slug}`
      : `${WORKTREE_BRANCH_PREFIX}/ws-${safeToken}`;
  return resolveConflictFreeBranchName(baseName, existingBranches, safeToken);
}

function deriveWorktreeTitle(worktreePath: string, branch: string | null): string {
  if (branch !== null && branch.trim().length > 0) {
    const segment = branch.trim().split("/").filter(Boolean).at(-1);
    if (segment && segment.length > 0) return segment;
  }
  const base = worktreePath
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean)
    .at(-1);
  return base && base.length > 0 ? base : "Worktree";
}

export class WorkspaceService extends Context.Service<
  WorkspaceService,
  {
    readonly create: (
      input: WorkspaceCreateInput,
    ) => Effect.Effect<Workspace, WorkspaceServiceError>;
    readonly update: (
      input: WorkspaceUpdateInput,
    ) => Effect.Effect<Workspace, WorkspaceServiceError>;
    readonly delete: (
      input: WorkspaceDeleteInput,
    ) => Effect.Effect<Workspace, WorkspaceServiceError>;
    readonly mutate: (
      mutation: WorkspaceMutation,
    ) => Effect.Effect<Workspace, WorkspaceMutationError>;
    readonly ensureForWorktree: (input: {
      readonly projectId: ProjectId;
      readonly worktreePath: string;
      readonly branch: string | null;
      readonly title?: string;
      readonly baseRef?: string | null;
      readonly taskFolderRoot?: string | null;
      readonly setupCompletedAt?: string | null;
    }) => Effect.Effect<Workspace, WorkspaceServiceError>;
    readonly syncBranchByWorktreePath: (input: {
      readonly worktreePath: string;
      readonly branch: string;
    }) => Effect.Effect<void, WorkspaceOperationError>;
    readonly resetPrimaryBranchToDefault: (
      input: WorkspaceResetPrimaryBranchInput,
    ) => Effect.Effect<PrimaryWorkspaceBranchResetResult, WorkspaceOperationError>;
    readonly getShell: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<Option.Option<OrchestrationWorkspaceShell>, WorkspaceOperationError>;
    readonly listShells: (options?: {
      readonly projectIds?: ReadonlyArray<ProjectId>;
    }) => Effect.Effect<ReadonlyArray<OrchestrationWorkspaceShell>, WorkspaceOperationError>;
  }
>()("@prismux/server/workspace/WorkspaceService") {}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const workspaces = yield* WorkspaceStore.WorkspaceStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const git = yield* GitWorkflowService.GitWorkflowService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const locks = yield* KeyedLock.make<string>();
  // 按主仓库根路径分桶串行化物理 worktree 删除，避免竞技场等批量删分支时并发争抢 Git 锁
  const worktreeRemovalLocks = yield* KeyedLock.make<string>();

  const readWorkspace = (
    workspaceId: WorkspaceId,
    options?: { readonly includeDeleted?: boolean },
  ) =>
    workspaces.get(workspaceId, options).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceOperationError({
            operation: "read-workspace",
            workspaceId,
            cause,
          }),
      ),
    );

  const create: WorkspaceService["Service"]["create"] = Effect.fn("WorkspaceService.create")(
    function* (input) {
      const targetWorkspaceId =
        input.kind === "primary" ? primaryWorkspaceId(input.projectId) : input.workspaceId;
      return yield* locks.withLock(
        targetWorkspaceId,
        Effect.gen(function* () {
          const existing = yield* readWorkspace(targetWorkspaceId, { includeDeleted: true });
          if (Option.isSome(existing) && existing.value.deletedAt === null) {
            return toWorkspace(existing.value);
          }

          const projectOpt = yield* projects.get(input.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "read-project",
                  workspaceId: targetWorkspaceId,
                  cause,
                }),
            ),
          );
          if (Option.isNone(projectOpt)) {
            return yield* new WorkspaceInvalidError({
              workspaceId: targetWorkspaceId,
              detail: `Project ${input.projectId} was not found.`,
            });
          }
          const project = projectOpt.value;

          if (isChiefWorkspacePath(project.workspaceRoot)) {
            return yield* new WorkspaceInvalidError({
              workspaceId: targetWorkspaceId,
              detail:
                "Chief Secretary workspace is managed as a single rotating workspace; creating extra workspaces here is disabled.",
            });
          }

          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          const trimmedTitle = input.title?.trim() ?? "";

          let resolvedWorktreePath: string | null = null;
          let resolvedBranch: string | null = input.branch?.trim() || null;
          let resolvedBaseRef: string | null = input.baseRef?.trim() || null;
          let setupStatus: "idle" | "ready" = "ready";
          let setupCompletedAt: string | null = nowIso;
          let resolvedTitle = trimmedTitle;

          if (input.kind === "worktree") {
            const explicitPath = input.worktreePath?.trim() ?? "";
            if (explicitPath.length > 0) {
              const existingByPath = yield* workspaces
                .findActiveByWorktreePath(explicitPath, project.projectId)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new WorkspaceOperationError({
                        operation: "read-workspace",
                        workspaceId: targetWorkspaceId,
                        cause,
                      }),
                  ),
                );
              if (Option.isSome(existingByPath)) {
                return toWorkspace(existingByPath.value);
              }
              resolvedWorktreePath = explicitPath;
              if (resolvedTitle.length === 0) {
                resolvedTitle = deriveWorktreeTitle(explicitPath, resolvedBranch);
              }
            } else {
              const repoRoot = yield* git.repositoryRoot(project.workspaceRoot).pipe(
                Effect.mapError(
                  (cause) =>
                    new WorkspaceOperationError({
                      operation: "provision-worktree",
                      workspaceId: targetWorkspaceId,
                      cause,
                    }),
                ),
              );
              if (repoRoot === null) {
                return yield* new WorkspaceInvalidError({
                  workspaceId: targetWorkspaceId,
                  detail: `Project '${project.title}' is not a Git repository; choose a logical workspace instead.`,
                });
              }
              const currentBranch = yield* git
                .currentBranch(project.workspaceRoot)
                .pipe(Effect.orElseSucceed(() => null));
              const startRef = resolvedBaseRef ?? currentBranch ?? "HEAD";
              resolvedBaseRef = startRef;
              const localBranches = yield* git
                .listLocalBranchNames(project.workspaceRoot)
                .pipe(Effect.orElseSucceed(() => [] as string[]));
              const targetBranch = deriveWorktreeBranchName(
                trimmedTitle.length > 0 ? trimmedTitle : undefined,
                resolvedBranch ?? undefined,
                new Set(localBranches),
                targetWorkspaceId,
              );
              const created = yield* git
                .createWorktree({
                  cwd: project.workspaceRoot,
                  refName: startRef,
                  newRefName: targetBranch,
                  baseRefName: startRef,
                  path: null,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new WorkspaceOperationError({
                        operation: "provision-worktree",
                        workspaceId: targetWorkspaceId,
                        cause,
                      }),
                  ),
                );
              resolvedWorktreePath = created.worktree.path;
              resolvedBranch = created.worktree.refName;
              const hasSetupScript = project.scripts.some((script) => script.runOnWorktreeCreate);
              if (hasSetupScript) {
                setupStatus = "idle";
                setupCompletedAt = null;
              }
              if (resolvedTitle.length === 0) {
                resolvedTitle = deriveWorktreeTitle(resolvedWorktreePath, resolvedBranch);
              }
            }
          } else if (input.kind === "primary") {
            if (resolvedTitle.length === 0) {
              resolvedTitle = project.title;
            }
            if (resolvedBranch === null) {
              resolvedBranch = yield* git
                .currentBranch(project.workspaceRoot)
                .pipe(Effect.orElseSucceed(() => null));
            }
          } else {
            if (resolvedTitle.length === 0) {
              resolvedTitle = `${project.title} workspace`;
            }
          }

          const eventId = yield* idAllocator.allocate.event({ commandId: input.commandId }).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "commit-workspace",
                  workspaceId: targetWorkspaceId,
                  cause,
                }),
            ),
          );

          const { receipt } = yield* eventSink
            .commitWorkspaceCommand({
              commandId: input.commandId,
              workspaceId: targetWorkspaceId,
              commandType: "workspace.create",
              acceptedAt: now,
              event: {
                eventId,
                aggregateKind: "workspace",
                aggregateId: targetWorkspaceId,
                type: "workspace.created",
                occurredAt: nowIso,
                commandId: input.commandId,
                causationEventId: null,
                correlationId: input.commandId,
                metadata: {},
                payload: {
                  workspaceId: targetWorkspaceId,
                  projectId: project.projectId,
                  kind: input.kind,
                  title: resolvedTitle,
                  hasCustomTitle: trimmedTitle.length > 0,
                  worktreePath: resolvedWorktreePath,
                  branch: resolvedBranch,
                  baseRef: resolvedBaseRef,
                  setupStatus,
                  setupCompletedAt,
                  taskFolderRoot: null,
                  createdAt: nowIso,
                  updatedAt: nowIso,
                },
              },
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new WorkspaceOperationError({
                    operation: "commit-workspace",
                    workspaceId: targetWorkspaceId,
                    cause,
                  }),
              ),
            );

          if (receipt.status === "rejected") {
            return yield* new WorkspaceInvalidError({
              workspaceId: targetWorkspaceId,
              detail: receipt.error ?? "Workspace creation was rejected.",
            });
          }

          const stored = yield* readWorkspace(targetWorkspaceId);
          if (Option.isNone(stored)) {
            return yield* new WorkspaceNotFoundError({ workspaceId: targetWorkspaceId });
          }
          return toWorkspace(stored.value);
        }),
      );
    },
  );

  const update: WorkspaceService["Service"]["update"] = Effect.fn("WorkspaceService.update")(
    function* (input) {
      return yield* locks.withLock(
        input.workspaceId,
        Effect.gen(function* () {
          const existingOpt = yield* readWorkspace(input.workspaceId);
          if (Option.isNone(existingOpt)) {
            return yield* new WorkspaceNotFoundError({ workspaceId: input.workspaceId });
          }
          const existing = existingOpt.value;
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          const eventId = yield* idAllocator.allocate.event({ commandId: input.commandId }).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "commit-workspace",
                  workspaceId: input.workspaceId,
                  cause,
                }),
            ),
          );

          const pinnedAt = input.pinned === undefined ? undefined : input.pinned ? nowIso : null;
          const archivedAt =
            input.archived === undefined ? undefined : input.archived ? nowIso : null;

          yield* eventSink
            .commitWorkspaceCommand({
              commandId: input.commandId,
              workspaceId: input.workspaceId,
              commandType: "workspace.update",
              acceptedAt: now,
              event: {
                eventId,
                aggregateKind: "workspace",
                aggregateId: input.workspaceId,
                type: "workspace.updated",
                occurredAt: nowIso,
                commandId: input.commandId,
                causationEventId: null,
                correlationId: input.commandId,
                metadata: {},
                payload: {
                  workspaceId: existing.workspaceId,
                  projectId: existing.projectId,
                  ...(input.title === undefined
                    ? {}
                    : { title: input.title, hasCustomTitle: true }),
                  ...(input.branch === undefined ? {} : { branch: input.branch }),
                  ...(pinnedAt === undefined ? {} : { pinnedAt }),
                  ...(archivedAt === undefined ? {} : { archivedAt }),
                  updatedAt: nowIso,
                },
              },
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new WorkspaceOperationError({
                    operation: "commit-workspace",
                    workspaceId: input.workspaceId,
                    cause,
                  }),
              ),
            );

          const updated = yield* readWorkspace(input.workspaceId);
          if (Option.isNone(updated)) {
            return yield* new WorkspaceNotFoundError({ workspaceId: input.workspaceId });
          }
          return toWorkspace(updated.value);
        }),
      );
    },
  );

  const remove: WorkspaceService["Service"]["delete"] = Effect.fn("WorkspaceService.delete")(
    function* (input) {
      return yield* locks.withLock(
        input.workspaceId,
        Effect.gen(function* () {
          const existingOpt = yield* readWorkspace(input.workspaceId, { includeDeleted: true });
          if (Option.isNone(existingOpt)) {
            return yield* new WorkspaceNotFoundError({ workspaceId: input.workspaceId });
          }
          const existing = existingOpt.value;
          if (existing.deletedAt !== null) {
            return toWorkspace(existing);
          }

          const projectOpt = yield* projects.get(existing.projectId, { includeDeleted: true }).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "read-project",
                  workspaceId: input.workspaceId,
                  cause,
                }),
            ),
          );
          if (Option.isSome(projectOpt) && isChiefWorkspacePath(projectOpt.value.workspaceRoot)) {
            return yield* new WorkspaceInvalidError({
              workspaceId: input.workspaceId,
              detail: "Chief Secretary workspace cannot be deleted.",
            });
          }

          // Delete non-deleted threads inside this workspace first.
          const memberThreadRows = yield* sql<{ readonly thread_id: string }>`
            SELECT thread_id
            FROM orchestration_v2_projection_threads
            WHERE deleted_at IS NULL
              AND (
                workspace_id = ${existing.workspaceId}
                OR (
                  json_valid(payload_json)
                  AND json_extract(payload_json, '$.workspaceId') = ${existing.workspaceId}
                )
              )
          `.pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "delete-threads",
                  workspaceId: input.workspaceId,
                  cause,
                }),
            ),
          );

          yield* Effect.forEach(
            memberThreadRows,
            (row) =>
              threads
                .dispatch({
                  type: "thread.delete",
                  commandId: CommandId.make(`${input.commandId}:thread:${row.thread_id}`),
                  threadId: row.thread_id as never,
                })
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Failed to delete thread during workspace deletion", {
                      workspaceId: existing.workspaceId,
                      threadId: row.thread_id,
                      cause,
                    }),
                  ),
                ),
            { concurrency: 4 },
          );

          const shouldRemovePhysicalWorktree =
            existing.worktreePath !== null &&
            input.removeWorktree !== false &&
            Option.isSome(projectOpt);
          const repoRootForRemoval = Option.isSome(projectOpt)
            ? projectOpt.value.workspaceRoot
            : null;
          const worktreePathForRemoval = existing.worktreePath;
          const repoLockKey = (repoRootForRemoval ?? "")
            .trim()
            .replaceAll("\\", "/")
            .replace(/\/+$/, "")
            .toLowerCase();

          // 非强制删除需先校验并移除物理 worktree（有未提交变更时拒绝删除工作区）
          if (
            shouldRemovePhysicalWorktree &&
            input.force !== true &&
            repoRootForRemoval !== null &&
            worktreePathForRemoval !== null
          ) {
            yield* worktreeRemovalLocks
              .withLock(
                repoLockKey,
                git.removeWorktree({
                  cwd: repoRootForRemoval,
                  path: worktreePathForRemoval,
                  force: false,
                }),
              )
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.fail(
                    new WorkspaceOperationError({
                      operation: "remove-worktree",
                      workspaceId: existing.workspaceId,
                      cause,
                    }),
                  ),
                ),
              );
          }

          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          const eventId = yield* idAllocator.allocate.event({ commandId: input.commandId }).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "commit-workspace",
                  workspaceId: input.workspaceId,
                  cause,
                }),
            ),
          );

          yield* eventSink
            .commitWorkspaceCommand({
              commandId: input.commandId,
              workspaceId: existing.workspaceId,
              commandType: "workspace.delete",
              acceptedAt: now,
              event: {
                eventId,
                aggregateKind: "workspace",
                aggregateId: existing.workspaceId,
                type: "workspace.deleted",
                occurredAt: nowIso,
                commandId: input.commandId,
                causationEventId: null,
                correlationId: input.commandId,
                metadata: {},
                payload: {
                  workspaceId: existing.workspaceId,
                  projectId: existing.projectId,
                  deletedAt: nowIso,
                },
              },
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new WorkspaceOperationError({
                    operation: "commit-workspace",
                    workspaceId: input.workspaceId,
                    cause,
                  }),
              ),
            );

          // 强制删除先提交逻辑删除事件立即响应 UI，物理 worktree 交由后台按仓库串行排队清理并退避重试
          if (
            shouldRemovePhysicalWorktree &&
            input.force === true &&
            repoRootForRemoval !== null &&
            worktreePathForRemoval !== null
          ) {
            const removePhysicalWorktree = git.removeWorktree({
              cwd: repoRootForRemoval,
              path: worktreePathForRemoval,
              force: true,
            });
            yield* Effect.forkDetach(
              worktreeRemovalLocks
                .withLock(
                  repoLockKey,
                  Effect.gen(function* () {
                    let lastCause: unknown = null;
                    for (const delayMs of [0, 180, 500]) {
                      if (delayMs > 0) {
                        yield* Effect.sleep(`${delayMs} millis`);
                      }
                      const attempt = yield* Effect.exit(removePhysicalWorktree);
                      if (attempt._tag === "Success") {
                        return;
                      }
                      lastCause = attempt.cause;
                    }
                    yield* Effect.logWarning(
                      "Failed to remove git worktree during forced workspace deletion",
                      {
                        workspaceId: existing.workspaceId,
                        worktreePath: worktreePathForRemoval,
                        cause: lastCause,
                      },
                    );
                  }),
                )
                .pipe(Effect.ignore),
            );
          }

          const deleted = yield* readWorkspace(input.workspaceId, { includeDeleted: true });
          return toWorkspace(Option.getOrElse(deleted, () => ({ ...existing, deletedAt: nowIso })));
        }),
      );
    },
  );

  const ensureForWorktree: WorkspaceService["Service"]["ensureForWorktree"] = Effect.fn(
    "WorkspaceService.ensureForWorktree",
  )(function* (input) {
    const existing = yield* workspaces
      .findActiveByWorktreePath(input.worktreePath, input.projectId)
      .pipe(
        Effect.mapError(
          (cause) => new WorkspaceOperationError({ operation: "read-workspace", cause }),
        ),
      );
    if (Option.isSome(existing)) {
      return toWorkspace(existing.value);
    }

    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const workspaceId = WorkspaceId.make(`ws:${yield* randomUuidV4}`);
    const eventId = EventId.make(`workspace:ensure:${workspaceId}`);
    const title = input.title?.trim() || deriveWorktreeTitle(input.worktreePath, input.branch);
    const kind = input.taskFolderRoot ? "task_folder" : "worktree";

    yield* eventSink
      .appendWorkspaceEvent({
        eventId,
        aggregateKind: "workspace",
        aggregateId: workspaceId,
        type: "workspace.created",
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          workspaceId,
          projectId: input.projectId,
          kind,
          title,
          hasCustomTitle: Boolean(input.title?.trim()),
          worktreePath: input.worktreePath,
          branch: input.branch,
          baseRef: input.baseRef ?? null,
          setupStatus: input.setupCompletedAt ? "ready" : "idle",
          setupCompletedAt: input.setupCompletedAt ?? null,
          taskFolderRoot: input.taskFolderRoot ?? null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new WorkspaceOperationError({
              operation: "commit-workspace",
              workspaceId,
              cause,
            }),
        ),
      );

    const created = yield* readWorkspace(workspaceId);
    if (Option.isNone(created)) {
      return yield* new WorkspaceNotFoundError({ workspaceId });
    }
    return toWorkspace(created.value);
  });

  const normalizePathKey = (rawPath: string): string =>
    rawPath.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

  const emitWorkspaceBranchUpdate = (
    workspace: WorkspaceStore.WorkspaceRow,
    branch: string,
    commandId?: CommandId,
  ): Effect.Effect<void, WorkspaceOperationError> =>
    Effect.gen(function* () {
      if (workspace.branch === branch) return;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const suffix = yield* randomUuidV4;
      if (commandId !== undefined) {
        const eventId = yield* idAllocator.allocate.event({ commandId }).pipe(
          Effect.mapError(
            (cause) =>
              new WorkspaceOperationError({
                operation: "commit-workspace",
                workspaceId: workspace.workspaceId,
                cause,
              }),
          ),
        );
        yield* eventSink
          .commitWorkspaceCommand({
            commandId,
            workspaceId: workspace.workspaceId,
            commandType: "workspace.reset_branch",
            acceptedAt: now,
            event: {
              eventId,
              aggregateKind: "workspace",
              aggregateId: workspace.workspaceId,
              type: "workspace.updated",
              occurredAt: nowIso,
              commandId,
              causationEventId: null,
              correlationId: commandId,
              metadata: {},
              payload: {
                workspaceId: workspace.workspaceId,
                projectId: workspace.projectId,
                branch,
                updatedAt: nowIso,
              },
            },
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "commit-workspace",
                  workspaceId: workspace.workspaceId,
                  cause,
                }),
            ),
          );
        return;
      }
      yield* eventSink
        .appendWorkspaceEvent({
          eventId: EventId.make(`workspace:branch:${workspace.workspaceId}:${suffix}`),
          aggregateKind: "workspace",
          aggregateId: workspace.workspaceId,
          type: "workspace.updated",
          occurredAt: nowIso,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            workspaceId: workspace.workspaceId,
            projectId: workspace.projectId,
            branch,
            updatedAt: nowIso,
          },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new WorkspaceOperationError({
                operation: "commit-workspace",
                workspaceId: workspace.workspaceId,
                cause,
              }),
          ),
        );
    });

  const syncBranchByWorktreePath: WorkspaceService["Service"]["syncBranchByWorktreePath"] =
    Effect.fn("WorkspaceService.syncBranchByWorktreePath")(function* (input) {
      const targetKey = normalizePathKey(input.worktreePath);
      if (targetKey.length === 0) return;

      // 1. 同步匹配独立 worktree 工作区
      const existingWorktree = yield* workspaces
        .findActiveByWorktreePath(input.worktreePath)
        .pipe(
          Effect.mapError(
            (cause) => new WorkspaceOperationError({ operation: "read-workspace", cause }),
          ),
        );
      if (Option.isSome(existingWorktree) && existingWorktree.value.branch !== input.branch) {
        yield* emitWorkspaceBranchUpdate(existingWorktree.value, input.branch);
      }

      // 2. 同步匹配项目主目录对应的主工作区（primary 的 worktree_path 为 NULL，复用 project.workspaceRoot）
      const activeProjects = yield* projects
        .list()
        .pipe(
          Effect.mapError(
            (cause) => new WorkspaceOperationError({ operation: "read-project", cause }),
          ),
        );
      for (const project of activeProjects) {
        if (normalizePathKey(project.workspaceRoot) !== targetKey) continue;
        const primaryOpt = yield* readWorkspace(primaryWorkspaceId(project.projectId));
        if (Option.isSome(primaryOpt) && primaryOpt.value.branch !== input.branch) {
          yield* emitWorkspaceBranchUpdate(primaryOpt.value, input.branch);
        }
      }
    });

  const resolveProjectDefaultBranch = Effect.fn("WorkspaceService.resolveProjectDefaultBranch")(
    function* (cwd: string) {
      const remoteName = yield* git
        .resolvePrimaryRemoteName(cwd)
        .pipe(Effect.orElseSucceed(() => "origin"));
      const remoteDefault = yield* git
        .resolveDefaultBranchName(cwd, remoteName)
        .pipe(Effect.orElseSucceed(() => null));
      if (remoteDefault !== null && remoteDefault.trim().length > 0) {
        return remoteDefault.trim();
      }
      // 无远端 origin/HEAD 时回退检测本地常见主分支
      for (const fallback of ["main", "master"] as const) {
        const exists = yield* git
          .hasRefNamed({ cwd, refName: `refs/heads/${fallback}` })
          .pipe(Effect.orElseSucceed(() => false));
        if (exists) return fallback;
      }
      return null;
    },
  );

  const resetPrimaryBranchToDefault: WorkspaceService["Service"]["resetPrimaryBranchToDefault"] =
    Effect.fn("WorkspaceService.resetPrimaryBranchToDefault")(function* (input) {
      return yield* locks.withLock(
        input.workspaceId,
        Effect.gen(function* () {
          const existingOpt = yield* readWorkspace(input.workspaceId);
          if (Option.isNone(existingOpt)) {
            return {
              status: "skipped",
              reason: "not_found",
              branch: null,
              defaultBranch: null,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }
          const existing = existingOpt.value;
          if (existing.kind !== "primary") {
            return {
              status: "skipped",
              reason: "not_primary",
              branch: existing.branch,
              defaultBranch: null,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }

          const projectOpt = yield* projects.get(existing.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "read-project",
                  workspaceId: existing.workspaceId,
                  cause,
                }),
            ),
          );
          if (Option.isNone(projectOpt)) {
            return {
              status: "skipped",
              reason: "not_found",
              branch: existing.branch,
              defaultBranch: null,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }
          const project = projectOpt.value;
          if (isChiefWorkspacePath(project.workspaceRoot)) {
            return {
              status: "skipped",
              reason: "chief_workspace",
              branch: existing.branch,
              defaultBranch: null,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }

          if (input.requireNoActiveThreads === true) {
            const activeRows = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count
              FROM orchestration_v2_projection_threads
              WHERE deleted_at IS NULL
                AND archived_at IS NULL
                AND project_id = ${existing.projectId}
                AND (
                  workspace_id = ${existing.workspaceId}
                  OR (
                    json_valid(payload_json)
                    AND json_extract(payload_json, '$.workspaceId') = ${existing.workspaceId}
                  )
                  OR (
                    workspace_id IS NULL
                    AND (
                      NOT json_valid(payload_json)
                      OR (
                        json_extract(payload_json, '$.workspaceId') IS NULL
                        AND json_extract(payload_json, '$.worktreePath') IS NULL
                      )
                    )
                  )
                )
            `.pipe(
              Effect.mapError(
                (cause) =>
                  new WorkspaceOperationError({
                    operation: "read-workspace",
                    workspaceId: existing.workspaceId,
                    cause,
                  }),
              ),
            );
            const activeCount = Number(activeRows[0]?.count ?? 0);
            if (activeCount > 0) {
              return {
                status: "skipped",
                reason: "active_threads_remaining",
                branch: existing.branch,
                defaultBranch: null,
              } satisfies PrimaryWorkspaceBranchResetResult;
            }
          }

          const cwd = project.workspaceRoot;
          const repoRoot = yield* git.repositoryRoot(cwd).pipe(Effect.orElseSucceed(() => null));
          if (repoRoot === null) {
            return {
              status: "skipped",
              reason: "not_git_repo",
              branch: existing.branch,
              defaultBranch: null,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }

          const currentBranch = yield* git
            .currentBranch(cwd)
            .pipe(Effect.orElseSucceed(() => null));
          if (currentBranch === null) {
            return {
              status: "skipped",
              reason: "detached_head",
              branch: existing.branch,
              defaultBranch: null,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }

          const defaultBranch = yield* resolveProjectDefaultBranch(cwd);
          if (defaultBranch === null) {
            return {
              status: "skipped",
              reason: "no_default_branch",
              branch: currentBranch,
              defaultBranch: null,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }

          if (currentBranch === defaultBranch) {
            yield* emitWorkspaceBranchUpdate(existing, defaultBranch, input.commandId);
            const refreshed = yield* readWorkspace(existing.workspaceId);
            return {
              status: "already_default",
              workspace: toWorkspace(
                Option.getOrElse(refreshed, () => ({ ...existing, branch: defaultBranch })),
              ),
              branch: defaultBranch,
              defaultBranch,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }

          // 安全红线：工作树有未提交或未暂存改动时绝不强切分支
          const localStatus = yield* git.localStatus({ cwd }).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "reset-branch",
                  workspaceId: existing.workspaceId,
                  cause,
                }),
            ),
          );
          if (localStatus.hasWorkingTreeChanges) {
            if (existing.branch !== currentBranch) {
              yield* emitWorkspaceBranchUpdate(existing, currentBranch);
            }
            const refreshed = yield* readWorkspace(existing.workspaceId);
            return {
              status: "dirty",
              workspace: toWorkspace(
                Option.getOrElse(refreshed, () => ({ ...existing, branch: currentBranch })),
              ),
              branch: currentBranch,
              defaultBranch,
            } satisfies PrimaryWorkspaceBranchResetResult;
          }

          yield* git.switchRef({ cwd, refName: defaultBranch }).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceOperationError({
                  operation: "reset-branch",
                  workspaceId: existing.workspaceId,
                  cause,
                }),
            ),
          );
          yield* git.invalidateLocalStatus(cwd);

          const nextBranch =
            (yield* git.currentBranch(cwd).pipe(Effect.orElseSucceed(() => defaultBranch))) ??
            defaultBranch;
          yield* emitWorkspaceBranchUpdate(existing, nextBranch, input.commandId);
          const refreshed = yield* readWorkspace(existing.workspaceId);
          return {
            status: "switched",
            workspace: toWorkspace(
              Option.getOrElse(refreshed, () => ({ ...existing, branch: nextBranch })),
            ),
            previousBranch: currentBranch,
            branch: nextBranch,
            defaultBranch,
          } satisfies PrimaryWorkspaceBranchResetResult;
        }),
      );
    });

  const resetBranchMutation = Effect.fn("WorkspaceService.resetBranchMutation")(function* (input: {
    readonly commandId: CommandId;
    readonly workspaceId: WorkspaceId;
  }) {
    const result = yield* resetPrimaryBranchToDefault({
      workspaceId: input.workspaceId,
      commandId: input.commandId,
      requireNoActiveThreads: false,
    });
    switch (result.status) {
      case "switched":
      case "already_default":
        return result.workspace;
      case "dirty":
        return yield* new WorkspaceInvalidError({
          workspaceId: input.workspaceId,
          detail: `主工作区在分支「${result.branch}」上仍有未提交更改，请先提交或暂存后再切回默认分支「${result.defaultBranch}」。`,
        });
      case "skipped":
        return yield* new WorkspaceInvalidError({
          workspaceId: input.workspaceId,
          detail:
            result.reason === "not_found"
              ? `Workspace ${input.workspaceId} was not found.`
              : result.reason === "not_primary"
                ? "仅主工作区支持一键切回默认分支。"
                : result.reason === "chief_workspace"
                  ? "主秘书受管工作区不支持切换默认分支。"
                  : result.reason === "not_git_repo"
                    ? "当前项目不是 Git 仓库。"
                    : result.reason === "detached_head"
                      ? "当前处于分离头指针（detached HEAD）状态，请手动切换分支。"
                      : "未能识别该项目默认分支，请手动切换分支。",
        });
    }
  });

  const mutate: WorkspaceService["Service"]["mutate"] = (mutation) => {
    const effect =
      mutation.type === "workspace.create"
        ? create(mutation)
        : mutation.type === "workspace.update"
          ? update(mutation)
          : mutation.type === "workspace.reset_branch"
            ? resetBranchMutation(mutation)
            : remove(mutation);
    return effect.pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceMutationError({
            commandId: mutation.commandId,
            message: cause.message,
            cause,
          }),
      ),
    );
  };

  const getShell: WorkspaceService["Service"]["getShell"] = (workspaceId) =>
    workspaces.getShell(workspaceId).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceOperationError({
            operation: "read-workspace",
            workspaceId,
            cause,
          }),
      ),
    );

  const listShells: WorkspaceService["Service"]["listShells"] = (options) =>
    workspaces
      .listShells(options)
      .pipe(
        Effect.mapError(
          (cause) => new WorkspaceOperationError({ operation: "read-workspace", cause }),
        ),
      );

  return WorkspaceService.of({
    create,
    update,
    delete: remove,
    mutate,
    ensureForWorktree,
    syncBranchByWorktreePath,
    resetPrimaryBranchToDefault,
    getShell,
    listShells,
  });
});

export const layer = Layer.effect(WorkspaceService, make);

export { primaryWorkspaceId };
