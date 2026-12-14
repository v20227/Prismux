import { OrchestratorMcpFailure } from "@prismux/core-contracts";
import * as Option from "effect/Option";
import * as Project from "../../../project/ProjectService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as WorktreePoolService from "../../../workspace/WorktreePoolService.ts";
import { readThread, unavailable } from "../../threadAccess.ts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as WorktreeMcpService from "../../WorktreeMcpService.ts";
import { WorktreeToolkit } from "./tools.ts";

const handlers = {
  prismux_worktree_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("worktree"))
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This credential cannot inspect worktrees.",
        });
      const { threadId, ...refs } = input;
      const {
        projection: { thread },
      } = yield* readThread(threadId);
      const projects = yield* Project.ProjectService;
      const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(project))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The project was not found.",
        });
      const service = yield* WorktreeMcpService.WorktreeMcpService;
      return yield* service
        .listRefs({
          ...refs,
          worktreePath: thread.worktreePath,
          workspaceRoot: project.value.workspaceRoot,
        })
        .pipe(Effect.mapError(unavailable));
    }),
  ),
  prismux_worktree_handoff: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* WorktreeMcpService.WorktreeMcpService;
      return yield* service.handoff(scope, input);
    }),
  ),
  prismux_worktree_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* WorktreeMcpService.WorktreeMcpService;
      return yield* service.status(scope);
    }),
  ),
  prismux_worktree_reclaim: McpToolAccess.writesWithCapability((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("worktree")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This credential cannot reclaim worktrees.",
        });
      }
      const {
        projection: { thread },
      } = yield* readThread(input.threadId);
      if (thread.worktreePath === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "This thread is not attached to a git worktree.",
        });
      }
      const projects = yield* Project.ProjectService;
      const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(project)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The project was not found.",
        });
      }
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const occupants = yield* threads
        .getShellSnapshot({ worktreePath: thread.worktreePath })
        .pipe(Effect.mapError(unavailable));
      const sharedByOtherActive = occupants.threads.some(
        (candidate) =>
          candidate.id !== thread.id &&
          candidate.deletedAt === null &&
          candidate.archivedAt === null,
      );
      if (sharedByOtherActive) {
        return {
          outcome: "skipped_unsafe" as const,
          worktreePath: thread.worktreePath,
          poolSize: 0,
          reason: "Worktree is still shared by another active thread.",
        };
      }
      const pool = yield* WorktreePoolService.getOrDefault;
      return yield* pool.reclaim({
        projectId: thread.projectId,
        baseRepoRoot: project.value.workspaceRoot,
        worktreePath: thread.worktreePath,
        branch: thread.branch,
        ...(input.forceRemove === undefined ? {} : { forceRemove: input.forceRemove }),
      });
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof WorktreeToolkit.tools>;

export const layer = McpToolAccess.toLayer(WorktreeToolkit, handlers);
