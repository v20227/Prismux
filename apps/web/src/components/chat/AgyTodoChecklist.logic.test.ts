import {
  NodeId,
  PlanId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2TurnItem,
} from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { WorkLogEntry } from "../../session-logic";
import {
  buildTodoDisclosureScopeKey,
  clearTodoDisclosureStoreForTests,
  computeTodoStatusSignature,
  extractActiveTodoChecklist,
  formatAgyElapsedZh,
  isTodoChecklistDismissed,
  normalizeAgyTodoStepStatus,
  readTodoDisclosureRecord,
  resolveTodoExpandedState,
  writeTodoDisclosureRecord,
} from "./AgyTodoChecklist.logic";
import { AgyTodoChecklist } from "./AgyTodoChecklist";

const NOW = DateTime.makeUnsafe("2026-11-26T00:00:00.000Z");

function makePlan(
  id: string,
  status: OrchestrationV2PlanArtifact["status"],
  steps: ReadonlyArray<{ id: string; text: string; status: "pending" | "running" | "completed" }>,
  explanation?: string,
  runId: string = "run-1",
): OrchestrationV2PlanArtifact {
  return {
    id: PlanId.make(id),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make(runId),
    nodeId: NodeId.make("node-1"),
    kind: "todo_list",
    status,
    steps,
    ...(explanation ? { explanation } : {}),
  };
}

function makeBaseTurnItem(id: string) {
  return {
    id: TurnItemId.make(id),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
    nodeId: NodeId.make("node-1"),
    providerThreadId: ProviderThreadId.make("pt-1"),
    providerTurnId: ProviderTurnId.make("turn-1"),
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: null,
    startedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
  };
}

