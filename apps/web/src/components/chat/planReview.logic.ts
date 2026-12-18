import type {
  OrchestrationV2PlanArtifact,
  OrchestrationV2Run,
  PlanId,
  ProviderInteractionMode,
} from "@prismux/core-contracts";
import { proposedPlanTitle } from "@prismux/core-shared/proposedPlanText";

import { PLAN_IMPLEMENTATION_PROMPT_PREFIX } from "../../proposedPlan";

export type ProposedPlanTurnItemLike = {
  readonly type: string;
  readonly planId?: PlanId | undefined;
  readonly runId?: OrchestrationV2PlanArtifact["runId"] | undefined;
  readonly markdown?: string | undefined;
  readonly streaming?: boolean | undefined;
};

export interface ResolvedProposedPlan {
  readonly id: PlanId;
  readonly runId: OrchestrationV2PlanArtifact["runId"];
  readonly status: OrchestrationV2PlanArtifact["status"];
  readonly planMarkdown: string;
  readonly title: string | null;
  readonly streaming: boolean;
  readonly implemented: boolean;
}

const PLAN_SLASH_COMMAND_RE = /^\/plan(?:\s+([\s\S]*))?$/i;

/**
 * Parses an explicit `/plan` slash command at the start of a composer prompt.
 * Returns `{ instructions }` when matched, or `null` otherwise.
 */
export function parsePlanSlashCommand(prompt: string): { readonly instructions: string } | null {
  const trimmed = prompt.trim();
  const match = PLAN_SLASH_COMMAND_RE.exec(trimmed);
  if (!match) return null;
  return { instructions: (match[1] ?? "").trim() };
}

/** Resolves outgoing turn `interactionMode`: BTW stays default, `/plan` enters plan, active plan threads stay in plan. */
export function resolveEffectiveTurnInteractionMode(input: {
  readonly prompt: string;
  readonly threadInteractionMode: ProviderInteractionMode | null | undefined;
  readonly isBtwThread: boolean;
}): ProviderInteractionMode {
  if (input.isBtwThread) return "default";
  if (parsePlanSlashCommand(input.prompt) !== null) return "plan";
  return input.threadInteractionMode === "plan" ? "plan" : "default";
}

export function buildPlanExecutionPrompt(planMarkdown: string): string {
  const trimmed = planMarkdown.trim();
  if (trimmed.length === 0) return PLAN_IMPLEMENTATION_PROMPT_PREFIX.trim();
  return `${PLAN_IMPLEMENTATION_PROMPT_PREFIX}\n${trimmed}`;
}

/**
 * Checks whether a proposed plan has already been executed/implemented in this thread.
 */
export function isProposedPlanImplemented(
  plan: Pick<OrchestrationV2PlanArtifact, "id" | "status">,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "status" | "sourcePlanRef">> = [],
): boolean {
  if (plan.status === "completed") return true;
  return runs.some((run) => run.status !== "rolled_back" && run.sourcePlanRef?.planId === plan.id);
}

export function collectProposedPlanIds(
  plans: ReadonlyArray<OrchestrationV2PlanArtifact> | null | undefined,
  turnItems: ReadonlyArray<ProposedPlanTurnItemLike> | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const plan of plans ?? []) {
    if (plan.kind === "proposed_plan" && plan.status !== "superseded" && plan.markdown.trim()) {
      ids.add(String(plan.id));
    }
  }
  for (const item of turnItems ?? []) {
    if (item.type === "proposed_plan" && item.planId !== undefined && item.markdown?.trim()) {
      ids.add(String(item.planId));
    }
  }
  return ids;
}

/**
 * Resolves the target (or latest non-superseded) proposed plan for a thread, merging
 * live streaming metadata from `turnItems` and execution status from `runs`.
 */
