import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as CheckpointCaptureService from "./CheckpointCaptureService.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@prismux/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

import { threadId, withThread } from "./CheckpointRollbackService.taskFolder.testkit.ts";

it.live.each([
  { label: "whose baseline is lost", runSnapshot: "ready" },
  { label: "whose baseline is lost and whose run snapshot failed", runSnapshot: "error" },
] as const)("names the repositories a rewind could not restore: one $label", ({ runSnapshot }) =>
  withThread({ projectIsRepository: false }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read } = thread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* thread.turn(1, write(path.join(folders.api, "a.txt"), "1"));
      yield* thread.turn(2, write(path.join(folders.api, "a.txt"), "2"));
      yield* thread.turn(3, write(path.join(folders.web, "a.txt"), "3"));
      // web's only record of how it was before turn 3 is lost.
      const { checkpoints, checkpointScopes } = yield* thread.records;
      const web = checkpointScopes.find((scope) => scope.label === "web")!;
      const baseline = checkpoints.find(
        (checkpoint) => checkpoint.scopeId === web.id && checkpoint.runId === null,
      )!;
      yield* thread.apply({
        type: "checkpoint.captured",
        nodeId: baseline.nodeId,
        payload: { ...baseline, status: "missing" },
      });
      const ran = checkpoints.find(
        (checkpoint) => checkpoint.scopeId === web.id && checkpoint.runId !== null,
      )!;
      yield* thread.apply({
        type: "checkpoint.captured",
        nodeId: ran.nodeId,
        payload: { ...ran, status: runSnapshot },
      });
      const requestId = CommandId.make("command:rewind:unrestored");

      yield* thread.rewind(1, requestId);

      assert.deepEqual(
        yield* Effect.all([
          read(path.join(folders.api, "a.txt")),
          read(path.join(folders.web, "a.txt")),
        ]),
        ["1", "3"],
      );
      assert.deepEqual((yield* store.getThread(threadId)).rollbackUnrestored, {
        requestId,
        repositories: ["web"],
      });
    }),
  ),
);

it.live("restores a linked project folder with no repository from its non-Git snapshot", () =>
  withThread({ projectIsRepository: false }, (thread) =>
    Effect.gen(function* () {
      yield* thread.turn(1, Effect.void);
      yield* thread.turn(2, Effect.void);

      yield* thread.rewind(1);

      assert.deepEqual((yield* thread.recorded).runs, ["completed", "rolled_back"]);
    }),
  ),
);

it.live("refuses a project folder whose own snapshot is missing, before any folder changes", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read } = thread;
      yield* thread.turn(1, write(path.join(folders.api, "a.txt"), "1"));
      yield* thread.turn(2, write(path.join(folders.api, "a.txt"), "2"));
      const target = (yield* thread.records).checkpoints.find(
        (checkpoint) => checkpoint.appRunOrdinal === 1,
      )!;
      const untouched = Effect.gen(function* () {
        assert.equal(yield* read(path.join(folders.api, "a.txt")), "2");
        assert.deepEqual((yield* thread.recorded).runs, ["completed", "completed"]);
      });

      // Recorded as present, but the snapshot itself is gone.
      yield* thread.run(folders.shop, "update-ref", "-d", target.ref);
      assert.equal((yield* thread.rewind(1).pipe(Effect.flip)).reason, "unexpected-failure");
      yield* untouched;

      yield* thread.apply({
        type: "checkpoint.captured",
        nodeId: target.nodeId,
        payload: { ...target, status: "missing" },
      });
      assert.equal((yield* thread.rewind(1).pipe(Effect.flip)).reason, "rollback-target-invalid");
      yield* untouched;
    }),
  ),
);
