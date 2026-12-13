// Backend ceilings for subagent spawning, enforced at delegation time (not prompt-level).
// The per-parent cap mirrors the existing product ceiling (chief policy clamp and
// composer collaborator caps are both 10); the depth cap bounds recursive delegation.
export const MAX_ACTIVE_SUBAGENT_TASKS_PER_PARENT = 10;
export const MAX_SUBAGENT_DEPTH = 3;

export type SubagentSpawnGateDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

export function countActiveSubagentTasks(
  subagents: ReadonlyArray<{ readonly status: string }>,
): number {
  return subagents.filter(
    (task) => task.status === "pending" || task.status === "running" || task.status === "waiting",
  ).length;
}

export function clampMaxConcurrentSubagents(value: number): number {
  return Math.max(1, Math.min(MAX_ACTIVE_SUBAGENT_TASKS_PER_PARENT, Math.floor(value)));
}

export function evaluateSubagentSpawnGate(input: {
  readonly activeSubagentCount: number;
  readonly parentDepth: number;
  readonly maxActiveSubagentTasks?: number;
}): SubagentSpawnGateDecision {
  const limit =
    input.maxActiveSubagentTasks !== undefined
      ? clampMaxConcurrentSubagents(input.maxActiveSubagentTasks)
      : MAX_ACTIVE_SUBAGENT_TASKS_PER_PARENT;
  if (input.activeSubagentCount >= limit) {
    return {
      allowed: false,
      reason: `Parent thread already has ${input.activeSubagentCount} active subagent tasks (limit ${limit}). Wait for a subagent to finish before delegating more.`,
    };
  }
  if (input.parentDepth >= MAX_SUBAGENT_DEPTH) {
    return {
      allowed: false,
      reason: `Subagent recursion depth limit reached: parent thread is already at depth ${input.parentDepth} (max ${MAX_SUBAGENT_DEPTH}). Delegate from a shallower thread instead.`,
    };
  }
  return { allowed: true };
}
