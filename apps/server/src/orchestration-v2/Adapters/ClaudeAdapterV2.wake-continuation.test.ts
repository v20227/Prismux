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
  WAKE_TASK_ID,
  WAKE_SUMMARY,
  WAKE_ASSISTANT_TEXT,
  WAKE_RESULT_TEXT,
  claudeSdkFrame,
  wakeTaskStarted,
  makeAssistantTextFrame,
  makeAssistantErrorFrame,
  makeResultFrame,
  turnOneResult,
  wakeNotification,
  wakeAssistant,
  wakeTurnInit,
  wakeResult,
  STALE_TASK_NOTIFICATION_RESULT_TEXT,
  staleTaskNotificationResult,
  makeWakeHarnessWithOptions,
  makeWakeHarness,
  providerThreadRosterEvents,
} from "./ClaudeAdapterV2.wake-testkit.ts";

describe("ClaudeAdapterV2 background wake turns", () => {
  it.effect("buffers wake output and requests a single continuation run", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-1"),
          text: "Run the build in the background.",
          attachments: [],
        }),
      );
      yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
      yield* Queue.offer(harness.sdkMessages, turnOneResult);
      yield* harness.awaitTerminal(1);
      assert.equal(harness.terminalEvents()[0]?.status, "completed");
      assert.isTrue(yield* harness.hasPendingBackgroundWork);
      assert.lengthOf(harness.continuationRequests, 0);

      yield* harness.offerAndWait(wakeNotification);
      assert.lengthOf(harness.continuationRequests, 0);
      assert.isFalse(yield* harness.hasPendingBackgroundWork);

      yield* Queue.offer(harness.sdkMessages, wakeAssistant);
      yield* harness.awaitContinuation(1);
      assert.equal(harness.continuationRequests[0]?.threadId, harness.threadId);
      assert.equal(harness.continuationRequests[0]?.providerThreadId, harness.providerThread.id);
      assert.equal(harness.continuationRequests[0]?.driver, ClaudeAdapterV2.CLAUDE_PROVIDER);
      assert.equal(harness.continuationRequests[0]?.detail, WAKE_SUMMARY);

      yield* harness.offerAndWait(wakeResult);
      assert.lengthOf(harness.continuationRequests, 1);
      assert.lengthOf(harness.terminalEvents(), 1);
      assert.isTrue(yield* harness.hasPendingBackgroundWork);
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

  it.effect("starts the wake run when Claude opens the wake turn, before its output", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-init-1"),
          text: "Run the build in the background.",
          attachments: [],
        }),
      );
      yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
      yield* Queue.offer(harness.sdkMessages, turnOneResult);
      yield* harness.awaitTerminal(1);

      yield* harness.offerAndWait(wakeNotification);
      assert.lengthOf(harness.continuationRequests, 0);
      yield* harness.offerAndWait(wakeTurnInit);
      assert.lengthOf(harness.continuationRequests, 1);
      assert.equal(harness.continuationRequests[0]?.detail, WAKE_SUMMARY);

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-init-2"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 2,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      assert.lengthOf(harness.terminalEvents(), 1);

      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.offerAndWait(wakeResult);
      yield* harness.awaitTerminal(2);
      assert.equal(harness.terminalEvents()[1]?.status, "completed");
      assert.lengthOf(harness.continuationRequests, 1);
      assert.isTrue(
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === WAKE_RESULT_TEXT,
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

  it.effect("offers a later wake after an earlier wake's continuation dispatch failed", () =>
    Effect.gen(function* () {
      const SECOND_TASK_ID = "b2ndwake";
      const SECOND_TOOL_USE_ID = "toolu_second_wake";
      const SECOND_SUMMARY = 'Background command "Second sleep" completed (exit code 0)';
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-dispatch-failed-1"),
          text: "Run two builds in the background.",
          attachments: [],
        }),
      );
      yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          ...wakeTaskStarted,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          description: "Second sleep",
          uuid: "00000000-0000-4000-8000-000000000121",
        }),
      );
      yield* Queue.offer(harness.sdkMessages, turnOneResult);
      yield* harness.awaitTerminal(1);

      yield* harness.offerAndWait(wakeNotification);
      yield* harness.offerAndWait(wakeTurnInit);
      assert.lengthOf(harness.continuationRequests, 1);
      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.offerAndWait(wakeResult);

      // A failed dispatch never attaches the wake turn; clearIfCurrent is the only release.
      const failed = harness.continuationRequests[0]!;
      assert.isDefined(failed.clearIfCurrent);
      yield* failed.clearIfCurrent!();
      yield* harness.until(
        () =>
          !(
            providerThreadRosterEvents(harness.events).at(-1)?.providerThread
              .pendingBackgroundTasks ?? []
          ).some((task) => task.taskId === WAKE_TASK_ID),
      );

      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...wakeNotification,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          output_file: `/tmp/claude-replay/tasks/${SECOND_TASK_ID}.output`,
          summary: SECOND_SUMMARY,
          uuid: "00000000-0000-4000-8000-000000000123",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000124" }),
      );
      assert.lengthOf(harness.continuationRequests, 2);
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

  it.effect("keeps a newer wake's output when a stale continuation request is cleared", () =>
    Effect.gen(function* () {
      const SECOND_TASK_ID = "b2ndwake";
      const SECOND_TOOL_USE_ID = "toolu_second_wake";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-stale-clear-1"),
          text: "Run two builds in the background.",
          attachments: [],
        }),
      );
      yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          ...wakeTaskStarted,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          description: "Second sleep",
          uuid: "00000000-0000-4000-8000-000000000131",
        }),
      );
      yield* Queue.offer(harness.sdkMessages, turnOneResult);
      yield* harness.awaitTerminal(1);

      yield* harness.offerAndWait(wakeNotification);
      yield* harness.offerAndWait(wakeTurnInit);
      assert.lengthOf(harness.continuationRequests, 1);
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-stale-clear-2"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 2,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.offerAndWait(wakeResult);
      yield* harness.awaitTerminal(2);

      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...wakeNotification,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          output_file: `/tmp/claude-replay/tasks/${SECOND_TASK_ID}.output`,
          uuid: "00000000-0000-4000-8000-000000000133",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000134" }),
      );
      assert.lengthOf(harness.continuationRequests, 2);

      yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
      yield* harness.offerAndWait(
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000000135",
          text: "Second build done.",
        }),
      );
      yield* harness.offerAndWait(
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000136",
          result: "Second build done.",
          origin: { kind: "task-notification" },
        }),
      );
      assert.lengthOf(harness.continuationRequests, 2);
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-stale-clear-3"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 3,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.awaitTerminal(3);
      assert.isTrue(
        harness.events.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.text === "Second build done.",
        ),
        "clearing the first wake's request must not discard the second wake's output",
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

  it.effect("offers the next wake when a cancelled wake's release arrives after it opened", () =>
    Effect.gen(function* () {
      const SECOND_TASK_ID = "b2ndwake";
      const SECOND_TOOL_USE_ID = "toolu_second_wake";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-late-release"),
          text: "Run two builds in the background.",
          attachments: [],
        }),
      );
      yield* harness.offerAndWait(wakeTaskStarted);
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...wakeTaskStarted,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000141",
        }),
      );
      yield* harness.offerAndWait(turnOneResult);
      yield* harness.awaitTerminal(1);

      yield* harness.offerAndWait(wakeNotification);
      yield* harness.offerAndWait(wakeTurnInit);
      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.offerAndWait(wakeResult);
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...wakeNotification,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000142",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000143" }),
      );
      assert.lengthOf(harness.continuationRequests, 1);

      yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeAssistant, uuid: "00000000-0000-4000-8000-000000000144" }),
      );
      yield* harness.offerAndWait(
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000145", result: "Done." }),
      );
      assert.lengthOf(
        harness.continuationRequests,
        2,
        "the wake that opened before the cancelled wake's release must get its own continuation",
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

  it.effect("does not offer a wake again when it is cancelled before its first root frame", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-early-cancel"),
          text: "Start an agent in the background.",
          attachments: [],
        }),
      );
      yield* harness.offerAndWait(claudeSdkFrame({ ...wakeTaskStarted, task_type: "local_agent" }));
      yield* harness.offerAndWait(turnOneResult);
      yield* harness.awaitTerminal(1);

      yield* harness.offerAndWait(wakeNotification);
      assert.lengthOf(harness.continuationRequests, 1);
      yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
      yield* harness.offerAndWait(wakeTurnInit);
      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.offerAndWait(wakeResult);
      assert.lengthOf(
        harness.continuationRequests,
        1,
        "the cancelled wake must not be offered again",
      );

      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000146" }),
      );
      assert.lengthOf(harness.continuationRequests, 2, "the next wake must be offered");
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

  it.effect("offers a later task's wake when a cancelled wake never opens", () =>
    Effect.gen(function* () {
      const SECOND_TASK_ID = "b2ndwake";
      const SECOND_TOOL_USE_ID = "toolu_second_wake";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-never-opens"),
          text: "Start an agent and a build in the background.",
          attachments: [],
        }),
      );
      yield* harness.offerAndWait(claudeSdkFrame({ ...wakeTaskStarted, task_type: "local_agent" }));
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...wakeTaskStarted,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000151",
        }),
      );
      yield* harness.offerAndWait(turnOneResult);
      yield* harness.awaitTerminal(1);

      // Claude never opens a wake for the agent's notification.
      yield* harness.offerAndWait(wakeNotification);
      assert.lengthOf(harness.continuationRequests, 1);
      yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();

      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...wakeNotification,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          output_file: `/tmp/claude-replay/tasks/${SECOND_TASK_ID}.output`,
          uuid: "00000000-0000-4000-8000-000000000152",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000153" }),
      );
      yield* harness.offerAndWait(
        makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000154", text: "Built." }),
      );
      yield* harness.offerAndWait(
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000155", result: "Built." }),
      );
      assert.lengthOf(
        harness.continuationRequests,
        2,
        "the build's wake must get its own continuation",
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
    { ending: "notification", cancelled: "after its result" },
    { ending: "tool result", cancelled: "after its result" },
    { ending: "tool result", cancelled: "while the subagent ran" },
  ] as const)(
    "does not replay a subagent that finished inside a cancelled wake (ended by $ending, cancelled $cancelled)",
    ({ ending, cancelled }) =>
      Effect.gen(function* () {
        const SECOND_TASK_ID = "b2ndwake";
        const SECOND_TOOL_USE_ID = "toolu_second_wake";
        const SUBAGENT_TASK_ID = "fg-agent";
        const SUBAGENT_TOOL_USE_ID = "toolu-fg-agent";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-finished-subagent"),
            text: "Run two builds in the background.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(wakeTaskStarted);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...wakeTaskStarted,
            task_id: SECOND_TASK_ID,
            tool_use_id: SECOND_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000161",
          }),
        );
        yield* harness.offerAndWait(turnOneResult);
        yield* harness.awaitTerminal(1);

        // The first wake runs a subagent to completion before its result.
        yield* harness.offerAndWait(wakeNotification);
        yield* harness.offerAndWait(wakeTurnInit);
        assert.lengthOf(harness.continuationRequests, 1);
        yield* harness.offerAndWait(wakeAssistant);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            description: "Inspect build output",
            subagent_type: "general-purpose",
            task_type: "local_agent",
            prompt: "Inspect the build output.",
            uuid: "00000000-0000-4000-8000-000000000162",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000168",
              text: "Reading the build log.",
            }),
            parent_tool_use_id: SUBAGENT_TOOL_USE_ID,
          }),
        );
        if (cancelled === "while the subagent ran") {
          yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
        }
        yield* harness.offerAndWait(
          ending === "notification"
            ? claudeSdkFrame({
                type: "system",
                subtype: "task_notification",
                task_id: SUBAGENT_TASK_ID,
                tool_use_id: SUBAGENT_TOOL_USE_ID,
                status: "completed",
                output_file: "/tmp/fg-agent.output",
                summary: "Inspected",
                uuid: "00000000-0000-4000-8000-000000000163",
                session_id: WAKE_NATIVE_SESSION,
              })
            : claudeSdkFrame({
                type: "user",
                uuid: "00000000-0000-4000-8000-000000000163",
                session_id: WAKE_NATIVE_SESSION,
                parent_tool_use_id: null,
                message: {
                  role: "user",
                  content: [
                    {
                      type: "tool_result",
                      tool_use_id: SUBAGENT_TOOL_USE_ID,
                      content: "Inspected",
                    },
                  ],
                },
              }),
        );
        yield* harness.offerAndWait(wakeResult);
        if (cancelled === "after its result") {
          yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
        }

        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...wakeNotification,
            task_id: SECOND_TASK_ID,
            tool_use_id: SECOND_TOOL_USE_ID,
            output_file: `/tmp/claude-replay/tasks/${SECOND_TASK_ID}.output`,
            uuid: "00000000-0000-4000-8000-000000000164",
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000165" }),
        );
        assert.lengthOf(harness.continuationRequests, 2);
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-finished-subagent-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* harness.offerAndWait(
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-000000000166",
            text: "Second build done.",
          }),
        );
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000167",
            result: "Second build done.",
            origin: { kind: "task-notification" },
          }),
        );
        yield* harness.awaitTerminal(2);

        const subagentStatuses = harness.events.flatMap((event) =>
          event.type === "subagent.updated" &&
          event.subagent.nativeTaskRef?.nativeId === SUBAGENT_TASK_ID
            ? [event.subagent.status]
            : [],
        );
        assert.notInclude(
          subagentStatuses,
          "running",
          "a subagent that finished in the cancelled wake must not be replayed as running",
        );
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

  it.effect("offers a cancelled wake once when an empty lifecycle result precedes its turn", () =>
    Effect.gen(function* () {
      const SECOND_TASK_ID = "b2ndwake";
      const SECOND_TOOL_USE_ID = "toolu_second_wake";
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-empty-lifecycle"),
          text: "Run two builds in the background.",
          attachments: [],
        }),
      );
      yield* harness.offerAndWait(wakeTaskStarted);
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...wakeTaskStarted,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          uuid: "00000000-0000-4000-8000-000000000171",
        }),
      );
      yield* harness.offerAndWait(turnOneResult);
      yield* harness.awaitTerminal(1);

      yield* harness.offerAndWait(wakeNotification);
      yield* harness.offerAndWait(wakeTurnInit);
      assert.lengthOf(harness.continuationRequests, 1);
      yield* harness.offerAndWait(
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000172",
          result: "",
          numTurns: 0,
          origin: { kind: "task-notification" },
          terminalReason: null,
        }),
      );
      yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000173" }),
      );
      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.offerAndWait(wakeResult);
      assert.lengthOf(
        harness.continuationRequests,
        1,
        "the cancelled wake must not be offered again",
      );

      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...wakeNotification,
          task_id: SECOND_TASK_ID,
          tool_use_id: SECOND_TOOL_USE_ID,
          output_file: `/tmp/claude-replay/tasks/${SECOND_TASK_ID}.output`,
          uuid: "00000000-0000-4000-8000-000000000174",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000175" }),
      );
      assert.lengthOf(harness.continuationRequests, 2, "the next wake must be offered");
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

  it.effect("does not offer a cancelled wake again for its trailing empty lifecycle result", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-trailing-lifecycle"),
          text: "Run a build in the background.",
          attachments: [],
        }),
      );
      yield* harness.offerAndWait(wakeTaskStarted);
      yield* harness.offerAndWait(turnOneResult);
      yield* harness.awaitTerminal(1);

      yield* harness.offerAndWait(wakeNotification);
      yield* harness.offerAndWait(wakeTurnInit);
      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.offerAndWait(wakeResult);
      yield* harness.offerAndWait(
        claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000176" }),
      );
      yield* harness.offerAndWait(
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000177",
          result: "",
          numTurns: 0,
          origin: { kind: "task-notification" },
          terminalReason: null,
        }),
      );
      assert.lengthOf(harness.continuationRequests, 1);
      yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
      assert.lengthOf(
        harness.continuationRequests,
        1,
        "a lifecycle result after the cancelled wake must not open another continuation",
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
    "before the cancelled wake's result",
    "after the cancelled wake's result",
  ] as const)(
    "offers a subagent's wake that arrives behind a cancelled wake (notified %s)",
    (notified) =>
      Effect.gen(function* () {
        const SUBAGENT_TASK_ID = "bg-agent";
        const SUBAGENT_TOOL_USE_ID = "toolu-bg-agent";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-later-subagent"),
            text: "Run a build and an agent in the background.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(wakeTaskStarted);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...wakeTaskStarted,
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            task_type: "local_agent",
            uuid: "00000000-0000-4000-8000-000000000181",
          }),
        );
        yield* harness.offerAndWait(turnOneResult);
        yield* harness.awaitTerminal(1);

        const subagentNotification = claudeSdkFrame({
          ...wakeNotification,
          task_id: SUBAGENT_TASK_ID,
          tool_use_id: SUBAGENT_TOOL_USE_ID,
          output_file: `/tmp/claude-replay/tasks/${SUBAGENT_TASK_ID}.output`,
          summary: "Agent finished",
          uuid: "00000000-0000-4000-8000-000000000182",
        });
        yield* harness.offerAndWait(wakeNotification);
        yield* harness.offerAndWait(wakeTurnInit);
        yield* harness.offerAndWait(wakeAssistant);
        assert.lengthOf(harness.continuationRequests, 1);
        if (notified === "before the cancelled wake's result") {
          yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
          yield* harness.offerAndWait(subagentNotification);
          yield* harness.offerAndWait(wakeResult);
        } else {
          yield* harness.offerAndWait(wakeResult);
          yield* harness.offerAndWait(subagentNotification);
          yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
        }
        assert.lengthOf(
          harness.continuationRequests,
          2,
          "the subagent's wake must get its own continuation",
        );
        assert.equal(harness.continuationRequests[1]?.detail, "Agent finished");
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

  it.effect.each(["none", "before", "after", "sibling"] as const)(
    "keeps an exited background command on the roster until its wake run starts (empty level %s notification)",
    (emptyLevel) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const secondTaskId = "second-owed-wake";
        const taskIds = emptyLevel === "sibling" ? [WAKE_TASK_ID, secondTaskId] : [WAKE_TASK_ID];
        const wakeAttemptId = RunAttemptId.make("attempt-claude-wake-roster-2");
        const emptyRoster = claudeSdkFrame({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [],
          uuid: "00000000-0000-4000-8000-000000000204",
          session_id: WAKE_NATIVE_SESSION,
        });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-roster-1"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(wakeTaskStarted);
        if (emptyLevel === "sibling")
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...wakeTaskStarted,
              task_id: secondTaskId,
              tool_use_id: "toolu_second_owed_wake",
              uuid: "00000000-0000-4000-8000-000000000205",
            }),
          );
        const awaitBackgroundTasks = harness.runtime.awaitBackgroundTasks;
        assert.isDefined(awaitBackgroundTasks);
        yield* awaitBackgroundTasks!({
          providerThread: harness.providerThread,
          taskIds,
          awaited: true,
        });
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* harness.awaitTerminal(1);
        const afterFirstTurn = harness.events.length;
        if (emptyLevel === "before" || emptyLevel === "sibling")
          yield* harness.offerAndWait(emptyRoster);
        yield* harness.offerAndWait(wakeNotification);
        if (emptyLevel === "after") yield* harness.offerAndWait(emptyRoster);
        // Query replacement reads the internal roster, which the exit already cleared.
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        yield* harness.offerAndWait(wakeTurnInit);
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: wakeAttemptId,
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* harness.offerAndWait(wakeAssistant);
        yield* harness.offerAndWait(wakeResult);
        yield* harness.awaitTerminal(2);

        const wakeStart = harness.events.findIndex(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.runAttemptId === wakeAttemptId,
        );
        assert.isAbove(wakeStart, -1);
        const rosters = harness.events.flatMap((event, index) =>
          event.type === "provider_thread.updated" &&
          event.providerThread.id === harness.providerThread.id &&
          index >= afterFirstTurn
            ? [
                {
                  beforeWake: index < wakeStart,
                  pendingWork: event.pendingBackgroundWork === true,
                  taskIds: (event.providerThread.pendingBackgroundTasks ?? []).map((task) => [
                    task.taskId,
                    task.awaited === true,
                  ]),
                },
              ]
            : [],
        );
        assert.deepEqual(
          rosters.filter((roster) => roster.beforeWake).map((roster) => roster.taskIds),
          rosters.filter((roster) => roster.beforeWake).map(() => taskIds.map((id) => [id, true])),
        );
        assert.isTrue(
          rosters.filter((roster) => roster.beforeWake).every((roster) => roster.pendingWork),
        );
        assert.deepEqual(
          rosters.at(-1)?.taskIds,
          emptyLevel === "sibling" ? [[secondTaskId, true]] : [],
        );
        if (emptyLevel === "sibling") {
          assert.isTrue(rosters.at(-1)?.pendingWork);
          yield* harness.offerAndWait(
            claudeSdkFrame({
              ...wakeNotification,
              task_id: secondTaskId,
              tool_use_id: "toolu_second_owed_wake",
              uuid: "00000000-0000-4000-8000-000000000206",
            }),
          );
          yield* harness.offerAndWait(
            claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000207" }),
          );
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-owed-sibling-3"),
              text: "Second command completed.",
              attachments: [],
              providerTurnOrdinal: 3,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* harness.offerAndWait(
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000208",
              text: "Second command finished.",
            }),
          );
          yield* harness.offerAndWait(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000209",
              result: "Second command finished.",
              origin: { kind: "task-notification" },
            }),
          );
          yield* harness.awaitTerminal(3);
          assert.deepEqual(
            providerThreadRosterEvents(harness.events).at(-1)?.providerThread
              .pendingBackgroundTasks,
            [],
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
  );

  it.effect.each([true, false])(
    "carries a rejected wake rate limit into the continuation failure (event=%s)",
    (standaloneEvent) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const resetsAt = 1790298600;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-limit-1"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* Queue.take(harness.terminalReceipts);

        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        if (standaloneEvent) {
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "rate_limit_event",
              rate_limit_info: {
                status: "rejected",
                rateLimitType: "five_hour",
                resetsAt,
                overageStatus: "rejected",
              },
              uuid: "00000000-0000-4000-8000-000000000630",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        }
        assert.lengthOf(harness.continuationRequests, 0);
        yield* harness.offerAndWait(
          makeAssistantErrorFrame({
            uuid: "00000000-0000-4000-8000-000000000631",
            error: "rate_limit",
            apiErrorParams: {
              rate_limit_info: {
                status: "rejected",
                rateLimitType: "five_hour",
                // A conflicting embedded time must not replace the event for this window.
                resetsAt: standaloneEvent ? resetsAt + 3_600 : resetsAt,
              },
            },
          }),
        );
        assert.lengthOf(harness.continuationRequests, 1);
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000632",
            result: "You've hit your session limit · resets 11:10am (Australia/Sydney)",
            isError: true,
            apiErrorStatus: 429,
            terminalReason: "api_error",
            origin: { kind: "task-notification" },
          }),
        );
        assert.lengthOf(harness.continuationRequests, 1);

        // An empty session-task lifecycle result arriving before T3 opens the
        // wake run must not replace the root's terminal usage-limit result.
        yield* harness.offerAndWait(wakeTurnInit);
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000633",
            result: "",
            numTurns: 0,
            origin: { kind: "task-notification" },
            terminalReason: null,
          }),
        );

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-limit-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal?.status, "failed");
        if (terminal === undefined || terminal.status !== "failed") return;
        assert.equal(terminal.failure.class, "usage_limit");
        assert.equal(terminal.failure.resetAt, "2026-09-25T01:10:00.000Z");
        if (standaloneEvent) {
          const pause = yield* Queue.take(harness.systemNoticeReceipts);
          assert.equal(pause.turnItem.type, "system_notice");
          if (pause.turnItem.type !== "system_notice") return;
          assert.include(pause.turnItem.message, "This turn is paused until the 5-hour limit");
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

  it.effect(
    "dates a buffered wake gateway limit from its arrival, not the continuation replay",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-gateway-1"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* Queue.take(harness.terminalReceipts);

        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        yield* harness.offerAndWait(
          makeAssistantErrorFrame({
            uuid: "00000000-0000-4000-8000-000000000634",
            error: "server_error",
          }),
        );
        assert.lengthOf(harness.continuationRequests, 1);
        const arrivedAt = yield* DateTime.now;
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000635",
            result:
              'API Error: 503 [cpa/claude-opus-5-5] [429]: {"type":"error","error":{"type":"rate_limit_error","message":"All credentials are cooling down"}} (reset after 2h54m21s)',
            isError: true,
            apiErrorStatus: 503,
            terminalReason: "api_error",
            origin: { kind: "task-notification" },
          }),
        );

        yield* TestClock.adjust("1 hour");
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-wake-gateway-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(terminal.failure.class, "usage_limit");
        assert.equal(
          terminal.failure.resetAt,
          DateTime.formatIso(
            DateTime.makeUnsafe(
              DateTime.toEpochMillis(arrivedAt) + (2 * 3_600 + 54 * 60 + 21) * 1_000,
            ),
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

  it.effect("leaves buffered wake messages for the continuation queued behind a user turn", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      const settingsPath = NodePath.join(directory, "settings.json");
      yield* fileSystem.writeFileString(settingsPath, "{}");
      const harness = yield* makeWakeHarnessWithOptions({
        settings: { ...DEFAULT_CLAUDE_SETTINGS, launchArgs: `--settings "${settingsPath}"` },
      });
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-4a"),
          text: "Run the build in the background.",
          attachments: [],
        }),
      );
      yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
      yield* Queue.offer(harness.sdkMessages, turnOneResult);
      yield* harness.awaitTerminal(1);
      yield* Queue.offer(harness.sdkMessages, wakeNotification);
      yield* Queue.offer(harness.sdkMessages, wakeResult);
      yield* harness.awaitContinuation(1);

      yield* fileSystem.remove(settingsPath);
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-4b"),
          text: "How is the build going?",
          attachments: [],
          providerTurnOrdinal: 2,
        }),
      );

      yield* harness.until(() => harness.offeredMessages.length === 2);
      assert.lengthOf(harness.terminalEvents(), 1);
      assert.isTrue(yield* harness.hasPendingBackgroundWork);

      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000105",
          result: "The build passed; nothing else pending.",
        }),
      );
      yield* harness.awaitTerminal(2);
      assert.equal(harness.terminalEvents()[1]?.status, "completed");
      assert.isFalse(
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === WAKE_RESULT_TEXT,
        ),
      );

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-4c"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 3,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.awaitTerminal(3);
      assert.equal(harness.terminalEvents()[2]?.status, "completed");
      assert.lengthOf(harness.offeredMessages, 2);
      assert.isTrue(
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === WAKE_RESULT_TEXT,
        ),
      );
      assert.isFalse(
        harness.events.some(
          (event) =>
            event.type !== "provider_thread.updated" &&
            JSON.stringify(event).includes(WAKE_TASK_ID),
        ),
      );
      assert.isFalse(yield* harness.hasPendingBackgroundWork);

      // The continuation settled with no result of its own, so a late suggestion belongs to B.
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "prompt_suggestion",
          suggestion: "Check the build logs",
          uuid: "00000000-0000-4000-8000-000000000692",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      const userTurn = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now,
        attemptId: RunAttemptId.make("attempt-claude-wake-4d"),
        text: "Ship it.",
        attachments: [],
        providerTurnOrdinal: 4,
      });
      yield* harness.runtime.startTurn(userTurn);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000693", result: "Shipped." }),
      );
      yield* harness.awaitTerminal(4);
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "prompt_suggestion",
          suggestion: "Open the release notes",
          uuid: "00000000-0000-4000-8000-000000000694",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* harness.until(() =>
        harness.events.some((event) => event.type === "prompt_suggestion.updated"),
      );
      assert.deepEqual(
        harness.events.flatMap((event) =>
          event.type === "prompt_suggestion.updated" ? [[event.runId, event.text]] : [],
        ),
        [[userTurn.runId, "Open the release notes"]],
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

  it.effect("settles a continuation whose wake turn a user turn absorbed", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-absorbed-1"),
          text: "Run the build in the background.",
          attachments: [],
        }),
      );
      yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
      yield* Queue.offer(harness.sdkMessages, wakeNotification);
      yield* Queue.offer(harness.sdkMessages, turnOneResult);
      yield* harness.awaitTerminal(1);
      yield* harness.offerAndWait(wakeTurnInit);
      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.awaitContinuation(1);

      // Claude folds this prompt into the wake turn it already opened, so one result ends both.
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-absorbed-2"),
          text: "Any update on the pull request?",
          attachments: [],
          providerTurnOrdinal: 2,
        }),
      );
      yield* harness.until(() => harness.offeredMessages.length === 2);
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000140",
          result: "Checks passed and the pull request is up to date.",
        }),
      );
      yield* harness.awaitTerminal(2);

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-absorbed-3"),
          text: "Background task completed.",
          attachments: [],
          providerTurnOrdinal: 3,
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );
      yield* harness.awaitTerminal(3);
      assert.equal(harness.terminalEvents()[2]?.status, "completed");
      assert.isTrue(
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === WAKE_ASSISTANT_TEXT,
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

  it.effect.each(["before", "after"] as const)(
    "offers a later wake when a wake a user turn absorbed is cancelled %s that turn ends",
    (cancelled) =>
      Effect.gen(function* () {
        const SECOND_TASK_ID = "b2ndwake";
        const SECOND_TOOL_USE_ID = "toolu_second_wake";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-absorbed-cancel-1"),
            text: "Run two builds in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            ...wakeTaskStarted,
            task_id: SECOND_TASK_ID,
            tool_use_id: SECOND_TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000191",
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* harness.awaitTerminal(1);
        yield* harness.offerAndWait(wakeTurnInit);
        yield* harness.offerAndWait(wakeAssistant);
        yield* harness.awaitContinuation(1);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-wake-absorbed-cancel-2"),
            text: "Any update on the pull request?",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        yield* harness.until(() => harness.offeredMessages.length === 2);
        if (cancelled === "before") {
          yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
        }
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000192",
            result: "Checks passed and the pull request is up to date.",
          }),
        );
        yield* harness.awaitTerminal(2);
        if (cancelled === "after") {
          yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
        }

        yield* harness.offerAndWait(
          claudeSdkFrame({
            ...wakeNotification,
            task_id: SECOND_TASK_ID,
            tool_use_id: SECOND_TOOL_USE_ID,
            output_file: `/tmp/claude-replay/tasks/${SECOND_TASK_ID}.output`,
            uuid: "00000000-0000-4000-8000-000000000193",
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({ ...wakeTurnInit, uuid: "00000000-0000-4000-8000-000000000194" }),
        );
        assert.lengthOf(harness.continuationRequests, 2, "the later wake must be offered");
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

  it.effect("ignores a zero-turn task-notification origin result during a normal user turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const probeAssistantText = "Probe after stale task-notification result.";
      const recoveryAssistantText = "Recovered after the interrupt; continuing.";
      const staleResultText = STALE_TASK_NOTIFICATION_RESULT_TEXT;
      const hasMessageText = (text: string) =>
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === text,
        );

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-stale-notif-1"),
          text: "Continue after interrupt.",
          attachments: [],
        }),
      );
      yield* harness.until(() => harness.offeredMessages.length === 1);

      // After interrupt recovery, stale task notifications and their results can precede the root stream.
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "task_notification",
          task_id: "task-stale-stopped",
          tool_use_id: "toolu-stale-stopped",
          status: "stopped",
          output_file: "/tmp/task-stale-stopped.log",
          summary: "",
          uuid: "00000000-0000-4000-8000-000000000107",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(harness.sdkMessages, staleTaskNotificationResult);
      yield* Queue.offer(
        harness.sdkMessages,
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-00000000010a",
          text: probeAssistantText,
        }),
      );

      yield* harness.until(() => hasMessageText(probeAssistantText));
      assert.lengthOf(harness.terminalEvents(), 0);
      assert.isFalse(hasMessageText(staleResultText));

      yield* Queue.offer(
        harness.sdkMessages,
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000000108",
          text: recoveryAssistantText,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000109",
          result: recoveryAssistantText,
        }),
      );

      yield* harness.awaitTerminal(1);
      assert.equal(harness.terminalEvents()[0]?.status, "completed");
      assert.isTrue(hasMessageText(recoveryAssistantText));
      assert.isFalse(hasMessageText(staleResultText));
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

  it.effect("does not count the echo of a live model switch as background work", () =>
    Effect.gen(function* () {
      const idleUserFrame = (uuid: string, content: string, isReplay: boolean) =>
        claudeSdkFrame({
          type: "user",
          message: { role: "user", content },
          parent_tool_use_id: null,
          ...(isReplay ? { isReplay } : {}),
          uuid,
          session_id: WAKE_NATIVE_SESSION,
        });
      // As the CLI does, answer setModel with its echo before the next turn attaches.
      const harness = yield* makeWakeHarnessWithOptions({
        setModel: (model, offerAndWait) =>
          offerAndWait(
            idleUserFrame(
              "00000000-0000-4000-8000-000000000b01",
              `<local-command-stdout>Set model to \`${model}\`</local-command-stdout>`,
              true,
            ),
          ),
      });
      const now = yield* DateTime.now;
      const turn = (ordinal: number, model: string) =>
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make(`attempt-claude-model-switch-echo:${ordinal}`),
          text: `Request ${ordinal}`,
          attachments: [],
          providerTurnOrdinal: ordinal,
          modelSelection: { instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID, model },
        });
      const settle = Effect.gen(function* () {
        yield* harness.offerAndWait(turnOneResult);
        yield* Queue.take(harness.terminalReceipts);
      });
      yield* harness.runtime.startTurn(turn(1, "claude-opus-5-5"));
      yield* settle;
      yield* harness.runtime.startTurn(turn(2, "claude-sonnet-4-6"));
      yield* settle;

      assert.deepInclude(harness.liveSelectionChanges, { model: "claude-sonnet-4-6" });
      assert.lengthOf(harness.continuationRequests, 0);
      assert.isFalse(yield* harness.hasPendingBackgroundWork);

      // A root user frame the CLI produced on its own still marks a wake.
      yield* harness.offerAndWait(
        idleUserFrame("00000000-0000-4000-8000-000000000b02", "A background task finished.", false),
      );
      assert.isTrue(yield* harness.hasPendingBackgroundWork);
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
    "emits one interrupted terminal for a positive task-notification result racing interrupt",
    () =>
      Effect.gen(function* () {
        const closeGate = yield* Deferred.make<void>();
        const testScope = yield* Scope.Scope;
        yield* Scope.addFinalizer(testScope, Deferred.succeed(closeGate, undefined));
        const interruptStarted = yield* Deferred.make<void>();
        const harness = yield* makeWakeHarnessWithOptions({
          close: (sdkMessages) =>
            Deferred.await(closeGate).pipe(Effect.andThen(Queue.shutdown(sdkMessages))),
          stopTask: () => Effect.void,
          interrupt: Deferred.succeed(interruptStarted, undefined),
        });
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const now = yield* DateTime.now;
        const attemptId = RunAttemptId.make("attempt-claude-interrupt-positive-notif");
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId,
            text: "Stop this task.",
            attachments: [],
          }),
        );
        yield* harness.runtime
          .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(interruptStarted);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000115",
            result: "Late result after interrupt.",
            numTurns: 7,
            origin: { kind: "task-notification" },
          }),
        );
        const terminalized = Exit.isSuccess(yield* harness.awaitTerminal(1).pipe(Effect.exit));
        yield* Deferred.succeed(closeGate, undefined);
        assert.isTrue(terminalized);
        assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
        assert.lengthOf(harness.terminalEvents(), 1);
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

  it.effect("settles a continuation turn immediately when no wake output is buffered", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-wake-3"),
          text: "Background task completed.",
          attachments: [],
          messageCreatedBy: "agent",
          messageCreationSource: "provider",
        }),
      );

      yield* harness.awaitTerminal(1);
      assert.equal(harness.terminalEvents()[0]?.status, "completed");
      assert.lengthOf(harness.offeredMessages, 0);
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
