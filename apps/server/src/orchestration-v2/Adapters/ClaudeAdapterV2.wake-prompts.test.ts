// @effect-diagnostics nodeBuiltinImport:off -- workflow fixtures use files and the fake Claude CLI uses Node streams
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, vi } from "vite-plus/test";

import type {
  ElicitationRequest,
  ElicitationResult,
  Query as ClaudeQuery,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AskUserQuestionInput,
  TaskCreateInput,
  TaskCreateOutput,
  TaskListOutput,
  TaskUpdateInput,
  TaskUpdateOutput,
} from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { toolOutputImages } from "@prismux/core-shared/toolOutput";
import {
  ChatAttachmentId,
  type ChatAttachment,
  ChatFileAttachment,
  ChatImageAttachment,
  CheckpointId,
  ClaudeSettings,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurnTokenUsage,
  ProjectId,
  ProviderInstanceId,
  type ResolvedProviderInstanceEnvironment,
  ProviderDriverKind,
  type ProviderReplayTranscript,
  type ProviderApprovalDecision,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@prismux/core-contracts";
import { mcpAppFromToolItem } from "@prismux/core-shared/toolOutput";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { Tool } from "effect/ai";
import { formatClaudeResumeCompactionQuestion } from "@prismux/core-shared/claudeCompaction";
import { backgroundWorkHoldsCompletion } from "@prismux/core-shared/orchestrationV2PendingBackgroundWork";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import { getModelSelectionStringOptionValue } from "@prismux/core-shared/model";
import { SpawnExecutableResolution } from "@prismux/core-shared/shell";

import * as PortScanner from "../../preview/PortScanner.ts";
import { attachmentRelativePath } from "../../attachmentStore.ts";
import { WorkflowAgentTranscriptReadObserver } from "../workflowAgentTranscript.ts";
import * as ServerConfig from "../../config.ts";
import * as McpProviderSession from "@prismux/provider-core/server/mcpSession";
import { PRISMUX_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH } from "@prismux/provider-core/server/orchestrationInstructions";
import * as McpProviderSessions from "@prismux/provider-core/server/McpProviderSessions";
import { HtmlToolkit } from "../../mcp/toolkits/html/tools.ts";
import { MessageToolkit } from "../../mcp/toolkits/message/tools.ts";
import { EnvironmentToolkit } from "../../mcp/toolkits/environment/tools.ts";
import { ProjectToolkit } from "../../mcp/toolkits/project/tools.ts";
import { WorktreeToolkit } from "../../mcp/toolkits/worktree/tools.ts";
import { ThreadToolkit } from "../../mcp/toolkits/thread/tools.ts";
import { OrchestratorToolkit } from "../../mcp/toolkits/orchestrator/tools.ts";
import { ClaudeExecutableFileCheck } from "../../provider/Drivers/ClaudeExecutable.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  type ClaudeModelCatalog,
  resolveClaudeModelCatalog,
  scopeClaudeModelCatalog,
  withClaudeCodeModelRoutes,
} from "../../provider/ClaudeModelCatalog.ts";
import {
  makeClaudeCodeModelRoutes,
  resolveClaudeModelSettingsKey,
} from "../../provider/ClaudeCodeModelRoutes.ts";
import { resolveProviderCatalog } from "../../provider/ModelManifest.ts";
import * as ProviderEventLoggers from "@prismux/provider-core/server/ProviderEventLoggers";
import * as ProviderAdapter from "@prismux/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@prismux/provider-core/server/ProviderContinuationRequests";
import { makeProviderFailure } from "@prismux/provider-core/server/failure";
import * as ClaudeAdapterV2 from "./ClaudeAdapterV2.ts";
import * as IdAllocator from "@prismux/provider-core/server/IdAllocator";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import { ClaudeOrchestratorReplayHarness } from "./ClaudeAdapterV2.testkit.ts";
import { withInlineContext } from "../ContextHandoffDelivery.ts";
import { provideDeterministicTestRuntime } from "../testkit/DeterministicRuntime.ts";
import { runOrchestratorV2Scenario } from "../testkit/OrchestratorScenario.ts";
import { layerProviderReplay } from "../testkit/ProviderReplayHarness.ts";
import {
  assertBaseProjection,
  assertSemanticProjectionIntegrity,
  CLAUDE_MODEL_SELECTION,
  materializeFixtureInput,
  projectionFor,
} from "../testkit/fixtures/shared.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof ClaudeSdk>()),
  resolveSettings: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(ClaudeSdk.resolveSettings).mockReset().mockResolvedValue({
    effective: {},
    provenance: {},
    sources: [],
  });
});

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const AUTO_COMPACT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({
  autoCompactWindow: "300000",
});
const CUSTOM_MODEL_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({
  customModels: [
    "opus",
    {
      slug: "claude-custom-tuned",
      name: "Tuned",
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "gentle", label: "Gentle", isDefault: true },
              { id: "brutal", label: "Brutal" },
            ],
          },
        ],
      },
    },
  ],
});
const ALIAS_CUSTOM_MODEL_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({
  customModels: ["haiku", "sonnet"],
});
const ULTRACODE_CUSTOM_MODEL_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({
  customModels: [
    {
      slug: "claude-custom-tuned",
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "high", label: "High", isDefault: true },
              { id: "ultracode", label: "Ultracode" },
            ],
          },
        ],
      },
    },
  ],
});
const CLAUDE_TEST_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
} satisfies ModelSelection;
const CLAUDE_TEST_RESTART_MODEL_SELECTION = {
  ...CLAUDE_TEST_MODEL_SELECTION,
  model: "claude-haiku-4-5-20251001",
  options: [{ id: "thinking", value: false }],
} satisfies ModelSelection;
const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

function makeClaudeTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly title?: string;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: input.title ?? "Claude attachment test",
    providerInstanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: input.providerThread.id,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function makeClaudeTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly attachments: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["attachments"];
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly title?: string;
  readonly messageCreatedBy?: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["createdBy"];
  readonly messageCreationSource?: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["creationSource"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
}): ProviderAdapter.ProviderAdapterV2TurnInput {
  return {
    appThread: makeClaudeTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: input.providerTurnOrdinal ?? 1,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: input.messageCreatedBy ?? "user",
      creationSource: input.messageCreationSource ?? "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: input.attachments,
    },
    modelSelection: input.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: input.runtimePolicy ?? CLAUDE_TEST_RUNTIME_POLICY,
  };
}

import {
  WAKE_NATIVE_SESSION,
  claudeSdkFrame,
  wakeTaskStarted,
  makeAssistantTextFrame,
  makeResultFrame,
  wakeNotification,
  wakeResult,
  makeChangeSignal,
  yieldTicks,
  makeWakeHarnessWithOptions,
  makeWakeHarness,
  providerThreadRosterEvents,
} from "./ClaudeAdapterV2.wake-testkit.ts";

describe("ClaudeAdapterV2 background wake turns", () => {
  const openAdapterWhoseFirstQueryEndsBeforeItsFirstFrame = Effect.fnUntraced(function* (
    name: string,
    firstQueryExit: Stream.Stream<
      SDKMessage,
      ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError
    > = Stream.empty,
  ) {
    const fileSystem = yield* FileSystem.FileSystem;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: `t3-claude-v2-${name}-`,
    });
    const deadStreamEnded = yield* Deferred.make<void>();
    let opened = 0;
    const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
      instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      settings: DEFAULT_CLAUDE_SETTINGS,
      environment: {},
      attachmentsDir,
      // startTurn reads the auto-compact window from settings between opening the query and
      // attaching the turn; holding that read until the CLI's stream has ended pins the race.
      fileSystem: {
        ...fileSystem,
        readFileString: (filePath, encoding) =>
          opened === 1 && filePath.endsWith("settings.json")
            ? Deferred.await(deadStreamEnded).pipe(
                Effect.andThen(fileSystem.readFileString(filePath, encoding)),
              )
            : fileSystem.readFileString(filePath, encoding),
      },
      path: yield* Path.Path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator,
      continuationRequests: { offer: () => Effect.void },
      queryRunner: {
        allocateSessionId: Effect.succeed(`native-${name}`),
        open: () =>
          Effect.gen(function* () {
            opened += 1;
            const sdkMessages = yield* Queue.unbounded<SDKMessage>();
            return {
              // The first CLI exits without writing a frame.
              messages:
                opened === 1
                  ? firstQueryExit.pipe(
                      Stream.ensuring(Deferred.succeed(deadStreamEnded, undefined)),
                    )
                  : Stream.fromQueue(sdkMessages),
              offer: () => Effect.void,
              setModel: () => Effect.void,
              applyFlagSettings: () => Effect.void,
              setPermissionMode: () => Effect.void,
              renameSession: () => Effect.void,
              backgroundTasks: () => Effect.succeed(false),
              mcpServerStatus: Effect.succeed([]),
              readMcpResource: () => Effect.die("unexpected MCP resource read"),
              callMcpTool: () => Effect.die("unexpected MCP tool call"),
              mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
              mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
              reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
              listPermissionRules: Effect.die("unexpected permission rules read"),
              stopTask: () => Effect.void,
              interrupt: Effect.void,
              close: Queue.shutdown(sdkMessages),
            };
          }),
        forkSession: () => Effect.die("unused forkSession"),
        subagentLaunchToolUseId: () => Effect.succeed(null),
        subagentModel: () => Effect.succeed(null),
        assertComplete: Effect.void,
      },
    });
    const threadId = ThreadId.make(`thread-${name}`);
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make(`provider-session-${name}`),
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
    });
    const providerThread = yield* runtime.ensureThread({
      threadId,
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
    });
    const now = yield* DateTime.now;
    const turnInput = (attempt: string, providerTurnOrdinal: number) =>
      makeClaudeTestTurnInput({
        threadId,
        providerThread,
        now,
        attemptId: RunAttemptId.make(`attempt-${name}-${attempt}`),
        text: "Continue with the plan.",
        attachments: [],
        providerTurnOrdinal,
      });
    return { runtime, turnInput };
  });

  it.effect("shows Claude's root refusal when its query exits before the turn starts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* openAdapterWhoseFirstQueryEndsBeforeItsFirstFrame(
          "claude-query-refuses-root-before-frame",
          Stream.fail(
            new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
              method: "fromAsyncIterable",
              cause: new ClaudeAdapterV2.ClaudeCodeRootRefusalError({
                cause: new Error("Claude Code process exited with code 1"),
              }),
            }),
          ),
        );
        const started = yield* harness.runtime
          .startTurn(harness.turnInput("a", 1))
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(started));
        if (Exit.isFailure(started)) {
          assert.strictEqual(
            makeProviderFailure({ cause: started.cause, class: "transport_error" }).message,
            "Claude Code exited before it started: --dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons",
          );
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      ),
    ),
  );

  it.effect("resumes in a fresh session after Claude Code reports its conversation gone", () =>
    Effect.gen(function* () {
      const harness = yield* openAdapterWhoseFirstQueryEndsBeforeItsFirstFrame(
        "claude-query-conversation-missing",
        Stream.fail(
          new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
            method: "fromAsyncIterable",
            cause: new ClaudeAdapterV2.ClaudeConversationNotFoundError({
              cause: new Error("Claude Code process exited with code 1"),
            }),
          }),
        ),
      );
      const turnInput = harness.turnInput("a", 1);
      const started = yield* harness.runtime.startTurn(turnInput).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(started));
      if (Exit.isFailure(started)) {
        assert.include(
          makeProviderFailure({ cause: started.cause, class: "transport_error" }).message,
          "could not find this conversation",
        );
      }
      // A failed resume is what sends the next turn to a fresh native session.
      const resumed = yield* harness.runtime
        .resumeThread({
          providerThread: turnInput.providerThread,
          threadId: turnInput.threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(resumed));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect("fails a turn whose Claude query ends before its first frame", () =>
    Effect.gen(function* () {
      const harness = yield* openAdapterWhoseFirstQueryEndsBeforeItsFirstFrame(
        "claude-query-dies-before-frame",
      );
      const started = yield* harness.runtime.startTurn(harness.turnInput("a", 1)).pipe(Effect.exit);
      assert.isTrue(
        Exit.isFailure(started),
        "a turn whose Claude query ended before its first frame started running on the dead query",
      );
      if (Exit.isFailure(started)) {
        assert.include(
          Cause.pretty(started.cause),
          "Claude provider query ended before the turn could start.",
        );
      }
      const followUp = yield* harness.runtime
        .startTurn(harness.turnInput("b", 2))
        .pipe(Effect.exit);
      assert.isTrue(
        Exit.isSuccess(followUp),
        `the turn whose query ended before its first frame is still active: ${
          Exit.isFailure(followUp) ? Cause.pretty(followUp.cause) : ""
        }`,
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect(
    "clears the replaced sibling native thread roster when openQuery switches processes",
    () =>
      Effect.gen(function* () {
        const changes = yield* makeChangeSignal;
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-sibling-replace-",
        });
        const nativeIds = ["native-thread-roster-a", "native-thread-roster-b"] as const;
        let allocateIndex = 0;
        // A shared queue would hide sibling process death on replacement.
        const processQueues: Array<{
          readonly nativeThreadId: string;
          readonly queue: Queue.Queue<SDKMessage>;
        }> = [];
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator,
          continuationRequests: {
            offer: () => Effect.void,
          },
          queryRunner: {
            allocateSessionId: Effect.sync(() => {
              const next =
                nativeIds[allocateIndex] ?? `native-thread-roster-extra-${allocateIndex}`;
              allocateIndex += 1;
              return next;
            }),
            open: (openInput) =>
              Effect.gen(function* () {
                const nativeThreadId = openInput.options.sessionId ?? openInput.options.resume;
                if (typeof nativeThreadId !== "string" || nativeThreadId.length === 0) {
                  return yield* Effect.die("openQuery must supply a native session id");
                }
                const queue = yield* Queue.unbounded<SDKMessage>();
                processQueues.push({ nativeThreadId, queue });
                return {
                  messages: Stream.fromQueue(queue),
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: () => Effect.void,
                  renameSession: () => Effect.void,
                  backgroundTasks: () => Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Queue.shutdown(queue),
                };
              }),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const appThreadA = ThreadId.make("thread-claude-roster-a");
        const appThreadB = ThreadId.make("thread-claude-roster-b");
        const runtime = yield* adapter.openSession({
          threadId: appThreadA,
          providerSessionId: ProviderSessionId.make("provider-session-claude-sibling-replace"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThreadA = yield* runtime.ensureThread({
          threadId: appThreadA,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThreadB = yield* runtime.ensureThread({
          threadId: appThreadB,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        assert.notEqual(
          providerThreadA.nativeThreadRef?.nativeId,
          providerThreadB.nativeThreadRef?.nativeId,
        );
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }).pipe(Effect.andThen(changes.notify)),
          ),
          Effect.forkScoped,
        );
        if (runtime.hasPendingBackgroundWork === undefined) {
          return yield* Effect.die("Claude adapter runtime must expose hasPendingBackgroundWork.");
        }
        if (runtime.hasPendingBackgroundWorkForThread === undefined) {
          return yield* Effect.die(
            "Claude adapter runtime must expose hasPendingBackgroundWorkForThread.",
          );
        }
        const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
        const hasPendingBackgroundWorkForThread = runtime.hasPendingBackgroundWorkForThread;
        const now = yield* DateTime.now;
        const taskA = "task-roster-a";
        const taskB = "task-roster-b";

        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: appThreadA,
            providerThread: providerThreadA,
            now,
            attemptId: RunAttemptId.make("attempt-roster-iso-a"),
            text: "Background work on A.",
            attachments: [],
          }),
        );
        assert.equal(processQueues.length, 1);
        const processA = processQueues[0]!;
        yield* Queue.offer(
          processA.queue,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: taskA,
            tool_use_id: "toolu-roster-a",
            description: "work on A",
            is_backgrounded: true,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000301",
            session_id: nativeIds[0],
          }),
        );
        yield* Queue.offer(
          processA.queue,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000302",
            result: "A settled with background work.",
          }),
        );
        yield* changes.until(() =>
          events.some(
            (event) =>
              event.type === "turn.terminal" &&
              event.providerThreadId === providerThreadA.id &&
              event.status === "completed",
          ),
        );
        const rosterAAfterSettle = providerThreadRosterEvents(events).findLast(
          (event) => event.providerThread.id === providerThreadA.id,
        )?.providerThread.pendingBackgroundTasks;
        assert.deepEqual(rosterAAfterSettle ?? [], [
          {
            taskId: taskA,
            description: "work on A",
            kind: "command",
            nativeItemId: "toolu-roster-a",
          },
        ]);
        assert.isTrue(yield* hasPendingBackgroundWork);
        assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadA));
        assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadB));

        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: appThreadB,
            providerThread: { ...providerThreadB, status: "active" },
            now,
            attemptId: RunAttemptId.make("attempt-roster-iso-b"),
            text: "Background work on B.",
            attachments: [],
          }),
        );
        assert.equal(processQueues.length, 2);
        yield* changes.until(() =>
          providerThreadRosterEvents(events).some(
            (event) =>
              event.providerThread.id === providerThreadA.id &&
              event.providerThread.status === "idle" &&
              (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
          ),
        );
        assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));

        const processB = processQueues[1]!;
        yield* Queue.offer(
          processB.queue,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: taskB,
            tool_use_id: "toolu-roster-b",
            description: "work on B",
            is_backgrounded: true,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000303",
            session_id: nativeIds[1],
          }),
        );
        yield* changes.until(() =>
          providerThreadRosterEvents(events).some(
            (event) =>
              event.providerThread.id === providerThreadB.id &&
              (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
          ),
        );
        assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadB));
        assert.isTrue(yield* hasPendingBackgroundWork);
        assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));

        yield* Queue.offer(
          processB.queue,
          claudeSdkFrame({
            type: "result",
            subtype: "error_during_execution",
            duration_ms: 10,
            duration_api_ms: 10,
            is_error: true,
            num_turns: 1,
            result: "B failed",
            stop_reason: "end_turn",
            total_cost_usd: 0,
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
            modelUsage: {},
            permission_denials: [],
            errors: ["B failed"],
            terminal_reason: "model_error",
            uuid: "00000000-0000-4000-8000-000000000304",
            session_id: nativeIds[1],
          }),
        );
        yield* changes.until(() =>
          events.some(
            (event) =>
              event.type === "turn.terminal" &&
              event.providerThreadId === providerThreadB.id &&
              event.status === "failed",
          ),
        );

        const rosterBAfterFail = providerThreadRosterEvents(events).findLast(
          (event) => event.providerThread.id === providerThreadB.id,
        )?.providerThread.pendingBackgroundTasks;
        assert.deepEqual(rosterBAfterFail ?? [], [
          {
            taskId: taskB,
            description: "work on B",
            kind: "command",
            nativeItemId: "toolu-roster-b",
          },
        ]);
        assert.isFalse(yield* hasPendingBackgroundWorkForThread(providerThreadA));
        assert.isTrue(yield* hasPendingBackgroundWorkForThread(providerThreadB));
        assert.isTrue(yield* hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      ),
  );

  it.effect.each(["full-access", "approval-required"] as const)(
    "keeps a queued wake turn's tool callback with its continuation in %s mode",
    (runtimeMode) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode,
          interactionMode: "default",
          cwd: "/workspace",
        });
        const firstAttempt = RunAttemptId.make("attempt-claude-wake-callback-1");
        const userAttempt = RunAttemptId.make("attempt-claude-wake-callback-2");
        const continuationAttempt = RunAttemptId.make("attempt-claude-wake-callback-3");
        const planToolUseId = "toolu_01WakePlanExitPlanMode";
        const planMarkdown = "# Wake plan\n\n1. Report the background result.";
        const stamp = (frame: SDKMessage, promptIndex: number) =>
          claudeSdkFrame({
            ...frame,
            user_message_uuid: harness.promptUuid(promptIndex),
          });
        const runOf = (attemptId: RunAttemptId) => RunId.make(`run-${attemptId}`);
        const planToolUse = claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: "msg_wake_plan",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: planToolUseId,
                name: "ExitPlanMode",
                input: { plan: planMarkdown },
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000741",
          session_id: WAKE_NATIVE_SESSION,
        });
        const planToolResult = claudeSdkFrame({
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: planToolUseId,
                content:
                  "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",
                is_error: true,
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000742",
          session_id: WAKE_NATIVE_SESSION,
        });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: firstAttempt,
            text: "Run the build in the background.",
            attachments: [],
            runtimePolicy,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, stamp(wakeTaskStarted, 0));
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000740", result: "STARTED" }),
            0,
          ),
        );
        yield* harness.awaitTerminal(1);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: userAttempt,
            text: "Reply with exactly: USER_REPLY",
            attachments: [],
            runtimePolicy,
            providerTurnOrdinal: 2,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        // The SDK asks for permission only after streaming the tool_use.
        yield* harness.offerAndWait(planToolUse);
        const canUseTool = harness.getOpenedOptions()?.canUseTool;
        assert.isFunction(canUseTool);
        const callback = yield* Effect.promise(() =>
          canUseTool!(
            "ExitPlanMode",
            { plan: planMarkdown },
            {
              signal: new AbortController().signal,
              toolUseID: planToolUseId,
              requestId: "request-wake-plan",
            },
          ),
        );
        assert.equal(callback?.behavior, "deny");
        assert.include(
          callback?.behavior === "deny" ? callback.message : "",
          "The client captured your proposed plan",
        );
        yield* Queue.offer(harness.sdkMessages, planToolResult);
        yield* Queue.offer(harness.sdkMessages, wakeResult);
        yield* harness.awaitContinuation(1);

        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000743",
              text: "USER_REPLY",
            }),
            1,
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000744",
              result: "USER_REPLY",
            }),
            1,
          ),
        );
        yield* harness.awaitTerminal(2);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: continuationAttempt,
            text: "Background task completed.",
            attachments: [],
            runtimePolicy,
            providerTurnOrdinal: 3,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* harness.awaitTerminal(3);

        const latestItems = new Map(
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" ? [[String(event.turnItem.id), event.turnItem]] : [],
          ),
        );
        const planTool = [...latestItems.values()].find(
          (item) => item.type === "dynamic_tool" && item.nativeItemRef?.nativeId === planToolUseId,
        );
        const proposedPlans = [...latestItems.values()].filter(
          (item) => item.type === "proposed_plan",
        );
        const plans = harness.events.flatMap((event) =>
          event.type === "plan.updated" && event.plan.kind === "proposed_plan" ? [event.plan] : [],
        );
        const planToolRuns = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === planToolUseId &&
          event.turnItem.type === "dynamic_tool"
            ? [event.turnItem.runId]
            : [],
        );
        assert.isNotEmpty(planToolRuns);
        assert.isTrue(planToolRuns.every((runId) => runId === runOf(continuationAttempt)));
        assert.equal(planTool?.runId, runOf(continuationAttempt));
        assert.lengthOf(proposedPlans, 1);
        assert.equal(proposedPlans[0]?.runId, runOf(continuationAttempt));
        assert.isTrue(plans.length > 0);
        assert.isTrue(plans.every((plan) => plan.runId === runOf(continuationAttempt)));
        const userRunItems = [...latestItems.values()].filter(
          (item) => item.runId === runOf(userAttempt),
        );
        assert.deepEqual(
          userRunItems.map((item) => item.type),
          ["assistant_message"],
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      ),
  );

  it.effect("stores a Bash result's stdout and stderr as command output", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const attemptId = RunAttemptId.make("attempt-claude-bash-output");
      const bashToolUseId = "toolu_01BashOutput";

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId,
          text: "Run it.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: "msg_bash_output",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: bashToolUseId,
                name: "Bash",
                input: { command: "git status" },
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000790",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "user",
          message: {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: bashToolUseId, content: "On branch main" },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000791",
          session_id: WAKE_NATIVE_SESSION,
          tool_use_result: {
            stdout: "On branch main",
            stderr: "warning: dirty",
            interrupted: false,
            isImage: false,
          },
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000792", result: "Done." }),
      );
      yield* harness.awaitTerminal(1);

      const bash = harness.events.findLast(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === bashToolUseId,
      );
      assert.equal(
        bash?.type === "turn_item.updated" && bash.turnItem.type === "command_execution"
          ? bash.turnItem.output
          : undefined,
        "On branch main\nwarning: dirty",
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect.each([
    {
      case: "an Edit",
      toolName: "Edit",
      toolInput: {
        file_path: "/workspace/src/math.ts",
        old_string: "  return a - b;",
        new_string: "  return a + b;",
      },
      toolUseResult: {
        filePath: "/workspace/src/math.ts",
        oldString: "  return a - b;",
        newString: "  return a + b;",
        originalFile: "export function add(a: number, b: number) {\n  return a - b;\n}\n",
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: 3,
            newStart: 1,
            newLines: 3,
            lines: [
              " export function add(a: number, b: number) {",
              "-  return a - b;",
              "+  return a + b;",
              " }",
            ],
          },
        ],
        userModified: false,
        replaceAll: false,
      },
      diffStr:
        "--- /workspace/src/math.ts\n+++ /workspace/src/math.ts\n@@ -1,3 +1,3 @@\n export function add(a: number, b: number) {\n-  return a - b;\n+  return a + b;\n }\n",
    },
    {
      case: "a Write that creates a file",
      toolName: "Write",
      toolInput: { file_path: "/workspace/notes.md", content: "# Notes\n\nShip it.\n" },
      toolUseResult: {
        type: "create",
        filePath: "/workspace/notes.md",
        content: "# Notes\n\nShip it.\n",
        structuredPatch: [],
        originalFile: null,
        userModified: false,
      },
      diffStr: "--- /dev/null\n+++ /workspace/notes.md\n@@ -0,0 +1,3 @@\n+# Notes\n+\n+Ship it.\n",
    },
    {
      case: "a Write that creates an empty file",
      toolName: "Write",
      toolInput: { file_path: "/workspace/.keep", content: "" },
      toolUseResult: {
        type: "create",
        filePath: "/workspace/.keep",
        content: "",
        structuredPatch: [],
        originalFile: null,
        userModified: false,
      },
      diffStr: undefined,
    },
  ])("stores the diff panel patch for $case", (testCase) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const toolUseId = `toolu_01${testCase.toolName}Patch`;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make(`attempt-claude-${testCase.toolName}-patch`),
          text: "Change it.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: `msg_${testCase.toolName}_patch`,
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: toolUseId,
                name: testCase.toolName,
                input: testCase.toolInput,
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000793",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: toolUseId,
                content: `The file ${testCase.toolInput.file_path} has been updated successfully.`,
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000794",
          session_id: WAKE_NATIVE_SESSION,
          tool_use_result: testCase.toolUseResult,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000795", result: "Done." }),
      );
      yield* harness.awaitTerminal(1);

      const fileChange = harness.events.findLast(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === toolUseId,
      );
      assert.deepEqual(
        fileChange?.type === "turn_item.updated" && fileChange.turnItem.type === "file_change"
          ? { diffStr: fileChange.turnItem.diffStr }
          : undefined,
        { diffStr: testCase.diffStr },
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect("answers an approval a held wake turn raises without waiting for the echo", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const approvalPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd: "/workspace",
      });
      const firstAttempt = RunAttemptId.make("attempt-claude-wake-approval-1");
      const userAttempt = RunAttemptId.make("attempt-claude-wake-approval-2");
      const bashToolUseId = "toolu_01WakeApprovalBash";
      const stamp = (frame: SDKMessage, promptIndex: number) =>
        claudeSdkFrame({
          ...frame,
          user_message_uuid: harness.promptUuid(promptIndex),
        });

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: firstAttempt,
          text: "First.",
          attachments: [],
          runtimePolicy: approvalPolicy,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        stamp(
          makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000780", text: "One." }),
          0,
        ),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        stamp(makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000781", result: "One." }), 0),
      );
      yield* harness.awaitTerminal(1);

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: userAttempt,
          text: "Second.",
          attachments: [],
          providerTurnOrdinal: 2,
          runtimePolicy: approvalPolicy,
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: "msg_wake_bash",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: bashToolUseId,
                name: "Bash",
                input: { command: "git status" },
              },
            ],
          },
          parent_tool_use_id: null,
          uuid: "00000000-0000-4000-8000-000000000782",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      const permission = yield* Effect.promise(() =>
        harness.getOpenedOptions()!.canUseTool!(
          "Bash",
          { command: "git status" },
          {
            signal: new AbortController().signal,
            toolUseID: bashToolUseId,
            requestId: "request-wake-bash",
          },
        ),
      ).pipe(Effect.forkScoped);

      yield* harness.until(() =>
        harness.events.some((event) => event.type === "runtime_request.updated"),
      );
      const request = harness.events.findLast((event) => event.type === "runtime_request.updated");
      const bashItems = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" &&
        event.turnItem.nativeItemRef?.nativeId === bashToolUseId
          ? [event.turnItem.runId]
          : [],
      );
      assert.isNotEmpty(bashItems);
      assert.isTrue(bashItems.every((runId) => runId === RunId.make(`run-${userAttempt}`)));
      if (request?.type !== "runtime_request.updated") return;
      yield* harness.runtime.respondToRuntimeRequest({
        requestId: request.runtimeRequest.id,
        decision: "accept",
      });
      const result = yield* Fiber.join(permission);
      assert.equal(result?.behavior, "allow");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect.each([
    { card: "an approval", toolName: "Bash", toolInput: { command: "echo probe" } },
    {
      card: "a question",
      toolName: "AskUserQuestion",
      toolInput: {
        questions: [
          {
            header: "Target",
            question: "Where should this deploy?",
            options: [
              { label: "Production", description: "Deploy to production." },
              { label: "Staging", description: "Deploy to staging." },
            ],
            multiSelect: false,
          },
        ],
      },
    },
  ])("closes $card card when Claude withdraws its request", ({ toolName, toolInput }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-claude-withdrawn-approval"),
          text: "Run the probe.",
          attachments: [],
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "approval-required",
            interactionMode: "default",
            cwd: "/workspace",
          }),
        }),
      );
      // The CLI cancels a request once a PermissionRequest hook has answered it.
      // @effect-diagnostics-next-line abortControllerInEffect:off - Claude, not the test fiber, withdraws the request.
      const withdrawal = new AbortController();
      const permission = yield* Effect.promise(() =>
        harness.getOpenedOptions()!.canUseTool!(toolName, toolInput, {
          signal: withdrawal.signal,
          toolUseID: "toolu_01WithdrawnApproval",
          requestId: "request-withdrawn-approval",
        }),
      ).pipe(Effect.forkScoped);
      const pending = (yield* Queue.take(harness.runtimeRequestReceipts)).runtimeRequest;
      assert.equal(pending.status, "pending");

      // The turn can end right after the withdrawal, before the callback returns.
      withdrawal.abort();
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000790", result: "Done." }),
          user_message_uuid: harness.promptUuid(0),
        }),
      );
      yield* harness.awaitTerminal(1);
      assert.equal((yield* Fiber.join(permission))?.behavior, "deny");
      // The cancellation has to land before the turn's end finalizes the run.
      const beforeTerminal = harness.events.slice(
        0,
        harness.events.findIndex((event) => event.type === "turn.terminal"),
      );
      const statusOf = (type: "runtime_request.updated" | "node.updated" | "turn_item.updated") =>
        beforeTerminal
          .flatMap((event): Array<{ readonly type: string; readonly status: string }> =>
            event.type === "runtime_request.updated" && event.runtimeRequest.id === pending.id
              ? [{ type: event.type, status: event.runtimeRequest.status }]
              : event.type === "node.updated" && event.node.id === pending.nodeId
                ? [{ type: event.type, status: event.node.status }]
                : event.type === "turn_item.updated" && event.turnItem.nodeId === pending.nodeId
                  ? [{ type: event.type, status: event.turnItem.status }]
                  : [],
          )
          .findLast((entry) => entry.type === type)?.status;
      assert.equal(statusOf("runtime_request.updated"), "cancelled");
      assert.equal(statusOf("node.updated"), "cancelled");
      assert.equal(statusOf("turn_item.updated"), "cancelled");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect("releases output held for a prompt echo when the stream ends", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        close: (sdkMessages) => Queue.shutdown(sdkMessages),
      });
      const now = yield* DateTime.now;
      const firstAttempt = RunAttemptId.make("attempt-claude-echo-1");
      const secondAttempt = RunAttemptId.make("attempt-claude-echo-2");
      const stamp = (frame: SDKMessage, promptIndex: number) =>
        claudeSdkFrame({
          ...frame,
          user_message_uuid: harness.promptUuid(promptIndex),
        });
      const assistantTexts = () =>
        harness.events.flatMap((event) =>
          event.type === "message.updated" && event.message.role === "assistant"
            ? [event.message.text]
            : [],
        );

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: firstAttempt,
          text: "First.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        stamp(
          makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000701", text: "One." }),
          0,
        ),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        stamp(makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000702", result: "One." }), 0),
      );
      yield* harness.awaitTerminal(1);

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: secondAttempt,
          text: "Second.",
          attachments: [],
          providerTurnOrdinal: 2,
        }),
      );
      yield* harness.offerAndWait(
        makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000703", text: "Two." }),
      );
      assert.deepEqual(assistantTexts(), ["One."]);

      yield* Queue.shutdown(harness.sdkMessages);
      yield* harness.awaitTerminal(2);
      assert.deepEqual(assistantTexts(), ["One.", "Two."]);
      assert.equal(harness.terminalEvents()[1]?.status, "failed");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect("fails a prompt Claude completes without starting a turn for it", () =>
    Effect.gen(function* () {
      // Claude answers previously recorded prompt uuids with only a completed lifecycle frame.
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-duplicate-prompt"),
          text: "Bump this PR to the latest main.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "command_lifecycle",
          command_uuid: harness.promptUuid(0),
          state: "completed",
          uuid: "00000000-0000-4000-8000-000000000790",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* harness.awaitTerminal(1);
      const [terminal] = harness.terminalEvents();
      assert.equal(terminal?.status, "failed");
      if (terminal?.status !== "failed") return;
      assert.equal(terminal.threadDisposition, "reusable");
      assert.include(terminal.failure.message, "never started a turn");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  // regression: #37708 a gateway that holds the request open leaves Claude silent after "requesting"
  it.effect.each([
    { case: "after the prompt starts", requesting: false, backgroundProgress: false },
    { case: "after a request goes out", requesting: true, backgroundProgress: false },
    { case: "while a skill it forked runs", requesting: false, forkedTask: true },
    {
      case: "while an earlier background agent starts a nested task",
      requesting: false,
      nestedTaskStarted: true,
    },
    {
      case: "while an earlier background task reports progress",
      requesting: false,
      backgroundProgress: true,
    },
  ])(
    "does not keep a turn silently running when Claude goes quiet $case",
    ({ requesting, backgroundProgress = false, forkedTask = false, nestedTaskStarted = false }) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-silent-after-started"),
            text: "start again",
            attachments: [],
          }),
        );
        // Captured from Claude Code 2.1.325 against a gateway that never answers /v1/messages.
        for (const [index, state] of (["queued", "started"] as const).entries()) {
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "command_lifecycle",
              command_uuid: harness.promptUuid(0),
              state,
              uuid: `00000000-0000-4000-8000-00000000079${index}`,
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        }
        if (requesting) {
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "status",
              status: "requesting",
              uuid: "00000000-0000-4000-8000-000000000792",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        }
        if (backgroundProgress) {
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_progress",
              task_id: "earlier-background-task",
              description: "Earlier background task",
              usage: { total_tokens: 1, tool_uses: 0, duration_ms: 1 },
              uuid: "00000000-0000-4000-8000-000000000793",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        }
        if (nestedTaskStarted) {
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: "earlier-nested-task",
              description: "Nested task of an earlier background agent",
              spawn_depth: 2,
              uuid: "00000000-0000-4000-8000-000000000795",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        }
        if (forkedTask) {
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: "forked-skill-task",
              description: "Forked skill",
              uuid: "00000000-0000-4000-8000-000000000794",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        }
        assert.lengthOf(harness.terminalEvents(), 0);

        yield* TestClock.adjust("1 hour");
        yield* yieldTicks(50);
        const surfaced =
          harness.terminalEvents().length > 0 ||
          harness.events.some(
            (event) =>
              event.type === "turn_item.updated" &&
              (event.turnItem.type === "system_notice" || event.turnItem.type === "error"),
          );
        if (forkedTask) {
          assert.lengthOf(harness.terminalEvents(), 0, "a long forked skill was failed as silence");
        } else {
          assert.isTrue(surfaced, "an hour of silence after the prompt started surfaced nothing");
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      ),
  );

  // regression: #17531 a mod that holds a tool behind a focused pane must fail the turn, not hang it
  it.effect.each([
    { case: "fails a turn whose mod requests focus for a pane T3 cannot show", focus: true },
    { case: "keeps a turn running beside a passive mod pane", focus: false },
  ] as const)("$case", ({ focus }) =>
    Effect.gen(function* () {
      const closed = yield* Deferred.make<void>();
      const harness = yield* makeWakeHarnessWithOptions({
        close: () => Deferred.succeed(closed, undefined),
      });
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-mod-pane-focus"),
          text: "Run rm -r build",
          attachments: [],
        }),
      );
      // Captured from Claude 2.1.303 with the blast-radius mod holding a Bash
      // call: the mod waits for keyboard input in its pane and nothing else
      // arrives until it gives up.
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "ui_panes",
          panes: [{ id: "blast-radius", title: "Blast Radius", plugin: "blast-radius", rows: 10 }],
          shown_id: "blast-radius",
          focused_id: null,
          focus_requested_id: focus ? "blast-radius" : null,
          uuid: "00000000-0000-4000-8000-000000000795",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "ui_invalidate",
          event: "ui.render",
          uuid: "00000000-0000-4000-8000-000000000796",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      // Frames are handled in order, so a later notice proves the pane frame
      // was handled without the turn ending.
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "informational",
          content: "Processing barrier.",
          level: "warning",
          uuid: "00000000-0000-4000-8000-000000000797",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* harness.until(
        () =>
          harness.terminalEvents().length > 0 ||
          harness.events.some(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
          ),
      );
      const [terminal] = harness.terminalEvents();
      if (!focus) {
        assert.equal(terminal, undefined);
        return;
      }
      assert.equal(terminal?.status, "failed");
      if (terminal?.status !== "failed") return;
      assert.include(terminal.failure.message, "blast-radius");
      // The held tool call is abandoned by closing the query, never answered.
      yield* Deferred.await(closed);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  // regression: #17531 a follow-up sent while the failed mod turn's process closes gets a new process
  it.effect("runs a follow-up in a fresh query while the mod-blocked query is closing", () =>
    Effect.gen(function* () {
      const releaseClose = yield* Deferred.make<void>();
      const replacementClosedOld = yield* Deferred.make<void>();
      let oldCloses = 0;
      const harness = yield* makeWakeHarnessWithOptions({
        // The held CLI never answers an interrupt; closure must not need one.
        interrupt: Effect.never,
        close: (sdkMessages) =>
          Effect.suspend(() =>
            ++oldCloses === 2 ? Deferred.succeed(replacementClosedOld, undefined) : Effect.void,
          ).pipe(
            Effect.andThen(Deferred.await(releaseClose)),
            Effect.andThen(Queue.shutdown(sdkMessages)),
          ),
        freshQueueOnReopen: true,
      });
      // Added after the harness so it runs first: a failed assertion must not
      // leave teardown waiting on the held close.
      yield* Effect.addFinalizer(() => Deferred.succeed(releaseClose, undefined));
      const now = yield* DateTime.now;
      const turnInput = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now,
        attemptId: RunAttemptId.make("attempt-claude-mod-pane-blocked"),
        text: "Run rm -r build",
        attachments: [],
      });
      yield* harness.runtime.startTurn(turnInput);
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "ui_panes",
          panes: [{ id: "blast-radius", title: "Blast Radius", plugin: "blast-radius", rows: 10 }],
          shown_id: "blast-radius",
          focused_id: null,
          focus_requested_id: "blast-radius",
          uuid: "00000000-0000-4000-8000-000000000798",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "failed");

      const followUp = yield* harness.runtime
        .startTurn({
          ...turnInput,
          attemptId: RunAttemptId.make("attempt-claude-after-mod-pane"),
          providerTurnOrdinal: 2,
        })
        .pipe(Effect.forkScoped);
      // Reusing the closing process would offer the prompt to it instead.
      yield* Effect.raceFirst(
        Deferred.await(replacementClosedOld),
        harness.until(() => harness.offeredMessages.length >= 2),
      );
      assert.isTrue(yield* Deferred.isDone(replacementClosedOld));
      yield* Deferred.succeed(releaseClose, undefined);
      yield* Fiber.join(followUp);
      assert.equal(harness.processQueues.length, 2);
      yield* harness.offerAndWait(
        makeResultFrame({ uuid: "after-mod-pane-result", result: "Done." }),
      );
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  // regression: #16897 a prompt whose uuid the session already holds must not hang or end early
  it.effect("keeps a started prompt running until its result", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-started-prompt"),
          text: "Bump this PR to the latest main.",
          attachments: [],
        }),
      );
      const lifecycle = (state: string, uuid: string) =>
        claudeSdkFrame({
          type: "command_lifecycle",
          command_uuid: harness.promptUuid(0),
          state,
          uuid,
          session_id: WAKE_NATIVE_SESSION,
        });
      yield* Queue.offer(
        harness.sdkMessages,
        lifecycle("queued", "00000000-0000-4000-8000-000000000791"),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        lifecycle("started", "00000000-0000-4000-8000-000000000792"),
      );
      // The CLI can report the prompt completed before its turn's result.
      yield* Queue.offer(
        harness.sdkMessages,
        lifecycle("completed", "00000000-0000-4000-8000-000000000793"),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000794", result: "Done." }),
          user_message_uuid: harness.promptUuid(0),
        }),
      );
      yield* harness.awaitTerminal(1);
      assert.equal(harness.terminalEvents()[0]?.status, "completed");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );
});
