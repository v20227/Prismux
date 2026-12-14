import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShellSnapshot,
} from "@prismux/core-contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as WorktreePoolService from "../../../workspace/WorktreePoolService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as WorktreeMcpService from "../../WorktreeMcpService.ts";
import * as WorktreeHandlers from "./handlers.ts";
import { WorktreeToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:wt-reclaim-mcp");
const projectId = ProjectId.make("project:wt-reclaim-mcp");
const threadId = ThreadId.make("thread:wt-reclaim-mcp");

function makeTestLayer(options: {
  readonly capabilities?: ReadonlySet<McpInvocationContext.McpCapability>;
  readonly worktreePath?: string | null;
  readonly otherActiveOccupant?: boolean;
  readonly reclaimResult?: WorktreePoolService.ReclaimWorktreeResult;
}) {
  const worktreePath =
    options.worktreePath === undefined ? "/repo/.worktrees/wt-1" : options.worktreePath;
  const reclaimed: Array<WorktreePoolService.ReclaimWorktreeInput> = [];
  const callerShell = {
    ...liveThreadShell(threadId),
    projectId,
    worktreePath,
    branch: "swarm/worker-1",
  };
  const layer = McpToolAccess.HandlersLayer.layer(WorktreeHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:wt-reclaim",
          thread: {
            threadId,
            providerSessionId: "session:1",
            providerInstanceId: callerShell.providerInstanceId,
          },
          client: undefined,
          capabilities: options.capabilities ?? new Set(["orchestration", "worktree"]),
          issuedAt: 0,
        }),
        Layer.mock(WorktreeMcpService.WorktreeMcpService)({}),
        Layer.mock(ProjectService.ProjectService)({
          getById: () =>
            Effect.succeedSome({
              id: projectId,
              title: "Repo",
              workspaceRoot: "/repo",
            } as never),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(callerShell),
          getProjectThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId,
                worktreePath,
                branch: "swarm/worker-1",
                deletedAt: null,
                archivedAt: null,
              },
            } as unknown as OrchestrationV2ThreadProjection),
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId,
                worktreePath,
                branch: "swarm/worker-1",
                deletedAt: null,
                archivedAt: null,
              },
            } as unknown as OrchestrationV2ThreadProjection),
          getThreadProjection: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId,
                worktreePath,
                branch: "swarm/worker-1",
                deletedAt: null,
                archivedAt: null,
              },
            } as unknown as OrchestrationV2ThreadProjection),
          getShellSnapshot: () =>
            Effect.succeed({
              threads: options.otherActiveOccupant
                ? [
                    {
                      id: ThreadId.make("thread:other-active"),
                      deletedAt: null,
                      archivedAt: null,
                    },
                  ]
                : [{ id: threadId, deletedAt: null, archivedAt: null }],
              archivedThreads: [],
            } as unknown as OrchestrationV2ThreadShellSnapshot),
        }),
        Layer.succeed(
          WorktreePoolService.WorktreePoolService,
          WorktreePoolService.WorktreePoolService.of({
            acquire: () => Effect.succeedNone,
            reclaim: (input) =>
              Effect.sync(() => {
                reclaimed.push(input);
                return (
                  options.reclaimResult ?? {
                    outcome: "pooled" as const,
                    worktreePath: input.worktreePath,
                    poolSize: 1,
                  }
                );
              }),
            listWarm: () => Effect.succeed([]),
            getWarmPaths: Effect.succeed(new Set()),
            evictExpired: () => Effect.succeed(0),
            drain: () => Effect.succeed(0),
          }),
        ),
      ),
    ),
  );
  return { layer, reclaimed };
}

it.effect("prismux_worktree_reclaim pools clean unshared worktree and refuses shared ones", () =>
  Effect.gen(function* () {
    const invoke = (harness: ReturnType<typeof makeTestLayer>) =>
      Effect.gen(function* () {
        const toolkit = yield* WorktreeToolkit;
        const collected = yield* toolkit
          .handle("prismux_worktree_reclaim", {})
          .pipe(Stream.unwrap, Stream.runCollect);
        return collected.at(-1)!;
      }).pipe(Effect.provide(harness.layer));

    const cleanHarness = makeTestLayer({});
    const cleanResult = yield* invoke(cleanHarness);
    assert.equal(cleanResult.isFailure, false);
    if (!cleanResult.isFailure) {
      const payload = cleanResult.result as { readonly outcome: string; readonly poolSize: number };
      assert.equal(payload.outcome, "pooled");
      assert.equal(payload.poolSize, 1);
    }
    assert.equal(cleanHarness.reclaimed.length, 1);

    const sharedHarness = makeTestLayer({ otherActiveOccupant: true });
    const sharedResult = yield* invoke(sharedHarness);
    assert.equal(sharedResult.isFailure, false);
    if (!sharedResult.isFailure) {
      const payload = sharedResult.result as { readonly outcome: string };
      assert.equal(payload.outcome, "skipped_unsafe");
    }
    assert.equal(sharedHarness.reclaimed.length, 0);

    const deniedHarness = makeTestLayer({ capabilities: new Set() });
    const deniedResult = yield* invoke(deniedHarness);
    assert.equal(deniedResult.isFailure, true);
  }),
);
