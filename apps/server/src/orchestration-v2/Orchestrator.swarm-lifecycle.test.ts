import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@prismux/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for lifecycle tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

function makeLayer(settings?: Parameters<typeof ServerSettings.layerTest>[0]) {
  const layerDatabase = SqlitePersistence.layerMemory;
  return Layer.mergeAll(
    layerDatabase,
    ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
    EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "swarm-lifecycle" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      {
        databaseLayer: layerDatabase,
        runEffectWorker: false,
        ...(settings === undefined ? {} : { serverSettingsOverrides: settings }),
      },
    ),
  );
}

it.effect(
  "thread.archive cascades to idle delegated children, enqueues worktree.reclaim for isolated subagents, and thread.unarchive restores only children archived with parent",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:cascade-archive");
      const parentId = ThreadId.make("thread:cascade-parent");
      const childWithParentId = ThreadId.make("thread:cascade-child-1");
      const childPreArchivedId = ThreadId.make("thread:cascade-child-prearchived");
      const parentRunId = RunId.make("run:cascade-parent");

      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("event:cascade-project"),
        aggregateKind: "project",
        aggregateId: projectId,
        type: "project.created",
        occurredAt: DateTime.formatIso(now),
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Cascade Repo",
          workspaceRoot: "/repo",
          defaultModelSelection: null,
          scripts: [],
          createdAt: DateTime.formatIso(now),
          updatedAt: DateTime.formatIso(now),
        },
      });

      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:cascade-parent:create"),
            type: "thread.created",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: parentId,
              projectId,
              title: "Parent",
              providerInstanceId: instanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "main",
              worktreePath: "/repo",
              lineage: {
                rootThreadId: parentId,
                parentThreadId: null,
                relationshipToParent: null,
              },
              forkedFrom: null,
              activeProviderThreadId: null,
              createdBy: "user",
              creationSource: "web",
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          },
          {
            id: EventId.make("event:cascade-child-1:create"),
            type: "thread.created",
            threadId: childWithParentId,
            occurredAt: now,
            payload: {
              id: childWithParentId,
              projectId,
              title: "Child 1",
              providerInstanceId: instanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "swarm/child-1",
              worktreePath: "/repo/.worktrees/child-1",
              lineage: {
                rootThreadId: parentId,
                parentThreadId: parentId,
                relationshipToParent: "subagent",
              },
              forkedFrom: {
                type: "node",
                nodeId: NodeId.make("node:child-1"),
              },
              activeProviderThreadId: null,
              createdBy: "agent",
              creationSource: "mcp",
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          },
          {
            id: EventId.make("event:cascade-child-pre:create"),
            type: "thread.created",
            threadId: childPreArchivedId,
            occurredAt: now,
            payload: {
              id: childPreArchivedId,
              projectId,
              title: "Child PreArchived",
              providerInstanceId: instanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "swarm/child-pre",
              worktreePath: "/repo/.worktrees/child-pre",
              lineage: {
                rootThreadId: parentId,
                parentThreadId: parentId,
                relationshipToParent: "subagent",
              },
              forkedFrom: {
                type: "node",
                nodeId: NodeId.make("node:child-pre"),
              },
              activeProviderThreadId: null,
              createdBy: "agent",
              creationSource: "mcp",
              createdAt: now,
              updatedAt: now,
              archivedAt: DateTime.subtract(now, { minutes: 5 }),
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          },
          {
            id: EventId.make("event:cascade-subagent-1"),
            type: "subagent.updated",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: NodeId.make("node:child-1"),
              threadId: parentId,
              runId: parentRunId,
              parentNodeId: NodeId.make("node:cascade-parent-root"),
              origin: "app_owned",
              createdBy: "agent",
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              providerThreadId: null,
              childThreadId: childWithParentId,
              nativeTaskRef: null,
              title: "Child 1",
              prompt: "work",
              model: null,
              completionWake: "settled_only",
              completionDelivery: { state: "acknowledged", observedByRunId: parentRunId },
              status: "completed",
              result: "done",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:cascade-subagent-pre"),
            type: "subagent.updated",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: NodeId.make("node:child-pre"),
              threadId: parentId,
              runId: parentRunId,
              parentNodeId: NodeId.make("node:cascade-parent-root"),
              origin: "app_owned",
              createdBy: "agent",
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              providerThreadId: null,
              childThreadId: childPreArchivedId,
              nativeTaskRef: null,
              title: "Child PreArchived",
              prompt: "work",
              model: null,
              completionWake: "settled_only",
              completionDelivery: { state: "acknowledged", observedByRunId: parentRunId },
              status: "completed",
              result: "done",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });

      const archiveCmd = CommandId.make("command:cascade-archive");
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: archiveCmd,
        threadId: parentId,
      });

      const parentAfterArchive = yield* orchestrator.getThreadProjection(parentId);
      const child1AfterArchive = yield* orchestrator.getThreadProjection(childWithParentId);
      const childPreAfterArchive = yield* orchestrator.getThreadProjection(childPreArchivedId);
      assert.isNotNull(parentAfterArchive.thread.archivedAt);
      assert.isNotNull(child1AfterArchive.thread.archivedAt);
      assert.isNotNull(childPreAfterArchive.thread.archivedAt);

      // Verify deterministic worktree.reclaim outbox effect was queued for childWithParentId!
      const queuedEffects = yield* outbox.listByCommandId(
        CommandId.make(`${archiveCmd}:subagent:${childWithParentId}`),
      );
      const reclaim = queuedEffects.find((item) => item.request.type === "worktree.reclaim");
      assert.isDefined(reclaim);
      if (reclaim?.request.type === "worktree.reclaim") {
        assert.equal(reclaim.request.worktreePath, "/repo/.worktrees/child-1");
        assert.equal(reclaim.request.reason, "thread_archived");
      }

      // Unarchiving parent restores child1 (archived with parent) but keeps childPre archived!
      yield* orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("command:cascade-unarchive"),
        threadId: parentId,
      });
      assert.isNull((yield* orchestrator.getThreadProjection(parentId)).thread.archivedAt);
      assert.isNull((yield* orchestrator.getThreadProjection(childWithParentId)).thread.archivedAt);
      assert.isNotNull(
        (yield* orchestrator.getThreadProjection(childPreArchivedId)).thread.archivedAt,
      );
    }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "keeps finished delegate session warm during TTL and detaches with MCP revocation after TTL expiry",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:warm-delegate");
      const parentId = ThreadId.make("thread:warm-parent");
      const childId = ThreadId.make("thread:warm-child");
      const parentRunId = RunId.make("run:warm-parent");
      const childRunId = RunId.make("run:warm-child");
      const taskId = NodeId.make("node:warm-task");
      const sessionId = ProviderSessionId.make("session:warm-child");

      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:warm-parent:create"),
            type: "thread.created",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: parentId,
              projectId,
              title: "Parent",
              providerInstanceId: instanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              lineage: {
                rootThreadId: parentId,
                parentThreadId: null,
                relationshipToParent: null,
              },
              forkedFrom: null,
              activeProviderThreadId: null,
              createdBy: "user",
              creationSource: "web",
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          },
          {
            id: EventId.make("event:warm-parent:run"),
            type: "run.created",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: parentRunId,
              threadId: parentId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make("msg:warm-parent"),
              rootNodeId: NodeId.make("node:warm-parent-root"),
              activeAttemptId: null,
              status: "waiting",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make("event:warm-child:create"),
            type: "thread.created",
            threadId: childId,
            occurredAt: now,
            payload: {
              id: childId,
              projectId,
              title: "Warm Child",
              providerInstanceId: instanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              lineage: {
                rootThreadId: parentId,
                parentThreadId: parentId,
                relationshipToParent: "subagent",
              },
              forkedFrom: {
                type: "node",
                nodeId: taskId,
              },
              activeProviderThreadId: ProviderThreadId.make("pt:warm-child"),
              createdBy: "agent",
              creationSource: "mcp",
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          },
          {
            id: EventId.make("event:warm-child:session"),
            type: "provider-session.attached",
            threadId: childId,
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              id: sessionId,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              status: "ready",
              cwd: "/repo",
              model: modelSelection.model,
              capabilities: {
                ...CodexProviderCapabilitiesV2,
                sessions: {
                  ...CodexProviderCapabilitiesV2.sessions,
                  supportsMultipleProviderThreadsPerSession: false,
                },
              },
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
          },
          {
            id: EventId.make("event:warm-child:run"),
            type: "run.created",
            threadId: childId,
            occurredAt: now,
            payload: {
              id: childRunId,
              threadId: childId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: ProviderThreadId.make("pt:warm-child"),
              userMessageId: MessageId.make("msg:warm-child-user"),
              rootNodeId: NodeId.make("node:warm-child-root"),
              activeAttemptId: null,
              status: "completed",
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make("event:warm-child:reply"),
            type: "message.updated",
            threadId: childId,
            runId: childRunId,
            occurredAt: now,
            payload: {
              id: MessageId.make("msg:warm-child-reply"),
              threadId: childId,
              runId: childRunId,
              nodeId: null,
              role: "assistant",
              text: "Finished warm work.",
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:warm-parent:subagent"),
            type: "subagent.updated",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: taskId,
              threadId: parentId,
              runId: parentRunId,
              parentNodeId: NodeId.make("node:warm-parent-root"),
              origin: "app_owned",
              createdBy: "agent",
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              providerThreadId: null,
              childThreadId: childId,
              nativeTaskRef: null,
              title: "Warm Child",
              prompt: "do work",
              model: null,
              completionWake: "always",
              status: "running",
              result: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
        ],
      });

      // Trigger normal (non-restart) delegated task finalization!
      yield* orchestrator.recoverDelegatedTask(childId, { completedRunId: childRunId });

      // Session stays warm right after completion (NOT detached at 0ms)!
      assert.equal((yield* orchestrator.getThreadProjection(childId)).providerSessions.length, 1);

      const afterSequence = yield* eventSink.latestSequence();
      const detachedFiber = yield* eventSink
        .stream({ afterSequence, eventType: "provider-session.detached" })
        .pipe(
          Stream.filter((stored) => stored.event.threadId === childId),
          Stream.runHead,
          Effect.forkScoped,
        );

      // Advance clock past the 10-second warm TTL -> deterministic detach + MCP credential revocation!
      yield* TestClock.adjust(Duration.seconds(11));
      yield* Fiber.join(detachedFiber);
      assert.equal((yield* orchestrator.getThreadProjection(childId)).providerSessions.length, 0);
      const detachEffects = yield* outbox.listByCommandId(
        CommandId.make(`command:system:delegated-task-release:${childRunId}:${sessionId}`),
      );
      const detachEffect = detachEffects.find(
        (entry) => entry.request.type === "provider-session.detach",
      );
      assert.isDefined(detachEffect);
      if (detachEffect?.request.type === "provider-session.detach") {
        assert.equal(detachEffect.request.revokeMcpCredential, true);
      }
    }).pipe(Effect.provide(makeLayer({ delegateSessionWarmTtlMs: 10_000 }))),
);