describe("AgyTodoChecklist.logic", () => {
  it("formats elapsed durations in concise Chinese matching AGY pill conventions", () => {
    expect(formatAgyElapsedZh(500)).toBe("已进行 1s");
    expect(formatAgyElapsedZh(45_000)).toBe("已进行 45s");
    expect(formatAgyElapsedZh(125_000)).toBe("已进行 2m");
    expect(formatAgyElapsedZh(3_600_000)).toBe("已进行 1h");
    expect(formatAgyElapsedZh(4_320_000)).toBe("已进行 1h 12m");
  });

  it("normalizes cross-agent step statuses reliably", () => {
    expect(normalizeAgyTodoStepStatus("done")).toBe("completed");
    expect(normalizeAgyTodoStepStatus("completed")).toBe("completed");
    expect(normalizeAgyTodoStepStatus("running")).toBe("in_progress");
    expect(normalizeAgyTodoStepStatus("inProgress")).toBe("in_progress");
    expect(normalizeAgyTodoStepStatus("in_progress")).toBe("in_progress");
    expect(normalizeAgyTodoStepStatus("error")).toBe("failed");
    expect(normalizeAgyTodoStepStatus("cancelled")).toBe("skipped");
    expect(normalizeAgyTodoStepStatus("skipped")).toBe("skipped");
    expect(normalizeAgyTodoStepStatus("queued")).toBe("pending");
  });

  it("prioritizes latest non-superseded todo_list plan over turn items and dynamic tools", () => {
    const superseded = makePlan("plan-old", "superseded", [
      { id: "1", text: "Old step", status: "pending" },
    ]);
    const active = makePlan("plan-active", "active", [
      { id: "1", text: "Complete initial tracks", status: "completed" },
      { id: "2", text: "Apply provider order", status: "running" },
      { id: "3", text: "Match DSH hierarchy", status: "completed" },
      { id: "4", text: "Fix tab harness", status: "completed" },
      { id: "5", text: "Fix text hierarchy", status: "running" },
      { id: "6", text: "Add CoT translation", status: "running" },
      { id: "7", text: "Verify builds & tests", status: "pending" },
    ]);
    const dynamicItem: OrchestrationV2TurnItem = {
      ...makeBaseTurnItem("item-dyn"),
      type: "dynamic_tool",
      toolName: "TodoWrite",
      input: { todos: [{ content: "Fallback step", status: "pending" }] },
    };

    const result = extractActiveTodoChecklist({
      plans: [active, superseded],
      turnItems: [dynamicItem],
      turnStartedAtMs: 1_000_000,
      nowMs: 1_125_000,
      isTurnWorking: true,
    });

    expect(result).not.toBeNull();
    expect(result?.source).toBe("plan");
    expect(result?.completedCount).toBe(3);
    expect(result?.inProgressCount).toBe(3);
    expect(result?.pendingCount).toBe(1);
    expect(result?.totalCount).toBe(7);
    expect(result?.progressRatio).toBeCloseTo(3 / 7, 5);
    expect(result?.allCompleted).toBe(false);
    expect(result?.hasActiveWork).toBe(true);
    expect(result?.elapsedLabelZh).toBe("已进行 2m");
    expect(result?.stepCountLabelZh).toBe("3/7 步");
  });

  it("falls back to latest todo_list turn item when no active plan exists", () => {
    const todoItem: OrchestrationV2TurnItem = {
      ...makeBaseTurnItem("item-todo"),
      type: "todo_list",
      planId: PlanId.make("p-1"),
      steps: [
        { id: "1", text: "Step A", status: "completed" },
        { id: "2", text: "Step B", status: "completed" },
      ],
    };

    const result = extractActiveTodoChecklist({
      plans: [],
      turnItems: [todoItem],
      isTurnWorking: false,
    });

    expect(result?.source).toBe("turn_item");
    expect(result?.allCompleted).toBe(true);
    expect(result?.hasActiveWork).toBe(false);
    expect(result?.elapsedLabelZh).toBe("已完成");
    expect(result?.stepCountLabelZh).toBe("2/2 步");
  });

  it("parses fallback structured dynamic_tool payloads across all agent tool naming variants", () => {
    const entries: ReadonlyArray<WorkLogEntry> = [
      {
        id: "w-1",
        createdAt: "2026-11-26T00:00:00.000Z",
        label: "Running update_steps",
        tone: "tool",
        toolTitle: "Running update_steps",
        structuredPayload: {
          ...makeBaseTurnItem("item-agy"),
          type: "dynamic_tool",
          toolName: "update_steps",
          input: {
            explanation: "AGY checklist",
            steps: [
              { title: "Scan codebase", status: "done" },
              { title: "Edit component", status: "in_progress" },
              { title: "Skip deprecated check", status: "skipped" },
              { title: "Failed lint step", status: "failed" },
            ],
          },
        },
      },
    ];

    const result = extractActiveTodoChecklist({
      plans: [],
      turnItems: [],
      workEntries: entries,
      turnStartedAtMs: 10_000,
      nowMs: 55_000,
    });

    expect(result?.source).toBe("dynamic_tool");
    expect(result?.explanation).toBe("AGY checklist");
    expect(result?.completedCount).toBe(1);
    expect(result?.inProgressCount).toBe(1);
    expect(result?.skippedCount).toBe(1);
    expect(result?.failedCount).toBe(1);
    expect(result?.elapsedLabelZh).toBe("已进行 45s");
    expect(result?.stepCountLabelZh).toBe("1/4 步");
  });

  it("renders AGY header pill, 4-dot pulsing grid, progress ring, and frosted Liquid Glass card", () => {
    const plan = makePlan(
      "plan-render",
      "active",
      [
        { id: "1", text: "完成底座收编", status: "completed" },
        { id: "2", text: "适配液态玻璃样式", status: "running" },
        { id: "3", text: "运行单测验证", status: "pending" },
      ],
      "阶段进度追踪",
    );

    const snapshot = extractActiveTodoChecklist({
      plans: [plan],
      turnStartedAtMs: 1_000_000,
      nowMs: 1_125_000,
      isTurnWorking: true,
    });
    const html = renderToStaticMarkup(
      createElement(AgyTodoChecklist, {
        variant: "dock",
        snapshot,
      }),
    );

    expect(html).toContain("已进行 2m");
    expect(html).toContain("1/3 步");
    expect(html).toContain("完成底座收编");
    expect(html).toContain("适配液态玻璃样式");
    expect(html).toContain("运行单测验证");
    expect(html).toContain('data-agy-progress-ring="active"');
    expect(html).toContain('data-agy-step-indicator="in_progress"');
    expect(html).toContain('data-agy-rgb-ring="1"');
    expect(html).toContain('data-agy-step-indicator="completed"');
    expect(html).toContain('data-agy-rgb-check="1"');
    expect(html).toContain('data-agy-step-indicator="pending"');
    expect(html).toContain("pmx-todo-disclosure");
    expect(html).toContain("pmx-todo-preview-snippet");
    // Avoid collapsed dead-space snap from outer `space-y-1.5` (spacing lives inside `.pmx-todo-disclosure-inner`).
    expect(html).not.toContain("space-y-1.5");
    expect(html).toContain("[[data-pmx-glass=&#x27;1&#x27;]_&amp;]");
    expect(html).not.toContain("bg-black");
    expect(html).not.toContain("bg-white");
    expect(html).not.toContain("text-white");
  });

  it("marks explicit stale plans and legacy active plans on terminal runs as stale without falsifying progress", () => {
    const steps = [
      { id: "1", text: "检查日志", status: "running" as const },
      { id: "2", text: "修改适配器", status: "pending" as const },
      { id: "3", text: "修改投影", status: "pending" as const },
      { id: "4", text: "修改前端", status: "pending" as const },
      { id: "5", text: "运行验证", status: "pending" as const },
    ];
    const stalePlan = makePlan("plan-stale", "stale", steps, undefined, "run-1");
    const legacyActivePlan = makePlan("plan-legacy", "active", steps, undefined, "run-1");
    const completedRun = { id: RunId.make("run-1"), status: "completed" as const, ordinal: 1 };

    const explicitStale = extractActiveTodoChecklist({
      plans: [stalePlan],
      runs: [completedRun],
      turnStartedAtMs: 1_000_000,
      nowMs: 1_125_000,
      isTurnWorking: false,
    });
    expect(explicitStale).not.toBeNull();
    expect(explicitStale?.isStale).toBe(true);
    expect(explicitStale?.hasActiveWork).toBe(false);
    expect(explicitStale?.allCompleted).toBe(false);
    expect(explicitStale?.completedCount).toBe(0);
    expect(explicitStale?.inProgressCount).toBe(1);
    expect(explicitStale?.totalCount).toBe(5);
    expect(explicitStale?.elapsedLabelZh).toBe("计划未同步（运行已结束）");
    expect(explicitStale?.stepCountLabelZh).toBe("0/5 步");
    expect(explicitStale?.summaryPillZh).toBe("计划未同步（运行已结束） · 0/5 步");

    // Legacy statev2.sqlite thread: plan is still stored as "active" even though run completed.
    const legacyStale = extractActiveTodoChecklist({
      plans: [legacyActivePlan],
      runs: [completedRun],
      isTurnWorking: false,
    });
    expect(legacyStale?.isStale).toBe(true);
    expect(legacyStale?.hasActiveWork).toBe(false);
    expect(legacyStale?.completedCount).toBe(0);
    expect(legacyStale?.totalCount).toBe(5);
    expect(legacyStale?.elapsedLabelZh).toBe("计划未同步（运行已结束）");
  });

  it("blocks Priority 2/3 fallthrough and hides stale plans from Dock once a newer run starts", () => {
    const steps = [
      { id: "1", text: "旧轮步骤一", status: "running" as const },
      { id: "2", text: "旧轮步骤二", status: "pending" as const },
    ];
    const stalePlan = makePlan("plan-run1", "stale", steps, undefined, "run-1");
    const sameRoundTodoItem: OrchestrationV2TurnItem = {
      ...makeBaseTurnItem("item-todo-run1"),
      runId: RunId.make("run-1"),
      type: "todo_list",
      planId: PlanId.make("plan-run1"),
      steps,
    };
    const sameRoundDynamicTool: OrchestrationV2TurnItem = {
      ...makeBaseTurnItem("item-dyn-run1"),
      runId: RunId.make("run-1"),
      type: "dynamic_tool",
      toolName: "todo_write",
      input: { todos: [{ content: "旧轮步骤一", status: "in_progress" }] },
    };
    const run1 = { id: RunId.make("run-1"), status: "completed" as const, ordinal: 1 };
    const run2 = { id: RunId.make("run-2"), status: "completed" as const, ordinal: 2 };
    const unstartedCancelledRun2 = {
      id: RunId.make("run-2"),
      status: "cancelled" as const,
      ordinal: 2,
      startedAt: null,
    };

    // Same round: Priority 1 stale plan wins, no fallthrough to Priority 2/3.
    const latestSameRound = extractActiveTodoChecklist({
      plans: [stalePlan],
      turnItems: [sameRoundTodoItem, sameRoundDynamicTool],
      runs: [run1],
      isTurnWorking: false,
    });
    expect(latestSameRound?.source).toBe("plan");
    expect(latestSameRound?.isStale).toBe(true);

    // Unstarted cancelled run 2 does not hide run 1's stale plan.
    const withUnstartedCancel = extractActiveTodoChecklist({
      plans: [stalePlan],
      turnItems: [sameRoundTodoItem, sameRoundDynamicTool],
      runs: [run1, unstartedCancelledRun2],
      isTurnWorking: false,
    });
    expect(withUnstartedCancel?.isStale).toBe(true);

    // Newer effective run 2 exists: Dock returns null and must NOT fall through to Priority 2/3.
    const afterNewerRun = extractActiveTodoChecklist({
      plans: [stalePlan],
      turnItems: [sameRoundTodoItem, sameRoundDynamicTool],
      runs: [run1, run2],
      isTurnWorking: false,
    });
    expect(afterNewerRun).toBeNull();

    // Newer active run 2 with its own todo_list wins regardless of plan array order.
    const run2Running = { id: RunId.make("run-2"), status: "running" as const, ordinal: 2 };
    const run2Plan = makePlan(
      "plan-run2",
      "active",
      [{ id: "1", text: "新轮步骤", status: "running" }],
      undefined,
      "run-2",
    );
    const newerActive = extractActiveTodoChecklist({
      plans: [run2Plan, stalePlan],
      runs: [run1, run2Running],
      isTurnWorking: true,
    });
    expect(newerActive?.planId).toBe("plan-run2");
    expect(newerActive?.isStale).toBe(false);
    expect(newerActive?.hasActiveWork).toBe(true);
  });

  it("renders Scheme A collapsed stale Dock without 4-dot pulsing animation and with restrained snapshot notice", () => {
    const stalePlan = makePlan(
      "plan-stale-ui",
      "stale",
      [
        { id: "1", text: "检查日志", status: "running" },
        { id: "2", text: "运行测试", status: "pending" },
      ],
      undefined,
      "run-1",
    );
    const completedRun = { id: RunId.make("run-1"), status: "completed" as const, ordinal: 1 };

    const html = renderToStaticMarkup(
      createElement(AgyTodoChecklist, {
        variant: "dock",
        plans: [stalePlan],
        runs: [completedRun],
        isTurnWorking: false,
        turnStartedAtMs: 1_000_000,
      }),
    );

    expect(html).toContain('data-agy-todo-state="stale"');
    expect(html).toContain('data-agy-progress-ring="stale"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-disclosure-panel="closed"');
    expect(html).toContain("计划未同步（运行已结束）");
    expect(html).toContain("0/2 步");
    expect(html).toContain("运行已结束，模型未更新最终任务状态，以下为结束前快照");
    expect(html).toContain('data-agy-step-indicator="stale_in_progress"');
    expect(html).not.toContain('data-agy-step-indicator="in_progress"');
    expect(html).not.toContain("animate-pulse");
    expect(html).toContain("检查日志");
    expect(html).toContain("运行测试");
  });

  it("persists user collapse across remounts and only re-expands when task status genuinely refreshes", () => {
    clearTodoDisclosureStoreForTests();
    const activePlan = makePlan(
      "plan-persist",
      "active",
      [
        { id: "1", text: "步骤一", status: "running" },
        { id: "2", text: "步骤二", status: "pending" },
      ],
      undefined,
      "run-1",
    );
    const snapT0 = extractActiveTodoChecklist({
      plans: [activePlan],
      turnStartedAtMs: 1_000_000,
      nowMs: 1_015_000,
      isTurnWorking: true,
    })!;
    const snapT1 = extractActiveTodoChecklist({
      plans: [activePlan],
      turnStartedAtMs: 1_000_000,
      nowMs: 1_095_000,
      isTurnWorking: true,
    })!;

    // Elapsed clock ticking must NOT change status signature.
    const sigT0 = computeTodoStatusSignature(snapT0);
    const sigT1 = computeTodoStatusSignature(snapT1);
    expect(sigT0).toBe(sigT1);

    const scopeKey = buildTodoDisclosureScopeKey("dock", "env-1:thread-1", snapT0.planId);
    // User collapses the panel.
    writeTodoDisclosureRecord(scopeKey, {
      open: false,
      reason: "user",
      statusSignature: sigT0,
    });

    // Returning from Tasks / Workspace Board remounts checklist with same status -> stays collapsed!
    const persisted = readTodoDisclosureRecord(scopeKey);
    expect(
      resolveTodoExpandedState({
        variant: "dock",
        snapshot: snapT1,
        persisted,
      }),
    ).toBe(false);

    const remountedHtml = renderToStaticMarkup(
      createElement(AgyTodoChecklist, {
        variant: "dock",
        snapshot: snapT1,
        threadKey: "env-1:thread-1",
      }),
    );
    expect(remountedHtml).toContain('aria-expanded="false"');
    expect(remountedHtml).toContain('data-disclosure-panel="closed"');

    // Genuine task progress refresh (step 1 completed, step 2 running) changes signature -> re-expands!
    const progressedPlan = makePlan(
      "plan-persist",
      "active",
      [
        { id: "1", text: "步骤一", status: "completed" },
        { id: "2", text: "步骤二", status: "running" },
      ],
      undefined,
      "run-1",
    );
    const snapProgressed = extractActiveTodoChecklist({
      plans: [progressedPlan],
      turnStartedAtMs: 1_000_000,
      nowMs: 1_120_000,
      isTurnWorking: true,
    })!;
    expect(computeTodoStatusSignature(snapProgressed)).not.toBe(sigT0);
    expect(
      resolveTodoExpandedState({
        variant: "dock",
        snapshot: snapProgressed,
        persisted,
      }),
    ).toBe(true);

    // Completed snapshot defaults to collapsed when mounted fresh or after auto-collapse.
    const completedPlan = makePlan(
      "plan-persist",
      "completed",
      [
        { id: "1", text: "步骤一", status: "completed" },
        { id: "2", text: "步骤二", status: "completed" },
      ],
      undefined,
      "run-1",
    );
    const snapDone = extractActiveTodoChecklist({
      plans: [completedPlan],
      isTurnWorking: false,
    })!;
    expect(
      resolveTodoExpandedState({
        variant: "dock",
        snapshot: snapDone,
        persisted,
      }),
    ).toBe(false);

    clearTodoDisclosureStoreForTests();
  });

  it("immediately resets completed checklists from an earlier run once a new run starts in the same thread", () => {
    const completedSteps = [
      { id: "1", text: "同步代码并修复 #500", status: "completed" as const },
      { id: "2", text: "运行全量验证", status: "completed" as const },
    ];
    const completedPlan = makePlan(
      "plan-done-run1",
      "completed",
      completedSteps,
      undefined,
      "run-1",
    );
    const completedTurnItem: OrchestrationV2TurnItem = {
      ...makeBaseTurnItem("item-done-run1"),
      runId: RunId.make("run-1"),
      type: "todo_list",
      planId: PlanId.make("plan-done-run1"),
      steps: completedSteps,
    };
    const run1 = { id: RunId.make("run-1"), status: "completed" as const, ordinal: 1 };
    const run2Active = { id: RunId.make("run-2"), status: "running" as const, ordinal: 2 };
    const run2Done = { id: RunId.make("run-2"), status: "completed" as const, ordinal: 2 };

    // Same run: still returns the completed snapshot so the dock can play its brief auto-dismiss transition.
    const sameRunSnap = extractActiveTodoChecklist({
      plans: [completedPlan],
      turnItems: [completedTurnItem],
      runs: [run1],
      latestRunId: "run-1",
      isTurnWorking: false,
    });
    expect(sameRunSnap?.allCompleted).toBe(true);
    expect(sameRunSnap?.stepCountLabelZh).toBe("2/2 步");

    // New run starting (even via latestRunId before run list catches up) immediately clears old completed checklist.
    expect(
      extractActiveTodoChecklist({
        plans: [completedPlan],
        turnItems: [completedTurnItem],
        runs: [run1],
        latestRunId: "run-2",
        isTurnWorking: true,
      }),
    ).toBeNull();

    // New active run 2 in runs list clears old completed plan without falling through to Priority 2/3.
    expect(
      extractActiveTodoChecklist({
        plans: [completedPlan],
        turnItems: [completedTurnItem],
        runs: [run1, run2Active],
        isTurnWorking: true,
      }),
    ).toBeNull();

    // New completed run 2 (simple Q&A with no todo_list) also keeps old completed plan hidden.
    expect(
      extractActiveTodoChecklist({
        plans: [completedPlan],
        turnItems: [completedTurnItem],
        runs: [run1, run2Done],
        isTurnWorking: false,
      }),
    ).toBeNull();
  });

  it("supports auto-dismiss & manual dismiss persistence on dock while keeping inline cards visible and reviving on fresh work", () => {
    clearTodoDisclosureStoreForTests();
    const completedPlan = makePlan(
      "plan-dismiss",
      "completed",
      [
        { id: "1", text: "修改前后端", status: "completed" },
        { id: "2", text: "验证并发布", status: "completed" },
      ],
      undefined,
      "run-1",
    );
    const snapDone = extractActiveTodoChecklist({
      plans: [completedPlan],
      runs: [{ id: RunId.make("run-1"), status: "completed", ordinal: 1 }],
      isTurnWorking: false,
    })!;
    const sigDone = computeTodoStatusSignature(snapDone);
    const scopeKey = buildTodoDisclosureScopeKey("dock", "env-1:thread-dismiss", snapDone.planId);

    // Before dismissal: dock renders with manual dismiss button.
    const beforeHtml = renderToStaticMarkup(
      createElement(AgyTodoChecklist, {
        variant: "dock",
        snapshot: snapDone,
        threadKey: "env-1:thread-dismiss",
        isTurnWorking: false,
      }),
    );
    expect(beforeHtml).toContain('data-agy-todo-state="completed"');
    expect(beforeHtml).toContain('data-agy-todo-dismiss="true"');

    // Auto-dismiss persists and unmounts dock cleanly across remounts.
    writeTodoDisclosureRecord(scopeKey, {
      open: false,
      dismissed: true,
      reason: "auto-dismiss",
      statusSignature: sigDone,
    });
    const persisted = readTodoDisclosureRecord(scopeKey);
    expect(isTodoChecklistDismissed({ variant: "dock", snapshot: snapDone, persisted })).toBe(true);
    expect(isTodoChecklistDismissed({ variant: "inline", snapshot: snapDone, persisted })).toBe(
      false,
    );

    const dismissedHtml = renderToStaticMarkup(
      createElement(AgyTodoChecklist, {
        variant: "dock",
        snapshot: snapDone,
        threadKey: "env-1:thread-dismiss",
        isTurnWorking: false,
      }),
    );
    expect(dismissedHtml).toBe("");

    // Fresh work with updated status signature revives the dock automatically.
    const refreshedPlan = makePlan(
      "plan-dismiss",
      "active",
      [
        { id: "1", text: "新任务第一步", status: "running" },
        { id: "2", text: "新任务第二步", status: "pending" },
      ],
      undefined,
      "run-2",
    );
    const snapFresh = extractActiveTodoChecklist({
      plans: [refreshedPlan],
      runs: [{ id: RunId.make("run-2"), status: "running", ordinal: 2 }],
      isTurnWorking: true,
    })!;
    expect(isTodoChecklistDismissed({ variant: "dock", snapshot: snapFresh, persisted })).toBe(
      false,
    );
    const revivedHtml = renderToStaticMarkup(
      createElement(AgyTodoChecklist, {
        variant: "dock",
        snapshot: snapFresh,
        threadKey: "env-1:thread-dismiss",
        isTurnWorking: true,
      }),
    );
    expect(revivedHtml).toContain("新任务第一步");
    expect(revivedHtml).not.toContain('data-agy-todo-dismiss="true"');

    clearTodoDisclosureStoreForTests();
  });
});
