// @effect-diagnostics-next-line nodeBuiltinImport:off -- Real git check-ref-format validation for worktree branch derivation tests.
import * as NodeChildProcess from "node:child_process";
import {
  CommandId,
  EventId,
  primaryWorkspaceId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorkspaceId,
} from "@prismux/core-contracts";
import * as IdAllocator from "@prismux/provider-core/server/IdAllocator";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@prismux/core-shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as WorkspaceStore from "../orchestration-v2/WorkspaceStore.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as OrchestrationCommandReceipts from "../persistence/OrchestrationCommandReceipts.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as WorkspaceService from "./WorkspaceService.ts";

const makeTestLayer = () => {
  const layerDb = NodeSqliteClient.layer({ filename: ":memory:" });
  const layerInfra = Layer.mergeAll(
    OrchestrationEventStore.layer,
    OrchestrationCommandReceipts.layer,
  );
  const layerBaseStores = Layer.mergeAll(
    EventStore.layerFromOrchestrationEventStore,
    ProjectionStore.layer,
    ProjectStore.layer,
    WorkspaceStore.layer,
  ).pipe(Layer.provideMerge(layerInfra));
  const layerSink = EventSink.layer.pipe(Layer.provideMerge(layerBaseStores));
  const layerGitMock = Layer.mock(GitWorkflowService.GitWorkflowService)({
    repositoryRoot: (cwd) => Effect.succeed(cwd),
    currentBranch: () => Effect.succeed("main"),
    listLocalBranchNames: () => Effect.succeed(["main"]),
    createWorktree: (input) => {
      const refName = input.newRefName ?? "worktree-branch";
      return Effect.succeed({
        worktree: {
          path: `${input.cwd}/.worktrees/${refName.replaceAll("/", "-")}`,
          refName,
        },
      } as never);
    },
    removeWorktree: () => Effect.void,
  });
  const layerThreadsMock = Layer.mock(ThreadManagementService.ThreadManagementService)({
    dispatch: () => Effect.succeed({ storedEvents: [], receipt: {} } as never),
  });
  const layerWorkspaceSvc = WorkspaceService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(layerBaseStores, layerSink, IdAllocator.layer, layerGitMock, layerThreadsMock),
    ),
  );
  return layerWorkspaceSvc.pipe(Layer.provideMerge(layerDb));
};

