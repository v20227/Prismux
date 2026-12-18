import {
  NodeId,
  PlanId,
  RunId,
  ThreadId,
  type OrchestrationV2PlanArtifact,
} from "@prismux/core-contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildPlanExecutionPrompt,
  isProposedPlanImplemented,
  parsePlanSlashCommand,
  resolveEffectiveTurnInteractionMode,
  resolveProposedPlanForSidebar,
  shouldAutoOpenPlanSidebar,
} from "./planReview.logic";

function makeProposedPlan(
  id: string,
  markdown: string,
  status: OrchestrationV2PlanArtifact["status"] = "active",
): OrchestrationV2PlanArtifact {
  return {
    id: PlanId.make(id),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
    nodeId: NodeId.make("node-1"),
    kind: "proposed_plan",
    status,
    markdown,
  };
}

describe("planReview.logic", () => {
  it("detects /plan slash command and preserves plan interactionMode until execution", () => {
    expect(parsePlanSlashCommand("/plan")).toEqual({ instructions: "" });
    expect(parsePlanSlashCommand("/plan 重构设置面板")).toEqual({ instructions: "重构设置面板" });
    expect(parsePlanSlashCommand("/planning foo")).toBeNull();

    expect(
      resolveEffectiveTurnInteractionMode({
        prompt: "/plan 重构设置面板",
        threadInteractionMode: "default",
        isBtwThread: false,
      }),
    ).toBe("plan");
    expect(
      resolveEffectiveTurnInteractionMode({
        prompt: "第 2 步加上单测",
        threadInteractionMode: "plan",
        isBtwThread: false,
      }),
    ).toBe("plan");
    expect(
      resolveEffectiveTurnInteractionMode({
        prompt: "/plan 旁路查询",
        threadInteractionMode: "plan",
        isBtwThread: true,
      }),
    ).toBe("default");
  });

  it("resolves latest non-superseded proposed plan and tracks execution state", () => {
    const oldPlan = makeProposedPlan("plan-1", "# Old Plan\n1. Step", "superseded");
    const newPlan = makeProposedPlan("plan-2", "# New Plan\n1. Do work", "active");
    const resolved = resolveProposedPlanForSidebar({
      plans: [oldPlan, newPlan],
      turnItems: [],
      runs: [],
    });
    expect(resolved).toMatchObject({
      id: PlanId.make("plan-2"),
      title: "New Plan",
      streaming: false,
      implemented: false,
    });

    expect(
      isProposedPlanImplemented(newPlan, [
        {
          status: "completed",
          sourcePlanRef: { threadId: ThreadId.make("thread-1"), planId: PlanId.make("plan-2") },
        },
      ]),
    ).toBe(true);

    expect(buildPlanExecutionPrompt("# New Plan\n1. Do work")).toContain(
      "PLEASE IMPLEMENT THIS PLAN:",
    );
  });

  it("auto-opens right sidebar once when a new plan becomes ready and respects baseline/dismissal", () => {
    const plan = resolveProposedPlanForSidebar({
      plans: [makeProposedPlan("plan-new", "# Ready Plan\n- step 1", "active")],
      turnItems: [],
      runs: [],
    });

    expect(
      shouldAutoOpenPlanSidebar({
        plan,
        baselinePlanIds: new Set(),
        autoOpenedPlanIds: [],
        dismissedPlanIds: [],
        isWorking: false,
      }),
    ).toBe(true);

    // Wait while actively streaming during a running turn
    expect(
      shouldAutoOpenPlanSidebar({
        plan: plan ? { ...plan, streaming: true } : null,
        baselinePlanIds: new Set(),
        autoOpenedPlanIds: [],
        dismissedPlanIds: [],
        isWorking: true,
      }),
    ).toBe(false);

    // Never re-open historical baseline plans or dismissed/already-auto-opened plans
    expect(
      shouldAutoOpenPlanSidebar({
        plan,
        baselinePlanIds: new Set(["plan-new"]),
        autoOpenedPlanIds: [],
        dismissedPlanIds: [],
        isWorking: false,
      }),
    ).toBe(false);
    expect(
      shouldAutoOpenPlanSidebar({
        plan,
        baselinePlanIds: new Set(),
        autoOpenedPlanIds: ["plan-new"],
        dismissedPlanIds: [],
        isWorking: false,
      }),
    ).toBe(false);
    expect(
      shouldAutoOpenPlanSidebar({
        plan,
        baselinePlanIds: new Set(),
        autoOpenedPlanIds: [],
        dismissedPlanIds: ["plan-new"],
        isWorking: false,
      }),
    ).toBe(false);
  });
});
