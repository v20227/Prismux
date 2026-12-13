import { describe, expect, it } from "@effect/vitest";

import {
  countActiveSubagentTasks,
  evaluateSubagentSpawnGate,
  MAX_ACTIVE_SUBAGENT_TASKS_PER_PARENT,
  MAX_SUBAGENT_DEPTH,
} from "./SubagentSpawnGate.ts";

describe("evaluateSubagentSpawnGate", () => {
  it("allows spawning below both ceilings", () => {
    expect(evaluateSubagentSpawnGate({ activeSubagentCount: 0, parentDepth: 0 })).toEqual({
      allowed: true,
    });
    expect(
      evaluateSubagentSpawnGate({
        activeSubagentCount: MAX_ACTIVE_SUBAGENT_TASKS_PER_PARENT - 1,
        parentDepth: MAX_SUBAGENT_DEPTH - 1,
      }),
    ).toEqual({ allowed: true });
  });

  it("refuses spawning at the per-parent active cap", () => {
    const decision = evaluateSubagentSpawnGate({
      activeSubagentCount: MAX_ACTIVE_SUBAGENT_TASKS_PER_PARENT,
      parentDepth: 0,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain("active subagent tasks");
      expect(decision.reason).toContain(String(MAX_ACTIVE_SUBAGENT_TASKS_PER_PARENT));
    }
  });

  it("refuses spawning beyond the recursion depth limit", () => {
    const decision = evaluateSubagentSpawnGate({
      activeSubagentCount: 0,
      parentDepth: MAX_SUBAGENT_DEPTH,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain("recursion depth limit");
    }
  });
});

describe("countActiveSubagentTasks", () => {
  it("counts only pending/running/waiting tasks as active", () => {
    expect(
      countActiveSubagentTasks([
        { status: "pending" },
        { status: "running" },
        { status: "waiting" },
        { status: "idle" },
        { status: "completed" },
        { status: "failed" },
        { status: "cancelled" },
        { status: "interrupted" },
      ]),
    ).toBe(3);
    expect(countActiveSubagentTasks([])).toBe(0);
  });
});