it.effect(
  "Migration 109 + 111 keeps non-empty & Chief primary workspaces while pruning empty legacy regular primary shells",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 108 });

      const projectId = ProjectId.make("proj:legacy-1");
      const emptyProjectId = ProjectId.make("proj:legacy-empty");
      const chiefProjectId = ProjectId.make("proj:legacy-chief");
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, has_custom_title, workspace_root, default_model_selection_json,
          default_thread_env_mode, auto_pull, favicon_path, project_icon_json,
          scripts_json, tracked_folders_json, pinned_at, archived_at, created_at, updated_at, deleted_at
        ) VALUES
          (
            ${projectId}, 'dsh-wallpaper-engine', 0, '/repo/dsh', NULL,
            NULL, 0, NULL, NULL,
            '[]', '[]', NULL, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL
          ),
          (
            ${emptyProjectId}, 'empty-repo', 0, '/repo/empty', NULL,
            NULL, 0, NULL, NULL,
            '[]', '[]', NULL, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL
          ),
          (
            ${chiefProjectId}, 'Chief', 0, 'C:\\Users\\Fish\\.prismux\\chief-workspace', NULL,
            NULL, 0, NULL, NULL,
            '[]', '[]', NULL, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL
          )
      `;

      // Two primary-directory threads on DIFFERENT branches must merge into ONE primary workspace.
      const insertThread = (id: string, branch: string | null, worktreePath: string | null) => sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, provider_instance_id,
          runtime_mode, interaction_mode, active_provider_thread_id,
          created_at, updated_at, archived_at, deleted_at, payload_json
        ) VALUES (
          ${id}, ${projectId}, ${id}, 'antigravity', 'antigravity',
          'full-access', 'default', NULL,
          '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z', NULL, NULL,
          ${JSON.stringify({ id, projectId, branch, worktreePath })}
        )
      `;
      yield* insertThread("t-main-1", "main", null);
      yield* insertThread("t-main-2", "fix/500-506-batch-import-badges", null);
      yield* insertThread("t-wt-1", "feat/alpha", "/repo/.wt/alpha");
      yield* insertThread("t-wt-2", "feat/alpha", "/repo/.wt/alpha/");

      yield* runMigrations();

      const store = yield* WorkspaceStore.WorkspaceStoreV2;
      const list = yield* store.list({ projectId });
      assert.equal(list.length, 2);
      assert.equal(list[0]?.workspaceId, primaryWorkspaceId(projectId));
      assert.equal(list[0]?.kind, "primary");
      assert.equal(list[1]?.kind, "worktree");
      assert.equal(list[1]?.worktreePath, "/repo/.wt/alpha");

      // Migration 111 prunes the empty legacy regular project's primary workspace shell.
      const emptyList = yield* store.list({ projectId: emptyProjectId });
      assert.equal(emptyList.length, 0);

      // Chief Secretary primary workspace is preserved even with zero threads.
      const chiefPrimary = yield* store.get(primaryWorkspaceId(chiefProjectId));
      assert.isTrue(Option.isSome(chiefPrimary));

      const assigned = yield* sql<{
        readonly thread_id: string;
        readonly workspace_id: string | null;
        readonly json_ws: string | null;
      }>`
        SELECT thread_id, workspace_id, json_extract(payload_json, '$.workspaceId') AS json_ws
        FROM orchestration_v2_projection_threads
        ORDER BY thread_id ASC
      `;
      const byId = new Map(assigned.map((row) => [row.thread_id, row]));
      assert.equal(byId.get("t-main-1")?.workspace_id, primaryWorkspaceId(projectId));
      assert.equal(byId.get("t-main-2")?.workspace_id, primaryWorkspaceId(projectId));
      assert.equal(byId.get("t-main-2")?.json_ws, primaryWorkspaceId(projectId));
      assert.equal(byId.get("t-wt-1")?.workspace_id, list[1]?.workspaceId);
      assert.equal(byId.get("t-wt-2")?.workspace_id, list[1]?.workspaceId);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "WorkspaceService creates primary lazily/explicitly, allows deleting regular primary workspace, and keeps Chief workspace protected",
  () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sink = yield* EventSink.EventSinkV2;
      const store = yield* WorkspaceStore.WorkspaceStoreV2;
      const service = yield* WorkspaceService.WorkspaceService;
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;

      const projectId = ProjectId.make("proj:app");
      const chiefProjectId = ProjectId.make("proj:chief");
      const now = "2026-06-01T00:00:00.000Z";

      yield* sink.commitProjectCommand({
        commandId: CommandId.make("cmd:p1"),
        projectId,
        commandType: "project.create",
        acceptedAt: DateTime.makeUnsafe(now),
        event: {
          eventId: "ev:p1" as never,
          aggregateKind: "project",
          aggregateId: projectId,
          type: "project.created",
          occurredAt: now,
          commandId: CommandId.make("cmd:p1"),
          causationEventId: null,
          correlationId: CommandId.make("cmd:p1"),
          metadata: {},
          payload: {
            projectId,
            title: "MyApp",
            workspaceRoot: "/work/myapp",
            defaultModelSelection: null,
            scripts: [],
            createdAt: now,
            updatedAt: now,
          },
        },
      });

      // Regular project creation does NOT auto-spawn an empty primary workspace.
      const initialPrimary = yield* store.get(primaryWorkspaceId(projectId));
      assert.isTrue(Option.isNone(initialPrimary));

      // Split Arena thread (workspaceId: null) must NOT materialize a primary workspace.
      const arenaThreadId = ThreadId.make("t-arena-1");
      yield* sink.commitCommand({
        commandId: CommandId.make("cmd:arena-thread"),
        threadId: arenaThreadId,
        commandType: "thread.create",
        acceptedAt: DateTime.makeUnsafe(now),
        effects: [],
        events: [
          {
            id: EventId.make("ev:arena-thread"),
            threadId: arenaThreadId,
            type: "thread.created",
            occurredAt: DateTime.makeUnsafe(now),
            payload: {
              createdBy: "user",
              creationSource: "web",
              id: arenaThreadId,
              projectId,
              workspaceId: null,
              title: "[A] Arena test",
              providerInstanceId: ProviderInstanceId.make("codex"),
              modelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5",
              },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "arena/gpt-5-1234",
              worktreePath: null,
              activeProviderThreadId: null,
              pullRequests: [],
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: arenaThreadId,
              },
              forkedFrom: null,
              createdAt: DateTime.makeUnsafe(now),
              updatedAt: DateTime.makeUnsafe(now),
              archivedAt: null,
              deletedAt: null,
              settledOverride: null,
              settledAt: null,
              snoozedUntil: null,
              snoozedAt: null,
              lastVisitedAt: null,
            },
          },
        ],
      });
      assert.isTrue(Option.isNone(yield* store.get(primaryWorkspaceId(projectId))));

      // A real local primary thread lazily materializes the project's primary workspace.
      const primaryThreadId = ThreadId.make("t-primary-1");
      yield* sink.commitCommand({
        commandId: CommandId.make("cmd:primary-thread"),
        threadId: primaryThreadId,
        commandType: "thread.create",
        acceptedAt: DateTime.makeUnsafe(now),
        effects: [],
        events: [
          {
            id: EventId.make("ev:primary-thread"),
            threadId: primaryThreadId,
            type: "thread.created",
            occurredAt: DateTime.makeUnsafe(now),
            payload: {
              createdBy: "user",
              creationSource: "web",
              id: primaryThreadId,
              projectId,
              workspaceId: primaryWorkspaceId(projectId),
              title: "First real conversation",
              providerInstanceId: ProviderInstanceId.make("codex"),
              modelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5",
              },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "main",
              worktreePath: null,
              activeProviderThreadId: null,
              pullRequests: [],
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: primaryThreadId,
              },
              forkedFrom: null,
              createdAt: DateTime.makeUnsafe(now),
              updatedAt: DateTime.makeUnsafe(now),
              archivedAt: null,
              deletedAt: null,
              settledOverride: null,
              settledAt: null,
              snoozedUntil: null,
              snoozedAt: null,
              lastVisitedAt: null,
            },
          },
        ],
      });
      const materializedPrimary = yield* store.get(primaryWorkspaceId(projectId));
      assert.isTrue(Option.isSome(materializedPrimary));
      assert.equal(Option.getOrThrow(materializedPrimary).kind, "primary");

      // Create a named worktree workspace.
      const wt = yield* service.create({
        commandId: CommandId.make("cmd:ws-wt"),
        workspaceId: WorkspaceId.make("ws:11"),
        projectId,
        kind: "worktree",
        title: "11",
      });
      assert.equal(wt.kind, "worktree");
      assert.equal(wt.title, "11");
      assert.isTrue(wt.worktreePath !== null && wt.worktreePath.includes("prismux-11"));
      assert.equal(wt.branch, "prismux/11");

      // Create a logical workspace sharing the project directory.
      const logical = yield* service.create({
        commandId: CommandId.make("cmd:ws-logical"),
        workspaceId: WorkspaceId.make("ws:design"),
        projectId,
        kind: "logical",
        title: "Design Exploration",
      });
      assert.equal(logical.kind, "logical");
      assert.equal(logical.worktreePath, null);
      assert.equal(logical.title, "Design Exploration");

      // Rename logical workspace.
      const renamed = yield* service.update({
        commandId: CommandId.make("cmd:ws-rename"),
        workspaceId: logical.id,
        title: "Architecture Specs",
      });
      assert.equal(renamed.title, "Architecture Specs");
      assert.isTrue(renamed.hasCustomTitle);

      // Regular project's primary workspace CAN be deleted and later recreated cleanly.
      yield* service.delete({
        commandId: CommandId.make("cmd:ws-del-primary"),
        workspaceId: primaryWorkspaceId(projectId),
      });
      assert.isTrue(Option.isNone(yield* store.get(primaryWorkspaceId(projectId))));

      const recreatedPrimary = yield* service.create({
        commandId: CommandId.make("cmd:ws-recreate-primary"),
        workspaceId: primaryWorkspaceId(projectId),
        projectId,
        kind: "primary",
      });
      assert.equal(recreatedPrimary.id, primaryWorkspaceId(projectId));
      assert.equal(recreatedPrimary.kind, "primary");
      assert.equal(recreatedPrimary.title, "MyApp");

      // Non-primary logical workspace can be deleted.
      yield* service.delete({
        commandId: CommandId.make("cmd:ws-del-logical"),
        workspaceId: logical.id,
      });
      const afterDelete = yield* store.get(logical.id);
      assert.isTrue(Option.isNone(afterDelete));

      // Worktree workspace forced deletion succeeds cleanly (e.g. dirty worktree / stale path).
      yield* service.delete({
        commandId: CommandId.make("cmd:ws-del-wt"),
        workspaceId: wt.id,
        removeWorktree: true,
        force: true,
      });
      assert.isTrue(Option.isNone(yield* store.get(wt.id)));

      // Chief Secretary workspace still auto-creates its primary workspace and blocks extra workspaces or deletion.
      yield* sink.commitProjectCommand({
        commandId: CommandId.make("cmd:chief"),
        projectId: chiefProjectId,
        commandType: "project.create",
        acceptedAt: DateTime.makeUnsafe(now),
        event: {
          eventId: "ev:chief" as never,
          aggregateKind: "project",
          aggregateId: chiefProjectId,
          type: "project.created",
          occurredAt: now,
          commandId: CommandId.make("cmd:chief"),
          causationEventId: null,
          correlationId: CommandId.make("cmd:chief"),
          metadata: {},
          payload: {
            projectId: chiefProjectId,
            title: "Chief",
            workspaceRoot: "C:\\Users\\Fish\\.prismux\\chief-workspace",
            defaultModelSelection: null,
            scripts: [],
            createdAt: now,
            updatedAt: now,
          },
        },
      });
      assert.isTrue(Option.isSome(yield* store.get(primaryWorkspaceId(chiefProjectId))));

      const chiefCreateExit = yield* Effect.exit(
        service.create({
          commandId: CommandId.make("cmd:chief-ws"),
          workspaceId: WorkspaceId.make("ws:chief-illegal"),
          projectId: chiefProjectId,
          kind: "logical",
          title: "Illegal",
        }),
      );
      assert.equal(chiefCreateExit._tag, "Failure");

      const chiefDeleteExit = yield* Effect.exit(
        service.delete({
          commandId: CommandId.make("cmd:chief-del-illegal"),
          workspaceId: primaryWorkspaceId(chiefProjectId),
        }),
      );
      assert.equal(chiefDeleteExit._tag, "Failure");

      // Application sequence advances across project + workspace events seamlessly.
      const latestSeq = yield* events.latestApplicationSequence;
      assert.isTrue(latestSeq >= 6);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.live(
  "forced workspace deletion commits immediately and serializes background worktree removal per repository",
  () => {
    let activeRemovals = 0;
    let maxConcurrentRemovals = 0;
    const removedPaths: string[] = [];

    const layerDb = NodeSqliteClient.layer({ filename: ":memory:" });
    const layerInfra = Layer.mergeAll(
      OrchestrationEventStore.layer,
      OrchestrationCommandReceipts.layer,
    );
    const layerBaseStores = Layer.mergeAll(
      EventStore.layerFromOrchestrationEventStore,
      ProjectionStore.layer,
      ProjectStore.layer,
      WorkspaceStore.layer,
    ).pipe(Layer.provideMerge(layerInfra));
    const layerSink = EventSink.layer.pipe(Layer.provideMerge(layerBaseStores));
    const layerGitSlow = Layer.mock(GitWorkflowService.GitWorkflowService)({
      repositoryRoot: (cwd) => Effect.succeed(cwd),
      currentBranch: () => Effect.succeed("main"),
      listLocalBranchNames: () => Effect.succeed(["main"]),
      createWorktree: (input) => {
        const refName = input.newRefName ?? "worktree-branch";
        return Effect.succeed({
          worktree: {
            path: `${input.cwd}/.worktrees/${refName.replaceAll("/", "-")}`,
            refName,
          },
        } as never);
      },
      removeWorktree: (input) =>
        Effect.gen(function* () {
          activeRemovals += 1;
          maxConcurrentRemovals = Math.max(maxConcurrentRemovals, activeRemovals);
          yield* Effect.sleep("40 millis");
          removedPaths.push(input.path);
          activeRemovals -= 1;
        }),
    });
    const layerThreadsMock = Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: () => Effect.succeed({ storedEvents: [], receipt: {} } as never),
    });
    const testLayer = WorkspaceService.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          layerBaseStores,
          layerSink,
          IdAllocator.layer,
          layerGitSlow,
          layerThreadsMock,
        ),
      ),
      Layer.provideMerge(layerDb),
    );

    return Effect.gen(function* () {
      yield* runMigrations();
      const sink = yield* EventSink.EventSinkV2;
      const store = yield* WorkspaceStore.WorkspaceStoreV2;
      const service = yield* WorkspaceService.WorkspaceService;
      const now = "2026-04-20T00:00:00.000Z";
      const projectId = ProjectId.make("proj:arena-fast-del");

      yield* sink.commitProjectCommand({
        commandId: CommandId.make("cmd:proj-arena"),
        projectId,
        commandType: "project.create",
        acceptedAt: DateTime.makeUnsafe(now),
        event: {
          eventId: "ev:proj-arena" as never,
          aggregateKind: "project",
          aggregateId: projectId,
          type: "project.created",
          occurredAt: now,
          commandId: CommandId.make("cmd:proj-arena"),
          causationEventId: null,
          correlationId: CommandId.make("cmd:proj-arena"),
          metadata: {},
          payload: {
            projectId,
            title: "ArenaRepo",
            workspaceRoot: "/repo/arena-repo",
            defaultModelSelection: null,
            scripts: [],
            createdAt: now,
            updatedAt: now,
          },
        },
      });

      const wt1 = yield* service.create({
        commandId: CommandId.make("cmd:ws-wt-1"),
        workspaceId: WorkspaceId.make("ws:arena-1"),
        projectId,
        kind: "worktree",
        branch: "arena/a-1234",
        worktreePath: "/repo/arena-repo/.worktrees/arena-a-1234",
      });
      const wt2 = yield* service.create({
        commandId: CommandId.make("cmd:ws-wt-2"),
        workspaceId: WorkspaceId.make("ws:arena-2"),
        projectId,
        kind: "worktree",
        branch: "arena/b-1234",
        worktreePath: "/repo/arena-repo/.worktrees/arena-b-1234",
      });

      // 并发强制删除两个同仓库 worktree 工作区：必须立即提交逻辑删除返回，不等待 40ms 物理删除
      yield* Effect.all(
        [
          service.delete({
            commandId: CommandId.make("cmd:del-wt-1"),
            workspaceId: wt1.id,
            removeWorktree: true,
            force: true,
          }),
          service.delete({
            commandId: CommandId.make("cmd:del-wt-2"),
            workspaceId: wt2.id,
            removeWorktree: true,
            force: true,
          }),
        ],
        { concurrency: 2 },
      );

      assert.isTrue(Option.isNone(yield* store.get(wt1.id)));
      assert.isTrue(Option.isNone(yield* store.get(wt2.id)));
      // 返回瞬间物理删除尚未完成，证明未阻塞 RPC 响应
      assert.isBelow(removedPaths.length, 2);

      // 等待后台串行清理完成，验证两个 worktree 全部移除且同仓库最大并发 === 1
      yield* Effect.sleep("160 millis");
      assert.equal(removedPaths.length, 2);
      assert.equal(maxConcurrentRemovals, 1);
    }).pipe(Effect.provide(testLayer));
  },
);

