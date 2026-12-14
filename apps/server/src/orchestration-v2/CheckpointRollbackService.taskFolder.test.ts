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

import { branch, withThread } from "./CheckpointRollbackService.taskFolder.testkit.ts";

it.live.each([{ symlinkedWorktrees: false }, { symlinkedWorktrees: true }])(
  "rewinds the project folder and every repository a discarded turn changed, symlinked worktrees directory=$symlinkedWorktrees",
  ({ symlinkedWorktrees }) =>
    withThread({ projectIsRepository: true, symlinkedWorktrees }, (thread) =>
      Effect.gen(function* () {
        const { path, folders, write, read } = thread;
        const file = (folder: keyof typeof folders, name = "a.txt") =>
          path.join(folders[folder], name);
        yield* thread.turn(
          1,
          Effect.all([write(file("shop"), "1"), write(file("api"), "1"), write(file("web"), "1")]),
        );
        yield* thread.turn(2, Effect.all([write(file("shop"), "2"), write(file("api"), "2")]));
        yield* thread.turn(
          3,
          Effect.all([
            write(file("shop", "new.txt"), "3"),
            write(file("api", "new.txt"), "3"),
            write(file("web"), "3"),
          ]),
        );

        yield* thread.rewind(1);

        assert.deepEqual(
          yield* Effect.all([
            read(file("shop")),
            read(file("shop", "new.txt")),
            read(file("api")),
            read(file("api", "new.txt")),
            read(file("web")),
          ]),
          ["1", null, "1", null, "1"],
        );
        // The project folder's restore left the worktree inside it checked out.
        assert.equal(yield* thread.run(folders.api, "rev-parse", "--abbrev-ref", "HEAD"), branch);
        const recorded = yield* thread.recorded;
        assert.deepEqual(recorded.runs, ["completed", "rolled_back", "rolled_back"]);
        assert.deepEqual(recorded.checkpoints, {
          shop: { 0: "ready", 1: "ready", 2: "stale", 3: "stale" },
          api: { 0: "ready", 1: "ready", 2: "stale", 3: "stale" },
          web: { 0: "ready", 1: "ready", 2: "stale", 3: "stale" },
        });

        // The next turn starts from what the rewind restored, in every folder.
        assert.deepEqual(yield* thread.turn(4, write(file("api"), "again")), {
          shop: [],
          api: ["a.txt"],
        });
      }),
    ),
);

it.live("rewinds a linked project folder's repositories to how each was before the turn", () =>
  withThread({ projectIsRepository: false }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read } = thread;
      yield* thread.turn(1, write(path.join(folders.api, "a.txt"), "1"));
      yield* thread.turn(2, write(path.join(folders.api, "a.txt"), "2"));
      // The first turn to change web: it has no checkpoint at the turn the rewind goes back to.
      yield* thread.turn(3, write(path.join(folders.web, "a.txt"), "3"));
      assert.deepEqual((yield* thread.recorded).checkpoints, {
        shop: { 0: "ready", 1: "ready", 2: "ready", 3: "ready" },
        api: { 0: "ready", 1: "ready", 2: "ready" },
        web: { 2: "ready", 3: "ready" },
      });

      yield* thread.rewind(1);

      assert.deepEqual(
        yield* Effect.all([
          read(path.join(folders.api, "a.txt")),
          read(path.join(folders.web, "a.txt")),
          read(path.join(folders.web, "README.md")),
          read(path.join(folders.shop, "AGENTS.md")),
        ]),
        ["1", null, "start\n", "rules\n"],
      );
      assert.deepEqual((yield* thread.recorded).runs, ["completed", "rolled_back", "rolled_back"]);
      // A turn that changes only web lists web's file alone, against what the rewind left.
      assert.deepEqual(yield* thread.turn(4, write(path.join(folders.web, "b.txt"), "again")), {
        shop: [],
        web: ["b.txt"],
      });
    }),
  ),
);