export function resolveProposedPlanForSidebar(input: {
  readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact> | null | undefined;
  readonly turnItems: ReadonlyArray<ProposedPlanTurnItemLike> | null | undefined;
  readonly runs:
    | ReadonlyArray<Pick<OrchestrationV2Run, "status" | "sourcePlanRef">>
    | null
    | undefined;
  readonly preferredPlanId?: PlanId | null | undefined;
}): ResolvedProposedPlan | null {
  const plans = input.plans ?? [];
  const turnItems = input.turnItems ?? [];
  const runs = input.runs ?? [];

  const streamingByPlanId = new Map<string, boolean>();
  const itemMarkdownByPlanId = new Map<
    string,
    {
      readonly planId: PlanId;
      readonly runId: OrchestrationV2PlanArtifact["runId"];
      readonly markdown: string;
      readonly streaming: boolean;
    }
  >();
  for (const item of turnItems) {
    if (item.type !== "proposed_plan" || item.planId === undefined) continue;
    const key = String(item.planId);
    const streaming = item.streaming === true;
    streamingByPlanId.set(key, streaming);
    if (item.markdown && item.markdown.trim().length > 0 && item.runId !== undefined) {
      itemMarkdownByPlanId.set(key, {
        planId: item.planId,
        runId: item.runId,
        markdown: item.markdown,
        streaming,
      });
    }
  }

  const proposedPlans = plans.filter(
    (plan): plan is Extract<OrchestrationV2PlanArtifact, { readonly kind: "proposed_plan" }> =>
      plan.kind === "proposed_plan" && plan.status !== "superseded",
  );

  const pickPlan = (): Extract<
    OrchestrationV2PlanArtifact,
    { readonly kind: "proposed_plan" }
  > | null => {
    if (input.preferredPlanId) {
      const exact = proposedPlans.find(
        (plan) => plan.id === input.preferredPlanId && plan.markdown.trim().length > 0,
      );
      if (exact) return exact;
    }
    for (let index = proposedPlans.length - 1; index >= 0; index -= 1) {
      const candidate = proposedPlans[index]!;
      if (candidate.markdown.trim().length > 0) {
        return candidate;
      }
    }
    return null;
  };

  const selected = pickPlan();
  if (selected !== null) {
    const markdown = selected.markdown;
    const streaming = streamingByPlanId.get(String(selected.id)) === true;
    return {
      id: selected.id,
      runId: selected.runId,
      status: selected.status,
      planMarkdown: markdown,
      title: proposedPlanTitle(markdown),
      streaming,
      implemented: isProposedPlanImplemented(selected, runs),
    };
  }

  if (input.preferredPlanId) {
    const exactItem = itemMarkdownByPlanId.get(String(input.preferredPlanId));
    if (exactItem) {
      return {
        id: exactItem.planId,
        runId: exactItem.runId,
        status: "active",
        planMarkdown: exactItem.markdown,
        title: proposedPlanTitle(exactItem.markdown),
        streaming: exactItem.streaming,
        implemented: runs.some(
          (run) => run.status !== "rolled_back" && run.sourcePlanRef?.planId === exactItem.planId,
        ),
      };
    }
  }

  let fallbackItem:
    | {
        readonly planId: PlanId;
        readonly runId: OrchestrationV2PlanArtifact["runId"];
        readonly markdown: string;
        readonly streaming: boolean;
      }
    | undefined;
  for (const item of itemMarkdownByPlanId.values()) {
    fallbackItem = item;
  }
  if (!fallbackItem) return null;

  return {
    id: fallbackItem.planId,
    runId: fallbackItem.runId,
    status: "active",
    planMarkdown: fallbackItem.markdown,
    title: proposedPlanTitle(fallbackItem.markdown),
    streaming: fallbackItem.streaming,
    implemented: runs.some(
      (run) => run.status !== "rolled_back" && run.sourcePlanRef?.planId === fallbackItem.planId,
    ),
  };
}

/**
 * Decides whether a newly produced proposed plan should automatically pop open the right sidebar.
 * Skips historical plans present at initial thread hydration (`baselinePlanIds`), plans already
 * auto-opened once (`autoOpenedPlanIds`), plans dismissed by the user (`dismissedPlanIds`),
 * and plans still actively streaming while a turn is running.
 */
export function shouldAutoOpenPlanSidebar(input: {
  readonly plan: ResolvedProposedPlan | null;
  readonly baselinePlanIds: ReadonlySet<string>;
  readonly autoOpenedPlanIds: ReadonlyArray<string>;
  readonly dismissedPlanIds: ReadonlyArray<string>;
  readonly isWorking: boolean;
}): boolean {
  const { plan } = input;
  if (plan === null || plan.planMarkdown.trim().length === 0) return false;
  if (plan.streaming && input.isWorking) return false;
  const planKey = String(plan.id);
  if (input.baselinePlanIds.has(planKey)) return false;
  if (input.autoOpenedPlanIds.includes(planKey)) return false;
  if (input.dismissedPlanIds.includes(planKey)) return false;
  return true;
}