it.live(
  "syncs primary workspace branch by project root and safely resets primary branch to default on wrap-up",
  () => {
    let headBranch = "docs/refine-agents-md";
    let isDirty = false;
    const switchCalls: string[] = [];

    const layerDb = NodeSqliteClient.layer({ filename: ":memory:" });
    const layerInfra = Layer.mergeAll(
      OrchestrationEventStore.layer,
      OrchestrationCommandReceipts.layer,
    );
    const layerBaseStores = Layer.mergeAll(
      EventStore.layerFromOrchestrationEventStore,
      ProjectionStore.layer,
      ProjectStore.layer,
      WorkspaceStore.layer,
    ).pipe(Layer.provideMerge(layerInfra));
    const layerSink = EventSink.layer.pipe(Layer.provideMerge(layerBaseStores));
    const layerGitMock = Layer.mock(GitWorkflowService.GitWorkflowService)({
      repositoryRoot: (cwd) => Effect.succeed(cwd),
      currentBranch: () => Effect.succeed(headBranch),
      resolvePrimaryRemoteName: () => Effect.succeed("origin"),
      resolveDefaultBranchName: () => Effect.succeed("main"),
      localStatus: () =>
        Effect.succeed({
          hasWorkingTreeChanges: isDirty,
        } as never),
      switchRef: (input) =>
        Effect.sync(() => {
          switchCalls.push(input.refName);
          headBranch = input.refName;
          return { refName: input.refName } as never;
        }),
      invalidateLocalStatus: () => Effect.void,
    });
    const layerThreadsMock = Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: () => Effect.succeed({ storedEvents: [], receipt: {} } as never),
    });
    const testLayer = WorkspaceService.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          layerBaseStores,
          layerSink,
          IdAllocator.layer,
          layerGitMock,
          layerThreadsMock,
        ),
      ),
      Layer.provideMerge(layerDb),
    );

    return Effect.gen(function* () {
      yield* runMigrations();
      const sink = yield* EventSink.EventSinkV2;
      const store = yield* WorkspaceStore.WorkspaceStoreV2;
      const service = yield* WorkspaceService.WorkspaceService;
      const now = "2026-12-13T07:00:00.000Z";
      const projectId = ProjectId.make("proj:dsh-wp");
      const primaryId = primaryWorkspaceId(projectId);

      yield* sink.commitProjectCommand({
        commandId: CommandId.make("cmd:proj-wp"),
        projectId,
        commandType: "project.create",
        acceptedAt: DateTime.makeUnsafe(now),
        event: {
          eventId: "ev:proj-wp" as never,
          aggregateKind: "project",
          aggregateId: projectId,
          type: "project.created",
          occurredAt: now,
          commandId: CommandId.make("cmd:proj-wp"),
          causationEventId: null,
          correlationId: CommandId.make("cmd:proj-wp"),
          metadata: {},
          payload: {
            projectId,
            title: "dsh-wallpaper-engine",
            workspaceRoot: "D:\\Harbor\\01_Core\\dsh-wallpaper-engine",
            defaultModelSelection: null,
            scripts: [],
            createdAt: now,
            updatedAt: now,
          },
        },
      });

      const primary = yield* service.create({
        commandId: CommandId.make("cmd:create-primary-wp"),
        workspaceId: primaryId,
        projectId,
        kind: "primary",
      });
      assert.equal(primary.branch, "docs/refine-agents-md");

      // 1. syncBranchByWorktreePath matches primary workspace via normalized project.workspaceRoot
      yield* service.syncBranchByWorktreePath({
        worktreePath: "d:/harbor/01_core/dsh-wallpaper-engine/",
        branch: "feat/new-branch",
      });
      assert.equal(Option.getOrThrow(yield* store.get(primaryId)).branch, "feat/new-branch");
      headBranch = "docs/refine-agents-md";
      yield* service.syncBranchByWorktreePath({
        worktreePath: "D:\\Harbor\\01_Core\\dsh-wallpaper-engine",
        branch: "docs/refine-agents-md",
      });

      // 2. When an active thread still exists in primary workspace, requireNoActiveThreads skips reset
      const activeThreadId = ThreadId.make("t-wp-1");
      const activeThreadPayload = {
        createdBy: "user" as const,
        creationSource: "web" as const,
        id: activeThreadId,
        projectId,
        workspaceId: primaryId,
        title: "Refine AGENTS",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: "docs/refine-agents-md",
        worktreePath: null,
        activeProviderThreadId: null,
        pullRequests: [],
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: activeThreadId,
        },
        forkedFrom: null,
        createdAt: DateTime.makeUnsafe(now),
        updatedAt: DateTime.makeUnsafe(now),
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastVisitedAt: null,
      };
      yield* sink.commitCommand({
        commandId: CommandId.make("cmd:t-wp-1"),
        threadId: activeThreadId,
        commandType: "thread.create",
        acceptedAt: DateTime.makeUnsafe(now),
        effects: [],
        events: [
          {
            id: EventId.make("ev:t-wp-1"),
            threadId: activeThreadId,
            type: "thread.created",
            occurredAt: DateTime.makeUnsafe(now),
            payload: activeThreadPayload,
          },
        ],
      });
      const skippedActive = yield* service.resetPrimaryBranchToDefault({
        workspaceId: primaryId,
        requireNoActiveThreads: true,
      });
      assert.equal(skippedActive.status, "skipped");
      if (skippedActive.status === "skipped") {
        assert.equal(skippedActive.reason, "active_threads_remaining");
      }
      assert.deepEqual(switchCalls, []);

      // 3. Archive the active thread; dirty working tree MUST block auto-switch AND manual mutation
      yield* sink.commitCommand({
        commandId: CommandId.make("cmd:t-wp-1-archive"),
        threadId: activeThreadId,
        commandType: "thread.archive",
        acceptedAt: DateTime.makeUnsafe(now),
        effects: [],
        events: [
          {
            id: EventId.make("ev:t-wp-1-archive"),
            threadId: activeThreadId,
            type: "thread.archived",
            occurredAt: DateTime.makeUnsafe(now),
            payload: {
              ...activeThreadPayload,
              archivedAt: DateTime.makeUnsafe(now),
            },
          },
        ],
      });
      isDirty = true;
      const dirtyAuto = yield* service.resetPrimaryBranchToDefault({
        workspaceId: primaryId,
        requireNoActiveThreads: true,
      });
      assert.equal(dirtyAuto.status, "dirty");
      assert.deepEqual(switchCalls, []);

      const dirtyManual = yield* Effect.exit(
        service.mutate({
          type: "workspace.reset_branch",
          commandId: CommandId.make("cmd:reset-dirty"),
          workspaceId: primaryId,
        }),
      );
      assert.equal(dirtyManual._tag, "Failure");
      assert.equal(headBranch, "docs/refine-agents-md");

      // 4. Clean working tree switches back to default branch `main` and updates projection
      isDirty = false;
      const switched = yield* service.resetPrimaryBranchToDefault({
        workspaceId: primaryId,
        requireNoActiveThreads: true,
      });
      assert.equal(switched.status, "switched");
      assert.equal(headBranch, "main");
      assert.deepEqual(switchCalls, ["main"]);
      assert.equal(Option.getOrThrow(yield* store.get(primaryId)).branch, "main");

      // 5. Explicit mutation on a feature branch also switches cleanly and returns updated workspace
      headBranch = "feat/another";
      yield* service.syncBranchByWorktreePath({
        worktreePath: "D:\\Harbor\\01_Core\\dsh-wallpaper-engine",
        branch: "feat/another",
      });
      const resetWs = yield* service.mutate({
        type: "workspace.reset_branch",
        commandId: CommandId.make("cmd:reset-clean"),
        workspaceId: primaryId,
      });
      assert.equal(resetWs.branch, "main");
      assert.equal(headBranch, "main");
    }).pipe(Effect.provide(testLayer));
  },
);

