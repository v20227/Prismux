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
  WAKE_TOOL_USE_ID,
  WAKE_TASK_DESCRIPTION,
  claudeSdkFrame,
  wakeTaskStarted,
  makeAssistantTextFrame,
  makeAssistantErrorFrame,
  makeResultFrame,
  turnOneResult,
  wakeNotification,
  wakeTurnInit,
  makeWakeHarnessWithOptions,
  makeWakeHarness,
  providerThreadRosterEvents,
} from "./ClaudeAdapterV2.wake-testkit.ts";
import type { TaskToolCall } from "./ClaudeAdapterV2.wake-testkit.ts";

describe("ClaudeAdapterV2 background wake turns", () => {
  function taskToolFrames(
    tool: TaskToolCall,
    nextUuid: () => string,
    options?: {
      parentToolUseId?: string;
      isError?: boolean;
      extraToolResult?: boolean;
      nonExecutionKind?: string;
    },
  ): ReadonlyArray<SDKMessage> {
    const uuid = nextUuid();
    const toolUseId = `tool-${uuid}`;
    const parentToolUseId = options?.parentToolUseId ?? null;
    return [
      claudeSdkFrame({
        type: "assistant",
        message: {
          id: `msg_${uuid}`,
          model: "claude-sonnet-4-6",
          type: "message",
          role: "assistant",
          content: [{ type: "tool_use", id: toolUseId, name: tool.name, input: tool.input }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
        parent_tool_use_id: parentToolUseId,
        uuid,
        session_id: WAKE_NATIVE_SESSION,
      }),
      claudeSdkFrame({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: toolUseId,
              content:
                parentToolUseId !== null && tool.name === "TaskCreate"
                  ? `Task #${tool.output.task.id} created successfully: ${tool.output.task.subject}`
                  : parentToolUseId !== null && tool.name === "TaskUpdate"
                    ? tool.output.success
                      ? `Updated task #${tool.output.taskId} ${tool.output.updatedFields.join(", ")}`
                      : tool.output.error
                    : "Task tool finished.",
              ...(options?.isError === undefined ? {} : { is_error: options.isError }),
            },
            ...(options?.extraToolResult
              ? [{ type: "tool_result", tool_use_id: "unrelated-tool", content: "ok" }]
              : []),
          ],
        },
        // Like real Claude, subagent results carry only the text, no `tool_use_result`.
        ...(parentToolUseId === null ? { tool_use_result: tool.output } : {}),
        ...(options?.nonExecutionKind === undefined
          ? {}
          : {
              tool_result_meta: [{ id: toolUseId, non_execution_kind: options.nonExecutionKind }],
            }),
        parent_tool_use_id: parentToolUseId,
        uuid: nextUuid(),
        session_id: WAKE_NATIVE_SESSION,
      }),
    ];
  }

  const makeTaskToolHarnessWithOptions = (environment: NodeJS.ProcessEnv = {}) =>
    Effect.gen(function* () {
      const configDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3-claude-tasks-",
      });
      const path = yield* Path.Path;
      const harness = yield* makeWakeHarnessWithOptions({
        environment: {
          CLAUDE_CONFIG_DIR: path.relative(CLAUDE_TEST_RUNTIME_POLICY.cwd ?? ".", configDir),
          ...environment,
        },
      });
      let sequence = 600;
      let turn = 0;
      const nextUuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
      const startTurn = Effect.fnUntraced(function* () {
        turn++;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-claude-task-tools-${turn}`),
            providerTurnOrdinal: turn,
            text: "Update the task list.",
            attachments: [],
          }),
        );
      });
      const call = Effect.fnUntraced(function* (
        tool: TaskToolCall,
        options?: Parameters<typeof taskToolFrames>[2],
      ) {
        for (const frame of taskToolFrames(tool, nextUuid, options)) {
          yield* harness.offerAndWait(frame);
        }
      });
      const finishTurn = Effect.fnUntraced(function* () {
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: nextUuid(), result: "Task list updated." }),
        );
        return yield* Queue.take(harness.terminalReceipts);
      });
      const plans = () =>
        harness.events.flatMap((event) =>
          event.type === "plan.updated" && event.plan.kind === "todo_list" ? [event.plan] : [],
        );
      // Registers a running subagent so frames carrying its tool_use_id as
      // parent_tool_use_id are processed instead of held for an unknown owner.
      const launchSubagent = (toolUseId: string) =>
        harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: `task-${toolUseId}`,
            tool_use_id: toolUseId,
            description: "Work on tasks",
            task_type: "local_agent",
            uuid: nextUuid(),
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
      return { configDir, startTurn, call, launchSubagent, finishTurn, plans };
    });

  const makeTaskToolHarness = makeTaskToolHarnessWithOptions();

  const createTask = (id: string, subject: string): TaskToolCall => ({
    name: "TaskCreate",
    input: { subject: `Requested ${subject}`, description: `Work on ${subject}.` },
    output: { task: { id, subject } },
  });
  const updateTask = (input: TaskUpdateInput, success = true): TaskToolCall => ({
    name: "TaskUpdate",
    input,
    output: { success, taskId: input.taskId, updatedFields: ["status"] },
  });

  it.effect("persists a todo_list from inline Claude task-tool frames", () =>
    Effect.gen(function* () {
      let sequence = 700;
      const nextUuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
      const prompt = "Track a synthetic task.";
      const transcript = yield* ClaudeOrchestratorReplayHarness.decodeTranscript({
        provider: "claudeAgent",
        protocol: "claude-agent-sdk.query",
        version: "1",
        scenario: "claude_task_tools_inline",
        metadata: { nativeSessionId: WAKE_NATIVE_SESSION },
        entries: [
          {
            type: "expect_outbound",
            frame: {
              type: "query.open",
              options: {
                model: "claude-sonnet-4-6",
                tools: { type: "preset", preset: "claude_code" },
                permissionMode: "bypassPermissions",
                allowDangerouslySkipPermissions: true,
                settings: { showThinkingSummaries: true },
                sessionId: WAKE_NATIVE_SESSION,
              },
            },
          },
          {
            type: "expect_outbound",
            frame: {
              type: "prompt.offer",
              message: {
                type: "user",
                message: { role: "user", content: prompt },
                parent_tool_use_id: null,
              },
            },
          },
          ...[
            ...taskToolFrames(createTask("1", "Inspect"), nextUuid),
            ...taskToolFrames(updateTask({ taskId: "1", status: "in_progress" }), nextUuid),
            makeResultFrame({ uuid: nextUuid(), result: "Task recorded." }),
          ].map((frame) => ({ type: "emit_inbound" as const, frame })),
        ],
      } satisfies ProviderReplayTranscript);
      const materialized = yield* materializeFixtureInput({
        scenario: transcript.scenario,
        fixtureInput: { steps: [{ type: "message", text: prompt }] },
        driver: ProviderDriverKind.make("claudeAgent"),
        modelSelection: CLAUDE_MODEL_SELECTION,
      }).pipe(Effect.provide(IdAllocator.layer), provideDeterministicTestRuntime);
      const scenario = { name: transcript.scenario, transcript, ...materialized };
      yield* Effect.gen(function* () {
        const result = yield* runOrchestratorV2Scenario(scenario);
        assertBaseProjection({ result, transcript, runCount: 1, runStatuses: ["completed"] });
        const projection = projectionFor(result, transcript.scenario);
        assertSemanticProjectionIntegrity(projection);
        const plans = projection.plans.filter((plan) => plan.kind === "todo_list");
        assert.lengthOf(plans, 1);
        assert.deepEqual(
          plans[0]?.steps.map(({ id, text, status }) => ({ id, text, status })),
          [{ id: "task-1", text: "Inspect", status: "running" }],
        );
        assert.lengthOf(
          projection.turnItems.filter((item) => item.type === "todo_list"),
          1,
        );
      }).pipe(
        Effect.provide(layerProviderReplay(scenario, ClaudeOrchestratorReplayHarness)),
        provideDeterministicTestRuntime,
        Effect.scoped,
      );
    }),
  );

  it.effect(
    "projects TaskCreate and TaskUpdate into one plan per turn and supersedes it later",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeTaskToolHarness;
        yield* harness.startTurn();
        yield* harness.call(createTask("1", "Inspect"));
        yield* harness.call(createTask("2", "Implement"));
        yield* harness.call(updateTask({ taskId: "1", status: "in_progress" }));
        yield* harness.finishTurn();

        const firstTurnPlans = harness.plans();
        assert.lengthOf(firstTurnPlans, 3);
        assert.equal(new Set(firstTurnPlans.map((plan) => plan.id)).size, 1);
        assert.deepEqual(firstTurnPlans.at(-1)?.steps, [
          { id: "task-1", text: "Inspect", status: "running" },
          { id: "task-2", text: "Implement", status: "pending" },
        ]);
        const firstPlan = firstTurnPlans.at(-1)!;

        yield* harness.startTurn();
        yield* harness.call(updateTask({ taskId: "1", status: "completed", subject: "Inspected" }));
        yield* harness.finishTurn();

        const laterPlans = harness.plans().slice(firstTurnPlans.length);
        assert.lengthOf(laterPlans, 2);
        assert.equal(laterPlans[0]?.id, firstPlan.id);
        assert.equal(laterPlans[0]?.status, "superseded");
        const newPlan = laterPlans[1]!;
        assert.notEqual(newPlan.id, firstPlan.id);
        assert.notEqual(newPlan.runId, firstPlan.runId);
        assert.deepEqual(newPlan.steps, [
          { id: "task-1", text: "Inspected", status: "completed" },
          { id: "task-2", text: "Implement", status: "pending" },
        ]);
      }).pipe(
        Effect.scoped,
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

  it.effect("removes deleted tasks without resurrecting them on later updates or turns", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call(createTask("1", "Discard"));
      yield* harness.call(createTask("2", "Keep"));
      yield* harness.call(updateTask({ taskId: "1", status: "deleted" }));
      yield* harness.call(updateTask({ taskId: "1", status: "pending" }));
      yield* harness.finishTurn();
      assert.lengthOf(harness.plans(), 3);
      assert.deepEqual(harness.plans().at(-1)?.steps, [
        { id: "task-2", text: "Keep", status: "pending" },
      ]);

      yield* harness.startTurn();
      yield* harness.call(updateTask({ taskId: "2", status: "in_progress" }));
      yield* harness.finishTurn();
      assert.deepEqual(harness.plans().at(-1)?.steps, [
        { id: "task-2", text: "Keep", status: "running" },
      ]);
      for (const plan of harness.plans().slice(2)) {
        assert.isFalse(plan.steps.some((step) => step.id === "task-1"));
      }
    }).pipe(
      Effect.scoped,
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
      tool: updateTask({ taskId: "2", status: "completed" }),
      listId: undefined,
      directory: WAKE_NATIVE_SESSION,
      status: "completed",
    },
    {
      tool: createTask("2", "Implement"),
      listId: " list/ID ",
      directory: "list-ID",
      status: "pending",
    },
  ] as const)(
    "recovers persisted tasks on the first $tool.name after restart",
    ({ tool, listId, directory, status }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const harness = yield* makeTaskToolHarnessWithOptions({ CLAUDE_CODE_TASK_LIST_ID: listId });
        const tasksDir = `${harness.configDir}/tasks/${directory}`;
        yield* fs.makeDirectory(tasksDir, { recursive: true });
        // The native tool has already written its result before emitting the SDK frame.
        for (const task of [
          { id: "1", subject: "Inspect", status: "completed" },
          { id: "2", subject: "Implement", status },
          { id: "3", subject: "Internal", status: "pending", metadata: { _internal: true } },
        ]) {
          yield* fs.writeFileString(
            `${tasksDir}/${task.id}.json`,
            JSON.stringify({ description: "", blocks: [], blockedBy: [], ...task }),
          );
        }
        yield* fs.writeFileString(`${tasksDir}/4.json`, "{");
        yield* fs.makeDirectory(`${tasksDir}/5.json`);

        yield* harness.startTurn();
        yield* harness.call(tool);
        assert.equal((yield* harness.finishTurn()).status, "completed");
        assert.deepEqual(
          harness.plans().map((plan) => plan.steps),
          [
            [
              { id: "task-1", text: "Inspect", status: "completed" },
              { id: "task-2", text: "Implement", status },
            ],
          ],
        );
      }).pipe(
        Effect.scoped,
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

  it.effect("publishes nothing when the first TaskUpdate after restart deletes the last task", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const harness = yield* makeTaskToolHarness;
      const tasksDir = `${harness.configDir}/tasks/${WAKE_NATIVE_SESSION}`;
      // Claude has removed the task file before emitting the SDK frame.
      yield* fs.makeDirectory(tasksDir, { recursive: true });
      yield* fs.writeFileString(`${tasksDir}/.highwatermark`, "1");

      yield* harness.startTurn();
      yield* harness.call(updateTask({ taskId: "1", status: "deleted" }));
      assert.equal((yield* harness.finishTurn()).status, "completed");
      // No plan was emitted this session, so the deletion supersedes nothing and publishes
      // no phantom empty todo_list.
      assert.deepEqual(
        harness.plans().map((plan) => plan.steps),
        [],
      );
    }).pipe(
      Effect.scoped,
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

  it.effect("replaces task state with TaskList, including an empty list", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call(createTask("1", "Stale"));
      yield* harness.call({
        name: "TaskList",
        input: {},
        output: {
          tasks: [
            { id: "2", subject: "Queued", status: "pending", blockedBy: [] },
            { id: "3", subject: "Working", status: "in_progress", blockedBy: [] },
            { id: "4", subject: "Done", status: "completed", blockedBy: [] },
          ],
        },
      });
      yield* harness.call(updateTask({ taskId: "1", status: "in_progress" }));
      yield* harness.call(updateTask({ taskId: "2", status: "in_progress" }));
      yield* harness.call({ name: "TaskList", input: {}, output: { tasks: [] } });
      yield* harness.call(updateTask({ taskId: "2", status: "pending" }));
      yield* harness.finishTurn();
      const plans = harness.plans();
      assert.lengthOf(plans, 4);
      assert.deepEqual(plans[1]?.steps, [
        { id: "task-2", text: "Queued", status: "pending" },
        { id: "task-3", text: "Working", status: "running" },
        { id: "task-4", text: "Done", status: "completed" },
      ]);
      assert.deepEqual(plans[2]?.steps, [
        { id: "task-2", text: "Queued", status: "running" },
        { id: "task-3", text: "Working", status: "running" },
        { id: "task-4", text: "Done", status: "completed" },
      ]);
      // An empty TaskList supersedes the previous checklist instead of publishing an empty one.
      assert.deepEqual(plans[3]?.steps, plans[2]?.steps);
      assert.equal(plans[3]?.status, "superseded");
    }).pipe(
      Effect.scoped,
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

  it.effect("applies subagent task tools to the parent turn's shared task list", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call(createTask("1", "Main task"));
      yield* harness.launchSubagent("tool-parent-agent");
      const child = { parentToolUseId: "tool-parent-agent" };
      yield* harness.call(updateTask({ taskId: "1", status: "completed" }), child);
      yield* harness.call(createTask("2", "Child task"), child);
      yield* harness.call(
        {
          name: "TaskUpdate",
          input: { taskId: "2", status: "completed" },
          output: {
            success: false,
            taskId: "2",
            updatedFields: [],
            error: "Tests must pass before completing.",
          },
        },
        child,
      );
      yield* harness.call(updateTask({ taskId: "2", status: "in_progress" }), {
        ...child,
        isError: true,
      });
      // A cancelled call never ran, even without `is_error`.
      yield* harness.call(updateTask({ taskId: "2", status: "completed" }), {
        ...child,
        nonExecutionKind: "cancelled",
      });
      yield* harness.finishTurn();
      const plans = harness.plans();
      assert.lengthOf(plans, 3);
      assert.equal(new Set(plans.map((plan) => plan.id)).size, 1);
      assert.deepEqual(plans.at(-1)?.steps, [
        { id: "task-1", text: "Main task", status: "completed" },
        { id: "task-2", text: "Child task", status: "pending" },
      ]);
    }).pipe(
      Effect.scoped,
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

  it.effect("recovers persisted tasks when a subagent's TaskList comes first", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const harness = yield* makeTaskToolHarness;
      const tasksDir = `${harness.configDir}/tasks/${WAKE_NATIVE_SESSION}`;
      yield* fs.makeDirectory(tasksDir, { recursive: true });
      yield* fs.writeFileString(
        `${tasksDir}/1.json`,
        JSON.stringify({ id: "1", subject: "Inspect", status: "pending", blockedBy: [] }),
      );

      yield* harness.startTurn();
      yield* harness.launchSubagent("tool-parent-agent");
      yield* harness.call(
        { name: "TaskList", input: {}, output: { tasks: [] } },
        { parentToolUseId: "tool-parent-agent" },
      );
      yield* harness.call(updateTask({ taskId: "1", status: "completed" }));
      yield* harness.finishTurn();
      assert.deepEqual(harness.plans().at(-1)?.steps, [
        { id: "task-1", text: "Inspect", status: "completed" },
      ]);
    }).pipe(
      Effect.scoped,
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

  // regression: #14964 structured task output attaches to exactly one tool result
  it.effect("does not associate structured task output with multiple tool results", () =>
    Effect.gen(function* () {
      const harness = yield* makeTaskToolHarness;
      yield* harness.startTurn();
      yield* harness.call(createTask("1", "Ambiguous"), { extraToolResult: true });
      yield* harness.finishTurn();
      assert.deepEqual(harness.plans(), []);
    }).pipe(
      Effect.scoped,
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

  it.effect("resolves API retries on resumed assistant activity", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-api-retry"),
          text: "Open github.com.",
          attachments: [],
        }),
      );

      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "api_retry",
          attempt: 2,
          max_retries: 10,
          retry_delay_ms: 1_500,
          error_status: 529,
          error: "overloaded",
          uuid: "00000000-0000-4000-8000-000000000201",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      const retryItems = () =>
        harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "error" &&
          event.turnItem.retry !== undefined
            ? [event.turnItem]
            : [],
        );
      yield* harness.until(() => retryItems().length === 1);
      const runningRetry = retryItems()[0];
      assert.equal(runningRetry?.status, "running");
      assert.equal(runningRetry?.failure.code, "api_error_529");
      assert.deepEqual(runningRetry?.retry, {
        attempt: 2,
        maxAttempts: 10,
        retryDelayMs: 1_500,
      });

      // The stream starting again settles the retry before any assistant message completes.
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "stream_event",
          event: { type: "message_start", message: { id: "api-retry-recovered-message" } },
          parent_tool_use_id: null,
          session_id: WAKE_NATIVE_SESSION,
          uuid: "00000000-0000-4000-8000-000000000204",
        }),
      );
      yield* harness.until(() => retryItems().length === 2);
      assert.lengthOf(harness.terminalEvents(), 0);
      const recoveredRetry = retryItems()[1];
      assert.equal(recoveredRetry?.id, runningRetry?.id);
      assert.equal(recoveredRetry?.status, "completed");
      assert.equal(recoveredRetry?.title, "Provider recovered");
      yield* Queue.offer(
        harness.sdkMessages,
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000000202",
          text: "Opening GitHub.",
        }),
      );

      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000203",
          result: "Opened GitHub.",
        }),
      );
      yield* harness.awaitTerminal(1);
      // A recovered retry must not fire its budget later.
      yield* TestClock.adjust("10 minutes");
      assert.lengthOf(harness.terminalEvents(), 1);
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

  const offerApiRetry = (harness: Effect.Success<typeof makeWakeHarness>, uuid: string) =>
    Effect.gen(function* () {
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "api_retry",
          attempt: 1,
          max_retries: 10,
          retry_delay_ms: 600,
          error_status: 503,
          error: "server_error",
          uuid,
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* harness.until(() =>
        harness.events.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "error" &&
            event.turnItem.status === "running",
        ),
      );
    });

  it.effect.each(["closed", "interrupt-hangs", "unconfirmed", "close-hangs", "synthetic"] as const)(
    "fails a turn whose API retries outlast the retry budget: %s",
    (response) =>
      Effect.gen(function* () {
        const interruptSent = yield* Deferred.make<void>();
        const closeRequested = yield* Deferred.make<void>();
        const releaseClose = yield* Deferred.make<void>();
        const harness = yield* makeWakeHarnessWithOptions({
          interrupt: Deferred.succeed(interruptSent, undefined).pipe(
            Effect.andThen(response === "interrupt-hangs" ? Effect.never : Effect.void),
          ),
          close: (sdkMessages) =>
            Deferred.succeed(closeRequested, undefined).pipe(
              Effect.andThen(
                response === "close-hangs"
                  ? Deferred.await(releaseClose).pipe(Effect.andThen(Queue.shutdown(sdkMessages)))
                  : response === "unconfirmed"
                    ? Effect.void
                    : Queue.shutdown(sdkMessages),
              ),
            ),
        });
        yield* Effect.addFinalizer(() => Deferred.succeed(releaseClose, undefined));
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-retry-budget"),
            text: "Summarize the repo.",
            attachments: [],
          }),
        );
        yield* offerApiRetry(harness, "00000000-0000-4000-8000-000000000211");
        if (response === "synthetic") {
          // The CLI reports the API error as a <synthetic> assistant frame; that is not recovery.
          yield* Queue.offer(
            harness.sdkMessages,
            claudeSdkFrame({
              type: "assistant",
              message: {
                model: "<synthetic>",
                id: "retry-notice",
                type: "message",
                role: "assistant",
                content: [{ type: "text", text: "API Error: 503" }],
                stop_reason: "end_turn",
                stop_sequence: null,
                usage: {
                  input_tokens: 0,
                  output_tokens: 0,
                  cache_creation_input_tokens: 0,
                  cache_read_input_tokens: 0,
                },
              },
              parent_tool_use_id: null,
              uuid: "retry-notice",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* harness.until(() =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
            ),
          );
        }
        yield* TestClock.adjust("9 minutes");
        assert.lengthOf(harness.terminalEvents(), 0);
        yield* TestClock.adjust("1 minute");
        yield* Deferred.await(interruptSent);
        if (response !== "closed" && response !== "synthetic") {
          yield* TestClock.adjust("20 seconds");
        }
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(terminal.failure.code, "api_error_503");
        assert.equal(terminal.retry?.attempt, 1);
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.isTrue(yield* Deferred.isDone(closeRequested), "the query must be closed");
      }).pipe(
        Effect.scoped,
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

  it.effect("keeps a user Stop interrupted when the retry budget passes before it settles", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-claude-retry-budget-user-stop"),
          text: "Summarize the repo.",
          attachments: [],
        }),
      );
      yield* offerApiRetry(harness, "00000000-0000-4000-8000-000000000212");
      const active = harness.events.find(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      if (active?.type !== "provider_turn.updated")
        return yield* Effect.die("Missing running native turn");
      // The CLI has not confirmed the Stop when the budget passes.
      yield* harness.runtime
        .interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: active.providerTurn.id,
        })
        .pipe(Effect.ignore, Effect.forkScoped);
      yield* TestClock.adjust("10 minutes");
      yield* Queue.shutdown(harness.sdkMessages);
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");
      assert.lengthOf(harness.terminalEvents(), 1);
    }).pipe(
      Effect.scoped,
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

  it.effect.each(["api_error", "overloaded_status"] as const)(
    "fails a success-shaped Claude result with %s",
    (terminalReason) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-structured-terminal-failure"),
            text: "Complete the task.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000205",
            result: "Provider failure details.",
            isError: false,
            ...(terminalReason === "overloaded_status"
              ? { apiErrorStatus: 529 }
              : { terminalReason }),
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.isNotEmpty(terminal.failure.message);
        assert.equal(terminal.failure.class, "provider_error");
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.text === "Provider failure details.",
          ),
        );
        assert.equal(
          terminal.failure.code,
          terminalReason === "overloaded_status" ? "api_error_529" : terminalReason,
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

  // Context exhaustion reports blocking_limit even when the rate-limit window is allowed.
  it.effect.each([
    {
      windowStatus: "allowed",
      expectedClass: "provider_error",
      expectedMessage: "Claude stopped: the prompt exceeds the model's context window.",
    },
    {
      windowStatus: "rejected",
      expectedClass: "usage_limit",
      expectedMessage: "Claude usage limit reached. Send the message again once the limit resets.",
    },
  ] as const)(
    "classifies blocking_limit by its rate-limit evidence ($windowStatus window)",
    ({ windowStatus, expectedClass, expectedMessage }) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-blocking-limit-${windowStatus}`),
            text: "Continue.",
            attachments: [],
          }),
        );
        yield* Queue.offerAll(harness.sdkMessages, [
          claudeSdkFrame({
            type: "rate_limit_event",
            rate_limit_info: { status: windowStatus, rateLimitType: "five_hour" },
            uuid: "00000000-0000-4000-8000-000000000660",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeAssistantErrorFrame({
            uuid: "00000000-0000-4000-8000-000000000661",
            error: "invalid_request",
            text: "Prompt is too long",
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000662",
            result: "Prompt is too long",
            isError: true,
            numTurns: 189,
            terminalReason: "blocking_limit",
          }),
        ]);
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(terminal.failure.class, expectedClass);
        assert.include(terminal.failure.message, expectedMessage);
        assert.equal(terminal.failure.code, "blocking_limit");
        if (expectedClass === "provider_error") {
          assert.include(terminal.failure.message, "/compact");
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
    "uses task_started as an incremental roster fallback, keeps its tool call, and clears internal work on empty snapshot",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const emptyRoster = claudeSdkFrame({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [],
          uuid: "00000000-0000-4000-8000-000000000202",
          session_id: WAKE_NATIVE_SESSION,
        });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-roster-fallback"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_background_command",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: WAKE_TOOL_USE_ID,
                  name: "Bash",
                  input: {
                    command: "python3 audit.py > audit.log 2>&1",
                    run_in_background: true,
                  },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "background-command-launch",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        // Claude moves a long foreground command to the background mid-turn.
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_foreground_command",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: "toolu_moved_build",
                  name: "Bash",
                  input: { command: "vp run build" },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "foreground-command-launch",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "moved-build",
            tool_use_id: "toolu_moved_build",
            description: "vp run build",
            is_backgrounded: false,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000205",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [
              { task_id: WAKE_TASK_ID, task_type: "local_bash", description: "Audit" },
              { task_id: "moved-build", task_type: "local_bash", description: "vp run build" },
            ],
            uuid: "00000000-0000-4000-8000-000000000206",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* harness.awaitTerminal(1);

        const afterStart = providerThreadRosterEvents(harness.events).filter(
          (event) => (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
        );
        assert.isAtLeast(afterStart.length, 1);
        const started = (afterStart.at(-1)?.providerThread.pendingBackgroundTasks ?? [])[0];
        assert.equal(started?.taskId, WAKE_TASK_ID);
        assert.equal(started?.nativeItemId, WAKE_TOOL_USE_ID);

        const command = harness.events.find(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.nativeItemRef?.nativeId === WAKE_TOOL_USE_ID,
        );
        assert.equal(command?.type, "turn_item.updated");
        if (command?.type !== "turn_item.updated") return;
        const details = {
          command: "python3 audit.py > audit.log 2>&1",
          itemId: command.turnItem.id,
        };
        assert.deepInclude(afterStart.at(-1)?.providerThread.pendingBackgroundTasks?.[0], details);
        const movedCommand = harness.events.find(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "toolu_moved_build",
        );
        assert.equal(movedCommand?.type, "turn_item.updated");
        if (movedCommand?.type !== "turn_item.updated") return;
        assert.deepInclude(afterStart.at(-1)?.providerThread.pendingBackgroundTasks?.[1], {
          taskId: "moved-build",
          command: "vp run build",
          itemId: movedCommand.turnItem.id,
        });
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [{ task_id: WAKE_TASK_ID, task_type: "local_bash", description: "Audit" }],
            uuid: "background-command-snapshot",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        assert.deepInclude(
          providerThreadRosterEvents(harness.events).at(-1)?.providerThread
            .pendingBackgroundTasks?.[0],
          details,
        );

        // A foreground command that later moves to the background keeps its tool call too.
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "moved-shell",
            tool_use_id: "toolu_moved_shell",
            description: "Foreground build",
            is_backgrounded: false,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000204",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [
              {
                task_id: "subagent-shell",
                task_type: "local_bash",
                description: "sleep 150",
                parent_task_id: "agent-1",
              },
              {
                task_id: WAKE_TASK_ID,
                task_type: "local_bash",
                description: WAKE_TASK_DESCRIPTION,
              },
              {
                task_id: "moved-shell",
                task_type: "local_bash",
                description: "Foreground build",
              },
            ],
            uuid: "00000000-0000-4000-8000-000000000203",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* harness.until(() =>
          providerThreadRosterEvents(harness.events).some(
            (event) =>
              event.providerThread.pendingBackgroundTasks?.[0]?.parentTaskId === "agent-1" &&
              event.providerThread.pendingBackgroundTasks[1]?.nativeItemId === WAKE_TOOL_USE_ID &&
              event.providerThread.pendingBackgroundTasks[2]?.nativeItemId === "toolu_moved_shell",
          ),
        );

        yield* harness.offerAndWait(emptyRoster);
        assert.include(
          (
            providerThreadRosterEvents(harness.events).at(-1)?.providerThread
              .pendingBackgroundTasks ?? []
          ).map((task) => task.taskId),
          WAKE_TASK_ID,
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

  it.effect("holds only the background tasks the agent marks awaited, until they end", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      const awaitBackgroundTasks = harness.runtime.awaitBackgroundTasks;
      if (awaitBackgroundTasks === undefined) {
        throw new Error("Claude adapter runtime must expose awaitBackgroundTasks.");
      }
      const roster = (tasks: ReadonlyArray<string>, uuid: string) =>
        claudeSdkFrame({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: tasks.map((taskId) => ({
            task_id: taskId,
            task_type: "local_bash",
            description: taskId,
          })),
          uuid,
          session_id: WAKE_NATIVE_SESSION,
        });
      const nextRoster = Effect.fn("nextRoster")(function* (
        matches: (tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>) => boolean,
      ) {
        while (true) {
          const { providerThread } = yield* Queue.take(harness.providerThreadReceipts);
          const tasks = providerThread.pendingBackgroundTasks ?? [];
          if (matches(tasks)) return tasks;
        }
      });
      const marks = (tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>) =>
        tasks.map((task) => [task.taskId, task.awaited === true]);

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-awaited-roster"),
          text: "Run the tests in the background and the dev server.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        roster([WAKE_TASK_ID, "dev-server"], "00000000-0000-4000-8000-000000000301"),
      );
      yield* nextRoster((tasks) => tasks.length === 2);

      const marked = yield* awaitBackgroundTasks({
        providerThread: harness.providerThread,
        taskIds: [WAKE_TASK_ID, "already-finished"],
        awaited: true,
      });
      assert.deepStrictEqual(marked.matched, [WAKE_TASK_ID]);
      assert.deepStrictEqual(
        marks(yield* nextRoster((tasks) => tasks.some((task) => task.awaited === true))),
        [
          [WAKE_TASK_ID, true],
          ["dev-server", false],
        ],
      );
      // A replacing level rebuilds every entry; the mark must survive it.
      yield* Queue.offer(
        harness.sdkMessages,
        roster(["dev-server", WAKE_TASK_ID], "00000000-0000-4000-8000-000000000302"),
      );
      assert.deepStrictEqual(
        marks(yield* nextRoster((tasks) => tasks[0]?.taskId === "dev-server")),
        [
          ["dev-server", false],
          [WAKE_TASK_ID, true],
        ],
      );

      // Once the task ends, a reused id starts unmarked.
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({ ...wakeNotification, uuid: "00000000-0000-4000-8000-000000000303" }),
      );
      yield* nextRoster((tasks) => tasks.length === 1);
      yield* Queue.offer(
        harness.sdkMessages,
        roster(["dev-server", WAKE_TASK_ID], "00000000-0000-4000-8000-000000000304"),
      );
      assert.deepStrictEqual(marks(yield* nextRoster((tasks) => tasks.length === 2)), [
        ["dev-server", false],
        [WAKE_TASK_ID, false],
      ]);

      yield* awaitBackgroundTasks({
        providerThread: harness.providerThread,
        taskIds: ["dev-server"],
        awaited: true,
      });
      assert.deepStrictEqual(
        marks(yield* nextRoster((tasks) => tasks.some((task) => task.awaited === true))),
        [
          ["dev-server", true],
          [WAKE_TASK_ID, false],
        ],
      );
      const released = yield* awaitBackgroundTasks({
        providerThread: harness.providerThread,
        taskIds: ["dev-server"],
        awaited: false,
      });
      assert.deepStrictEqual(released.matched, ["dev-server"]);
      assert.deepStrictEqual(
        marks(yield* nextRoster((tasks) => !tasks.some((task) => task.awaited === true))),
        [
          ["dev-server", false],
          [WAKE_TASK_ID, false],
        ],
      );
      yield* Queue.offer(harness.sdkMessages, turnOneResult);
      yield* Queue.take(harness.terminalReceipts);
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

  it.effect("keeps a running Claude monitor typed after many newer monitors end", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      let frameNumber = 0;
      const nextUuid = () => `00000000-0000-4000-8000-${String(++frameNumber).padStart(12, "0")}`;
      const monitorFrames = (index: number) => {
        const taskId = `monitor-task-${index}`;
        const toolUseId = `toolu_monitor_${index}`;
        const description = `Monitor ${index}`;
        return {
          taskId,
          start: [
            claudeSdkFrame({
              type: "assistant",
              message: {
                model: "claude-sonnet-4-6",
                id: `msg_monitor_${index}`,
                type: "message",
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: toolUseId,
                    name: "Monitor",
                    input: { description, command: "sleep 8 && echo MONITOR_DONE" },
                  },
                ],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 1, output_tokens: 1 },
              },
              parent_tool_use_id: null,
              uuid: nextUuid(),
              session_id: WAKE_NATIVE_SESSION,
            }),
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: taskId,
              tool_use_id: toolUseId,
              description,
              is_backgrounded: true,
              task_type: "local_bash",
              uuid: nextUuid(),
              session_id: WAKE_NATIVE_SESSION,
            }),
            claudeSdkFrame({
              type: "user",
              message: {
                role: "user",
                content: [
                  {
                    type: "tool_result",
                    tool_use_id: toolUseId,
                    content: `Monitor started (task ${taskId}).`,
                  },
                ],
              },
              parent_tool_use_id: null,
              uuid: nextUuid(),
              session_id: WAKE_NATIVE_SESSION,
              tool_use_result: { taskId, persistent: false },
            }),
          ],
          end: claudeSdkFrame({
            type: "system",
            subtype: "task_notification",
            task_id: taskId,
            tool_use_id: toolUseId,
            status: "completed",
            output_file: `/tmp/claude-replay/tasks/${taskId}.output`,
            summary: `Monitor "${description}" stream ended`,
            uuid: nextUuid(),
            session_id: WAKE_NATIVE_SESSION,
          }),
        };
      };

      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-many-monitors"),
          text: "Watch the deploy, then re-arm short watches.",
          attachments: [],
        }),
      );
      const longRunning = monitorFrames(0);
      for (const frame of longRunning.start) {
        yield* Queue.offer(harness.sdkMessages, frame);
      }
      for (let index = 1; index <= 65; index++) {
        const monitor = monitorFrames(index);
        for (const frame of monitor.start) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* Queue.offer(harness.sdkMessages, monitor.end);
      }
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [
            {
              task_id: longRunning.taskId,
              task_type: "local_bash",
              description: "Monitor 0",
            },
          ],
          uuid: nextUuid(),
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: nextUuid(), result: "Watching." }),
      );
      yield* harness.awaitTerminal(1);

      const roster = providerThreadRosterEvents(harness.events).at(-1)?.providerThread
        .pendingBackgroundTasks;
      const monitorItem = harness.events.find(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId === "toolu_monitor_0",
      );
      assert.equal(monitorItem?.type, "turn_item.updated");
      if (monitorItem?.type !== "turn_item.updated") return;
      assert.deepEqual(roster, [
        {
          taskId: longRunning.taskId,
          kind: "monitor",
          awaited: true,
          description: "Monitor 0",
          nativeItemId: "toolu_monitor_0",
          command: "sleep 8 && echo MONITOR_DONE",
          itemId: monitorItem.turnItem.id,
          sourceThreadId: harness.threadId,
        },
      ]);
      assert.isDefined(harness.runtime.awaitBackgroundTasks);
      const released = yield* harness.runtime.awaitBackgroundTasks!({
        providerThread: harness.providerThread,
        taskIds: [longRunning.taskId],
        awaited: false,
      });
      assert.deepEqual(released.matched, [longRunning.taskId]);
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [
            { task_id: longRunning.taskId, task_type: "local_bash", description: "Monitor 0" },
          ],
          uuid: nextUuid(),
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      assert.equal(
        providerThreadRosterEvents(harness.events).at(-1)?.providerThread
          .pendingBackgroundTasks?.[0]?.awaited,
        undefined,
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

  // Claude 2.1.323 wakes a session per Monitor event with only init, assistant and a
  // task-notification result; just the Monitor's end sends a task_notification frame.
  it.effect.each([
    { monitorWake: "ends with its own result", laterWake: "ends with its own result" },
    { monitorWake: "ends with its own result", laterWake: "is absorbed by a user turn" },
    { monitorWake: "is absorbed by a user turn", laterWake: "is absorbed by a user turn" },
  ] as const)(
    "tags a Claude Monitor event wake as a monitor update (it $monitorWake, later wake $laterWake)",
    ({ monitorWake, laterWake }) =>
      Effect.gen(function* () {
        const absorbed = laterWake === "is absorbed by a user turn";
        const monitorWakeAbsorbed = monitorWake === "is absorbed by a user turn";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const taskId = "bi5kfx7xp";
        const toolUseId = "toolu_monitor_events";

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-monitor-event"),
            text: "Watch the mutation run and report each survivor.",
            attachments: [],
          }),
        );
        for (const frame of [
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_monitor_events",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: toolUseId,
                  name: "Monitor",
                  input: { description: "line monitor", command: "./mutate.sh" },
                },
              ],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000901",
            session_id: WAKE_NATIVE_SESSION,
          }),
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: taskId,
            tool_use_id: toolUseId,
            description: "line monitor",
            is_backgrounded: true,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000902",
            session_id: WAKE_NATIVE_SESSION,
          }),
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: toolUseId,
                  content: `Monitor started (task ${taskId}). You will be notified on each event.`,
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000903",
            session_id: WAKE_NATIVE_SESSION,
            tool_use_result: { taskId, persistent: false },
          }),
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000904", result: "STARTED" }),
        ]) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* harness.awaitTerminal(1);

        yield* harness.offerAndWait(wakeTurnInit);
        yield* harness.offerAndWait(
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-000000000905",
            text: "Covered. Waiting for the rest.",
          }),
        );
        yield* harness.awaitContinuation(1);

        const notification = harness.continuationRequests[0]?.notification;
        assert.deepEqual(
          { source: notification?.source, outcome: notification?.outcome },
          { source: { kind: "monitor" }, outcome: "updated" },
        );

        let settled = 1;
        // Claude folds a prompt into the wake turn it already opened, so one result ends both.
        const absorbWithUserTurn = Effect.fnUntraced(function* (result: SDKMessage) {
          settled += 1;
          yield* harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(`attempt-claude-monitor-event-user-${settled}`),
              text: "Any survivors yet?",
              attachments: [],
              providerTurnOrdinal: settled,
            }),
          );
          yield* harness.until(() => harness.offeredMessages.length === settled);
          yield* Queue.offer(harness.sdkMessages, result);
          yield* harness.awaitTerminal(settled);
        });
        const monitorWakeResult = makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000906",
          result: "Covered. Waiting for the rest.",
          ...(monitorWakeAbsorbed ? {} : { origin: { kind: "task-notification" } as const }),
        });
        if (monitorWakeAbsorbed) yield* absorbWithUserTurn(monitorWakeResult);
        else yield* harness.offerAndWait(monitorWakeResult);

        // A wake buffered behind the queued Monitor continuation must not run under its tag.
        for (const frame of [
          claudeSdkFrame({
            type: "system",
            subtype: "init",
            uuid: "00000000-0000-4000-8000-000000000907",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-000000000908",
            text: "Scheduled answer.",
          }),
        ]) {
          yield* harness.offerAndWait(frame);
        }
        const laterResult = makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000909",
          result: absorbed ? "No survivors yet." : "Scheduled answer.",
        });
        if (absorbed) yield* absorbWithUserTurn(laterResult);
        else yield* harness.offerAndWait(laterResult);
        const assistantTexts = () =>
          harness.events.flatMap((event) =>
            event.type === "message.updated" && event.message.role === "assistant"
              ? [event.message.text]
              : [],
          );
        const startContinuation = (attempt: string, providerTurnOrdinal: number) =>
          harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(attempt),
              text: "Background task completed.",
              attachments: [],
              providerTurnOrdinal,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
        yield* startContinuation("attempt-claude-monitor-event-2", settled + 1);
        yield* harness.awaitTerminal(settled + 1);
        assert.notInclude(assistantTexts(), "Scheduled answer.");
        yield* harness.awaitContinuation(2);
        // With no result of its own in the buffer, the later wake reads as another Monitor event.
        assert.equal(
          harness.continuationRequests[1]?.notification?.source.kind,
          absorbed ? "monitor" : undefined,
        );

        yield* startContinuation("attempt-claude-monitor-event-3", settled + 2);
        yield* harness.awaitTerminal(settled + 2);
        assert.equal(harness.terminalEvents()[settled + 1]?.status, "completed");
        assert.include(assistantTexts(), "Scheduled answer.");
        assert.lengthOf(harness.continuationRequests, 2);
        assert.deepInclude(
          providerThreadRosterEvents(harness.events).at(-1)?.providerThread
            .pendingBackgroundTasks?.[0],
          { taskId, kind: "monitor", awaited: true },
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
});
