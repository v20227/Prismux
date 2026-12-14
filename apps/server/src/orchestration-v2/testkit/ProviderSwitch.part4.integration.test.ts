import { vi } from "vite-plus/test";
import { historyResponseItems } from "@prismux/provider-core/server/handoffBudget";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  type ChatAttachment,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  ProviderDriverKind,
} from "@prismux/core-contracts";
import { derivePendingBackgroundWork } from "@prismux/core-shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { CommandPolicyCapabilityUnsupportedError } from "../CommandPolicy.ts";
import {
  ClaudeAgentSdkQueryRunnerError,
  ClaudeAppendSystemPromptFileError,
  ClaudeBackgroundWorkBlocksQueryReplacementError,
  ClaudeProviderCapabilitiesV2,
} from "../Adapters/ClaudeAdapterV2.ts";
import {
  CodexProviderCapabilitiesV2,
  canReuseCodexContextUsage,
} from "../Adapters/CodexAdapterV2.ts";
import { AcpProviderCapabilitiesV2 } from "@prismux/provider-acp/server/adapter";
import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as LegacyV1ThreadImporter from "../legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EffectOutbox from "../EffectOutbox.ts";
import * as ProjectionReplay from "./ProjectionReplay.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../ProviderSessionManager.ts";
import { makeProviderFailure } from "@prismux/provider-core/server/failure";
import {
  CLAUDE_MODEL_SELECTION,
  CODEX_MODEL_SELECTION,
  GROK_MODEL_SELECTION,
} from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@prismux/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@prismux/provider-core/server/ProviderAdapter";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const threadId = ThreadId.make("thread:provider-switch");
const projectId = ProjectId.make("project:provider-switch");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const GROK_DRIVER = ProviderDriverKind.make("acp");

interface CapturedTurn {
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly text: string;
  readonly modelSelection: ModelSelection;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly nativeThreadId?: string | null;
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
}

function unimplemented(driver: ProviderDriverKind, detail: string) {
  return Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
}

function makeTestAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly modelSelection: ModelSelection;
  readonly responseByRunOrdinal: Readonly<Record<number, string>>;
  readonly responseByThreadId?: Readonly<Record<string, Readonly<Record<number, string>>>>;
  readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly injectedHistory?: Ref.Ref<ReadonlyArray<unknown>>;
  readonly failStartOnce?: Ref.Ref<boolean>;
  readonly refuseStarts?: Ref.Ref<number>;
  readonly refusalCause?: unknown;
  readonly failInjectionOnce?: Ref.Ref<boolean>;
  readonly nativeThreadGeneration?: Ref.Ref<number>;
  readonly failResume?: boolean;
  readonly failResumeOnce?: Ref.Ref<boolean>;
  readonly initialContextUsage?: OrchestrationV2ProviderThread["contextUsage"];
  readonly getModelContextWindow?: (selection: ModelSelection) => number | undefined;
  readonly canReuseContextUsage?: ProviderAdapter.ProviderAdapterV2SessionRuntime["canReuseContextUsage"];
  readonly tokenUsageByRunOrdinal?: Readonly<
    Record<number, Omit<OrchestrationV2ProviderTurnTokenUsage, "updatedAt">>
  >;
  readonly failure?: ReturnType<typeof makeProviderFailure>;
  readonly rejectedNativeThreads?: Ref.Ref<ReadonlySet<string>>;
  readonly failedRunOrdinals?: ReadonlySet<number>;
  readonly promptDroppedRunOrdinals?: ReadonlySet<number>;
  readonly brokenRunOrdinals?: ReadonlySet<number>;
  readonly interruptedRunOrdinals?: ReadonlySet<number>;
  readonly cancelledRunOrdinals?: ReadonlySet<number>;
  readonly holdRunOrdinal?: number;
  readonly pendingBackgroundWork?: Ref.Ref<boolean>;
  readonly subagentOnlyBackgroundWork?: boolean;
  readonly holdFirstTurn?: Deferred.Deferred<void>;
  readonly releaseFirstTurn?: Deferred.Deferred<void>;
  readonly holdOpenSession?: Deferred.Deferred<void>;
  /** A tool call the held turn reports running before it holds. */
  readonly heldRunningToolCall?: {
    readonly id: TurnItemId;
    readonly toolName: string;
  };
  readonly backgroundTasksEndWithProcess?: true;
  readonly backgroundWork?: Ref.Ref<boolean>;
  readonly closedSessions?: Ref.Ref<ReadonlyArray<string>>;
  /** Like ACP: opening resumes the initial native id, and forcing a new thread restarts the runtime. */
  readonly runtimeStarts?: Ref.Ref<ReadonlyArray<string>>;
  // ACP cannot truncate, so its rollback answers with a fresh, empty native session.
  readonly rollback?: "truncates" | "replaces_native_thread";
  readonly beforeForcedNativeThread?: Effect.Effect<void>;
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(input.capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        if (input.holdOpenSession !== undefined) yield* Deferred.await(input.holdOpenSession);
        const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        if (input.runtimeStarts !== undefined) {
          yield* Ref.update(input.runtimeStarts, (starts) => [
            ...starts,
            sessionInput.initialNativeThreadId ?? "new",
          ]);
        }
        if (input.closedSessions !== undefined) {
          const closedSessions = input.closedSessions;
          yield* Effect.addFinalizer(() =>
            Ref.update(closedSessions, (ids) => [...ids, sessionInput.providerSessionId]),
          );
        }
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: input.driver,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
          model: input.modelSelection.model,
          capabilities: input.capabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };

        const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
          instanceId: input.instanceId,
          driver: input.driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          events: Stream.fromPubSub(events),
          ...(input.backgroundTasksEndWithProcess === undefined
            ? {}
            : { backgroundTasksEndWithProcess: input.backgroundTasksEndWithProcess }),
          ...(input.pendingBackgroundWork === undefined
            ? {}
            : {
                hasPendingBackgroundWorkForThread: (_thread, options) =>
                  input.subagentOnlyBackgroundWork && options?.includeSubagents !== true
                    ? Effect.succeed(false)
                    : Ref.get(input.pendingBackgroundWork!),
              }),
          ...(input.getModelContextWindow === undefined
            ? {}
            : { getModelContextWindow: input.getModelContextWindow }),
          ...(input.canReuseContextUsage === undefined
            ? {}
            : { canReuseContextUsage: input.canReuseContextUsage }),
          ...(input.backgroundWork === undefined
            ? {}
            : {
                // Like Claude: native subagents are visible only to the session-wide
                // probe, never to the per-thread roster probe.
                hasPendingBackgroundWork: Ref.get(input.backgroundWork),
                hasPendingBackgroundWorkForThread: () => Effect.succeed(false),
              }),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              if (threadInput.forceNewNativeThread && input.runtimeStarts !== undefined) {
                yield* Ref.update(input.runtimeStarts, (starts) => [...starts, "replacement"]);
              }
              if (threadInput.forceNewNativeThread && input.beforeForcedNativeThread !== undefined)
                yield* input.beforeForcedNativeThread;
              const createdAt = yield* DateTime.now;
              const generation =
                input.nativeThreadGeneration === undefined
                  ? ""
                  : `:${yield* Ref.getAndUpdate(input.nativeThreadGeneration, (value) => value + 1)}`;
              const nativeThreadId = `${input.driver}:${threadInput.threadId}${generation}`;
              return {
                id: ProviderThreadId.make(`provider-thread:${nativeThreadId}`),
                driver: input.driver,
                providerInstanceId: input.instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: {
                  driver: input.driver,
                  nativeId: nativeThreadId,
                  strength: "strong",
                },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                contextUsage: input.initialContextUsage ?? null,
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) =>
            Effect.gen(function* () {
              if (
                (input.brokenRunOrdinals !== undefined && providerThread.status === "error") ||
                input.failResume ||
                (input.failResumeOnce !== undefined &&
                  (yield* Ref.getAndSet(input.failResumeOnce, false)))
              )
                return yield* unimplemented(input.driver, "simulated native resume failure");
              return providerThread;
            }),
          ...(input.injectedHistory === undefined
            ? {}
            : {
                injectHistory: (history: ProviderAdapter.ProviderAdapterV2HistoricalContext) =>
                  Ref.update(input.injectedHistory!, (current) => [
                    ...current,
                    ...historyResponseItems(history.messages, history.context),
                  ]).pipe(
                    Effect.andThen(
                      Effect.gen(function* () {
                        if (
                          input.failInjectionOnce !== undefined &&
                          (yield* Ref.getAndSet(input.failInjectionOnce, false))
                        )
                          return yield* unimplemented(
                            input.driver,
                            "lost injection acknowledgement",
                          );
                        return true;
                      }),
                    ),
                  ),
              }),
          compactThread: (turnInput) => runtime.startTurn(turnInput),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              if (
                input.failStartOnce !== undefined &&
                (yield* Ref.getAndSet(input.failStartOnce, false))
              )
                return yield* unimplemented(input.driver, "turn start failed after injection");
              if (
                input.refuseStarts !== undefined &&
                (yield* Ref.getAndUpdate(input.refuseStarts, (left) => Math.max(0, left - 1))) > 0
              )
                return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  runId: turnInput.runId,
                  cause:
                    input.refusalCause ?? new ClaudeBackgroundWorkBlocksQueryReplacementError(),
                });
              yield* Effect.yieldNow;
              yield* Ref.update(input.capturedTurns, (turns) => [
                ...turns,
                {
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  text: turnInput.message.text,
                  modelSelection: turnInput.modelSelection,
                  attachments: turnInput.message.attachments,
                  nativeThreadId: turnInput.providerThread.nativeThreadRef?.nativeId ?? null,
                  providerTurnOrdinal: turnInput.providerTurnOrdinal,
                  ...(turnInput.nativeThreadHasTurns === undefined
                    ? {}
                    : { nativeThreadHasTurns: turnInput.nativeThreadHasTurns }),
                },
              ]);
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}`,
              );
              if (
                turnInput.runOrdinal === (input.holdRunOrdinal ?? 1) &&
                input.holdFirstTurn !== undefined
              ) {
                if (input.heldRunningToolCall !== undefined) {
                  const startedAt = yield* DateTime.now;
                  yield* PubSub.publish(events, {
                    type: "provider_turn.updated",
                    driver: input.driver,
                    providerTurn: {
                      id: providerTurnId,
                      providerThreadId: turnInput.providerThread.id,
                      nodeId: turnInput.rootNodeId,
                      runAttemptId: turnInput.attemptId,
                      nativeTurnRef: null,
                      ordinal: turnInput.runOrdinal,
                      status: "running",
                      startedAt,
                      completedAt: null,
                    },
                  });
                  yield* PubSub.publish(events, {
                    type: "turn_item.updated",
                    driver: input.driver,
                    turnItem: {
                      id: input.heldRunningToolCall.id,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      nodeId: turnInput.rootNodeId,
                      providerThreadId: turnInput.providerThread.id,
                      providerTurnId,
                      nativeItemRef: null,
                      parentItemId: null,
                      ordinal: turnInput.runOrdinal * 100 + 1,
                      status: "running",
                      title: null,
                      startedAt,
                      completedAt: null,
                      updatedAt: startedAt,
                      type: "dynamic_tool",
                      toolName: input.heldRunningToolCall.toolName,
                      input: {},
                    },
                  });
                }
                yield* Deferred.succeed(input.holdFirstTurn, undefined);
                if (input.releaseFirstTurn === undefined) return;
                yield* Deferred.await(input.releaseFirstTurn);
              }
              const eventTime = yield* DateTime.now;
              const nativeThreadId = turnInput.providerThread.nativeThreadRef?.nativeId ?? "";
              if (
                input.rejectedNativeThreads &&
                input.failedRunOrdinals?.has(turnInput.runOrdinal)
              ) {
                yield* Ref.update(
                  input.rejectedNativeThreads,
                  (ids) => new Set([...ids, nativeThreadId]),
                );
              }
              const rejectedHistory =
                input.rejectedNativeThreads !== undefined &&
                (yield* Ref.get(input.rejectedNativeThreads)).has(nativeThreadId);
              const terminalStatus =
                input.failedRunOrdinals?.has(turnInput.runOrdinal) || rejectedHistory
                  ? "failed"
                  : input.interruptedRunOrdinals?.has(turnInput.runOrdinal)
                    ? "interrupted"
                    : input.cancelledRunOrdinals?.has(turnInput.runOrdinal)
                      ? "cancelled"
                      : "completed";
              const response =
                input.responseByThreadId?.[turnInput.threadId]?.[turnInput.runOrdinal] ??
                input.responseByRunOrdinal[turnInput.runOrdinal] ??
                `${input.driver} response for run ${turnInput.runOrdinal}`;
              const providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> = [
                {
                  type: "provider_turn.updated",
                  driver: input.driver,
                  providerTurn: {
                    id: providerTurnId,
                    providerThreadId: turnInput.providerThread.id,
                    nodeId: turnInput.rootNodeId,
                    runAttemptId: turnInput.attemptId,
                    nativeTurnRef: {
                      driver: input.driver,
                      nativeId: `native-turn:${turnInput.threadId}:${turnInput.runOrdinal}`,
                      strength: "strong",
                    },
                    ordinal: turnInput.runOrdinal,
                    status: terminalStatus,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    ...(input.promptDroppedRunOrdinals?.has(turnInput.runOrdinal)
                      ? { promptDropped: true as const }
                      : {}),
                  },
                },
                {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(
                      `turn-item:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: terminalStatus,
                    title: null,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    updatedAt: eventTime,
                    type: "assistant_message",
                    messageId: MessageId.make(
                      `message:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    text: rejectedHistory ? "" : response,
                    streaming: false,
                  },
                },
                {
                  type: "turn.terminal",
                  driver: input.driver,
                  providerThreadId: turnInput.providerThread.id,
                  providerTurnId,
                  runOrdinal: turnInput.runOrdinal,
                  ...(terminalStatus === "failed"
                    ? {
                        status: terminalStatus,
                        failureItemOrdinal: turnInput.runOrdinal * 100 + 2,
                        failure:
                          input.failure ??
                          makeProviderFailure({
                            message: "Simulated provider failure.",
                            code: "simulated_failure",
                            class: "provider_error",
                          }),
                      }
                    : { status: terminalStatus, failure: null }),
                  threadDisposition: input.brokenRunOrdinals?.has(turnInput.runOrdinal)
                    ? "broken"
                    : "reusable",
                  ...(input.promptDroppedRunOrdinals?.has(turnInput.runOrdinal)
                    ? { promptDropped: true as const }
                    : {}),
                },
              ];
              const reportedUsage = input.tokenUsageByRunOrdinal?.[turnInput.runOrdinal];
              const turnEvent = providerEvents[0];
              if (reportedUsage && turnEvent?.type === "provider_turn.updated") {
                yield* PubSub.publish(events, {
                  ...turnEvent,
                  providerTurn: {
                    ...turnEvent.providerTurn,
                    status: "running",
                    completedAt: null,
                    tokenUsage: { ...reportedUsage, updatedAt: DateTime.formatIso(eventTime) },
                  },
                });
              }
              if (input.brokenRunOrdinals?.has(turnInput.runOrdinal)) {
                yield* PubSub.publish(events, {
                  type: "provider_thread.updated",
                  driver: input.driver,
                  providerThread: {
                    ...turnInput.providerThread,
                    status: "error",
                    updatedAt: eventTime,
                  },
                });
              }
              for (const event of providerEvents) {
                yield* PubSub.publish(events, event);
              }
            }),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () =>
            unimplemented(input.driver, "readThreadSnapshot unused in provider switch test"),
          rollbackThread: ({ providerThread }) =>
            input.rollback === undefined
              ? unimplemented(input.driver, "rollbackThread unused in provider switch test")
              : Effect.succeed({
                  providerThread:
                    input.rollback === "truncates" || providerThread.nativeThreadRef === null
                      ? providerThread
                      : {
                          ...providerThread,
                          nativeThreadRef: {
                            ...providerThread.nativeThreadRef,
                            nativeId: `${providerThread.nativeThreadRef.nativeId}:after-rollback`,
                          },
                          nativeConversationHeadRef: null,
                        },
                  providerTurns: [],
                  messages: [],
                  runtimeRequests: [],
                }),
          forkThread: () =>
            unimplemented(input.driver, "forkThread unused in provider switch test"),
        };
        return runtime;
      }),
  };
}

const waitForIdle = Effect.fn("ProviderSwitchTest.waitForIdle")(function* (
  targetThreadId: ThreadId,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const isIdle = (projection: OrchestrationV2ThreadProjection) =>
    projection.runs.every(
      (run) => !["queued", "starting", "running", "waiting"].includes(run.status),
    );
  const afterSequence = yield* eventSink.latestSequence();
  const current = yield* orchestrator.getThreadProjection(targetThreadId);
  if (isIdle(current)) {
    return current;
  }
  // Projections commit with their events, so each later event is the only time to re-read.
  const [idle] = yield* eventSink.stream({ afterSequence }).pipe(
    Stream.mapEffect(() => orchestrator.getThreadProjection(targetThreadId)),
    Stream.filter(isIdle),
    Stream.take(1),
    Stream.runCollect,
  );
  if (idle === undefined) {
    return yield* Effect.die(
      new Error("Provider switch test event stream ended before the thread went idle"),
    );
  }
  return idle;
});

// Same tag as the adapter's unexported error raised when Claude never answers setMcpServers.
class ClaudeMcpRegistrationTimeoutError extends Schema.TaggedError<ClaudeMcpRegistrationTimeoutError>()(
  "ClaudeMcpRegistrationTimeoutError",
  {},
) {}

describe("orchestration v2 provider switching", () => {
  it.live(
    "starts a scheduled fresh run while the previous run's session still has background work",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("scheduled-fresh-background");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const backgroundWork = yield* Ref.make(false);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            closedSessions,
            backgroundWork,
            nativeThreadGeneration: yield* Ref.make(0),
          }),
        ]);
        const threadId = ThreadId.make("thread:scheduled-fresh-background");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          // The command ScheduledTaskService sends for a fresh-session schedule.
          const fire = (name: string) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`scheduled-task:scheduled-fresh-background:${name}`),
              threadId,
              messageId: MessageId.make(`message:scheduled-fresh-background:${name}`),
              scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-background"),
              text: `Scheduled ${name}`,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              freshContext: true,
              dispatchMode: { type: "queue_after_active" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:scheduled-fresh-background:create"),
            threadId,
            projectId: ProjectId.make("project:scheduled-fresh-background"),
            title: "Scheduled fresh session",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* fire("first");
          yield* worker.drain();
          yield* waitForIdle(threadId);
          // The first run left a background command running after its turn ended.
          yield* Ref.set(backgroundWork, true);
          yield* fire("second");
          yield* worker.drain();
          yield* waitForIdle(threadId);
          const turns = yield* Ref.get(capturedTurns);
          const turnFor = (name: string) =>
            turns.find((turn) => turn.text.endsWith(`Scheduled ${name}`));
          assert.isDefined(turnFor("second"));
          assert.notEqual(turnFor("second")!.nativeThreadId, turnFor("first")!.nativeThreadId);
          // Closing the busy session would end its background work.
          assert.deepEqual(yield* Ref.get(closedSessions), []);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "scheduled-fresh-background",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live("keeps the user's conversation after a scheduled fresh run in the same thread", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("scheduled-fresh-user-chat");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
          failedRunOrdinals: new Set([5]),
          brokenRunOrdinals: new Set([5]),
        }),
      ]);
      const threadId = ThreadId.make("thread:scheduled-fresh-user-chat");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const send = (name: string, scheduled: boolean) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:scheduled-fresh-user-chat:${name}`),
            threadId,
            messageId: MessageId.make(`message:scheduled-fresh-user-chat:${name}`),
            text: name,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
            ...(scheduled
              ? {
                  scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-user-chat"),
                  freshContext: true,
                }
              : {}),
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-user-chat:create"),
          threadId,
          projectId: ProjectId.make("project:scheduled-fresh-user-chat"),
          title: "User chat with a fresh-session schedule",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        const eventSink = yield* EventSink.EventSinkV2;
        for (const [name, scheduled] of [
          ["user-first", false],
          ["scheduled", true],
          ["user-second", false],
          ["compaction", false],
          ["scheduled-after-compaction", true],
          ["user-third", false],
          ["user-fourth", false],
        ] as const) {
          if (name === "compaction") {
            // The user's run compacts, so later dispatches no longer read the first scheduled run's message.
            const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
            const compactedAt = yield* DateTime.now;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("event:scheduled-fresh-user-chat:compaction"),
                  type: "turn-item.updated",
                  threadId,
                  runId: run.id,
                  nodeId: run.rootNodeId!,
                  occurredAt: compactedAt,
                  payload: {
                    id: TurnItemId.make("item:scheduled-fresh-user-chat:compaction"),
                    threadId,
                    runId: run.id,
                    nodeId: run.rootNodeId,
                    providerThreadId: null,
                    providerTurnId: null,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: 1_000,
                    status: "completed",
                    title: null,
                    startedAt: compactedAt,
                    completedAt: compactedAt,
                    updatedAt: compactedAt,
                    type: "compaction",
                    driver: CLAUDE_DRIVER,
                  },
                },
              ],
            });
            continue;
          }
          yield* send(name, scheduled);
          yield* worker.drain();
          yield* waitForIdle(threadId);
        }
        const turns = yield* Ref.get(capturedTurns);
        const turnFor = (name: string) => turns.find((turn) => turn.text.endsWith(name));
        assert.notEqual(
          turnFor("scheduled")!.nativeThreadId,
          turnFor("user-first")!.nativeThreadId,
        );
        // The scheduled run's fresh session must not replace the user's conversation.
        assert.equal(turnFor("user-second")!.nativeThreadId, turnFor("user-first")!.nativeThreadId);
        assert.equal(turnFor("user-third")!.nativeThreadId, turnFor("user-first")!.nativeThreadId);
        // The user's session broke; recovery reads the whole thread, so scheduled runs do not cut it.
        const recovered = turnFor("user-fourth")!;
        assert.equal(recovered.providerThreadId, turnFor("user-first")!.providerThreadId);
        assert.notEqual(recovered.nativeThreadId, turnFor("user-first")!.nativeThreadId);
        assert.include(recovered.text, "user-first");
        assert.include(recovered.text, "user-third");
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const recoveredRun = projection.runs.find(
          (run) => run.userMessageId === "message:scheduled-fresh-user-chat:user-fourth",
        )!;
        assert.equal(
          projection.contextHandoffs.find((handoff) => handoff.targetRunId === recoveredRun.id)!
            .coveredRunOrdinals.from,
          1,
        );
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "scheduled-fresh-user-chat",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  it.live(
    "keeps the post-clear conversation when the pre-clear session's background task settles",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("fresh-context-old-session-wake");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const backgroundWork = yield* Ref.make(false);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            backgroundWork,
            nativeThreadGeneration: yield* Ref.make(0),
            holdFirstTurn: started,
            releaseFirstTurn: release,
          }),
        ]);
        const threadId = ThreadId.make("thread:fresh-context-old-session-wake");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const dispatch = (name: string, freshContext = false) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:fresh-context-old-session-wake:${name}`),
              threadId,
              messageId: MessageId.make(`message:fresh-context-old-session-wake:${name}`),
              text: name,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "queue_after_active" },
              ...(freshContext ? { freshContext: true } : {}),
            });
          const send = (name: string) =>
            Effect.gen(function* () {
              yield* dispatch(name);
              yield* worker.drain();
              yield* waitForIdle(threadId);
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:fresh-context-old-session-wake:create"),
            threadId,
            projectId: ProjectId.make("project:fresh-context-old-session-wake"),
            title: "Fresh context with an old session's background task",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* dispatch("before-clear");
          yield* Deferred.await(started);
          // Queued behind a running turn, the fresh run starts without waiting for its background work.
          yield* dispatch("after-clear", true);
          // The turn ends with a run_in_background command still running in its session.
          yield* Ref.set(backgroundWork, true);
          yield* Deferred.succeed(release, undefined);
          yield* worker.drain();
          yield* waitForIdle(threadId);
          yield* send("after-clear-reply");
          const turns = () => Ref.get(capturedTurns);
          const turnFor = (all: ReadonlyArray<CapturedTurn>, name: string) =>
            all.find((turn) => turn.text.endsWith(name))!;
          const oldProviderThreadId = turnFor(yield* turns(), "before-clear").providerThreadId;
          assert.notEqual(
            turnFor(yield* turns(), "after-clear").providerThreadId,
            oldProviderThreadId,
          );
          assert.equal(
            turnFor(yield* turns(), "after-clear-reply").nativeThreadId,
            turnFor(yield* turns(), "after-clear").nativeThreadId,
          );
          // The old Claude session reports its background task settled, as on task_notification.
          const oldProviderThread = (yield* orchestrator.getThreadProjection(
            threadId,
          )).providerThreads.find((providerThread) => providerThread.id === oldProviderThreadId)!;
          const settledAt = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:fresh-context-old-session-wake:old-session-settled"),
                type: "provider-thread.updated",
                threadId,
                occurredAt: settledAt,
                payload: { ...oldProviderThread, pendingBackgroundTasks: [], updatedAt: settledAt },
              },
            ],
          });
          yield* send("next-user-message");
          const all = yield* turns();
          assert.equal(
            turnFor(all, "next-user-message").nativeThreadId,
            turnFor(all, "after-clear").nativeThreadId,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "fresh-context-old-session-wake",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live("keeps the thread a queued fresh run reserved for that run", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("fresh-context-reserved");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
          holdFirstTurn: started,
          releaseFirstTurn: release,
          holdRunOrdinal: 2,
        }),
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
        }),
      ]);
      const reservedThreadId = ThreadId.make("thread:fresh-context-reserved");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const send = (
          name: string,
          modelSelection: ModelSelection,
          options: { readonly freshContext?: boolean } = {},
        ) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fresh-context-reserved:${name}`),
            threadId: reservedThreadId,
            messageId: MessageId.make(`message:fresh-context-reserved:${name}`),
            text: `Prompt ${name}`,
            attachments: [],
            modelSelection,
            ...options,
            dispatchMode: { type: "queue_after_active" },
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:fresh-context-reserved:create"),
          threadId: reservedThreadId,
          projectId: ProjectId.make("project:fresh-context-reserved"),
          title: "Fresh context reserved",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* send("zero", CODEX_MODEL_SELECTION);
        yield* worker.drain();
        yield* waitForIdle(reservedThreadId);
        yield* send("alpha", CLAUDE_MODEL_SELECTION);
        yield* Deferred.await(started);
        yield* worker.drain();
        // Queued while no fresh run has started: gamma binds to zero's Codex thread, and
        // delta reserves its own. Once beta starts, gamma must not take delta's thread.
        yield* send("beta", CLAUDE_MODEL_SELECTION, { freshContext: true });
        yield* send("gamma", CODEX_MODEL_SELECTION);
        yield* send("delta", CODEX_MODEL_SELECTION, { freshContext: true });
        yield* Deferred.succeed(release, undefined);
        yield* worker.drain();
        yield* waitForIdle(reservedThreadId);
        yield* worker.drain();
        const turns = yield* Ref.get(capturedTurns);
        const turnFor = (name: string) =>
          turns.find((turn) => turn.text.endsWith(`Prompt ${name}`))!;

        assert.notEqual(turnFor("gamma").providerThreadId, turnFor("zero").providerThreadId);
        assert.notEqual(turnFor("delta").providerThreadId, turnFor("gamma").providerThreadId);
        assert.notEqual(turnFor("delta").nativeThreadId, turnFor("gamma").nativeThreadId);
        assert.equal(turnFor("delta").text, "Prompt delta");
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "fresh-context-reserved",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  // regression: #21314 a queued PR update must follow the provider that took over the thread
  it.live.each([
    ["automatic", "Claude"],
    ["queue.resume", "compatible Codex"],
    ["queue.resume", "broken compatible Codex"],
  ] as const)(
    "delivers a queued PR update on the current provider through %s (%s)",
    ([delivery, target]) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`pr-wake-${delivery}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const compatible = target !== "Claude";
        const broken = target === "broken compatible Codex";
        const generation = yield* Ref.make(0);
        const selection = {
          ...(compatible
            ? { ...CODEX_MODEL_SELECTION, instanceId: ProviderInstanceId.make("codex-alternate") }
            : CLAUDE_MODEL_SELECTION),
          options: [{ id: "reasoningEffort", value: "low" }],
        };
        const targetCapabilities = compatible
          ? {
              ...CodexProviderCapabilitiesV2,
              context: {
                ...CodexProviderCapabilitiesV2.context,
                canConsumeHandoffSummaries: broken,
              },
            }
          : ClaudeProviderCapabilitiesV2;
        const adapters = [
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            holdFirstTurn: started,
            releaseFirstTurn: release,
            failedRunOrdinals: new Set([1]),
            ...(broken
              ? { brokenRunOrdinals: new Set([1]), nativeThreadGeneration: generation }
              : {}),
            failure: makeProviderFailure({
              message: "Usage limit reached",
              class: "usage_limit",
              code: "usage_limit",
            }),
          }),
          makeTestAdapter({
            instanceId: selection.instanceId,
            driver: compatible ? CODEX_DRIVER : CLAUDE_DRIVER,
            capabilities: targetCapabilities,
            modelSelection: selection,
            responseByRunOrdinal: {},
            capturedTurns,
            ...(broken
              ? { brokenRunOrdinals: new Set<number>(), nativeThreadGeneration: generation }
              : {}),
          }),
        ];
        const layerRegistry = compatible
          ? Layer.succeed(
              ProviderAdapterRegistry.ProviderAdapterRegistryV2,
              ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
                get: (instanceId) => {
                  const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
                  return adapter === undefined
                    ? Effect.fail(
                        new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
                          instanceId,
                        }),
                      )
                    : Effect.succeed(adapter);
                },
                list: () => Effect.succeed(adapters.map((adapter) => adapter.instanceId)),
                getMetadata: (instanceId) =>
                  Effect.succeed({
                    driver: CODEX_DRIVER,
                    continuationKey: "codex:shared-native-account-history",
                    enabled: true,
                    capabilities:
                      instanceId === selection.instanceId
                        ? targetCapabilities
                        : CodexProviderCapabilitiesV2,
                  }),
              }),
            )
          : ProviderAdapterRegistry.layerFromAdapters(adapters);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const dispatch = (text: string, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(text),
              messageId: MessageId.make(text),
              threadId,
              text,
              modelSelection,
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              dispatchMode: { type: "start_immediately" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "PR wake",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* dispatch("Original work", CODEX_MODEL_SELECTION);
          yield* Deferred.await(started);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("wake"),
            messageId: MessageId.make("wake"),
            threadId,
            text: "Review the new PR comments",
            attachments: [],
            createdBy: "agent",
            creationSource: "server",
            dispatchMode: { type: "queue_after_active" },
            notification: {
              source: { kind: "monitor" },
              outcome: "updated",
              summary: "New PR comments",
            },
          });
          const [active, wake] = (yield* orchestrator.getThreadProjection(threadId)).runs;
          assert.isDefined(active);
          assert.isDefined(wake);
          assert.equal(wake.status, "queued");
          yield* Deferred.succeed(release, undefined);
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.runId === active.id &&
                event.payload.status === "failed",
            ),
            Stream.runHead,
          );
          yield* worker.drain();

          if (delivery === "automatic") {
            yield* dispatch("Take over the work", selection);
          } else {
            yield* orchestrator.dispatch({
              type: "thread.model-selection.set",
              commandId: CommandId.make("select"),
              threadId,
              modelSelection: selection,
            });
            yield* orchestrator.dispatch({
              type: "queue.resume",
              commandId: CommandId.make("resume"),
              threadId,
            });
          }
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.runId === wake.id &&
                (event.payload.status === "completed" || event.payload.status === "failed"),
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          const after = yield* orchestrator.getThreadProjection(threadId);
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, delivery === "automatic" ? 3 : 2);
          const executed = turns.at(-1)!;
          assert.equal(executed.driver, compatible ? CODEX_DRIVER : CLAUDE_DRIVER);
          assert.include(executed.text, "Review the new PR comments");
          assert.deepEqual(executed.modelSelection, selection);
          assert.deepEqual(after.thread.modelSelection, selection);
          const delivered = after.runs.find((run) => run.id === wake.id)!;
          assert.equal(delivered.status, "completed");
          assert.deepEqual(delivered.modelSelection, selection);
          assert.equal(delivered.providerInstanceId, selection.instanceId);
          assert.equal(delivered.providerThreadId, executed.providerThreadId);
          assert.equal(after.thread.activeProviderThreadId, delivered.providerThreadId);
          if (delivery === "automatic") {
            assert.equal(executed.providerThreadId, turns[1]!.providerThreadId);
            assert.equal(executed.nativeThreadId, turns[1]!.nativeThreadId);
          }
          if (broken) {
            assert.notEqual(executed.nativeThreadId, turns[0]!.nativeThreadId);
            assert.isFalse(executed.nativeThreadHasTurns);
            assert.include(executed.text, "Original work");
          }
          if (compatible && !broken) {
            assert.equal(executed.nativeThreadId, turns[0]!.nativeThreadId);
            assert.isEmpty(after.contextHandoffs);
          }
          assert.equal(
            after.providerThreads.find((entry) => entry.id === delivered.providerThreadId)
              ?.providerInstanceId,
            selection.instanceId,
          );
          assert.equal(
            after.turnItems.find(
              (entry) => entry.type === "notification" && entry.runId === wake.id,
            )?.providerThreadId,
            delivered.providerThreadId,
          );
          const attempt = after.attempts.find((entry) => entry.id === delivered.activeAttemptId);
          const root = after.nodes.find((entry) => entry.id === delivered.rootNodeId);
          assert.equal(attempt?.providerInstanceId, selection.instanceId);
          assert.equal(attempt?.providerThreadId, delivered.providerThreadId);
          assert.equal(root?.providerThreadId, delivered.providerThreadId);
          assert.equal(
            after.checkpointScopes.find((entry) => entry.id === root?.checkpointScopeId)
              ?.providerThreadId,
            delivered.providerThreadId,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: `pr-wake-${delivery}`, runtimePolicyOverride: { cwd } },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live("fails an unsupported queued handoff and advances to the next queued provider", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("queued-handoff-rejection");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const started = yield* Deferred.make<void>();
      const rejectedThreadId = ThreadId.make("thread:queued-handoff-rejection");
      const rejectedMessageId = MessageId.make("message:queued-handoff-rejection:claude");
      const unsupportedClaudeCapabilities = {
        ...ClaudeProviderCapabilitiesV2,
        context: {
          ...ClaudeProviderCapabilitiesV2.context,
          canConsumeHandoffSummaries: false,
        },
      };
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: { 3: "Later Codex queued turn complete" },
          capturedTurns,
          holdFirstTurn: started,
        }),
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: unsupportedClaudeCapabilities,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
        }),
      ]);
      const projection = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-handoff-rejection:create"),
          threadId: rejectedThreadId,
          projectId: ProjectId.make("project:queued-handoff-rejection"),
          title: "Queued handoff rejection",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-handoff-rejection:first"),
          threadId: rejectedThreadId,
          messageId: MessageId.make("message:queued-handoff-rejection:first"),
          text: "First Codex turn",
          attachments: [],
          modelSelection: CODEX_MODEL_SELECTION,
          dispatchMode: { type: "start_immediately" },
        });
        yield* Deferred.await(started);
        const active = yield* orchestrator.getThreadProjection(rejectedThreadId);
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:queued-handoff-rejection:existing-item"),
              type: "turn-item.updated",
              threadId: rejectedThreadId,
              runId: active.runs[0]!.id,
              nodeId: active.runs[0]!.rootNodeId!,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("turn-item:queued-handoff-rejection:existing-item"),
                threadId: rejectedThreadId,
                runId: active.runs[0]!.id,
                nodeId: active.runs[0]!.rootNodeId!,
                providerThreadId: active.runs[0]!.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 150,
                status: "completed",
                title: null,
                inputIntent: "turn_start",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "user_message",
                messageId: rejectedMessageId,
                text: "Unsupported Claude turn",
                attachments: [],
                createdBy: "user",
                creationSource: "web",
              },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-handoff-rejection:claude"),
          threadId: rejectedThreadId,
          messageId: rejectedMessageId,
          text: "Unsupported Claude turn",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-handoff-rejection:later"),
          threadId: rejectedThreadId,
          messageId: MessageId.make("message:queued-handoff-rejection:later"),
          text: "Later Codex turn",
          attachments: [],
          modelSelection: CODEX_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        const queued = yield* orchestrator.getThreadProjection(rejectedThreadId);
        assert.deepEqual(
          queued.runs.map((run) => run.status),
          ["running", "queued", "queued"],
        );
        const queuedItem = queued.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === rejectedMessageId,
        );
        assert.equal(queuedItem?.runId, queued.runs[1]?.id);
        assert.equal(queuedItem?.providerThreadId, queued.runs[1]?.providerThreadId);
        assert.equal(queuedItem?.status, "pending");
        assert.isNull(queuedItem?.startedAt);
        assert.isNull(queuedItem?.completedAt);
        assert.isFalse(queued.visibleTurnItems.some((row) => row.item.id === queuedItem?.id));
        const queuedSequence = yield* eventSink.latestSequence({ threadId: rejectedThreadId });
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:queued-handoff-rejection:first-complete"),
              type: "run.updated",
              threadId: rejectedThreadId,
              runId: queued.runs[0]!.id,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
            },
          ],
        });
        yield* orchestrator.resumeQueuedRuns;
        yield* orchestrator.streamStoredEvents.pipe(
          Stream.filter(
            (event) =>
              event.event.type === "run.updated" &&
              event.event.runId === queued.runs[2]?.id &&
              event.event.payload.status === "completed",
          ),
          Stream.runHead,
        );
        yield* worker.drain();
        // Clients whose bounded snapshot omitted the hidden queued item must
        // receive it while the run is still queued, before it fails.
        const throughSequence = yield* eventSink.latestSequence({ threadId: rejectedThreadId });
        const failureEvents = yield* eventSink
          .stream({ threadId: rejectedThreadId, afterSequence: queuedSequence })
          .pipe(
            Stream.takeUntil((stored) => stored.sequence === throughSequence),
            Stream.map(({ event }) => event),
            Stream.filter((event) => event.runId === queued.runs[1]!.id),
            Stream.runCollect,
          );
        const republished = failureEvents.findIndex(
          (event) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "user_message" &&
            event.payload.messageId === rejectedMessageId,
        );
        assert.isAtLeast(republished, 0);
        const restored = failureEvents[republished];
        assert.equal(restored?.type, "turn-item.updated");
        if (restored?.type === "turn-item.updated") {
          assert.deepEqual(restored.payload, {
            ...queuedItem,
            // Its run is now the second one, so it moves into that run's positions.
            ordinal: 2_000_001,
            status: "failed",
            completedAt: restored.occurredAt,
            updatedAt: restored.occurredAt,
          });
        }
        assert.isBelow(
          republished,
          failureEvents.findIndex(
            (event) => event.type === "run.updated" && event.payload.status === "failed",
          ),
        );
        return yield* orchestrator.getThreadProjection(rejectedThreadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "queued-handoff-rejection",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
      assert.deepEqual(
        projection.runs.map((run) => run.status),
        ["completed", "failed", "completed"],
      );
      assert.equal(projection.runs[1]?.queuePosition, null);
      assert.equal(
        projection.attempts.find((attempt) => attempt.runId === projection.runs[1]?.id)?.status,
        "failed",
      );
      assert.equal(
        projection.nodes.find((node) => node.runId === projection.runs[1]?.id)?.status,
        "failed",
      );
      assert.equal(projection.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
      assert.lengthOf(projection.contextHandoffs, 1);
      assert.include((yield* Ref.get(capturedTurns)).at(-1)!.text, "Unsupported Claude turn");
      const failureItem = projection.turnItems.find(
        (item) => item.type === "error" && item.runId === projection.runs[1]?.id,
      );
      assert.equal(
        failureItem?.type === "error" ? failureItem.failure.code : null,
        "context_handoff_unsupported",
      );
      assert.isBelow(
        projection.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === rejectedMessageId,
        )!.ordinal,
        failureItem!.ordinal,
      );
      assert.isTrue(
        projection.visibleTurnItems.some(
          ({ item }) => item.type === "user_message" && item.messageId === rejectedMessageId,
        ),
      );
      assert.deepEqual(
        (yield* Ref.get(capturedTurns)).map((turn) => turn.driver),
        [CODEX_DRIVER, CODEX_DRIVER],
      );
    }),
  );

  const importedFailureScenario = (queueBeforeFailure: boolean) =>
    Effect.scoped(
      Effect.gen(function* () {
        const importedThreadId = ThreadId.make("thread:provider-switch:legacy-import");
        const importedProjectId = ProjectId.make("project:provider-switch:legacy-import");
        const failedPrompt = "This first provider attempt should fail.";
        const recoveryPrompt = "What was the imported release marker?";
        const cwd = yield* checkpointWorkspace("provider-switch-legacy-import");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const firstTurnStarted = yield* Deferred.make<void>();
        const releaseFirstTurn = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("codex"),
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            failedRunOrdinals: new Set([1]),
            ...(queueBeforeFailure ? { holdFirstTurn: firstTurnStarted, releaseFirstTurn } : {}),
          }),
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "The imported release marker is violet." },
            capturedTurns,
          }),
        ]);
        const layerDatabase = SqlitePersistence.layerMemory;
        const layerEventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(layerDatabase));
        const layerProjectionStoreProvided = ProjectionStore.layer.pipe(
          Layer.provideMerge(layerDatabase),
        );
        const layerStoresProvided = Layer.mergeAll(
          layerDatabase,
          layerEventStoreProvided,
          layerProjectionStoreProvided,
        );
        const layerEventSinkProvided = EventSink.layer.pipe(Layer.provide(layerStoresProvided));
        const layerImporterProvided = LegacyV1ThreadImporter.layer.pipe(
          Layer.provide(Layer.mergeAll(layerStoresProvided, layerEventSinkProvided)),
        );
        const layerMaintenanceProvided = ProjectionReplay.layer.pipe(
          Layer.provide(layerStoresProvided),
        );
        const layerOrchestratorProvided = ProviderReplayHarness.layerWithRegistry(
          {
            name: "provider-switch-legacy-import",
            runtimePolicyOverride: {
              cwd,
              approvalPolicy: "never",
              sandboxPolicy: {
                type: "readOnly",
                access: { type: "fullAccess" },
                networkAccess: false,
              },
            },
          },
          layerRegistry,
          { databaseLayer: layerDatabase },
        );
        const layerTest = Layer.mergeAll(
          layerStoresProvided,
          layerImporterProvided,
          layerMaintenanceProvided,
          layerOrchestratorProvided,
        );

        const projection = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
          const maintenance = yield* ProjectionReplay.ProjectionReplay;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;

          yield* sql`
        INSERT INTO projection_projects (
          project_id,
          title,
          workspace_root,
          default_model_selection_json,
          scripts_json,
          created_at,
          updated_at,
          deleted_at
        ) VALUES (
          ${importedProjectId},
          'Imported provider switch project',
          ${cwd},
          '{"instanceId":"codex","model":"gpt-5.4"}',
          '[]',
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
          NULL
        )
      `;
          yield* sql`
        INSERT INTO projection_threads (
          thread_id,
          project_id,
          title,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          branch,
          worktree_path,
          latest_turn_id,
          created_at,
          updated_at,
          archived_at,
          settled_override,
          settled_at,
          deleted_at
        ) VALUES (
          ${importedThreadId},
          ${importedProjectId},
          'Imported provider switch thread',
          '{"instanceId":"codex","model":"gpt-5.4"}',
          'full-access',
          'default',
          'main',
          ${cwd},
          NULL,
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
          NULL,
          NULL,
          NULL,
          NULL
        )
      `;
          yield* sql`
        INSERT INTO projection_thread_messages (
          message_id,
          thread_id,
          turn_id,
          role,
          text,
          attachments_json,
          is_streaming,
          created_at,
          updated_at
        ) VALUES
          (
            'message:provider-switch:legacy-import:user',
            ${importedThreadId},
            NULL,
            'user',
            'Remember that the imported release marker is violet.',
            '[]',
            0,
            '2026-01-01T01:00:00.000Z',
            '2026-01-01T01:00:00.000Z'
          ),
          (
            'message:provider-switch:legacy-import:assistant',
            ${importedThreadId},
            NULL,
            'assistant',
            'I will remember violet.',
            '[]',
            0,
            '2026-01-01T01:01:00.000Z',
            '2026-01-01T01:01:00.000Z'
          )
      `;

          yield* importer.reconcileShells;
          yield* maintenance.rebuild;
          yield* importer.ensureTranscript(importedThreadId);

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:legacy-import:failed"),
            threadId: importedThreadId,
            messageId: MessageId.make("message:provider-switch:legacy-import:failed"),
            text: failedPrompt,
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          if (queueBeforeFailure) {
            yield* Deferred.await(firstTurnStarted);
          } else {
            yield* waitForIdle(importedThreadId);
          }
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:legacy-import:recovery"),
            threadId: importedThreadId,
            messageId: MessageId.make("message:provider-switch:legacy-import:recovery"),
            text: recoveryPrompt,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: {
              type: queueBeforeFailure ? "queue_after_active" : "start_immediately",
            },
          });
          if (queueBeforeFailure) {
            const queued = yield* orchestrator.getThreadProjection(importedThreadId);
            assert.deepEqual(
              queued.runs.map((run) => run.status),
              ["running", "queued"],
            );
            assert.deepEqual(
              queued.contextHandoffs.map((handoff) => handoff.targetRunId),
              [queued.runs[0]?.id],
            );
            yield* Deferred.succeed(releaseFirstTurn, undefined);
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                (event) =>
                  event.event.type === "run.updated" &&
                  event.event.runId === queued.runs[1]?.id &&
                  event.event.payload.status === "completed",
              ),
              Stream.runHead,
            );
            yield* worker.drain();
          } else {
            yield* waitForIdle(importedThreadId);
          }
          const beforeRebuild = yield* orchestrator.getThreadProjection(importedThreadId);
          for (const attempt of beforeRebuild.attempts) {
            const nativeId = beforeRebuild.providerThreads.find(
              (thread) => thread.id === attempt.providerThreadId,
            )?.nativeThreadRef?.nativeId;
            assert.isDefined(nativeId);
            assert.equal(attempt.nativeThreadId, nativeId);
          }
          yield* maintenance.rebuild;
          const rebuilt = yield* orchestrator.getThreadProjection(importedThreadId);
          assert.deepEqual(rebuilt.attempts, beforeRebuild.attempts);
          return rebuilt;
        }).pipe(Effect.provide(layerTest));

        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            ["codex", "failed"],
            ["claudeAgent", "completed"],
          ],
        );
        assert.sameDeepMembers(
          projection.contextHandoffs.map((handoff) => [
            handoff.targetRunId,
            handoff.strategy,
            handoff.status,
          ]),
          [
            [projection.runs[0]?.id, "manual_context", "ready"],
            [projection.runs[1]?.id, "manual_context", "ready"],
            [projection.runs[1]?.id, "full_thread_summary", "ready"],
          ],
        );
        const recoveryHandoff = projection.contextHandoffs.find(
          (handoff) => handoff.id === projection.runs[1]?.contextHandoffId,
        );
        assert.equal(recoveryHandoff?.strategy, "full_thread_summary");
        assert.include(recoveryHandoff?.summaryText ?? "", failedPrompt);
        if (queueBeforeFailure) {
          const handoffItem = projection.turnItems.find(
            (item) => item.type === "handoff" && item.runId === projection.runs[1]?.id,
          );
          assert.equal(
            handoffItem?.type === "handoff" ? handoffItem.contextHandoffId : null,
            recoveryHandoff?.id,
          );
        }
        assert.include(turns[1]?.text ?? "", "Context handoff (manual_context):");
        assert.include(turns[1]?.text ?? "", "imported release marker is violet");
        assert.include(turns[1]?.text ?? "", "I will remember violet.");
        assert.include(turns[1]?.text ?? "", recoveryPrompt);
        assert.include(turns[1]?.text ?? "", failedPrompt);
      }),
    );
  it.live(
    "reissues imported v1 context when a queued provider starts after the first provider fails",
    () => importedFailureScenario(true),
  );

  it.live.each([
    "immediately",
    "behind a running turn",
    "after a cancelled queued switch",
  ] as const)(
    "hands a portable fork's inherited conversation to a provider switched %s",
    (variant) =>
      Effect.gen(function* () {
        const queued = variant !== "immediately";
        const cancelled = variant === "after a cancelled queued switch";
        const key = cancelled ? "cancelled" : queued ? "queued" : "immediate";
        const cwd = yield* checkpointWorkspace(`fork-switch-history-${key}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "The release marker is violet." },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            ...(queued ? { holdFirstTurn: started, releaseFirstTurn: release } : {}),
          }),
        ]);
        const sourceThreadId = ThreadId.make(`thread:fork-switch-history:${key}:source`);
        const forkThreadId = ThreadId.make(`thread:fork-switch-history:${key}:fork`);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (threadId: ThreadId, name: string, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:fork-switch-history:${key}:${name}`),
              threadId,
              messageId: MessageId.make(`message:fork-switch-history:${key}:${name}`),
              text: `Prompt ${name}`,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
          const settle = (threadId: ThreadId) =>
            worker.drain().pipe(
              Effect.andThen(waitForIdle(threadId)),
              Effect.tap(() => worker.drain()),
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fork-switch-history:${key}:create`),
            threadId: sourceThreadId,
            projectId,
            title: "Fork switch history",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* send(sourceThreadId, "source", CODEX_MODEL_SELECTION);
          const source = yield* settle(sourceThreadId);
          yield* orchestrator.dispatch({
            type: "thread.fork",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fork-switch-history:${key}:fork`),
            sourceThreadId,
            targetThreadId: forkThreadId,
            sourcePoint: { type: "run", runId: source.runs[0]!.id },
            title: "Fork",
          });
          // A first turn on another provider resolves the fork through portable context.
          yield* send(forkThreadId, "fork-claude", CLAUDE_MODEL_SELECTION);
          if (queued) {
            yield* Deferred.await(started);
            yield* worker.drain();
            yield* send(
              forkThreadId,
              cancelled ? "fork-codex-cancelled" : "fork-codex",
              CODEX_MODEL_SELECTION,
            );
            if (cancelled) {
              // The cancelled run leaves its reserved Codex row behind without a native thread.
              const pending = (yield* orchestrator.getThreadProjection(forkThreadId)).runs.at(-1)!;
              yield* orchestrator.dispatch({
                type: "queued-run.cancel",
                commandId: CommandId.make(`command:fork-switch-history:${key}:cancel`),
                threadId: forkThreadId,
                runId: pending.id,
              });
            }
            yield* Deferred.succeed(release, undefined);
            if (cancelled) {
              yield* settle(forkThreadId);
              yield* send(forkThreadId, "fork-codex", CODEX_MODEL_SELECTION);
            }
          } else {
            yield* settle(forkThreadId);
            yield* send(forkThreadId, "fork-codex", CODEX_MODEL_SELECTION);
          }
          yield* settle(forkThreadId);
          yield* send(forkThreadId, "fork-claude-again", CLAUDE_MODEL_SELECTION);
          yield* settle(forkThreadId);

          const turns = yield* Ref.get(capturedTurns);
          const turnFor = (name: string) =>
            turns.find((turn) => turn.text.endsWith(`Prompt ${name}`))!.text;
          const switched = turnFor("fork-codex");
          // The switched provider gets the conversation the fork shows, oldest first.
          assert.include(switched, "Prompt source");
          const positions = ["Prompt source", "release marker is violet", "Prompt fork-claude"].map(
            (text) => switched.indexOf(text),
          );
          assert.deepEqual(
            positions,
            positions.toSorted((a, b) => a - b),
          );
          // Claude already saw the inherited rows, so its return only carries the Codex run.
          const returned = turnFor("fork-claude-again");
          assert.include(returned, "Prompt fork-codex");
          assert.notInclude(returned, "Prompt source");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `fork-switch-history-${key}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.effect.each([
    "same-provider-retry",
    "cancelled-dropped",
    "switch-away-and-return",
    "persisted-failure",
  ] as const)("handles an inline context handoff after a failed returning turn (%s)", (variant) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`dropped-handoff-${variant}`);
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const dropped = variant !== "persisted-failure";
      const cancelled = variant === "cancelled-dropped";
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {
            1: "Morning Codex summary.",
            3: "",
            4: "Recovered Codex answer.",
            5: "Recovered Codex after round-trip.",
          },
          capturedTurns,
          ...(cancelled
            ? { cancelledRunOrdinals: new Set([3]) }
            : { failedRunOrdinals: new Set([3]) }),
          ...(dropped ? { promptDroppedRunOrdinals: new Set([3]) } : {}),
        }),
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {
            2: "Afternoon Claude shipped b63 live draft.",
            4: "Extra Claude turn after dropped handoff.",
          },
          capturedTurns,
        }),
      ]);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const testThreadId = ThreadId.make(`thread:dropped-handoff:${variant}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:dropped-handoff:${variant}:create`),
          threadId: testThreadId,
          projectId,
          title: `Dropped handoff ${variant}`,
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        let step = 0;
        const send = (text: string, modelSelection: ModelSelection) =>
          Effect.gen(function* () {
            step += 1;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:dropped-handoff:${variant}:msg-${step}`),
              threadId: testThreadId,
              messageId: MessageId.make(`message:dropped-handoff:${variant}:${step}`),
              text,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            yield* waitForIdle(testThreadId);
            yield* worker.drain();
            return yield* orchestrator.getThreadProjection(testThreadId);
          });

        // Run 1: establish native session on Codex.
        yield* send("Morning task", CODEX_MODEL_SELECTION);
        // Run 2: switch to Claude and do real work.
        yield* send("Build live draft b63", CLAUDE_MODEL_SELECTION);
        // Run 3: switch back to Codex (delta handoff covering run 2); fails.
        const afterRun3 = yield* send("Resume after failure", CODEX_MODEL_SELECTION);
        const run3 = afterRun3.runs.find((run) => run.ordinal === 3)!;
        assert.equal(run3.status, cancelled ? "cancelled" : "failed");
        const run3Handoff = afterRun3.contextHandoffs.find(
          (handoff) => handoff.targetRunId === run3.id,
        );
        assert.isDefined(run3Handoff);
        assert.deepEqual(run3Handoff?.coveredRunOrdinals, { from: 2, to: 2 });

        if (dropped) {
          assert.isUndefined(
            run3Handoff?.delivery,
            "dropping the failed prompt must clear inline handoff delivery",
          );
          const run3Turn = afterRun3.providerTurns.find(
            (turn) => turn.runAttemptId === run3.activeAttemptId,
          );
          assert.equal(run3Turn?.promptDropped, true);
        } else {
          assert.equal(run3Handoff?.delivery?.status, "inline");
        }

        if (variant === "same-provider-retry" || variant === "cancelled-dropped") {
          // Run 4: stay on Codex; must re-deliver run 2's handoff.
          const afterRun4 = yield* send("Resume", CODEX_MODEL_SELECTION);
          const turns = yield* Ref.get(capturedTurns);
          const run4Turn = turns.at(-1)!;
          assert.include(run4Turn.text, "Afternoon Claude shipped b63 live draft.");
          assert.include(run4Turn.text, "Resume after failure");
          assert.include(run4Turn.text, "User message:\nResume");
          const updatedHandoff = afterRun4.contextHandoffs.find(
            (handoff) => handoff.id === run3Handoff!.id,
          );
          assert.equal(updatedHandoff?.delivery?.status, "inline");
        } else if (variant === "switch-away-and-return") {
          // Run 4: bounce back to Claude, then Run 5: return to Codex.
          yield* send("Continue on Claude", CLAUDE_MODEL_SELECTION);
          const afterRun5 = yield* send("Back to Codex", CODEX_MODEL_SELECTION);
          const run5 = afterRun5.runs.find((run) => run.ordinal === 5)!;
          const run5Handoff = afterRun5.contextHandoffs.find(
            (handoff) => handoff.targetRunId === run5.id,
          );
          assert.isDefined(run5Handoff);
          assert.deepEqual(run5Handoff?.coveredRunOrdinals, { from: 2, to: 4 });
          const run5Turn = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.include(run5Turn.text, "Afternoon Claude shipped b63 live draft.");
          assert.include(run5Turn.text, "Extra Claude turn after dropped handoff.");
        } else {
          // Control: run 3 persisted its prompt before failing, so run 4 must not re-send run 2.
          yield* send("Resume", CODEX_MODEL_SELECTION);
          const run4Turn = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.notInclude(run4Turn.text, "Afternoon Claude shipped b63 live draft.");
        }
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: `dropped-handoff-${variant}`,
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );
});