it.effect(
  "derives git-valid worktree branch names for prefixed ws: IDs, non-ASCII titles, ref edge cases, and D/F conflicts",
  () => {
    const localBranches = ["main", "prismux/foo", "prismux/nested/child", "prismux/MixedCase"];
    const requestedNewRefs: Array<string> = [];
    let forceCreateFailure: Error | null = null;

    const layerDb = NodeSqliteClient.layer({ filename: ":memory:" });
    const layerInfra = Layer.mergeAll(
      OrchestrationEventStore.layer,
      OrchestrationCommandReceipts.layer,
    );
    const layerBaseStores = Layer.mergeAll(
      EventStore.layerFromOrchestrationEventStore,
      ProjectionStore.layer,
      ProjectStore.layer,
      WorkspaceStore.layer,
    ).pipe(Layer.provideMerge(layerInfra));
    const layerSink = EventSink.layer.pipe(Layer.provideMerge(layerBaseStores));
    const layerGitMock = Layer.mock(GitWorkflowService.GitWorkflowService)({
      repositoryRoot: (cwd) => Effect.succeed(cwd),
      currentBranch: () => Effect.succeed("main"),
      listLocalBranchNames: () => Effect.succeed([...localBranches]),
      createWorktree: (input) => {
        if (forceCreateFailure !== null) {
          return Effect.fail(forceCreateFailure as never);
        }
        const refName = input.newRefName ?? "worktree-branch";
        requestedNewRefs.push(refName);
        NodeChildProcess.execFileSync("git", ["check-ref-format", "--branch", refName], {
          stdio: "pipe",
        });
        localBranches.push(refName);
        return Effect.succeed({
          worktree: {
            path: `${input.cwd}/.worktrees/${refName.replaceAll("/", "-")}`,
            refName,
          },
        } as never);
      },
      removeWorktree: () => Effect.void,
    });
    const layerThreadsMock = Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: () => Effect.succeed({ storedEvents: [], receipt: {} } as never),
    });
    const testLayer = WorkspaceService.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          layerBaseStores,
          layerSink,
          IdAllocator.layer,
          layerGitMock,
          layerThreadsMock,
        ),
      ),
      Layer.provideMerge(layerDb),
    );

    return Effect.gen(function* () {
      yield* runMigrations();
      const sink = yield* EventSink.EventSinkV2;
      const service = yield* WorkspaceService.WorkspaceService;

      const now = "2026-12-16T10:55:00.000Z";
      const projectId = ProjectId.make("proj:branch-sanitize");
      yield* sink.commitProjectCommand({
        commandId: CommandId.make("cmd:proj-branch-sanitize"),
        projectId,
        commandType: "project.create",
        acceptedAt: DateTime.makeUnsafe(now),
        event: {
          eventId: EventId.make("ev:proj-branch-sanitize"),
          aggregateKind: "project",
          aggregateId: projectId,
          type: "project.created",
          occurredAt: now,
          commandId: CommandId.make("cmd:proj-branch-sanitize"),
          causationEventId: null,
          correlationId: CommandId.make("cmd:proj-branch-sanitize"),
          metadata: {},
          payload: {
            projectId,
            title: "dsh-wallpaper-engine",
            workspaceRoot: "D:\\Harbor\\02_Forks\\dsh-wallpaper-engine",
            defaultModelSelection: null,
            scripts: [],
            createdAt: now,
            updatedAt: now,
          },
        },
      });

      // 1. Empty title with `ws:<uuid>` ID must strip the illegal `:` prefix.
      const untitled = yield* service.create({
        commandId: CommandId.make("cmd:ws-untitled"),
        workspaceId: WorkspaceId.make("ws:28b1c9b3-1887-4c0e-9b30-afed46a5ecff"),
        projectId,
        kind: "worktree",
      });
      assert.equal(untitled.branch, "prismux/ws-28b1c9b3");

      // 2. Pure CJK title must fall back to a valid sanitized `ws-<token>` branch.
      const chineseTitle = yield* service.create({
        commandId: CommandId.make("cmd:ws-cjk"),
        workspaceId: WorkspaceId.make("ws:abcdef12-3456-4789-9abc-def012345678"),
        projectId,
        kind: "worktree",
        title: "新建工作区",
      });
      assert.equal(chineseTitle.branch, "prismux/ws-abcdef12");

      // 3. Git-illegal sequences (`..`, leading `.`, `.lock`, long title sliced at `.`) are sanitized.
      const trickyTitle = yield* service.create({
        commandId: CommandId.make("cmd:ws-tricky"),
        workspaceId: WorkspaceId.make("ws:11111111-1111-4111-8111-111111111111"),
        projectId,
        kind: "worktree",
        title: "v1..v2/.hidden/bar.lock",
      });
      assert.equal(trickyTitle.branch, "prismux/v1.v2/hidden/bar");

      const longDottedTitle = yield* service.create({
        commandId: CommandId.make("cmd:ws-long-dot"),
        workspaceId: WorkspaceId.make("ws:22222222-2222-4222-8222-222222222222"),
        projectId,
        kind: "worktree",
        title: `${"a".repeat(59)}.tail`,
      });
      assert.equal(longDottedTitle.branch, `prismux/${"a".repeat(59)}`);

      // 4. D/F ref hierarchy conflicts (`prismux/foo` vs `prismux/foo/bar` and `prismux/nested/child` vs `prismux/nested`).
      const childOfExisting = yield* service.create({
        commandId: CommandId.make("cmd:ws-df-child"),
        workspaceId: WorkspaceId.make("ws:33333333-3333-4333-8333-333333333333"),
        projectId,
        kind: "worktree",
        title: "foo/bar",
      });
      assert.equal(childOfExisting.branch, "prismux/foo-2/bar");

      const parentOfExisting = yield* service.create({
        commandId: CommandId.make("cmd:ws-df-parent"),
        workspaceId: WorkspaceId.make("ws:44444444-4444-4444-8444-444444444444"),
        projectId,
        kind: "worktree",
        title: "nested",
      });
      assert.equal(parentOfExisting.branch, "prismux/nested-2");

      // 5. Case-insensitive collision (Windows/macOS refs) avoids colliding with `prismux/MixedCase`.
      const caseCollision = yield* service.create({
        commandId: CommandId.make("cmd:ws-case"),
        workspaceId: WorkspaceId.make("ws:55555555-5555-4555-8555-555555555555"),
        projectId,
        kind: "worktree",
        title: "mixedcase",
      });
      assert.equal(caseCollision.branch, "prismux/mixedcase-2");

      // 6. Explicit requested branch with illegal characters is sanitized cleanly.
      const explicitSanitized = yield* service.create({
        commandId: CommandId.make("cmd:ws-explicit-dirty"),
        workspaceId: WorkspaceId.make("ws:66666666-6666-4666-8666-666666666666"),
        projectId,
        kind: "worktree",
        branch: "ws:custom..branch.lock",
      });
      assert.equal(explicitSanitized.branch, "ws-custom.branch");

      // 7. Existing top-level `prismux` branch must not block `prismux/...` worktree creation.
      localBranches.push("prismux");
      const topLevelConflict = yield* service.create({
        commandId: CommandId.make("cmd:ws-top-conflict"),
        workspaceId: WorkspaceId.make("ws:77777777-7777-4777-8777-777777777777"),
        projectId,
        kind: "worktree",
      });
      assert.equal(topLevelConflict.branch, "prismux-2/ws-77777777");

      // 8. Underlying provision-worktree error detail is surfaced in WorkspaceMutationError.message.
      forceCreateFailure = new Error("fatal: simulated git worktree failure");
      const failedExit = yield* Effect.exit(
        service.mutate({
          type: "workspace.create",
          commandId: CommandId.make("cmd:ws-fail-detail"),
          workspaceId: WorkspaceId.make("ws:88888888-8888-4888-8888-888888888888"),
          projectId,
          kind: "worktree",
          title: "will-fail",
        }),
      );
      assert.equal(failedExit._tag, "Failure");
      if (failedExit._tag === "Failure") {
        assert.include(String(failedExit.cause), "fatal: simulated git worktree failure");
      }

      assert.equal(requestedNewRefs.length, 9);
    }).pipe(Effect.provide(testLayer));
  },
);
