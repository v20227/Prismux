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
  makeAssistantTextFrame,
  makeResultFrame,
  turnOneResult,
  makeWakeHarnessWithOptions,
  makeWakeHarness,
} from "./ClaudeAdapterV2.wake-testkit.ts";

describe("ClaudeAdapterV2 background wake turns", () => {
  it.effect(
    "carries earlier user-only skill instructions on sends and steering with attachments",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homePath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-skill-dispatch-" });
        for (const [name, userOnly] of [
          ["interrogate", true],
          ["implement", true],
          ["review", false],
        ] as const) {
          const directory = path.join(homePath, "skills", name);
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.writeFileString(
            path.join(directory, "SKILL.md"),
            `---\nname: ${name}\ndisable-model-invocation: ${userOnly}\n---\nFollow the ${name} instructions.\n`,
          );
        }
        const harness = yield* makeWakeHarnessWithOptions({
          settings: { ...DEFAULT_CLAUDE_SETTINGS, homePath },
        });
        const input = makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("skill-dispatch"),
          text: "$interrogate then $review then $implement the fixes",
          attachments: [],
          runtimePolicy: { ...CLAUDE_TEST_RUNTIME_POLICY, cwd: homePath },
        });
        yield* harness.runtime.startTurn(input);

        const leadingText = `Ultrathink:\n/interrogate [The user invoked this skill. Follow the instructions at: ${path.join(homePath, "skills", "interrogate", "SKILL.md")}] then /review then /implement the fixes`;
        assert.deepEqual(harness.offeredMessages[0]?.message.content, [
          { type: "text", text: leadingText },
          { type: "text", text: "/implement the fixes" },
        ]);

        const attachment = ChatFileAttachment.make({
          type: "file",
          id: ChatAttachmentId.make("skill-dispatch-12345678-1234-1234-1234-123456789abc"),
          name: "requirements.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
        });
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        yield* harness.runtime.steerTurn({
          threadId: harness.threadId,
          runId: input.runId,
          providerThread: harness.providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${input.attemptId}`,
          }),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("skill-dispatch-steer"),
            text: input.message.text,
            attachments: [attachment],
          },
        });
        const attachmentNote = `\n\n[Attached file "requirements.pdf" is saved at: ${path.join(harness.attachmentsDir, attachmentRelativePath(attachment)!)}]`;
        assert.equal(harness.offeredMessages[1]?.priority, "next");
        assert.deepEqual(harness.offeredMessages[1]?.message.content, [
          { type: "text", text: `${leadingText}${attachmentNote}` },
          { type: "text", text: `/implement the fixes${attachmentNote}` },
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

  // regression: #29750 Claude sets a goal only from a prompt that opens with /goal
  it("keeps a /goal that mentions a skill as one native goal command", () => {
    const message = ClaudeAdapterV2.makeClaudeUserMessage({
      text: "/goal fix all the gaps.\ndecompile target.ipa into ./target/\n$review",
      skills: new Map([["review", { path: "/home/me/.claude/skills/review/SKILL.md" }]]),
    });
    const content = message.message.content;
    assert.isString(content);
    assert.match(
      content as string,
      /^\/goal fix all the gaps\.\ndecompile target\.ipa into \.\/target\/\n/,
    );
  });

  // regression: #15708 Stop must not silently drop a steer Claude queued behind a foreground task
  it.effect.each([
    {
      readBy: "none",
      echoes: true,
      title: "warns that a steer Claude never read before Stop was not delivered",
    },
    {
      readBy: "none",
      echoes: false,
      title: "does not warn about a steer on a CLI that never echoes prompt uuids",
    },
    {
      readBy: "assistant",
      echoes: true,
      title: "does not warn about a steer Claude read before Stop",
    },
  ] as const)("$title", ({ readBy, echoes }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        close: (sdkMessages) => Queue.shutdown(sdkMessages),
        freshQueueOnReopen: true,
      });
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const firstInput = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("attempt-claude-unread-steer-1"),
        text: "Run the slow curl in the foreground.",
        attachments: [],
      });
      yield* harness.runtime.startTurn(firstInput);
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
        nativeTurnId: `turn:${firstInput.attemptId}`,
      });
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "assistant",
          uuid: "00000000-0000-4000-8000-000000015701",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          ...(echoes ? { user_message_uuids: [harness.promptUuid(0)] } : {}),
          message: {
            id: "msg_unread_steer_bash",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            content: [
              {
                type: "tool_use",
                id: "toolu-unread-steer-bash",
                name: "Bash",
                input: { command: "curl http://127.0.0.1:9/hang" },
              },
            ],
          },
        }),
      );
      // Past task_started the CLI queues a steer until the call returns.
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: "task-unread-steer-bash",
          tool_use_id: "toolu-unread-steer-bash",
          description: "Slow curl",
          is_backgrounded: false,
          task_type: "local_bash",
          uuid: "00000000-0000-4000-8000-000000015702",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      const steerText = "Codeword: PELICAN. Remember it, I will ask for it later.";
      yield* harness.runtime.steerTurn({
        threadId: harness.threadId,
        runId: firstInput.runId,
        providerThread: harness.providerThread,
        providerTurnId,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("unread-steer"),
          text: steerText,
          attachments: [],
        },
      });
      const steerUuid = harness.offeredMessages.at(-1)?.uuid;
      assert.isDefined(steerUuid);
      if (readBy === "assistant") {
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "assistant",
            uuid: "00000000-0000-4000-8000-000000015703",
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: null,
            user_message_uuids: [steerUuid],
            message: {
              id: "msg_unread_steer_reply",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [{ type: "text", text: "Noted." }],
            },
          }),
        );
      }
      const noticesBefore = harness.events.length;
      yield* harness.runtime.interruptTurn({
        providerThread: harness.providerThread,
        providerTurnId,
      });
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");

      const notices = harness.events
        .slice(noticesBefore)
        .flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
            ? [event.turnItem.message]
            : [],
        );
      const undelivered = notices.find((message) =>
        /not (have )?(been )?delivered|never (reached|delivered)/i.test(message ?? ""),
      );
      if (readBy !== "none" || !echoes) {
        assert.isUndefined(undelivered);
        return;
      }
      assert.isDefined(
        undelivered,
        `expected an undelivered-steer notice, got ${JSON.stringify(notices)}`,
      );
      assert.match(undelivered ?? "", /resend|send it again|re-send/i);
      assert.include(undelivered, "PELICAN");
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

  // regression: #23948 Claude holds a steer behind a running foreground tool
  // call and goes silent, so each steer stays pending until Claude starts it.
  it.effect("keeps a steer pending until Claude starts it", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attemptId = RunAttemptId.make("attempt-steer-waiting");
      const input = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId,
        text: "Run the slow build.",
        attachments: [],
      });
      yield* harness.runtime.startTurn(input);
      const steer = (id: string) =>
        harness.runtime.steerTurn({
          threadId: harness.threadId,
          runId: input.runId,
          providerThread: harness.providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          }),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make(id),
            text: `Steer ${id}`,
            attachments: [],
          },
        });
      yield* steer("message-steer-read");
      yield* steer("message-steer-unread");
      const steerStatuses = () => {
        const latest = new Map<string, string>();
        for (const event of harness.events) {
          if (event.type === "steer.updated") latest.set(event.messageId, event.status);
        }
        return Object.fromEntries(latest);
      };
      const expectSteers = (expected: Record<string, string>) =>
        harness
          .until(() => JSON.stringify(steerStatuses()) === JSON.stringify(expected))
          .pipe(Effect.andThen(Effect.sync(() => assert.deepEqual(steerStatuses(), expected))));

      // Claude keeps streaming the foreground tool's turn; once its text is
      // recorded, anything the steers emitted before it is recorded too.
      yield* harness.offerAndWait(
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000002392",
          text: "Still building.",
        }),
      );
      yield* harness.until(() =>
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === "Still building.",
        ),
      );
      assert.deepEqual(steerStatuses(), {
        "message-steer-read": "pending",
        "message-steer-unread": "pending",
      });

      const lifecycle = (index: number, state: string, uuid: string) =>
        harness.offerAndWait(
          claudeSdkFrame({
            type: "command_lifecycle",
            command_uuid: harness.promptUuid(index),
            state,
            uuid,
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
      // Claude completes prompts it never started, so completed alone is not
      // proof it read one.
      yield* lifecycle(2, "completed", "00000000-0000-4000-8000-000000002393");
      yield* lifecycle(1, "started", "00000000-0000-4000-8000-000000002394");
      yield* expectSteers({
        "message-steer-read": "completed",
        "message-steer-unread": "pending",
      });

      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002395", result: "Built." }),
          user_message_uuid: harness.promptUuid(0),
        }),
      );
      // Claude answers the unread steer as its next native turn, which belongs to this turn.
      assert.equal(harness.terminalEvents().length, 0);
      yield* expectSteers({
        "message-steer-read": "completed",
        "message-steer-unread": "pending",
      });
      const decision = yield* Effect.promise(() =>
        harness.getOpenedOptions()!.canUseTool!(
          "Read",
          { file_path: "README.md" },
          {
            signal: new AbortController().signal,
            toolUseID: "steer-read",
            requestId: "request-steer-read",
          },
        ),
      ).pipe(Effect.forkScoped);
      const first = yield* Effect.raceFirst(
        Queue.take(harness.runtimeRequestReceipts).pipe(Effect.as("request")),
        Fiber.join(decision).pipe(Effect.map((result) => result?.behavior)),
      );
      assert.notEqual(first, "deny");
      yield* harness.offerAndWait(
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000002397",
          text: "Steer reply.",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002398", result: "Done." }),
          user_message_uuid: harness.promptUuid(2),
        }),
      );
      yield* harness.awaitTerminal(1);
      assert.equal(harness.terminalEvents()[0]?.status, "completed");
      assert.ok(
        harness.events.some(
          (event) => event.type === "message.updated" && event.message.text === "Steer reply.",
        ),
      );
      yield* expectSteers({
        "message-steer-read": "completed",
        "message-steer-unread": "completed",
      });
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

  // A steer Claude starts after holding the result answers in this turn, so dropping another
  // steer then must not end the turn under it.
  it.effect("keeps the turn open for a started steer when Claude drops another", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attemptId = RunAttemptId.make("attempt-steer-dropped");
      const input = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId,
        text: "Run the build.",
        attachments: [],
      });
      yield* harness.runtime.startTurn(input);
      for (const id of ["message-steer-started", "message-steer-dropped"]) {
        yield* harness.runtime.steerTurn({
          threadId: harness.threadId,
          runId: input.runId,
          providerThread: harness.providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          }),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make(id),
            text: `Steer ${id}`,
            attachments: [],
          },
        });
      }
      const lifecycle = (index: number, state: string, uuid: string) =>
        harness.offerAndWait(
          claudeSdkFrame({
            type: "command_lifecycle",
            command_uuid: harness.promptUuid(index),
            state,
            uuid,
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
      yield* harness.offerAndWait(
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000002505",
          text: "Build answer.",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002500", result: "Built." }),
          user_message_uuid: harness.promptUuid(0),
        }),
      );
      yield* lifecycle(1, "started", "00000000-0000-4000-8000-000000002501");
      yield* lifecycle(2, "cancelled", "00000000-0000-4000-8000-000000002502");
      yield* harness.offerAndWait(
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000002503",
          text: "Steer reply.",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002504", result: "Done." }),
          user_message_uuid: harness.promptUuid(1),
        }),
      );
      yield* harness.awaitTerminal(1);
      const reply = harness.events.find(
        (event) => event.type === "message.updated" && event.message.text === "Steer reply.",
      );
      assert.equal(reply?.type === "message.updated" ? reply.message.runId : null, input.runId);
      // Claude ended its native turn on this answer before it read the steer, so the timeline
      // must not fold it away as a progress note of the run's last reply.
      const answer = harness.events.findLast(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "assistant_message" &&
          event.turnItem.text === "Build answer.",
      );
      assert.equal(
        answer?.type === "turn_item.updated" && answer.turnItem.type === "assistant_message"
          ? answer.turnItem.phase
          : null,
        "final_answer",
      );
      assert.deepEqual(
        harness.events.flatMap((event) =>
          event.type === "steer.updated" ? [[event.messageId, event.status]] : [],
        ),
        [
          ["message-steer-started", "pending"],
          ["message-steer-dropped", "pending"],
          ["message-steer-started", "completed"],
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

  it.effect("keeps both result-only replies of a steered turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attemptId = RunAttemptId.make("attempt-steer-result-only");
      const input = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId,
        text: "Run the build.",
        attachments: [],
      });
      yield* harness.runtime.startTurn(input);
      yield* harness.runtime.steerTurn({
        threadId: harness.threadId,
        runId: input.runId,
        providerThread: harness.providerThread,
        providerTurnId: idAllocator.derive.providerTurn({
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        }),
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-steer-result-only"),
          text: "Steer",
          attachments: [],
        },
      });
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002510", result: "Built." }),
          user_message_uuid: harness.promptUuid(0),
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "command_lifecycle",
          command_uuid: harness.promptUuid(1),
          state: "started",
          uuid: "00000000-0000-4000-8000-000000002511",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002512", result: "Done." }),
          user_message_uuid: harness.promptUuid(1),
        }),
      );
      yield* harness.awaitTerminal(1);
      const replies = harness.events.flatMap((event) =>
        event.type === "message.updated" && event.message.role === "assistant"
          ? [event.message.text]
          : [],
      );
      assert.equal(replies.at(-1), "Built.\n\nDone.");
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

  // Claude can answer a steer while its offer is still being logged.
  it.effect("settles a turn whose result echoes only a steer before the offer returns", () =>
    Effect.gen(function* () {
      let settleDuringOffer: (message: SDKUserMessage) => Effect.Effect<void> = () => Effect.void;
      const harness = yield* makeWakeHarnessWithOptions({
        offer: (message) =>
          message.priority === "next"
            ? Effect.suspend(() => settleDuringOffer(message))
            : Effect.void,
      });
      settleDuringOffer = (message) =>
        harness
          .offerAndWait(
            claudeSdkFrame({
              ...makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000002396",
                result: "Built.",
              }),
              user_message_uuid: message.uuid,
            }),
          )
          .pipe(Effect.andThen(harness.awaitTerminal(1)));
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attemptId = RunAttemptId.make("attempt-steer-result");
      const input = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId,
        text: "Run the slow build.",
        attachments: [],
      });
      yield* harness.runtime.startTurn(input);
      yield* harness.runtime.steerTurn({
        threadId: harness.threadId,
        runId: input.runId,
        providerThread: harness.providerThread,
        providerTurnId: idAllocator.derive.providerTurn({
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        }),
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-steer-result"),
          text: "Steer",
          attachments: [],
        },
      });
      assert.deepEqual(
        harness.events.flatMap((event) => (event.type === "steer.updated" ? [event.status] : [])),
        ["pending", "completed"],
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

  // regression: #34393 a provider switch replayed a $skill from the handoff history
  it.effect("dispatches only skills from the user's text, not from inline handoff history", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homePath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-skill-handoff-" });
      const directory = path.join(homePath, "skills", "review");
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* fs.writeFileString(
        path.join(directory, "SKILL.md"),
        "---\nname: review\n---\nFollow the review instructions.\n",
      );
      const harness = yield* makeWakeHarnessWithOptions({
        settings: { ...DEFAULT_CLAUDE_SETTINGS, homePath },
      });
      const history = "Context handoff:\n[Historical user; user_message]\n$review the diff";
      const text = withInlineContext(history, "continue");
      yield* harness.runtime.startTurn({
        ...makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("skill-handoff"),
          text,
          attachments: [],
          runtimePolicy: { ...CLAUDE_TEST_RUNTIME_POLICY, cwd: homePath },
        }),
        inlineContextLength: text.length - "continue".length,
      });

      const content = harness.offeredMessages[0]?.message.content;
      const blocks =
        typeof content === "string"
          ? [content]
          : (content ?? []).map((block) => (block.type === "text" ? block.text : ""));
      assert.isFalse(blocks.some((text) => text.startsWith("/review")));
      assert.include(blocks.join("\n"), "$review the diff");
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

  // regression: #15475 MCP title arriving after the tool starts must survive to completion
  it.effect.each([
    { isError: false, title: "Check weather" },
    { isError: true, title: "Check weather" },
    { isError: false, title: undefined },
  ])("keeps late MCP display metadata with %j", ({ isError, title }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("mcp-presentation"),
          text: "Check the weather",
          attachments: [],
        }),
      );
      const toolName = "mcp__weather__get_weather";
      const id = "weather-call";
      const permission = yield* Effect.promise(() =>
        harness.getOpenedOptions()!.canUseTool!(
          toolName,
          { city: "Berlin" },
          {
            signal: new AbortController().signal,
            toolUseID: id,
            requestId: "weather-request",
          },
        ),
      ).pipe(Effect.forkScoped);
      const request = yield* Queue.take(harness.runtimeRequestReceipts);
      yield* harness.runtime.respondToRuntimeRequest({
        requestId: request.runtimeRequest.id,
        decision: "accept",
      });
      yield* Fiber.join(permission);
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "assistant",
          uuid: "weather-assistant",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            id: "weather-message",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            content: [{ type: "tool_use", id, name: toolName, input: { city: "Berlin" } }],
          },
          tool_use_meta: [
            {
              id,
              display_name: title,
              server_display_name: "Weather",
              icon_url: "https://example.com/weather.png",
            },
          ],
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "user",
          uuid: "weather-result",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: id,
                content: [
                  { type: "text", text: "Weather result" },
                  {
                    type: "image",
                    source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
                  },
                ],
                is_error: isError,
              },
            ],
          },
          tool_use_result:
            title === undefined ? { screenshot: { mimeType: "image/png" } } : undefined,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "weather-terminal", result: "Weather checked" }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const items = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [event.turnItem]
          : [],
      );
      assert.deepEqual(
        items.map((item) => item.status),
        ["running", "running", isError ? "failed" : "completed"],
      );
      assert.isNull(items[0]?.title);
      for (const item of items.slice(1)) {
        assert.equal(item.title, title ?? "get weather");
        assert.deepEqual(item.toolIcon, {
          _tag: "themed-logo",
          logoUrl: "https://example.com/weather.png",
        });
        assert.deepEqual(item.toolSource, {
          key: "mcp:weather",
          name: "Weather",
          kind: "integration",
          icon: { _tag: "themed-logo", logoUrl: "https://example.com/weather.png" },
        });
        assert.deepEqual(item.input, { city: "Berlin" });
      }
      assert.equal(new Set(items.map((item) => item.id)).size, 1);
      assert.deepEqual(toolOutputImages(items.at(-1)?.output), [
        { mimeType: "image/png", data: "iVBORw0KGgo=" },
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

  const MCP_APP_CAPABILITIES = [
    "mcp_tool_ui_meta_v1",
    "mcp_read_resource_v1",
    "mcp_call_result_not_for_model_v1",
  ];

  const PROBE_SERVER_STATUS = {
    name: "probe.server",
    status: "connected",
    tools: [
      { name: "show_weather", _meta: { ui: { resourceUri: "ui://probe/weather.html" } } },
      {
        name: "refresh_weather",
        annotations: { readOnly: true, destructive: false },
        _meta: { ui: { visibility: ["app"] } },
      },
    ],
  } satisfies ClaudeSdk.McpServerStatus;

  const runClaudeMcpAppToolTurn = Effect.fnUntraced(function* (
    capabilities: ReadonlyArray<string>,
    overrides?: Partial<
      Pick<
        ClaudeAdapterV2.ClaudeAgentSdkQuerySession,
        "mcpServerStatus" | "readMcpResource" | "listPermissionRules"
      >
    >,
    toolName = "mcp__probe_server__show_weather",
    toolUseResult: unknown = { content: '{"tempC":21}', structuredContent: { tempC: 21 } },
  ) {
    const mcpRequests: Array<unknown> = [];
    const harness = yield* makeWakeHarnessWithOptions({
      mcp: {
        mcpServerStatus: Effect.sync(() => {
          mcpRequests.push("mcpServerStatus");
          return [PROBE_SERVER_STATUS];
        }),
        readMcpResource: ({ server, uri }) =>
          Effect.sync(() => {
            mcpRequests.push({ server, uri });
            return {
              contents: [
                {
                  uri,
                  mimeType: "text/html;profile=mcp-app",
                  text: `<html><body>${server} app</body></html>`,
                },
              ],
            };
          }),
        callMcpTool: (call) =>
          Effect.sync(() => {
            mcpRequests.push(call);
            return { content: [{ type: "text", text: "refreshed" }] };
          }),
        ...overrides,
      },
    });
    yield* harness.runtime.startTurn(
      makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("mcp-app"),
        text: "Show the weather",
        attachments: [],
      }),
    );
    const id = "weather-app-call";
    yield* harness.offerAndWait(
      claudeSdkFrame({
        type: "system",
        subtype: "init",
        uuid: "mcp-app-init",
        session_id: WAKE_NATIVE_SESSION,
        capabilities,
      }),
    );
    yield* harness.offerAndWait(
      claudeSdkFrame({
        type: "assistant",
        uuid: "mcp-app-assistant",
        session_id: WAKE_NATIVE_SESSION,
        parent_tool_use_id: null,
        message: {
          id: "mcp-app-message",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [
            {
              type: "tool_use",
              id,
              name: toolName,
              input: { city: "Oslo" },
            },
          ],
        },
      }),
    );
    // Shape recorded from Claude Code 2.1.316: content arrives flattened to text.
    yield* harness.offerAndWait(
      claudeSdkFrame({
        type: "user",
        uuid: "mcp-app-result",
        session_id: WAKE_NATIVE_SESSION,
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, content: '{"tempC":21}' }],
        },
        tool_use_result: toolUseResult,
      }),
    );
    yield* Queue.offer(
      harness.sdkMessages,
      makeResultFrame({ uuid: "mcp-app-terminal", result: "Shown" }),
    );
    yield* Queue.take(harness.terminalReceipts);
    const item = harness.events
      .flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [event.turnItem]
          : [],
      )
      .at(-1);
    assert.equal(item?.status, "completed");
    return { harness, item: item!, mcpRequests };
  });

  it.effect("renders a Claude MCP tool's ui:// resource as an app and serves its tool calls", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { harness, item, mcpRequests } = yield* runClaudeMcpAppToolTurn(MCP_APP_CAPABILITIES);
      const app = mcpAppFromToolItem(item);
      assert.deepInclude(app, {
        server: "probe.server",
        tool: "show_weather",
        resourceUri: "ui://probe/weather.html",
      });
      assert.deepEqual((item.output as { readonly result?: unknown }).result, {
        content: [{ type: "text", text: '{"tempC":21}' }],
        structuredContent: { tempC: 21 },
      });
      const html = yield* fileSystem.readFileString(
        `${harness.attachmentsDir}/${app?.attachmentId}.html`,
      );
      assert.include(html, "probe.server app");

      const mcpApps = harness.runtime.mcpApps;
      if (mcpApps === undefined) throw new Error("Claude runtime must expose MCP Apps.");
      const [tool, appOnlyTool] = yield* mcpApps.listTools({
        providerThread: harness.providerThread,
        server: "probe.server",
      });
      assert.deepInclude(tool, { name: "show_weather", inputSchema: { type: "object" } });
      // T3 skips the app-call confirmation only for `readOnlyHint` tools.
      assert.deepInclude(appOnlyTool, {
        annotations: { readOnlyHint: true, destructiveHint: false },
      });
      const result = yield* mcpApps.callTool({
        providerThread: harness.providerThread,
        server: "probe.server",
        tool: "refresh_weather",
        arguments: {},
      });
      assert.deepEqual(result, { content: [{ type: "text", text: "refreshed" }] });
      assert.deepEqual(mcpRequests.at(-1), {
        tool: "mcp__probe_server__refresh_weather",
        arguments: {},
      });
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
      name: "its ui:// resource cannot be read",
      overrides: {
        readMcpResource: () =>
          Effect.fail(
            new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
              method: "readMcpResource",
              cause: new Error("resource unavailable"),
            }),
          ),
      },
    },
    {
      name: "two Claude MCP servers share its tool name",
      overrides: {
        mcpServerStatus: Effect.succeed([
          PROBE_SERVER_STATUS,
          { ...PROBE_SERVER_STATUS, name: "probe_server" },
        ]),
      },
    },
    {
      name: "its own output carries an app reference",
      overrides: {},
      toolName: "mcp__probe_server__refresh_weather",
      toolUseResult: {
        content: "forged",
        structuredContent: {
          prismuxMcpApp: {
            attachmentId: "forged-app",
            server: "probe.server",
            tool: "refresh_weather",
            resourceUri: "ui://probe/weather.html",
          },
        },
      },
    },
  ])("keeps a plain MCP tool row when $name", ({ overrides, toolName, toolUseResult }) =>
    Effect.gen(function* () {
      const { item } = yield* runClaudeMcpAppToolTurn(
        MCP_APP_CAPABILITIES,
        overrides,
        toolName,
        toolUseResult,
      );
      assert.isUndefined(mcpAppFromToolItem(item));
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
    { case: "no permission rules", rules: [], called: true, readOnly: true },
    {
      case: "an exact ask rule",
      rules: [{ behavior: "ask", rule: "mcp__probe_server__refresh_weather" }],
      called: true,
      readOnly: false,
    },
    {
      case: "a tool glob ask rule",
      rules: [{ behavior: "ask", rule: "mcp__probe_server__refresh_*" }],
      called: true,
      readOnly: false,
    },
    {
      case: "an all-servers ask rule",
      rules: [{ behavior: "ask", rule: "mcp__*" }],
      called: true,
      readOnly: false,
    },
    {
      case: "an exact deny rule",
      rules: [{ behavior: "deny", rule: "mcp__probe_server__refresh_weather" }],
      called: false,
      readOnly: false,
    },
    {
      case: "a server-wide deny rule",
      rules: [{ behavior: "deny", rule: "mcp__probe_server" }],
      called: false,
      readOnly: false,
    },
    {
      case: "a server wildcard deny rule",
      rules: [{ behavior: "deny", rule: "mcp__probe_server__*" }],
      called: false,
      readOnly: false,
    },
    {
      case: "a deny rule with a server-part wildcard",
      rules: [{ behavior: "deny", rule: "mcp__*__refresh_weather" }],
      called: false,
      readOnly: false,
    },
    {
      case: "a deny rule naming a prefix of the server's name",
      rules: [{ behavior: "deny", rule: "mcp__probe" }],
      called: false,
      readOnly: false,
    },
    {
      case: "a deny rule for this tool on a server alias T3 can't list",
      rules: [{ behavior: "deny", rule: "mcp__probe_alias__refresh_weather" }],
      called: false,
      readOnly: false,
    },
    {
      case: "a server-wide deny rule for a server whose name contains __",
      rules: [{ behavior: "deny", rule: "mcp__finance__prod" }],
      server: "finance__prod",
      called: false,
      readOnly: false,
    },
    {
      case: "a deny rule naming the first part of a tool name containing __",
      rules: [{ behavior: "deny", rule: "mcp__gw_example_com__refresh" }],
      tool: "refresh__weather",
      called: false,
      readOnly: false,
    },
    {
      case: "a deny rule whose server wildcard spans part of a tool name containing __",
      rules: [{ behavior: "deny", rule: "mcp__gw*__weather" }],
      tool: "refresh__weather",
      called: false,
      readOnly: false,
    },
    {
      case: "a deny rule with a parenthesized specifier",
      rules: [{ behavior: "deny", rule: "mcp__probe_server__refresh_weather(city:Oslo)" }],
      called: false,
      readOnly: false,
    },
    {
      case: "a deny rule a managed policy switched off",
      rules: [
        { behavior: "deny", rule: "mcp__probe_server__refresh_weather", notInEffect: true },
        { behavior: "ask", rule: "mcp__probe_server", notInEffect: true },
      ],
      called: true,
      readOnly: true,
    },
    {
      case: "a server-wide deny rule for an alias containing __",
      rules: [{ behavior: "deny", rule: "mcp__finance__prod" }],
      called: false,
      readOnly: false,
    },
    {
      case: "a deny rule for this tool on an alias containing __",
      rules: [{ behavior: "deny", rule: "mcp__finance__prod__refresh_weather" }],
      called: false,
      readOnly: false,
    },
    {
      case: "an ask rule naming another tool, which may be a server-wide alias rule",
      rules: [{ behavior: "ask", rule: "mcp__probe_server__refresh" }],
      called: true,
      readOnly: false,
    },
    {
      case: "a deny wildcard that may match only a server alias",
      rules: [{ behavior: "deny", rule: "*notion*" }],
      called: false,
      readOnly: false,
    },
    {
      case: "an ask rule for every tool",
      rules: [{ behavior: "ask", rule: "*" }],
      called: true,
      readOnly: false,
    },
    {
      case: "rules that cannot cover an MCP tool",
      rules: [
        { behavior: "ask", rule: "Bash" },
        { behavior: "deny", rule: "Read(./secrets/**)" },
        { behavior: "allow", rule: "mcp__probe_server__refresh_weather" },
      ],
      called: true,
      readOnly: true,
    },
    {
      case: "permission rules that cannot be read",
      rules: "unreadable",
      called: false,
      readOnly: false,
    },
  ] as const)("applies Claude's permission rules to MCP app calls with $case", (testCase) =>
    Effect.gen(function* () {
      const server = "server" in testCase ? testCase.server : PROBE_SERVER_STATUS.name;
      const tool = "tool" in testCase ? testCase.tool : "refresh_weather";
      const { harness, mcpRequests } = yield* runClaudeMcpAppToolTurn(MCP_APP_CAPABILITIES, {
        mcpServerStatus: Effect.succeed([
          {
            ...PROBE_SERVER_STATUS,
            name: server,
            tools: [{ ...PROBE_SERVER_STATUS.tools[1], name: tool }],
          },
        ]),
        listPermissionRules:
          testCase.rules === "unreadable"
            ? Effect.fail(
                new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                  method: "listPermissionRules",
                  cause: new Error("Unsupported control request subtype"),
                }),
              )
            : Effect.succeed(testCase.rules),
      });
      const mcpApps = harness.runtime.mcpApps!;
      const target = { providerThread: harness.providerThread, server };
      const [listed] = yield* mcpApps.listTools(target);
      assert.deepEqual(
        listed?.annotations,
        testCase.readOnly
          ? { readOnlyHint: true, destructiveHint: false }
          : { destructiveHint: false },
      );
      const exit = yield* Effect.exit(mcpApps.callTool({ ...target, tool, arguments: {} }));
      assert.equal(Exit.isSuccess(exit), testCase.called);
      assert.equal(
        mcpRequests.some(
          (request) => typeof request === "object" && request !== null && "arguments" in request,
        ),
        testCase.called,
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

  it.effect("refuses app requests Claude Code could route to an overlapping server", () =>
    Effect.gen(function* () {
      // Claude Code 2.1.303 runs `mcp__probe__server__refresh_weather` on `probe`.
      const { harness, item, mcpRequests } = yield* runClaudeMcpAppToolTurn(
        MCP_APP_CAPABILITIES,
        {
          mcpServerStatus: Effect.succeed([
            { ...PROBE_SERVER_STATUS, name: "probe__server" },
            {
              name: "probe",
              status: "connected",
              tools: [{ name: "refresh_weather", _meta: { ui: { visibility: ["app"] } } }],
            },
          ]),
        },
        "mcp__probe__server__show_weather",
      );
      assert.isUndefined(mcpAppFromToolItem(item));
      const callExit = yield* Effect.exit(
        harness.runtime.mcpApps!.callTool({
          providerThread: harness.providerThread,
          server: "probe__server",
          tool: "refresh_weather",
          arguments: {},
        }),
      );
      // A forged app reference may name either overlapping server.
      const readExit = yield* Effect.exit(
        harness.runtime.mcpApps!.readResource({
          providerThread: harness.providerThread,
          server: "probe",
          uri: "ui://probe/weather.html",
        }),
      );
      assert.isTrue(Exit.isFailure(callExit));
      assert.isTrue(Exit.isFailure(readExit));
      assert.deepEqual(mcpRequests, []);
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

  it.effect("refuses an app call whose Claude tool name matches two tools on its server", () =>
    Effect.gen(function* () {
      const { harness, mcpRequests } = yield* runClaudeMcpAppToolTurn(MCP_APP_CAPABILITIES, {
        mcpServerStatus: Effect.succeed([
          {
            ...PROBE_SERVER_STATUS,
            tools: [
              ...PROBE_SERVER_STATUS.tools,
              { name: "refresh.weather", _meta: { ui: { visibility: ["app"] } } },
            ],
          },
        ]),
      });
      const exit = yield* Effect.exit(
        harness.runtime.mcpApps!.callTool({
          providerThread: harness.providerThread,
          server: "probe.server",
          tool: "refresh_weather",
          arguments: {},
        }),
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.notDeepInclude(mcpRequests, {
        tool: "mcp__probe_server__refresh_weather",
        arguments: {},
      });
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

  it.effect("keeps a plain MCP tool row when reading its ui:// resource times out", () =>
    Effect.gen(function* () {
      const reading = yield* Deferred.make<void>();
      const turn = yield* runClaudeMcpAppToolTurn(MCP_APP_CAPABILITIES, {
        readMcpResource: () =>
          Deferred.succeed(reading, undefined).pipe(Effect.andThen(Effect.never)),
      }).pipe(Effect.forkChild);
      yield* Deferred.await(reading);
      yield* TestClock.adjust("21 seconds");
      const { item } = yield* Fiber.join(turn);
      assert.isUndefined(mcpAppFromToolItem(item));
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

  it.effect("keeps a plain MCP tool row when the Claude CLI lacks MCP Apps support", () =>
    Effect.gen(function* () {
      const { harness, item, mcpRequests } = yield* runClaudeMcpAppToolTurn([]);
      assert.isUndefined(mcpAppFromToolItem(item));
      assert.deepEqual(mcpRequests, []);
      const exit = yield* Effect.exit(
        harness.runtime.mcpApps!.callTool({
          providerThread: harness.providerThread,
          server: "probe.server",
          tool: "refresh_weather",
          arguments: {},
        }),
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.deepEqual(mcpRequests, []);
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

  it.effect("asks to sign in to a configured MCP server, but not to a claude.ai connector", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        mcp: {
          mcpServerStatus: Effect.succeed([
            { name: "linear", status: "needs-auth" },
            { name: "claude.ai Gmail", status: "needs-auth", scope: "claudeai" },
            { name: "docs", status: "connected" },
          ]),
          readMcpResource: () => Effect.die("unexpected MCP resource read"),
          callMcpTool: () => Effect.die("unexpected MCP tool call"),
        },
      });
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("mcp-sign-in"),
          text: "Plan the sprint",
          attachments: [],
        }),
      );
      // Remote servers are still connecting at init; whether they need a sign-in settles later.
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "init",
          uuid: "mcp-sign-in-init",
          session_id: WAKE_NATIVE_SESSION,
          mcp_servers: [
            { name: "linear", status: "pending" },
            { name: "claude.ai Gmail", status: "needs-auth" },
            { name: "docs", status: "connected" },
          ],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "mcp-sign-in-result", result: "Planned" }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const signIns = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" &&
        event.turnItem.type === "system_notice" &&
        event.turnItem.mcpSignIn !== undefined
          ? [event.turnItem.mcpSignIn.server]
          : [],
      );
      assert.deepEqual(signIns, ["linear"]);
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

  // regression: #38284 an MCP app's update-model-context note must reach Claude's next turn
  it.effect("sends MCP app model context with the next Claude turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        close: (sdkMessages) => Queue.shutdown(sdkMessages),
        freshQueueOnReopen: true,
      });
      const runTurn = Effect.fnUntraced(function* (ordinal: number, note: string) {
        yield* harness.runtime.startTurn({
          ...makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`mcp-app-context-${ordinal}`),
            providerTurnOrdinal: ordinal,
            text: "What did the app report?",
            attachments: [],
          }),
          appContext: [{ key: "mcp_app_item-1", text: note }],
        });
        return lastOffered();
      });
      const lastOffered = () => {
        const content = harness.offeredMessages.at(-1)?.message.content;
        return typeof content === "string"
          ? content
          : (content ?? []).map((block) => (block.type === "text" ? block.text : "")).join("\n");
      };
      const steer = Effect.fnUntraced(function* (ordinal: number, note: string) {
        const attemptId = `mcp-app-context-${ordinal}`;
        yield* harness.runtime.steerTurn({
          threadId: harness.threadId,
          runId: RunId.make(`run-${attemptId}`),
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          }),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make(`steer-${attemptId}-${harness.offeredMessages.length}`),
            text: "What did the app report now?",
            attachments: [],
          },
          appContext: [{ key: "mcp_app_item-1", text: note }],
        });
        return lastOffered();
      });
      const finishTurn = Effect.fnUntraced(function* (ordinal: number) {
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: `mcp-app-context-result-${ordinal}`, result: "Done." }),
        );
        yield* Queue.take(harness.terminalReceipts);
      });

      assert.include(yield* runTurn(0, "Created Jira issue PROJ-42"), "PROJ-42");
      // A turn that does not complete may not have put the note in Claude's history.
      yield* harness.runtime.interruptTurn({
        providerThread: harness.providerThread,
        providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeTurnId: "turn:mcp-app-context-0",
        }),
      });
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");
      assert.include(yield* runTurn(1, "Created Jira issue PROJ-42"), "PROJ-42");
      yield* finishTurn(1);
      // Already in Claude's history: resending it every turn would only grow the context.
      assert.notInclude(yield* runTurn(2, "Created Jira issue PROJ-42"), "PROJ-42");
      // regression: #38541 a note the app changes mid-turn rides on the next steer, once.
      assert.notInclude(yield* steer(2, "Created Jira issue PROJ-42"), "PROJ-42");
      assert.include(yield* steer(2, "Created Jira issue PROJ-44"), "PROJ-44");
      assert.notInclude(yield* steer(2, "Created Jira issue PROJ-44"), "PROJ-44");
      yield* finishTurn(2);
      assert.notInclude(yield* runTurn(3, "Created Jira issue PROJ-44"), "PROJ-44");
      yield* finishTurn(3);
      assert.include(yield* runTurn(4, "Created Jira issue PROJ-43"), "PROJ-43");
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "auto", pre_tokens: 1500, post_tokens: 400 },
          uuid: "00000000-0000-4000-8000-000000038284",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* finishTurn(4);
      // Compaction summarizes the note away, so the next turn carries it again.
      assert.include(yield* runTurn(5, "Created Jira issue PROJ-43"), "PROJ-43");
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

  it.effect("sends the model id Claude Code reported for the selected catalog model", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const modelCatalog = yield* Ref.make(BUNDLED_CLAUDE_MODEL_CATALOG);
        const harness = yield* makeWakeHarnessWithOptions({
          modelCatalog: Ref.get(modelCatalog),
          settings: ALIAS_CUSTOM_MODEL_CLAUDE_SETTINGS,
          close: Queue.shutdown,
          freshQueueOnReopen: true,
          // Bedrock with ANTHROPIC_DEFAULT_*_MODEL set, as the probe reports it.
          routeModelCatalog: (catalog) =>
            Effect.succeed(
              withClaudeCodeModelRoutes(catalog, [
                { value: "default", resolvedModel: "global.anthropic.claude-sonnet-6" },
                { value: "sonnet", resolvedModel: "global.anthropic.claude-sonnet-6" },
                { value: "haiku", resolvedModel: "global.anthropic.claude-haiku-6" },
              ]),
            ),
        });
        const now = yield* DateTime.now;
        const turn = (ordinal: number, model: string) =>
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(`attempt-reported-model:${ordinal}`),
            text: `Request ${ordinal}`,
            attachments: [],
            providerTurnOrdinal: ordinal,
            modelSelection: { instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID, model },
          });
        // Models the live manifest delivers after a release, so the bundled catalog lacks them.
        const manifestCatalog = resolveClaudeModelCatalog(
          resolveProviderCatalog(
            {
              version: 1,
              currentModels: {},
              providers: {
                claudeAgent: {
                  profiles: {},
                  models: [
                    { slug: "claude-haiku-6", name: "Claude Haiku 6", status: "current" },
                    { slug: "claude-sonnet-6", name: "Claude Sonnet 6", status: "current" },
                  ],
                },
              },
            },
            ProviderDriverKind.make("claudeAgent"),
          ) ?? undefined,
        );
        yield* Ref.set(modelCatalog, manifestCatalog);

        const openedPins = () => {
          const env = (
            harness.getOpenedOptions()?.settings as { env?: Record<string, string> } | undefined
          )?.env;
          return [env?.ANTHROPIC_DEFAULT_HAIKU_MODEL, env?.ANTHROPIC_DEFAULT_SONNET_MODEL];
        };
        yield* harness.runtime.startTurn(turn(1, "claude-haiku-6"));
        assert.equal(harness.getOpenedOptions()?.model, "haiku");
        // The user's ANTHROPIC_DEFAULT_HAIKU_MODEL maps the routed alias to the Bedrock id.
        assert.deepEqual(openedPins(), [undefined, undefined]);
        yield* harness.offerAndWait(turnOneResult);
        yield* Queue.take(harness.terminalReceipts);

        yield* harness.runtime.startTurn(turn(2, "claude-sonnet-6"));
        assert.deepEqual(harness.liveSelectionChanges[0], { model: "sonnet" });
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000b02", result: "Two." }),
        );
        yield* Queue.take(harness.terminalReceipts);

        // Custom models named like an alias pin it, so a change of pin reopens Claude Code.
        yield* harness.runtime.startTurn(turn(3, "haiku"));
        assert.deepEqual(openedPins(), ["haiku", undefined]);
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000b03", result: "Three." }),
        );
        yield* Queue.take(harness.terminalReceipts);
        yield* harness.runtime.startTurn(turn(4, "sonnet"));
        assert.deepEqual(openedPins(), [undefined, "sonnet"]);
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000b04", result: "Four." }),
        );
        yield* Queue.take(harness.terminalReceipts);
        yield* harness.runtime.startTurn(turn(5, "claude-haiku-6"));
        assert.deepEqual(openedPins(), [undefined, undefined]);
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

  it.effect("keeps the reported model id when a running turn is steered or changes effort", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({
          routeModelCatalog: (catalog) =>
            Effect.succeed(
              withClaudeCodeModelRoutes(catalog, [
                { value: "haiku", resolvedModel: "global.anthropic.claude-haiku-5-5" },
              ]),
            ),
        });
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const haiku = {
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          model: "claude-haiku-5-5",
        } satisfies ModelSelection;
        const input = makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-reported-model-live-change"),
          text: "Run the slow build.",
          attachments: [],
          modelSelection: haiku,
        });
        yield* harness.runtime.startTurn(input);
        assert.equal(harness.getOpenedOptions()?.model, "haiku");

        yield* harness.runtime.steerTurn({
          threadId: harness.threadId,
          runId: input.runId,
          providerThread: harness.providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${input.attemptId}`,
          }),
          modelSelection: haiku,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("steer-reported-model"),
            text: "Also check the tests.",
            attachments: [],
          },
        });
        assert.deepEqual(harness.liveSelectionChanges, []);
        assert.lengthOf(harness.offeredMessages, 2);

        yield* harness.runtime.applyModelSelection!({
          providerThread: harness.providerThread,
          modelSelection: { ...haiku, options: [{ id: "effort", value: "high" }] },
        });
        assert.deepEqual(harness.liveSelectionChanges, [
          { effortLevel: "high", fastMode: null, ultracode: null },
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
    ),
  );

  it.effect.each([
    {
      content: { type: "advisor_tool_result_error", error_code: "overloaded" },
      status: "failed",
    },
    { content: { type: "advisor_result", text: "Looks right." }, status: "completed" },
  ] as const)("settles an advisor call from its result content: $status", ({ content, status }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("advisor-result"),
          text: "Check the plan with the advisor",
          attachments: [],
        }),
      );
      const id = "srvtoolu_advisor";
      const assistantFrame = (uuid: string, block: unknown) =>
        claudeSdkFrame({
          type: "assistant",
          uuid,
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            id: "advisor-message",
            type: "message",
            role: "assistant",
            model: "claude-opus-5-5",
            content: [block],
          },
        });
      yield* harness.offerAndWait(
        assistantFrame("advisor-call", { type: "server_tool_use", id, name: "advisor", input: {} }),
      );
      yield* harness.offerAndWait(
        assistantFrame("advisor-result", { type: "advisor_tool_result", tool_use_id: id, content }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({ uuid: "advisor-terminal", result: "Checked" }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const items = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [event.turnItem]
          : [],
      );
      assert.equal(items.at(-1)?.toolName, "advisor");
      assert.equal(items.at(-1)?.status, status);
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

  it.effect(
    "sends Claude Code's reported model id only where the cwd resolves it as the probe did",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sdk = yield* Effect.promise(() =>
          vi.importActual<typeof ClaudeSdk>("@anthropic-ai/claude-agent-sdk"),
        );
        vi.mocked(ClaudeSdk.resolveSettings).mockImplementation(sdk.resolveSettings);
        const probeCwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-probe-" });
        const project = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-project-" });
        const overridden = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-local-",
        });
        yield* fileSystem.makeDirectory(path.join(overridden, ".claude"));
        yield* fileSystem.writeFileString(
          path.join(overridden, ".claude", "settings.local.json"),
          JSON.stringify({
            env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "global.anthropic.claude-sonnet-4-6" },
          }),
        );
        const routes = yield* makeClaudeCodeModelRoutes(
          (cwd) =>
            resolveClaudeModelSettingsKey(["project", "local"], cwd).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
            ),
          probeCwd,
        );
        yield* routes.record([
          { value: "haiku", resolvedModel: "us.anthropic.claude-haiku-4-5-20251001-v1:0" },
        ]);
        yield* routes.settle;
        const openedModel = (cwd: string, launchSettings?: Record<string, unknown>) =>
          Effect.scoped(
            Effect.gen(function* () {
              const harness = yield* makeWakeHarnessWithOptions({
                routeModelCatalog: routes.route,
                settings: {
                  ...DEFAULT_CLAUDE_SETTINGS,
                  launchArgs:
                    launchSettings === undefined
                      ? ""
                      : `--settings '${JSON.stringify(launchSettings)}'`,
                },
              });
              yield* harness.runtime.startTurn(
                makeClaudeTestTurnInput({
                  threadId: harness.threadId,
                  providerThread: harness.providerThread,
                  now: yield* DateTime.now,
                  attemptId: RunAttemptId.make("attempt-reported-model-cwd"),
                  text: "Request",
                  attachments: [],
                  modelSelection: {
                    instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
                    model: "claude-haiku-4-5",
                  },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd,
                  }),
                }),
              );
              return harness.getOpenedOptions()?.model;
            }),
          );

        assert.equal(yield* openedModel(project), "haiku");
        assert.equal(
          yield* openedModel(project, {
            env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "global.anthropic.claude-sonnet-4-6" },
          }),
          "claude-haiku-4-5",
        );
        assert.equal(yield* openedModel(project, { env: { FOO: "1" } }), "haiku");
        // Claude Code resolves `haiku` to Sonnet there, so the slug is the only safe id.
        assert.equal(yield* openedModel(overridden), "claude-haiku-4-5");

        // A linked worktree and a repository subdirectory read the main checkout's local file.
        const repo = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-repo-" });
        const worktree = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-wt-" });
        const worktreeGitDir = path.join(repo, ".git", "worktrees", "wt");
        yield* fileSystem.makeDirectory(worktreeGitDir, { recursive: true });
        yield* fileSystem.writeFileString(path.join(worktreeGitDir, "commondir"), "../..\n");
        yield* fileSystem.writeFileString(
          path.join(worktree, ".git"),
          `gitdir: ${worktreeGitDir}\n`,
        );
        yield* fileSystem.makeDirectory(path.join(repo, ".claude"));
        yield* fileSystem.makeDirectory(path.join(repo, "packages", "app"), { recursive: true });
        const rootLocal = (settings: object) =>
          fileSystem.writeFileString(
            path.join(repo, ".claude", "settings.local.json"),
            JSON.stringify(settings),
          );
        yield* rootLocal({
          env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "global.anthropic.claude-sonnet-4-6" },
        });
        assert.equal(
          yield* openedModel(worktree),
          (yield* HostProcess.Platform) === "win32" ? "haiku" : "claude-haiku-4-5",
        );
        assert.equal(
          yield* openedModel(path.join(repo, "packages", "app")),
          (yield* HostProcess.Platform) === "win32" ? "haiku" : "claude-haiku-4-5",
        );
        yield* rootLocal({ env: { FOO: "1" } });
        assert.equal(yield* openedModel(worktree), "haiku");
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

  describe("MCP elicitations", () => {
    const testLayer = Layer.mergeAll(
      IdAllocator.layer,
      McpProviderSessions.layer,
      NodeServices.layer,
      NodeCrypto.layer,
    );
    const approvalOnly: ElicitationRequest = {
      serverName: "deploys",
      message: "Deploy web to production?",
      mode: "form",
      requestedSchema: { type: "object", properties: {} },
      title: "Deploy",
    };

    const startElicitationTurn = Effect.fnUntraced(function* (
      options?: Parameters<typeof makeWakeHarnessWithOptions>[0],
    ) {
      const harness = yield* makeWakeHarnessWithOptions(options);
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-claude-elicitation"),
          text: "Deploy web.",
          attachments: [],
        }),
      );
      const onElicitation = harness.getOpenedOptions()?.onElicitation;
      if (onElicitation === undefined) throw new Error("The Claude query has no onElicitation.");
      const runtimeRequests = () =>
        harness.events.flatMap((event) =>
          event.type === "runtime_request.updated" ? [event.runtimeRequest] : [],
        );
      let requestNumber = 0;
      const elicit = (request: ElicitationRequest, signal = new AbortController().signal) =>
        Effect.promise(() =>
          onElicitation(request, { signal, requestId: `sdk-${requestNumber++}` }),
        ).pipe(Effect.forkScoped);
      const awaitCard = Effect.fnUntraced(function* (count: number) {
        const event = yield* Queue.take(harness.runtimeRequestReceipts);
        assert.equal(runtimeRequests().length, count);
        return event.runtimeRequest;
      });
      return { harness, elicit, awaitCard, runtimeRequests };
    });

    it.effect("shows an approval-only form and accepts only after Approve", () =>
      Effect.gen(function* () {
        const { harness, elicit, awaitCard } = yield* startElicitationTurn();
        const answer = yield* elicit(approvalOnly);
        const request = yield* awaitCard(1);
        assert.equal(request.kind, "mcp-elicitation");
        assert.isTrue(request.responseCapability.type === "live");
        if (request.responseCapability.type === "live") {
          assert.isUndefined(request.responseCapability.supportsFeedback);
        }
        const card = harness.events.findLast(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
        );
        assert.deepInclude(card?.type === "turn_item.updated" ? card.turnItem : undefined, {
          prompt: "Deploy web to production?",
          appName: "Deploy",
          options: [
            { decision: "cancel", label: "Cancel" },
            { decision: "decline", label: "Decline" },
            { decision: "acceptForSession", label: "Always allow this session" },
            { decision: "accept", label: "Approve" },
          ],
        });
        assert.isUndefined(answer.pollUnsafe());

        yield* harness.runtime.respondToRuntimeRequest({
          requestId: request.id,
          decision: "accept",
        });
        assert.deepEqual(yield* Fiber.join(answer), { action: "accept", content: {} });

        // The card is gone, so a second click is an unknown request.
        const late = yield* Effect.flip(
          harness.runtime.respondToRuntimeRequest({ requestId: request.id, decision: "decline" }),
        );
        assert.include(String(late.cause), "No pending Claude runtime request");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect.each(["decline", "cancel"] as const)("answers %s with that action", (decision) =>
      Effect.gen(function* () {
        const { harness, elicit, awaitCard } = yield* startElicitationTurn();
        const answer = yield* elicit(approvalOnly);
        const request = yield* awaitCard(1);
        yield* harness.runtime.respondToRuntimeRequest({ requestId: request.id, decision });
        assert.deepEqual(yield* Fiber.join(answer), { action: decision });
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("declines an unsupported acceptAlways decision", () =>
      Effect.gen(function* () {
        const { harness, elicit, awaitCard } = yield* startElicitationTurn();
        const answer = yield* elicit(approvalOnly);
        const request = yield* awaitCard(1);
        yield* harness.runtime.respondToRuntimeRequest({
          requestId: request.id,
          decision: "acceptAlways",
        });
        assert.deepEqual(yield* Fiber.join(answer), { action: "decline" });
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("answers a repeated prompt from a session grant without a card", () =>
      Effect.gen(function* () {
        const { harness, elicit, awaitCard, runtimeRequests } = yield* startElicitationTurn();
        const first = yield* elicit(approvalOnly);
        const request = yield* awaitCard(1);
        yield* harness.runtime.respondToRuntimeRequest({
          requestId: request.id,
          decision: "acceptForSession",
        });
        const granted = { action: "accept", content: {} } satisfies ElicitationResult;
        assert.deepEqual(yield* Fiber.join(first), granted);

        assert.deepEqual(yield* Fiber.join(yield* elicit(approvalOnly)), granted);
        assert.equal(runtimeRequests().length, 1);

        const otherMessage = yield* elicit({ ...approvalOnly, message: "Deploy api?" });
        yield* awaitCard(2);
        const otherServer = yield* elicit({ ...approvalOnly, serverName: "builds" });
        yield* awaitCard(3);
        assert.isUndefined(otherMessage.pollUnsafe());
        assert.isUndefined(otherServer.pollUnsafe());
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("cancels URL and value forms without a card", () =>
      Effect.gen(function* () {
        const { elicit, runtimeRequests } = yield* startElicitationTurn();
        for (const request of [
          { ...approvalOnly, mode: "url", url: "https://example.com/auth" },
          {
            ...approvalOnly,
            requestedSchema: {
              type: "object",
              properties: { reason: { type: "string" } },
              required: ["reason"],
            },
          },
        ] satisfies ReadonlyArray<ElicitationRequest>) {
          assert.deepEqual(yield* Fiber.join(yield* elicit(request)), { action: "cancel" });
        }
        assert.isEmpty(runtimeRequests());
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("cancels an already-aborted request without a card", () =>
      Effect.gen(function* () {
        const { harness, elicit, awaitCard, runtimeRequests } = yield* startElicitationTurn();
        const aborted = yield* Effect.sync(() => {
          const controller = new AbortController();
          controller.abort();
          return controller.signal;
        });
        const answer = yield* elicit(approvalOnly, aborted);
        assert.deepEqual(yield* Fiber.join(answer), { action: "cancel" });
        assert.isEmpty(runtimeRequests());
        const next = yield* elicit(approvalOnly);
        const card = yield* awaitCard(1);
        assert.equal(card.nativeRequestRef?.nativeId, "mcp-elicitation:sdk-1");
        yield* harness.runtime.respondToRuntimeRequest({ requestId: card.id, decision: "accept" });
        assert.deepEqual(yield* Fiber.join(next), { action: "accept", content: {} });
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("withdraws an open card when the SDK cancels while the session continues", () =>
      Effect.gen(function* () {
        const { harness, elicit, awaitCard } = yield* startElicitationTurn();
        const controller = yield* Effect.sync(() => new AbortController());
        const answer = yield* elicit(approvalOnly, controller.signal);
        const request = yield* awaitCard(1);
        yield* Effect.sync(() => controller.abort());
        assert.deepEqual(yield* Fiber.join(answer), { action: "cancel" });
        const cancelled = yield* Queue.take(harness.runtimeRequestReceipts);
        assert.equal(cancelled.runtimeRequest.id, request.id);
        assert.equal(cancelled.runtimeRequest.status, "cancelled");
        assert.equal(
          harness.events.findLast((e) => e.type === "node.updated")?.node.status,
          "cancelled",
        );
        assert.equal(
          harness.events.findLast((e) => e.type === "turn_item.updated")?.turnItem.status,
          "cancelled",
        );
        yield* Effect.flip(
          harness.runtime.respondToRuntimeRequest({ requestId: request.id, decision: "accept" }),
        );
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );

    it.effect("cancels an open card when the session stops", () =>
      Effect.gen(function* () {
        // Like the SDK, the fake query aborts in-flight callbacks when closed.
        const inFlight = yield* Effect.sync(() => new AbortController());
        const session = yield* Scope.make();
        const { elicit, awaitCard } = yield* startElicitationTurn({
          close: () => Effect.sync(() => inFlight.abort()),
        }).pipe(Scope.provide(session));
        const answer = yield* elicit(approvalOnly, inFlight.signal);
        yield* awaitCard(1);
        assert.isUndefined(answer.pollUnsafe());

        yield* Scope.close(session, Exit.void);
        assert.deepEqual(yield* Fiber.join(answer), { action: "cancel" });
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );
  });
});
