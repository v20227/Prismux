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
  WAKE_RESULT_TEXT,
  claudeSdkFrame,
  makeAssistantTextFrame,
  makeAssistantErrorFrame,
  makeResultFrame,
  wakeAssistant,
  wakeTurnInit,
  wakeResult,
  makeChangeSignal,
  yieldTicks,
  makeWakeHarnessWithOptions,
  makeWakeHarness,
  makeSubagentAssistantFrames,
  makeSubagentToolResultFrame,
  makeSubagentTaskStartedFrame,
  makeSubagentNotificationFrame,
} from "./ClaudeAdapterV2.wake-testkit.ts";

describe("ClaudeAdapterV2 background wake turns", () => {
  const subagentRouting = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
    nativeToolIds: ReadonlyArray<string>,
  ) => {
    const childThreadId =
      events.find((event) => event.type === "subagent.updated")?.subagent.childThreadId ??
      undefined;
    const toolThreadIds = new Map<string, Set<string>>();
    for (const event of events) {
      const nativeId =
        event.type === "turn_item.updated" ? event.turnItem.nativeItemRef?.nativeId : undefined;
      if (event.type === "turn_item.updated" && nativeId && nativeToolIds.includes(nativeId)) {
        toolThreadIds.set(
          nativeId,
          (toolThreadIds.get(nativeId) ?? new Set()).add(event.turnItem.threadId),
        );
      }
    }
    const assistantTexts = (threadId: string | undefined) =>
      events.flatMap((event) =>
        event.type === "message.updated" &&
        event.message.role === "assistant" &&
        event.message.threadId === threadId
          ? [event.message.text]
          : [],
      );
    return { childThreadId, toolThreadIds, assistantTexts };
  };

  it.effect.each([
    { label: "an empty one", quotaFailureFirst: false },
    { label: "a quota failure and an empty one", quotaFailureFirst: true },
  ])(
    "keeps the wake run open for the turn Claude opens right after $label",
    ({ quotaFailureFirst }) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const subagents = [
          { taskId: "task-wake-pair-a", toolUseId: "toolu_wake_pair_a" },
          { taskId: "task-wake-pair-b", toolUseId: "toolu_wake_pair_b" },
        ];
        const wakeAttempt = RunAttemptId.make("attempt-claude-wake-pair-2");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-pair-1"),
            text: "Audit both in the background.",
            attachments: [],
          }),
        );
        for (const [index, subagent] of subagents.entries()) {
          yield* Queue.offer(
            harness.sdkMessages,
            makeSubagentTaskStartedFrame({
              ...subagent,
              uuid: `00000000-0000-4000-8000-00000000095${index}`,
            }),
          );
        }
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000952", result: "Started." }),
        );
        yield* harness.awaitTerminal(1);

        // Both subagents end together. Claude runs an empty turn for the first
        // notification and opens the real one a millisecond later, all before
        // the wake run attaches.
        for (const [index, subagent] of subagents.entries()) {
          yield* Queue.offer(
            harness.sdkMessages,
            makeSubagentNotificationFrame({
              ...subagent,
              summary: "AUDITED",
              uuid: `00000000-0000-4000-8000-00000000096${index}`,
            }),
          );
        }
        // A rejected wake that precedes the empty turn still must not settle
        // the run the live turn owns.
        if (quotaFailureFirst) {
          yield* harness.offerAndWait(
            makeAssistantErrorFrame({
              uuid: "00000000-0000-4000-8000-000000000964",
              error: "rate_limit",
            }),
          );
          yield* harness.offerAndWait(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000965",
              result: "You've hit your session limit · resets 11:10am (Australia/Sydney)",
              isError: true,
              apiErrorStatus: 429,
              terminalReason: "api_error",
              origin: { kind: "task-notification" },
            }),
          );
        }
        yield* Queue.offer(harness.sdkMessages, wakeTurnInit);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000962",
            result: "",
            numTurns: 0,
            origin: { kind: "task-notification" },
            terminalReason: null,
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000963" }),
        );
        assert.lengthOf(harness.continuationRequests, 1);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: wakeAttempt,
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        // Claude is still thinking, so the run stays working rather than
        // settling with nothing to show.
        assert.lengthOf(harness.terminalEvents(), 1);

        yield* harness.offerAndWait(wakeAssistant);
        yield* harness.offerAndWait(wakeResult);
        yield* harness.awaitTerminal(2);
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
        assert.lengthOf(harness.continuationRequests, 1);
        assert.isTrue(
          harness.events.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.runId === RunId.make(`run-${wakeAttempt}`) &&
              event.message.text === WAKE_RESULT_TEXT,
          ),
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

  // A Stop closes the first process, and a turn replaces it before its stream ends.
  const stopRacedByReplacementTurn = (label: string) =>
    Effect.gen(function* () {
      const changes = yield* makeChangeSignal;
      const fileSystem = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: `t3-claude-v2-${label}-`,
      });
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      // The first two processes exit only when the test ends their streams.
      const closeRequested = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        continuationRequests: { offer: () => Effect.void },
        queryRunner: {
          allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
          open: () =>
            Effect.gen(function* () {
              const sdkMessages = yield* Queue.unbounded<SDKMessage>();
              const closeSignal = closeRequested[processQueues.length];
              processQueues.push(sdkMessages);
              return {
                messages: Stream.fromQueue(sdkMessages),
                offer: () => Effect.void,
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                stopTask: () => Effect.void,
                mcpServerStatus: Effect.die("unexpected MCP server status"),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                interrupt: Effect.void,
                close:
                  closeSignal === undefined
                    ? Queue.shutdown(sdkMessages)
                    : Deferred.succeed(closeSignal, undefined).pipe(Effect.asVoid),
              };
            }),
          forkSession: () => Effect.die("unused forkSession"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make(`thread-claude-${label}`);
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(`provider-session-claude-${label}`),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(Effect.andThen(changes.notify)),
        ),
        Effect.forkScoped,
      );
      const terminals = () => events.filter((event) => event.type === "turn.terminal");
      const subagentStatus = (taskId: string) => {
        const latest = events.findLast(
          (event) =>
            event.type === "subagent.updated" && event.subagent.nativeTaskRef?.nativeId === taskId,
        );
        return latest?.type === "subagent.updated" ? latest.subagent.status : undefined;
      };
      const now = yield* DateTime.now;

      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now,
          attemptId: RunAttemptId.make(`attempt-claude-${label}-a`),
          text: "Audit the last commits in the background.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        processQueues[0]!,
        makeSubagentTaskStartedFrame({
          taskId: "raced-agent",
          toolUseId: "toolu-raced-agent",
          uuid: "00000000-0000-4000-8000-000000002801",
        }),
      );
      yield* Queue.offer(
        processQueues[0]!,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000002802",
          result: "Launched the audit.",
        }),
      );
      yield* changes.until(
        () => terminals().length === 1 && subagentStatus("raced-agent") === "running",
      );

      const stop = yield* runtime
        .interruptTurn({
          providerThread,
          providerTurnId: terminals()[0]!.providerTurnId,
          requestRuntimeRestart: true,
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(closeRequested[0]!);
      yield* runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread: { ...providerThread, status: "active" },
          now,
          attemptId: RunAttemptId.make(`attempt-claude-${label}-b`),
          text: "Resume after the limit reset.",
          attachments: [],
          providerTurnOrdinal: 2,
        }),
      );
      assert.lengthOf(processQueues, 2);
      yield* Queue.offer(
        processQueues[1]!,
        makeSubagentTaskStartedFrame({
          taskId: "own-agent",
          toolUseId: "toolu-own-agent",
          uuid: "00000000-0000-4000-8000-000000002804",
        }),
      );
      yield* changes.until(() => subagentStatus("own-agent") === "running");
      const exitProcess = <E>(index: number, stopping: Fiber.Fiber<void, E>) =>
        Queue.shutdown(processQueues[index]!).pipe(Effect.andThen(Fiber.join(stopping)));
      return {
        runtime,
        threadId,
        providerThread,
        processQueues,
        closeRequested,
        changes,
        terminals,
        subagentStatus,
        exitFirstProcess: exitProcess(0, stop),
        exitProcess,
        now,
      };
    });

  // regression: #28331 a subagent whose process is gone must not stay running forever
  it.effect("ends a subagent whose process a Stop closed while a new turn replaced it", () =>
    Effect.gen(function* () {
      const { processQueues, changes, terminals, subagentStatus, exitFirstProcess } =
        yield* stopRacedByReplacementTurn("raced-stop-replacement-close");
      yield* exitFirstProcess;
      // The replacement's result follows the stopped process's exit on the event stream.
      yield* Queue.offer(
        processQueues[1]!,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000002803",
          result: "Resumed.",
        }),
      );
      yield* changes.until(() => terminals().length === 2);

      assert.strictEqual(
        subagentStatus("raced-agent"),
        "cancelled",
        "the Stop ended the subagent's process, but the subagent is not cancelled",
      );
      assert.strictEqual(
        subagentStatus("own-agent"),
        "running",
        "the replacement process still runs its own subagent",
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

  // regression: #28331 Stop must clear a subagent whose process is gone
  it.effect("stops a subagent whose process a Stop closed while a new turn replaced it", () =>
    Effect.gen(function* () {
      const { runtime, providerThread, exitFirstProcess } = yield* stopRacedByReplacementTurn(
        "raced-stop-replacement-stop-subagent",
      );
      yield* exitFirstProcess;
      const stopped = yield* runtime.stopSubagent!({
        providerThread: { ...providerThread, status: "active" },
        nativeTaskId: "raced-agent",
      }).pipe(
        Effect.map((outcome) => outcome?.status ?? "no outcome"),
        Effect.catch((error) =>
          Effect.succeed(`refused: ${"detail" in error ? error.detail : error.message}`),
        ),
      );

      assert.strictEqual(stopped, "cancelled", "Stop of a subagent whose process is gone");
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

  // regression: #28331 a process that exits late ends only the subagents it ran
  it.effect("leaves a stopping replacement's subagent to that replacement's exit", () =>
    Effect.gen(function* () {
      const {
        runtime,
        threadId,
        providerThread,
        processQueues,
        closeRequested,
        changes,
        terminals,
        subagentStatus,
        exitFirstProcess,
        exitProcess,
        now,
      } = yield* stopRacedByReplacementTurn("raced-stop-replacement-chain");
      const activeThread = { ...providerThread, status: "active" as const };
      const finishTurn = (index: number, turns: number, uuid: string) =>
        Queue.offer(processQueues[index]!, makeResultFrame({ uuid, result: "Done." })).pipe(
          Effect.andThen(changes.until(() => terminals().length === turns)),
        );
      const startTurn = (label: string, providerTurnOrdinal: number) =>
        runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: activeThread,
            now,
            attemptId: RunAttemptId.make(`attempt-claude-raced-stop-replacement-chain-${label}`),
            text: "Carry on.",
            attachments: [],
            providerTurnOrdinal,
          }),
        );

      yield* finishTurn(1, 2, "00000000-0000-4000-8000-000000002805");
      const stopSecond = yield* runtime
        .interruptTurn({
          providerThread: activeThread,
          providerTurnId: terminals()[1]!.providerTurnId,
          requestRuntimeRestart: true,
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(closeRequested[1]!);
      yield* startTurn("c", 3);
      assert.lengthOf(processQueues, 3);

      yield* exitFirstProcess;
      yield* finishTurn(2, 3, "00000000-0000-4000-8000-000000002806");
      assert.strictEqual(
        subagentStatus("raced-agent"),
        "cancelled",
        "the first process exited after a Stop, but its subagent is not cancelled",
      );
      assert.strictEqual(
        subagentStatus("own-agent"),
        "running",
        "the first process ended a subagent the second process still ran",
      );

      yield* exitProcess(1, stopSecond);
      yield* startTurn("d", 4);
      yield* finishTurn(2, 4, "00000000-0000-4000-8000-000000002807");
      assert.strictEqual(
        subagentStatus("own-agent"),
        "cancelled",
        "the second process exited after a Stop, but its subagent is not cancelled",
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

  it.effect("streams a background subagent's work while the root turn is idle", () =>
    Effect.gen(function* () {
      const TASK_ID = "task-live-idle";
      const TOOL_USE_ID = "toolu-live-idle";
      const STRADDLING_BASH = "toolu-live-straddling-bash";
      const IDLE_BASH = "toolu-live-idle-bash";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const latestToolItem = (nativeId: string) =>
        harness.events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === nativeId,
        );
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-live-idle-1"),
          text: "Audit in the background.",
          attachments: [],
        }),
      );
      for (const frame of [
        makeSubagentTaskStartedFrame({
          taskId: TASK_ID,
          toolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000951",
        }),
        ...makeSubagentAssistantFrames({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000952",
          bashToolUseId: STRADDLING_BASH,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [{ task_id: TASK_ID, task_type: "local_agent", description: "Audit" }],
          uuid: "00000000-0000-4000-8000-000000000961",
          session_id: WAKE_NATIVE_SESSION,
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000953",
          result: "Auditing in the background.",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitTerminal(1);

      for (const frame of [
        makeSubagentToolResultFrame({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000954",
          toolUseId: STRADDLING_BASH,
        }),
        ...makeSubagentAssistantFrames({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000955",
          text: "Still auditing.",
          bashToolUseId: IDLE_BASH,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "task_progress",
          task_id: TASK_ID,
          description: "Reading the last commits",
          uuid: "00000000-0000-4000-8000-000000000956",
          session_id: WAKE_NATIVE_SESSION,
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.until(() => {
        const event = latestToolItem(IDLE_BASH);
        return event?.type === "turn_item.updated" && event.turnItem.status === "running";
      });
      yield* harness.until(() =>
        harness.events.some(
          (event) =>
            event.type === "subagent.updated" &&
            event.subagent.progress === "Reading the last commits",
        ),
      );
      // The subagent backgrounds that shell; Claude names it by its command alone.
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: "idle-shell",
          tool_use_id: IDLE_BASH,
          description: "git log -5",
          is_backgrounded: true,
          parent_task_id: TASK_ID,
          task_type: "local_bash",
          uuid: "00000000-0000-4000-8000-000000000960",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* harness.until(() =>
        harness.events.some(
          (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.pendingBackgroundTasks?.some(
              (task) => task.taskId === "idle-shell",
            ) === true,
        ),
      );
      const idleShell = latestToolItem(IDLE_BASH);
      assert.deepInclude(
        harness.events
          .findLast((event) => event.type === "provider_thread.updated")
          ?.providerThread.pendingBackgroundTasks?.find((task) => task.taskId === "idle-shell"),
        {
          command: "git log -5",
          itemId: idleShell?.type === "turn_item.updated" ? idleShell.turnItem.id : undefined,
        },
      );
      const routing = subagentRouting(harness.events, [STRADDLING_BASH, IDLE_BASH]);
      assert.deepEqual(routing.assistantTexts(routing.childThreadId), ["Still auditing."]);
      const straddling = latestToolItem(STRADDLING_BASH);
      const straddlingItem =
        straddling?.type === "turn_item.updated" ? straddling.turnItem : undefined;
      assert.equal(straddlingItem?.status, "completed");
      assert.equal(
        straddlingItem?.type === "command_execution" ? straddlingItem.input : undefined,
        "git log -5",
      );
      assert.equal(harness.continuationRequests.length, 0);

      for (const frame of [
        makeSubagentToolResultFrame({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000957",
          toolUseId: IDLE_BASH,
        }),
        makeSubagentNotificationFrame({
          taskId: TASK_ID,
          toolUseId: TOOL_USE_ID,
          summary: "Still auditing.",
          uuid: "00000000-0000-4000-8000-000000000958",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitContinuation(1);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000959",
          result: "The auditor finished.",
        }),
      );
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-live-idle-2"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 2,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.awaitTerminal(2);

      const finalRouting = subagentRouting(harness.events, [STRADDLING_BASH, IDLE_BASH]);
      assert.deepEqual(finalRouting.assistantTexts(finalRouting.childThreadId), [
        "Still auditing.",
      ]);
      for (const nativeId of [STRADDLING_BASH, IDLE_BASH]) {
        assert.deepEqual(
          [...(finalRouting.toolThreadIds.get(nativeId) ?? [])],
          [finalRouting.childThreadId],
        );
        const statuses = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === nativeId
            ? [`${event.turnItem.type}:${event.turnItem.status}`]
            : [],
        );
        assert.deepEqual(statuses, ["command_execution:running", "command_execution:completed"]);
      }
      const finalSubagent = harness.events.findLast((event) => event.type === "subagent.updated");
      assert.equal(
        finalSubagent?.type === "subagent.updated" && finalSubagent.subagent.status,
        "completed",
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

  // Claude reports a background subagent `completed` when its turn ends while
  // its own background shell still runs. When that shell finishes, Claude
  // resumes the subagent with a new task_started for the same task and launch
  // tool_use_id while the root is idle. Frame order mirrors a live capture.
  it.effect("reopens a completed background subagent that resumes while the root is idle", () =>
    Effect.gen(function* () {
      const TASK_ID = "ae3f32459af762a5f";
      const LAUNCH = "toolu_01LcidmwEK1Y6GC6LpX3kvxX";
      const OWN_SHELL = "toolu_01QAahgijM2KRBBSkWxnui4g";
      const RESUMED_BASH = "toolu_01CkA1juicPNCtQrqKL8h6Rz";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      let sequence = 0;
      const system = (frame: object) =>
        claudeSdkFrame({
          type: "system",
          ...frame,
          uuid: `00000000-0000-4000-8000-0000000162${String(++sequence).padStart(2, "0")}`,
          session_id: WAKE_NATIVE_SESSION,
        });
      const agentEntry = (runId: string) => ({
        task_id: TASK_ID,
        run_id: runId,
        task_type: "local_agent",
        subagent_type: "general-purpose",
        description: "Audit recent commits",
      });
      const shellEntry = (taskId: string) => ({
        task_id: taskId,
        run_id: `run-${taskId}`,
        task_type: "local_bash",
        description: "Sleep",
        parent_task_id: TASK_ID,
      });
      const roster = (tasks: ReadonlyArray<object>) =>
        system({ subtype: "background_tasks_changed", tasks });
      const shellStarted = (taskId: string, toolUseId: string) =>
        system({
          subtype: "task_started",
          task_id: taskId,
          tool_use_id: toolUseId,
          task_type: "local_bash",
          description: "Sleep",
        });
      const startTurn = (ordinal: number, continuation: boolean) =>
        harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(`attempt-claude-self-resume-${ordinal}`),
            text: continuation ? "Background task completed." : "Launch a background agent.",
            attachments: [],
            providerTurnOrdinal: ordinal,
            ...(continuation
              ? {
                  messageCreatedBy: "agent" as const,
                  messageCreationSource: "provider" as const,
                }
              : {}),
          }),
        );
      const subagentUpdates = () =>
        harness.events.flatMap((event) =>
          event.type === "subagent.updated" ? [event.subagent] : [],
        );

      yield* startTurn(1, false);
      for (const frame of [
        roster([agentEntry("run-1")]),
        {
          ...makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: LAUNCH,
            uuid: "00000000-0000-4000-8000-000000016101",
          }),
          run_id: "run-1",
        },
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000016102", result: "LAUNCHED" }),
      ]) {
        yield* harness.offerAndWait(frame);
      }
      yield* Queue.take(harness.terminalReceipts);

      // The subagent starts its own background shell, ends its turn, and
      // Claude reports it completed; the parent wakes, answers, goes idle.
      for (const frame of [
        ...makeSubagentAssistantFrames({
          parentToolUseId: LAUNCH,
          uuid: "00000000-0000-4000-8000-000000016103",
          bashToolUseId: OWN_SHELL,
        }),
        roster([agentEntry("run-1"), shellEntry("b455x9pq5")]),
        shellStarted("b455x9pq5", OWN_SHELL),
        makeSubagentToolResultFrame({
          parentToolUseId: LAUNCH,
          uuid: "00000000-0000-4000-8000-000000016104",
          toolUseId: OWN_SHELL,
        }),
        makeSubagentNotificationFrame({
          taskId: TASK_ID,
          toolUseId: LAUNCH,
          summary: "WAITING",
          uuid: "00000000-0000-4000-8000-000000016105",
        }),
        roster([shellEntry("b455x9pq5")]),
        wakeTurnInit,
      ]) {
        yield* harness.offerAndWait(frame);
      }
      yield* Queue.take(harness.continuationReceipts);
      yield* startTurn(2, true);
      yield* harness.offerAndWait(
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000016106", result: "Noted." }),
      );
      yield* Queue.take(harness.terminalReceipts);

      // Its shell finishes and Claude resumes it under a new native run.
      for (const frame of [
        system({
          subtype: "task_notification",
          task_id: "b455x9pq5",
          tool_use_id: OWN_SHELL,
          status: "completed",
          summary: "Background command completed (exit code 0)",
          output_file: "/tmp/b455x9pq5.output",
        }),
        roster([]),
        roster([agentEntry("run-2")]),
        {
          ...makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: LAUNCH,
            uuid: "00000000-0000-4000-8000-000000016107",
          }),
          run_id: "run-2",
        },
      ]) {
        yield* harness.offerAndWait(frame);
      }
      // Events reach the app only through a run, and the launching run ended
      // with the interim completion.
      assert.equal(harness.continuationRequests.length, 2);

      yield* Queue.take(harness.continuationReceipts);
      yield* startTurn(3, true);
      // Claude does not wake the root for this, so the root must not stay busy.
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
      yield* startTurn(4, false);
      yield* harness.offerAndWait(
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000016110", result: "PONG" }),
      );
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
      for (const frame of [
        ...makeSubagentAssistantFrames({
          parentToolUseId: LAUNCH,
          uuid: "00000000-0000-4000-8000-000000016108",
          bashToolUseId: RESUMED_BASH,
        }),
        shellStarted("beyhxkdpc", RESUMED_BASH),
        roster([agentEntry("run-2"), shellEntry("beyhxkdpc")]),
      ]) {
        yield* harness.offerAndWait(frame);
      }
      // Events are ordered: once this roster is recorded, so is every earlier event.
      yield* harness.until(() =>
        harness.events.some(
          (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.pendingBackgroundTasks?.some(
              (task) => task.taskId === "beyhxkdpc",
            ) === true,
        ),
      );
      const resumed = subagentUpdates().at(-1);
      assert.equal(resumed?.status, "running");
      assert.isNull(resumed?.completedAt);
      assert.equal(resumed?.runId, "run-attempt-claude-self-resume-3");
      const routing = subagentRouting(harness.events, [RESUMED_BASH]);
      assert.deepEqual(
        [...(routing.toolThreadIds.get(RESUMED_BASH) ?? [])],
        [routing.childThreadId],
      );

      yield* harness.offerAndWait(
        makeSubagentNotificationFrame({
          taskId: TASK_ID,
          toolUseId: LAUNCH,
          summary: "DONE",
          uuid: "00000000-0000-4000-8000-000000016109",
        }),
      );
      yield* harness.until(() => subagentUpdates().at(-1)?.result === "DONE");
      assert.equal(subagentUpdates().at(-1)?.status, "completed");
      yield* harness.until(() =>
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === "DONE",
        ),
      );
      const childMessageTexts = new Map<string, string>();
      for (const event of harness.events) {
        if (event.type === "message.updated" && event.message.threadId === routing.childThreadId) {
          childMessageTexts.set(event.message.id, event.message.text);
        }
      }
      assert.deepEqual(
        [...childMessageTexts.values()].filter((text) => text === "WAITING" || text === "DONE"),
        ["WAITING", "DONE"],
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

  it.effect("keeps a nested subagent's launch in order while the root turn is idle", () =>
    Effect.gen(function* () {
      const OUTER_TASK_ID = "task-idle-outer";
      const OUTER_TOOL_USE_ID = "toolu-idle-outer";
      const NESTED_TASK_ID = "task-idle-nested";
      const NESTED_TOOL_USE_ID = "toolu-idle-nested";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-idle-nested-1"),
          text: "Audit in the background.",
          attachments: [],
        }),
      );
      for (const frame of [
        makeSubagentTaskStartedFrame({
          taskId: OUTER_TASK_ID,
          toolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000971",
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000972",
          result: "Auditing in the background.",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitTerminal(1);

      for (const frame of [
        claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: "msg_idle_nested_launch",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: NESTED_TOOL_USE_ID,
                name: "Agent",
                input: { description: "Nested check", prompt: "Reply with NESTED_OK" },
              },
            ],
          },
          parent_tool_use_id: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000973",
          session_id: WAKE_NATIVE_SESSION,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: NESTED_TASK_ID,
          tool_use_id: NESTED_TOOL_USE_ID,
          description: "Nested check",
          subagent_type: "general-purpose",
          is_backgrounded: false,
          spawn_depth: 2,
          task_type: "local_agent",
          prompt: "Reply with NESTED_OK",
          uuid: "00000000-0000-4000-8000-000000000974",
          session_id: WAKE_NATIVE_SESSION,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "task_progress",
          task_id: OUTER_TASK_ID,
          description: "Waiting on the nested check",
          uuid: "00000000-0000-4000-8000-000000000984",
          session_id: WAKE_NATIVE_SESSION,
        }),
        ...makeSubagentAssistantFrames({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000988",
          messageId: "msg_idle_outer_working",
          text: "OUTER_WORKING",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.until(() =>
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === "OUTER_WORKING",
        ),
      );
      assert.lengthOf(harness.continuationRequests, 0);
      for (const frame of [
        ...makeSubagentAssistantFrames({
          parentToolUseId: NESTED_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000975",
          text: "NESTED_OK",
        }),
        makeSubagentNotificationFrame({
          taskId: NESTED_TASK_ID,
          toolUseId: NESTED_TOOL_USE_ID,
          summary: "NESTED_OK",
          uuid: "00000000-0000-4000-8000-000000000976",
        }),
        makeSubagentToolResultFrame({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000977",
          toolUseId: NESTED_TOOL_USE_ID,
        }),
        ...makeSubagentAssistantFrames({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000978",
          text: "OUTER_DONE",
        }),
        makeSubagentNotificationFrame({
          taskId: OUTER_TASK_ID,
          toolUseId: OUTER_TOOL_USE_ID,
          summary: "OUTER_DONE",
          uuid: "00000000-0000-4000-8000-000000000979",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitContinuation(1);
      yield* harness.until(() =>
        harness.events.some(
          (event) =>
            event.type === "subagent.updated" &&
            event.subagent.progress === "Waiting on the nested check",
        ),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000980",
          result: "The audit finished.",
        }),
      );
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-idle-nested-2"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 2,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.awaitTerminal(2);

      assert.isFalse(
        harness.events.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === NESTED_TOOL_USE_ID,
        ),
      );
      const finalSubagents = new Map(
        harness.events.flatMap((event) =>
          event.type === "subagent.updated"
            ? [[event.subagent.nativeTaskRef?.nativeId, event.subagent] as const]
            : [],
        ),
      );
      const outer = finalSubagents.get(OUTER_TASK_ID);
      const nested = finalSubagents.get(NESTED_TASK_ID);
      assert.equal(outer?.status, "completed");
      assert.equal(nested?.status, "completed");
      assert.equal(nested?.parentNodeId, outer?.id);
      assert.deepEqual(
        subagentRouting(harness.events, []).assistantTexts(outer?.childThreadId ?? undefined),
        ["OUTER_WORKING", "OUTER_DONE"],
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

  it.effect("ends an earlier turn's nested subagent while the root turn is idle", () =>
    Effect.gen(function* () {
      const OUTER_TASK_ID = "task-earlier-outer";
      const OUTER_TOOL_USE_ID = "toolu-earlier-outer";
      const NESTED_TASK_ID = "task-earlier-nested";
      const NESTED_TOOL_USE_ID = "toolu-earlier-nested";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const userTurn = (attemptId: string, providerTurnOrdinal: number) =>
        harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(attemptId),
            text: "Keep auditing.",
            attachments: [],
            providerTurnOrdinal,
          }),
        );
      yield* userTurn("attempt-claude-earlier-nested-1", 1);
      for (const frame of [
        makeSubagentTaskStartedFrame({
          taskId: OUTER_TASK_ID,
          toolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000a01",
        }),
        claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: "msg_earlier_nested_launch",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: NESTED_TOOL_USE_ID,
                name: "Agent",
                input: { description: "Nested check", prompt: "Reply with NESTED_OK" },
              },
            ],
          },
          parent_tool_use_id: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000a02",
          session_id: WAKE_NATIVE_SESSION,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: NESTED_TASK_ID,
          tool_use_id: NESTED_TOOL_USE_ID,
          description: "Nested check",
          subagent_type: "general-purpose",
          is_backgrounded: false,
          spawn_depth: 2,
          task_type: "local_agent",
          prompt: "Reply with NESTED_OK",
          uuid: "00000000-0000-4000-8000-000000000a03",
          session_id: WAKE_NATIVE_SESSION,
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000a04",
          result: "Auditing in the background.",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitTerminal(1);
      yield* userTurn("attempt-claude-earlier-nested-2", 2);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000a05", result: "Still on it." }),
      );
      yield* harness.awaitTerminal(2);

      for (const frame of [
        makeSubagentNotificationFrame({
          taskId: NESTED_TASK_ID,
          toolUseId: NESTED_TOOL_USE_ID,
          summary: "NESTED_OK",
          uuid: "00000000-0000-4000-8000-000000000a06",
        }),
        makeSubagentToolResultFrame({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000a07",
          toolUseId: NESTED_TOOL_USE_ID,
        }),
        ...makeSubagentAssistantFrames({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000a08",
          text: "OUTER_AFTER_NESTED",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.until(() =>
        harness.events.some(
          (event) =>
            event.type === "message.updated" && event.message.text === "OUTER_AFTER_NESTED",
        ),
      );

      assert.isFalse(
        harness.events.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === NESTED_TOOL_USE_ID,
        ),
      );
      const nested = harness.events.findLast(
        (event) =>
          event.type === "subagent.updated" &&
          event.subagent.nativeTaskRef?.nativeId === NESTED_TASK_ID,
      );
      assert.equal(nested?.type === "subagent.updated" && nested.subagent.status, "completed");
      assert.lengthOf(harness.continuationRequests, 0);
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

  it.effect("keeps an idle-launched nested subagent completed through a sibling's wake", () =>
    Effect.gen(function* () {
      const OUTER_TASK_ID = "task-16355-outer";
      const OUTER_TOOL_USE_ID = "toolu-16355-outer";
      const NESTED_TASK_ID = "task-16355-nested";
      const NESTED_TOOL_USE_ID = "toolu-16355-nested";
      const SIBLING_TASK_ID = "task-16355-sibling";
      const SIBLING_TOOL_USE_ID = "toolu-16355-sibling";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const nestedStatuses = () =>
        harness.events.flatMap((event) =>
          event.type === "subagent.updated" &&
          event.subagent.nativeTaskRef?.nativeId === NESTED_TASK_ID
            ? [event.subagent.status]
            : [],
        );
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-16355-1"),
          text: "Run two audits in the background.",
          attachments: [],
        }),
      );
      for (const frame of [
        makeSubagentTaskStartedFrame({
          taskId: OUTER_TASK_ID,
          toolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000016301",
        }),
        makeSubagentTaskStartedFrame({
          taskId: SIBLING_TASK_ID,
          toolUseId: SIBLING_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000016302",
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000016303",
          result: "Both audits run in the background.",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitTerminal(1);

      // The background subagent launches a foreground nested one while the root is idle.
      for (const frame of [
        claudeSdkFrame({
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            id: "msg_16355_nested_launch",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: NESTED_TOOL_USE_ID,
                name: "Agent",
                input: { description: "Nested check", prompt: "Sleep, then reply NESTED_OK" },
              },
            ],
          },
          parent_tool_use_id: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000016304",
          session_id: WAKE_NATIVE_SESSION,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: NESTED_TASK_ID,
          tool_use_id: NESTED_TOOL_USE_ID,
          description: "Nested check",
          subagent_type: "general-purpose",
          is_backgrounded: false,
          spawn_depth: 2,
          task_type: "local_agent",
          prompt: "Sleep, then reply NESTED_OK",
          uuid: "00000000-0000-4000-8000-000000016305",
          session_id: WAKE_NATIVE_SESSION,
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "task_progress",
          task_id: NESTED_TASK_ID,
          description: "Sleeping",
          uuid: "00000000-0000-4000-8000-000000016306",
          session_id: WAKE_NATIVE_SESSION,
        }),
      ]) {
        yield* harness.offerAndWait(frame);
      }

      // A user turn runs while the nested and then the outer subagent finish.
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-16355-2"),
          text: "Sleep for a while.",
          attachments: [],
          providerTurnOrdinal: 2,
        }),
      );
      yield* harness.until(() => harness.offeredMessages.length === 2);
      for (const frame of [
        makeSubagentNotificationFrame({
          taskId: NESTED_TASK_ID,
          toolUseId: NESTED_TOOL_USE_ID,
          summary: "NESTED_OK",
          uuid: "00000000-0000-4000-8000-000000016307",
        }),
        makeSubagentToolResultFrame({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000016308",
          toolUseId: NESTED_TOOL_USE_ID,
        }),
        ...makeSubagentAssistantFrames({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000016309",
          text: "OUTER_DONE",
        }),
        makeSubagentNotificationFrame({
          taskId: OUTER_TASK_ID,
          toolUseId: OUTER_TOOL_USE_ID,
          summary: "OUTER_DONE",
          uuid: "00000000-0000-4000-8000-000000016310",
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000016311",
          result: "Slept.",
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitTerminal(2);

      // The sibling's completion wakes a continuation while the root is idle.
      for (const frame of [
        makeSubagentNotificationFrame({
          taskId: SIBLING_TASK_ID,
          toolUseId: SIBLING_TOOL_USE_ID,
          summary: "SIBLING_DONE",
          uuid: "00000000-0000-4000-8000-000000016312",
        }),
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000016313",
          text: "Both audits finished.",
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000016314",
          result: "Both audits finished.",
          origin: { kind: "task-notification" },
        }),
      ]) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitContinuation(1);
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-16355-3"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 3,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.awaitTerminal(3);

      assert.equal(nestedStatuses().at(-1), "completed");
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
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

  it.effect.each(["exit", "Stop"] as const)(
    "settles a plain background subagent and its open call on %s after the root turn completes",
    (reason) =>
      Effect.gen(function* () {
        const TOOL_USE_ID = "toolu-idle-exit";
        const BASH = "toolu-idle-exit-bash";
        const harness = yield* makeWakeHarnessWithOptions({ close: Queue.shutdown });
        const now = yield* DateTime.now;
        const bashStatuses = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
              ? [`${event.turnItem.type}:${event.turnItem.status}`]
              : [],
          );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-exit"),
            text: "Audit in the background.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(
          makeSubagentTaskStartedFrame({
            taskId: "task-idle-exit",
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000981",
          }),
        );
        const started = yield* Queue.take(harness.subagentReceipts);
        assert.equal(started.subagent.status, "running");
        for (const frame of makeSubagentAssistantFrames({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000982",
          bashToolUseId: BASH,
        })) {
          yield* harness.offerAndWait(frame);
        }
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000983",
            result: "Auditing in the background.",
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "completed");
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
        assert.deepEqual(bashStatuses(), ["command_execution:running"]);

        if (reason === "Stop") {
          yield* harness.runtime.interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId: terminal.providerTurnId,
            requestRuntimeRestart: true,
          });
        } else {
          yield* Queue.shutdown(harness.sdkMessages);
        }
        let ended = yield* Queue.take(harness.subagentReceipts);
        while (ended.subagent.status === "running") {
          ended = yield* Queue.take(harness.subagentReceipts);
        }
        assert.equal(ended.subagent.nativeTaskRef?.nativeId, "task-idle-exit");
        assert.equal(ended.subagent.status, reason === "Stop" ? "cancelled" : "failed");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        assert.deepEqual(bashStatuses(), [
          "command_execution:running",
          reason === "Stop" ? "command_execution:interrupted" : "command_execution:failed",
        ]);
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

  it.effect.each(["before", "after"] as const)(
    "keeps a subagent call's result when the CLI exits before the drain (result %s the nested launch's)",
    (bashResultOrder) =>
      Effect.gen(function* () {
        const OUTER_TASK_ID = "task-exit-buffered-outer";
        const OUTER_TOOL_USE_ID = "toolu-exit-buffered-outer";
        const NESTED_TASK_ID = "task-exit-buffered-nested";
        const NESTED_TOOL_USE_ID = "toolu-exit-buffered-nested";
        const BASH = "toolu-exit-buffered-bash";
        const harness = yield* makeWakeHarnessWithOptions({ freshQueueOnReopen: true });
        const now = yield* DateTime.now;
        const bashItems = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
              ? [
                  `${event.turnItem.type}:${event.turnItem.status}:${JSON.stringify("input" in event.turnItem ? event.turnItem.input : null)}`,
                ]
              : [],
          );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-exit-buffered-1"),
            text: "Audit in the background.",
            attachments: [],
          }),
        );
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: OUTER_TASK_ID,
            toolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001001",
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001002",
            result: "Auditing in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* harness.awaitTerminal(1);

        for (const frame of makeSubagentAssistantFrames({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000001003",
          bashToolUseId: BASH,
        })) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* harness.until(() => bashItems().length === 1);

        const bashResultFrame = makeSubagentToolResultFrame({
          parentToolUseId: OUTER_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000001006",
          toolUseId: BASH,
        });
        for (const frame of [
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_exit_buffered_nested_launch",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: NESTED_TOOL_USE_ID,
                  name: "Agent",
                  input: { description: "Nested check", prompt: "Reply with NESTED_OK" },
                },
              ],
            },
            parent_tool_use_id: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001004",
            session_id: WAKE_NATIVE_SESSION,
          }),
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: NESTED_TASK_ID,
            tool_use_id: NESTED_TOOL_USE_ID,
            description: "Nested check",
            subagent_type: "general-purpose",
            is_backgrounded: false,
            spawn_depth: 2,
            task_type: "local_agent",
            prompt: "Reply with NESTED_OK",
            uuid: "00000000-0000-4000-8000-000000001005",
            session_id: WAKE_NATIVE_SESSION,
          }),
          ...(bashResultOrder === "before" ? [bashResultFrame] : []),
          ...makeSubagentAssistantFrames({
            parentToolUseId: NESTED_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001007",
            text: "NESTED_OK",
          }),
          makeSubagentNotificationFrame({
            taskId: NESTED_TASK_ID,
            toolUseId: NESTED_TOOL_USE_ID,
            summary: "NESTED_OK",
            uuid: "00000000-0000-4000-8000-000000001008",
          }),
          makeSubagentToolResultFrame({
            parentToolUseId: OUTER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001009",
            toolUseId: NESTED_TOOL_USE_ID,
          }),
          ...(bashResultOrder === "after" ? [bashResultFrame] : []),
          makeSubagentNotificationFrame({
            taskId: OUTER_TASK_ID,
            toolUseId: OUTER_TOOL_USE_ID,
            summary: "OUTER_DONE",
            uuid: "00000000-0000-4000-8000-000000001010",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* harness.awaitContinuation(1);

        yield* Queue.shutdown(harness.sdkMessages);
        yield* harness.until(() =>
          harness.events.some(
            (event) =>
              event.type === "subagent.updated" &&
              event.subagent.nativeTaskRef?.nativeId === OUTER_TASK_ID &&
              event.subagent.status === "completed",
          ),
        );
        yield* yieldTicks(50);
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-exit-buffered-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        assert.equal(harness.processQueues.length, 2);
        yield* Queue.offer(
          harness.processQueues[1]!,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001011",
            result: "The audit finished.",
          }),
        );
        yield* harness.awaitTerminal(2);

        const input = JSON.stringify("git log -5");
        assert.deepEqual(bashItems(), [
          `command_execution:running:${input}`,
          `command_execution:completed:${input}`,
        ]);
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
    "ends a subagent's SendMessage with its result when the CLI exits while the resume waits",
    () =>
      Effect.gen(function* () {
        const SENDER_TASK_ID = "task-exit-resume-sender";
        const SENDER_TOOL_USE_ID = "toolu-exit-resume-sender";
        const RESUMED_TASK_ID = "task-exit-resume-target";
        const RESUMED_TOOL_USE_ID = "toolu-exit-resume-target";
        const SEND = "toolu-exit-resume-sendmessage";
        const SEND_INPUT = { to: RESUMED_TASK_ID, message: "Check the last commit again." };
        const harness = yield* makeWakeHarnessWithOptions({ freshQueueOnReopen: true });
        const now = yield* DateTime.now;
        const sendItems = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === SEND
              ? [
                  `${event.turnItem.type}:${event.turnItem.status}:${JSON.stringify("input" in event.turnItem ? event.turnItem.input : null)}`,
                ]
              : [],
          );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-exit-resume-1"),
            text: "Run two auditors in the background.",
            attachments: [],
          }),
        );
        for (const frame of [
          makeSubagentTaskStartedFrame({
            taskId: SENDER_TASK_ID,
            toolUseId: SENDER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001101",
          }),
          makeSubagentTaskStartedFrame({
            taskId: RESUMED_TASK_ID,
            toolUseId: RESUMED_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001102",
          }),
          makeSubagentNotificationFrame({
            taskId: RESUMED_TASK_ID,
            toolUseId: RESUMED_TOOL_USE_ID,
            summary: "First answer.",
            uuid: "00000000-0000-4000-8000-000000001103",
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001104",
            result: "Auditing in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* harness.awaitTerminal(1);

        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_exit_resume_sendmessage",
              type: "message",
              role: "assistant",
              content: [{ type: "tool_use", id: SEND, name: "SendMessage", input: SEND_INPUT }],
            },
            parent_tool_use_id: SENDER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001105",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* harness.until(() => sendItems().length >= 1);

        for (const frame of [
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: RESUMED_TASK_ID,
            tool_use_id: SEND,
            description: "Audit recent commits",
            is_backgrounded: true,
            task_type: "local_agent",
            prompt: SEND_INPUT.message,
            uuid: "00000000-0000-4000-8000-000000001106",
            session_id: WAKE_NATIVE_SESSION,
          }),
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: SEND, content: "Message sent." }],
            },
            parent_tool_use_id: SENDER_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000001107",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeSubagentNotificationFrame({
            taskId: RESUMED_TASK_ID,
            toolUseId: SEND,
            summary: "Second answer.",
            uuid: "00000000-0000-4000-8000-000000001108",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* harness.awaitContinuation(1);
        const beforeExit = sendItems();

        yield* Queue.shutdown(harness.sdkMessages);
        yield* yieldTicks(50);
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-exit-resume-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        assert.equal(harness.processQueues.length, 2);
        yield* Queue.offer(
          harness.processQueues[1]!,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000001109",
            result: "The audit finished.",
          }),
        );
        yield* harness.awaitTerminal(2);

        const input = JSON.stringify(SEND_INPUT);
        assert.deepEqual(beforeExit, [`dynamic_tool:running:${input}`]);
        assert.deepEqual(sendItems(), [
          `dynamic_tool:running:${input}`,
          `dynamic_tool:completed:${input}`,
        ]);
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
    ["", "none"],
    [" behind another subagent's start without one", "before"],
    [" when another subagent's start without one arrives between its frames", "between"],
  ] as const)(
    "keeps a subagent's frames in order when a late progress names its tool use while the root is idle%s",
    ([, otherStart]) =>
      Effect.gen(function* () {
        const TASK_ID = "task-late-owner-idle";
        const TOOL_USE_ID = "toolu-late-owner-idle";
        const BASH = "toolu-late-owner-idle-bash";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const bashStatuses = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
              ? [`${event.turnItem.type}:${event.turnItem.status}`]
              : [],
          );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-late-owner-idle-1"),
            text: "Audit in the background.",
            attachments: [],
          }),
        );
        for (const frame of [
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: TASK_ID,
            description: "Audit recent commits",
            subagent_type: "general-purpose",
            is_backgrounded: true,
            task_type: "local_agent",
            prompt: "Audit the last five commits.",
            uuid: "00000000-0000-4000-8000-000000000a01",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000a02",
            result: "Auditing in the background.",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* harness.awaitTerminal(1);

        const otherStartFrame = claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: "task-late-owner-other",
          description: "Check the changelog",
          subagent_type: "general-purpose",
          is_backgrounded: true,
          task_type: "local_agent",
          prompt: "Check the changelog.",
          uuid: "00000000-0000-4000-8000-000000000a09",
          session_id: WAKE_NATIVE_SESSION,
        });
        const progressFrame = claudeSdkFrame({
          type: "system",
          subtype: "task_progress",
          task_id: TASK_ID,
          tool_use_id: TOOL_USE_ID,
          description: "Reading the last commits",
          usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 },
          uuid: "00000000-0000-4000-8000-000000000a04",
          session_id: WAKE_NATIVE_SESSION,
        });
        const bashResultFrame = makeSubagentToolResultFrame({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000a05",
          toolUseId: BASH,
        });
        for (const frame of [
          ...(otherStart === "before" ? [otherStartFrame] : []),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000a03",
            text: "First.",
            bashToolUseId: BASH,
          }),
          ...(otherStart === "between"
            ? [otherStartFrame, bashResultFrame, progressFrame]
            : [progressFrame, bashResultFrame]),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000a06",
            text: "Second.",
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "Second.",
            uuid: "00000000-0000-4000-8000-000000000a07",
          }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* harness.awaitContinuation(1);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000a08",
            result: "The auditor finished.",
          }),
        );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-late-owner-idle-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* harness.awaitTerminal(2);

        const routing = subagentRouting(harness.events, [BASH]);
        const childTexts = routing.assistantTexts(routing.childThreadId);
        const statuses = bashStatuses();
        const trace = harness.events.flatMap((event) =>
          event.type === "message.updated" &&
          event.message.role === "assistant" &&
          event.message.threadId === routing.childThreadId
            ? [`text:${event.message.text}#${event.message.id}`]
            : event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
              ? [`bash:${event.turnItem.status}`]
              : [],
        );
        assert.deepEqual(childTexts, ["First.", "Second."], `trace: ${JSON.stringify(trace)}`);
        assert.deepEqual(
          [...(routing.toolThreadIds.get(BASH) ?? [])],
          [routing.childThreadId],
          `trace: ${JSON.stringify(trace)}`,
        );
        assert.deepEqual(
          statuses,
          ["command_execution:running", "command_execution:completed"],
          `trace: ${JSON.stringify(trace)}`,
        );
        assert.isTrue(
          harness.events.some(
            (event) =>
              event.type === "subagent.updated" &&
              event.subagent.progress === "Reading the last commits",
          ),
        );
        assert.lengthOf(harness.continuationRequests, 1);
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

  it.effect("holds subagent frames that precede task_started and shows its result once", () =>
    Effect.gen(function* () {
      const TASK_ID = "task-early-subagent";
      const TOOL_USE_ID = "toolu-early-subagent";
      const FINAL_REPORT = "Early auditor done.";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-early-subagent"),
          text: "Run an auditor.",
          attachments: [],
        }),
      );
      const frames = [
        // Child frames can precede the task_started that registers their subagent.
        ...makeSubagentAssistantFrames({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000321",
          text: "Starting early.",
          bashToolUseId: "toolu-early-bash",
        }),
        makeSubagentToolResultFrame({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000322",
          toolUseId: "toolu-early-bash",
        }),
        makeSubagentTaskStartedFrame({
          taskId: TASK_ID,
          toolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000323",
        }),
        ...makeSubagentAssistantFrames({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000324",
          text: "Still working.",
        }),
        claudeSdkFrame({
          type: "system",
          subtype: "task_progress",
          task_id: TASK_ID,
          description: "Checking the diffs",
          uuid: "00000000-0000-4000-8000-000000000325",
          session_id: WAKE_NATIVE_SESSION,
        }),
        ...makeSubagentAssistantFrames({
          parentToolUseId: TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000326",
          text: FINAL_REPORT,
        }),
        makeSubagentNotificationFrame({
          taskId: TASK_ID,
          toolUseId: TOOL_USE_ID,
          summary: FINAL_REPORT,
          uuid: "00000000-0000-4000-8000-000000000327",
        }),
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000328",
          result: "The auditor finished.",
        }),
      ];
      for (const frame of frames) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      yield* harness.awaitTerminal(1);

      const routing = subagentRouting(harness.events, ["toolu-early-bash"]);
      assert.isDefined(routing.childThreadId);
      // Agents quote this id back to prismux_thread_send/prismux_thread_read.
      const childThreadId = routing.childThreadId ?? "";
      assert.notInclude(childThreadId, "%");
      assert.isAtMost(childThreadId.length, 64);
      assert.deepEqual(
        [...(routing.toolThreadIds.get("toolu-early-bash") ?? [])],
        [routing.childThreadId],
      );
      assert.deepEqual(routing.assistantTexts(routing.childThreadId), [
        "Starting early.",
        "Still working.",
        FINAL_REPORT,
      ]);
      assert.deepEqual(routing.assistantTexts(harness.threadId), ["The auditor finished."]);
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

  it.effect.each([false, true])(
    "drops an idle start superseded by live completion, later resume %s",
    (resume) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const startTurn = (ordinal: number, continuation = false) =>
          harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: DateTime.makeUnsafe(0),
              attemptId: RunAttemptId.make(`attempt-stale-start-${ordinal}`),
              providerTurnOrdinal: ordinal,
              text: "Continue work.",
              attachments: [],
              ...(continuation
                ? {
                    messageCreatedBy: "agent" as const,
                    messageCreationSource: "provider" as const,
                  }
                : {}),
            }),
          );
        const started = (taskId: string, suffix: string) =>
          makeSubagentTaskStartedFrame({
            taskId,
            toolUseId: `toolu-${taskId}`,
            uuid: `00000000-0000-4000-8000-${suffix}`,
          });
        const finished = (taskId: string, suffix: string) =>
          makeSubagentNotificationFrame({
            taskId,
            toolUseId: `toolu-${taskId}`,
            summary: "Finished audit.",
            uuid: `00000000-0000-4000-8000-${suffix}`,
          });
        yield* startTurn(1);
        yield* harness.offerAndWait(started("stale-agent", "000000004001"));
        yield* harness.offerAndWait(started("wake-agent", "000000004002"));
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000004003",
            result: "Agents launched.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);
        yield* harness.offerAndWait(started("stale-agent", "000000004004"));
        yield* startTurn(2);
        yield* harness.offerAndWait(finished("stale-agent", "000000004005"));
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000004006",
            result: "User turn finished.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);
        if (resume) yield* harness.offerAndWait(started("stale-agent", "000000004007"));
        yield* harness.offerAndWait(finished("wake-agent", "000000004008"));
        yield* Queue.take(harness.continuationReceipts);
        yield* startTurn(3, true);
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000004009",
            result: "Wake finished.",
          }),
        );
        yield* Queue.take(harness.terminalReceipts);
        const latest = harness.events.findLast(
          (event) =>
            event.type === "subagent.updated" &&
            event.subagent.nativeTaskRef?.nativeId === "stale-agent",
        );
        assert.equal(latest?.type, "subagent.updated");
        if (latest?.type !== "subagent.updated") return;
        assert.equal(latest.subagent.status, resume ? "running" : "completed");
        assert.equal(latest.subagent.result, resume ? null : "Finished audit.");
        assert.equal(latest.subagent.completedAt === null, resume);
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
