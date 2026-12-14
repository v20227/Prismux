import * as Schema from "effect/Schema";
import {
  CommandId,
  IsoDateTime,
  ProjectId,
  TrimmedNonEmptyString,
  WorkspaceId,
} from "./baseSchemas.ts";

/**
 * 项目唯一主工作区的确定性 ID：指向项目根目录（`worktreePath: null`），
 * 仅在主秘书项目初始化、用户显式创建或在该项目主目录发出首条实际会话时按需落盘，
 * 普通项目的主工作区允许手动删除（仅清理会话与工作区记录，不删磁盘目录）。
 */
export function primaryWorkspaceId(projectId: ProjectId): WorkspaceId {
  return WorkspaceId.make(`primary:${projectId}`);
}

export const WorkspaceKind = Schema.Literals(["primary", "worktree", "logical", "task_folder"]);
export type WorkspaceKind = typeof WorkspaceKind.Type;

export const WorkspaceSetupStatus = Schema.Literals(["idle", "running", "ready", "failed"]);
export type WorkspaceSetupStatus = typeof WorkspaceSetupStatus.Type;

export const WorkspaceLifecycle = Schema.Literals(["user", "swarm_worker"]);
export type WorkspaceLifecycle = typeof WorkspaceLifecycle.Type;

export const Workspace = Schema.Struct({
  id: WorkspaceId,
  projectId: ProjectId,
  kind: WorkspaceKind,
  lifecycle: Schema.optional(WorkspaceLifecycle),
  title: TrimmedNonEmptyString,
  hasCustomTitle: Schema.optional(Schema.Boolean),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  baseRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  setupStatus: Schema.optional(WorkspaceSetupStatus),
  setupCompletedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  taskFolderRoot: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type Workspace = typeof Workspace.Type;

export const OrchestrationWorkspaceShell = Schema.Struct({
  id: WorkspaceId,
  projectId: ProjectId,
  kind: WorkspaceKind,
  lifecycle: Schema.optional(WorkspaceLifecycle),
  title: TrimmedNonEmptyString,
  hasCustomTitle: Schema.optional(Schema.Boolean),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  baseRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  setupStatus: Schema.optional(WorkspaceSetupStatus),
  setupCompletedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  taskFolderRoot: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationWorkspaceShell = typeof OrchestrationWorkspaceShell.Type;

export const WorkspaceCreatePayload = Schema.Struct({
  projectId: ProjectId,
  /** 支持按需创建主工作区、独立 Git Worktree 或逻辑工作区。 */
  kind: Schema.Literals(["primary", "worktree", "logical"]),
  title: Schema.optional(TrimmedNonEmptyString),
  baseRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type WorkspaceCreatePayload = typeof WorkspaceCreatePayload.Type;

export const WorkspaceUpdatePayload = Schema.Struct({
  title: Schema.optional(TrimmedNonEmptyString),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  pinned: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
});
export type WorkspaceUpdatePayload = typeof WorkspaceUpdatePayload.Type;

export const WorkspaceMutation = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("workspace.create"),
    commandId: CommandId,
    workspaceId: WorkspaceId,
    ...WorkspaceCreatePayload.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("workspace.update"),
    commandId: CommandId,
    workspaceId: WorkspaceId,
    ...WorkspaceUpdatePayload.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("workspace.delete"),
    commandId: CommandId,
    workspaceId: WorkspaceId,
    removeWorktree: Schema.optional(Schema.Boolean),
    force: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("workspace.reset_branch"),
    commandId: CommandId,
    workspaceId: WorkspaceId,
  }),
]);
export type WorkspaceMutation = typeof WorkspaceMutation.Type;

export class WorkspaceMutationError extends Schema.TaggedError<WorkspaceMutationError>()(
  "WorkspaceMutationError",
  {
    commandId: CommandId,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