it.effect(
  "cancels warm delegate release TTL when follow-up message.dispatch reuses the warm child",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:warm-reuse");
      const parentId = ThreadId.make("thread:warm-reuse-parent");
      const childId = ThreadId.make("thread:warm-reuse-child");
      const parentRunId = RunId.make("run:warm-reuse-parent");
      const childRunId = RunId.make("run:warm-reuse-child");
      const taskId = NodeId.make("node:warm-reuse-task");
      const sessionId = ProviderSessionId.make("session:warm-reuse-child");

      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:warm-reuse-parent:create"),
            type: "thread.created",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: parentId,
              projectId,
              title: "Parent",
              providerInstanceId: instanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              lineage: {
                rootThreadId: parentId,
                parentThreadId: null,
                relationshipToParent: null,
              },
              forkedFrom: null,
              activeProviderThreadId: null,
              createdBy: "user",
              creationSource: "web",
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          },
          {
            id: EventId.make("event:warm-reuse-parent:run"),
            type: "run.created",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: parentRunId,
              threadId: parentId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make("msg:warm-reuse-parent"),
              rootNodeId: NodeId.make("node:warm-reuse-parent-root"),
              activeAttemptId: null,
              status: "waiting",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make("event:warm-reuse-child:create"),
            type: "thread.created",
            threadId: childId,
            occurredAt: now,
            payload: {
              id: childId,
              projectId,
              title: "Warm Reuse Child",
              providerInstanceId: instanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              lineage: {
                rootThreadId: parentId,
                parentThreadId: parentId,
                relationshipToParent: "subagent",
              },
              forkedFrom: {
                type: "node",
                nodeId: taskId,
              },
              activeProviderThreadId: ProviderThreadId.make("pt:warm-reuse-child"),
              createdBy: "agent",
              creationSource: "mcp",
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          },
          {
            id: EventId.make("event:warm-reuse-child:session"),
            type: "provider-session.attached",
            threadId: childId,
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              id: sessionId,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              status: "ready",
              cwd: "/repo",
              model: modelSelection.model,
              capabilities: {
                ...CodexProviderCapabilitiesV2,
                sessions: {
                  ...CodexProviderCapabilitiesV2.sessions,
                  supportsMultipleProviderThreadsPerSession: false,
                },
              },
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
          },
          {
            id: EventId.make("event:warm-reuse-child:run"),
            type: "run.created",
            threadId: childId,
            occurredAt: now,
            payload: {
              id: childRunId,
              threadId: childId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: ProviderThreadId.make("pt:warm-reuse-child"),
              userMessageId: MessageId.make("msg:warm-reuse-child-user"),
              rootNodeId: NodeId.make("node:warm-reuse-child-root"),
              activeAttemptId: null,
              status: "completed",
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make("event:warm-reuse-child:reply"),
            type: "message.updated",
            threadId: childId,
            runId: childRunId,
            occurredAt: now,
            payload: {
              id: MessageId.make("msg:warm-reuse-child-reply"),
              threadId: childId,
              runId: childRunId,
              nodeId: null,
              role: "assistant",
              text: "Ready for follow-up.",
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:warm-reuse-parent:subagent"),
            type: "subagent.updated",
            threadId: parentId,
            occurredAt: now,
            payload: {
              id: taskId,
              threadId: parentId,
              runId: parentRunId,
              parentNodeId: NodeId.make("node:warm-reuse-parent-root"),
              origin: "app_owned",
              createdBy: "agent",
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              providerThreadId: null,
              childThreadId: childId,
              nativeTaskRef: null,
              title: "Warm Reuse Child",
              prompt: "initial work",
              model: null,
              completionWake: "always",
              status: "running",
              result: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
        ],
      });

      yield* orchestrator.recoverDelegatedTask(childId, { completedRunId: childRunId });
      assert.equal((yield* orchestrator.getThreadProjection(childId)).providerSessions.length, 1);

      // Dispatch a follow-up message before TTL expires -> cancels the pending warm detach!
      yield* TestClock.adjust(Duration.seconds(5));
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("command:warm-reuse-followup"),
        threadId: childId,
        messageId: MessageId.make("msg:warm-reuse-followup"),
        text: "Follow up using the warm session.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      });

      // Even well past the original 10s TTL, the reused session remains attached!
      yield* TestClock.adjust(Duration.seconds(15));
      yield* Effect.yieldNow;
      assert.equal((yield* orchestrator.getThreadProjection(childId)).providerSessions.length, 1);
    }).pipe(Effect.provide(makeLayer({ delegateSessionWarmTtlMs: 10_000 }))),
);
