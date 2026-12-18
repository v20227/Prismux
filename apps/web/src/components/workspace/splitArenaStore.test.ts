import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@prismux/core-contracts";
import * as composerTrigger from "@prismux/core-shared/composerTrigger";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  deriveArenaBranches,
  deriveArenaBranchNames,
  findActiveArenaForOpenThreads,
  findActiveArenaForThread,
  formatArenaBranchSuffix,
  formatArenaModelBranchSlug,
  isAntigravityThirdPartyModelForArena,
  isPaneOrThreadInActiveArena,
  normalizePersistedArenaSession,
  pickDefaultArenaPair,
  pickNextArenaCompetitor,
  type ArenaCandidateModel,
  type SplitArenaSession,
} from "./splitArenaStore";
import { arrangeArenaSplitPanes } from "./useSplitArenaLauncher";
import { listLeafPaneIds, useWorkspaceTabsStore } from "./workspaceTabsStore";

const envId = EnvironmentId.make("env-local");
const projectId = ProjectId.make("proj-1");

describe("splitArenaStore helpers", () => {
  beforeEach(() => {
    useWorkspaceTabsStore.getState().resetWorkspace();
  });

  it("keeps Split Arena strictly UI-driven with no /arena or /vs slash parser exported", () => {
    expect("parseArenaCommand" in composerTrigger).toBe(false);
  });

  it("derives readable model-based worktree branch names for 2–4 models and disambiguates duplicates", () => {
    expect(formatArenaModelBranchSlug("Gemini 4 Hydrogen")).toBe("gemini-4-hydrogen");
    expect(formatArenaModelBranchSlug("GPT 6.2 Astra")).toBe("gpt-6-2-astra");
    expect(formatArenaModelBranchSlug("DeepSeek V4.1 Flash 1017 · Bailian Token Plan")).toBe(
      "deepseek-v4-1-flash",
    );
    expect(formatArenaModelBranchSlug("Qwen4-Max · 付费组")).toBe("qwen4-max");

    const distinctBranches = deriveArenaBranchNames({
      leftModel: "Gemini 4 Hydrogen",
      rightModel: "GPT 6.2 Astra",
      token: "a3f1",
    });
    expect(distinctBranches.leftBranch).toBe("arena/gemini-4-hydrogen-a3f1");
    expect(distinctBranches.rightBranch).toBe("arena/gpt-6-2-astra-a3f1");

    const sameModelBranches = deriveArenaBranchNames({
      leftModel: "Claude Opus 5.5",
      rightModel: "Claude Opus 5.5",
      token: "9c2e",
    });
    expect(sameModelBranches.leftBranch).toBe("arena/claude-opus-5-5-9c2e-1");
    expect(sameModelBranches.rightBranch).toBe("arena/claude-opus-5-5-9c2e-2");

    // 4-way mixed duel: 2 identical Qwen4-Max + 2 distinct models
    const fourWay = deriveArenaBranches(
      ["Qwen4-Max", "Gemini 4 Hydrogen", "Qwen4-Max", "GPT 6.2 Astra"],
      "tfth",
    );
    expect(fourWay).toEqual([
      "arena/qwen4-max-tfth-1",
      "arena/gemini-4-hydrogen-tfth",
      "arena/qwen4-max-tfth-2",
      "arena/gpt-6-2-astra-tfth",
    ]);
  });

  it("extracts concise unambiguous branch suffixes for adopt buttons (even in same-model duels)", () => {
    expect(formatArenaBranchSuffix("arena/qwen4-max-tfth")).toBe("qwen4-max-tfth");
    expect(formatArenaBranchSuffix("arena/qwen4-max-tfth-1")).toBe("qwen4-max-tfth-1");
    expect(formatArenaBranchSuffix("prismux/arena-fix-a")).toBe("arena-fix-a");
    expect(formatArenaBranchSuffix("qwen4-max-tfth")).toBe("qwen4-max-tfth");
  });

  it("identifies Antigravity third-party models requiring Switch A waiver while allowing first-party Gemini", () => {
    expect(isAntigravityThirdPartyModelForArena("antigravity", "claude-sonnet-4-6")).toBe(true);
    expect(isAntigravityThirdPartyModelForArena("antigravity", "gpt-5.4")).toBe(true);
    expect(isAntigravityThirdPartyModelForArena("antigravity", "gemini-2.5-pro")).toBe(false);
    expect(isAntigravityThirdPartyModelForArena("claudeAgent", "claude-sonnet-4-6")).toBe(false);
    expect(isAntigravityThirdPartyModelForArena("codex", "gpt-5.4")).toBe(false);
  });

  it("picks cross-provider defaults and next distinct competitors when adding up to 4 slots", () => {
    const candidates: ArenaCandidateModel[] = [
      {
        driverKind: ProviderDriverKind.make("antigravity"),
        instanceId: ProviderInstanceId.make("inst-agy"),
        model: "gemini-2.5-pro",
        displayName: "Gemini 2.5 Pro",
      },
      {
        driverKind: ProviderDriverKind.make("codex"),
        instanceId: ProviderInstanceId.make("inst-codex"),
        model: "gpt-5.4",
        displayName: "GPT 5.4",
      },
      {
        driverKind: ProviderDriverKind.make("claudeAgent"),
        instanceId: ProviderInstanceId.make("inst-claude"),
        model: "claude-sonnet-4-6",
        displayName: "Claude Sonnet 4.6",
      },
      {
        driverKind: ProviderDriverKind.make("acp"),
        instanceId: ProviderInstanceId.make("inst-qwen"),
        model: "qwen4-max",
        displayName: "Qwen4-Max",
      },
    ];

    const picked = pickDefaultArenaPair({
      candidates,
      currentSelection: {
        instanceId: ProviderInstanceId.make("inst-agy"),
        model: "gemini-2.5-pro",
      },
    });
    expect(picked?.left.model).toBe("gemini-2.5-pro");
    expect(picked?.right.driverKind).toBe("codex");

    const third = pickNextArenaCompetitor(candidates, [picked!.left, picked!.right]);
    expect(third?.driverKind).toBe("claudeAgent");
    const fourth = pickNextArenaCompetitor(candidates, [picked!.left, picked!.right, third!]);
    expect(fourth?.model).toBe("qwen4-max");
  });

  it("matches 2–4 competitor arena sessions by open threads, single thread membership, and pane membership", () => {
    const session: SplitArenaSession = {
      id: "arena-4way",
      environmentId: envId,
      projectId,
      projectCwd: "/repo",
      baseBranch: "main",
      promptPreview: "Fix deadlock",
      createdAt: "2026-12-09T07:00:00.000Z",
      competitors: [
        {
          slotIndex: 0,
          slotLabel: "A",
          side: "left",
          paneId: "pane-main",
          threadRef: { environmentId: envId, threadId: ThreadId.make("t-a") },
          driverKind: ProviderDriverKind.make("antigravity"),
          instanceId: ProviderInstanceId.make("inst-agy"),
          model: "gemini-2.5-pro",
          displayName: "Gemini 2.5 Pro",
          branch: "arena/gemini-2-5-pro-abcd",
          worktreePath: "/repo-wt-a",
        },
        {
          slotIndex: 1,
          slotLabel: "B",
          side: "right",
          paneId: "pane-2",
          threadRef: { environmentId: envId, threadId: ThreadId.make("t-b") },
          driverKind: ProviderDriverKind.make("codex"),
          instanceId: ProviderInstanceId.make("inst-codex"),
          model: "gpt-5.4",
          displayName: "GPT 5.4",
          branch: "arena/gpt-5-4-abcd",
          worktreePath: "/repo-wt-b",
        },
        {
          slotIndex: 2,
          slotLabel: "C",
          paneId: "pane-3",
          threadRef: { environmentId: envId, threadId: ThreadId.make("t-c") },
          driverKind: ProviderDriverKind.make("claudeAgent"),
          instanceId: ProviderInstanceId.make("inst-claude"),
          model: "claude-sonnet-4-6",
          displayName: "Claude Sonnet 4.6",
          branch: "arena/claude-sonnet-abcd",
          worktreePath: "/repo-wt-c",
        },
        {
          slotIndex: 3,
          slotLabel: "D",
          paneId: "pane-4",
          threadRef: { environmentId: envId, threadId: ThreadId.make("t-d") },
          driverKind: ProviderDriverKind.make("acp"),
          instanceId: ProviderInstanceId.make("inst-qwen"),
          model: "qwen4-max",
          displayName: "Qwen4-Max",
          branch: "arena/qwen4-max-abcd",
          worktreePath: "/repo-wt-d",
        },
      ],
    };

    const sessions = { [session.id]: session };

    // Active when all 4 or any >= 2 competitors are open in split view
    expect(
      findActiveArenaForOpenThreads(
        sessions,
        new Set([`${envId}:t-a`, `${envId}:t-b`, `${envId}:t-c`, `${envId}:t-d`]),
      )?.id,
    ).toBe("arena-4way");
    expect(
      findActiveArenaForOpenThreads(sessions, new Set([`${envId}:t-a`, `${envId}:t-d`]))?.id,
    ).toBe("arena-4way");
    // Inactive when fewer than 2 competitors remain open
    expect(findActiveArenaForOpenThreads(sessions, new Set([`${envId}:t-a`]))).toBeNull();

    // Thread lookup for Composer "Adopt this branch" button
    const membership = findActiveArenaForThread(sessions, {
      environmentId: envId,
      threadId: ThreadId.make("t-c"),
    });
    expect(membership?.arena.id).toBe("arena-4way");
    expect(membership?.competitor.slotLabel).toBe("C");
    expect(membership?.competitor.branch).toBe("arena/claude-sonnet-abcd");

    // Overview auto-open guard lookup
    expect(isPaneOrThreadInActiveArena(sessions, "pane-4", null)).toBe(true);
    expect(
      isPaneOrThreadInActiveArena(sessions, "pane-other", {
        environmentId: envId,
        threadId: ThreadId.make("t-b"),
      }),
    ).toBe(true);
    expect(isPaneOrThreadInActiveArena(sessions, "pane-other", null)).toBe(false);
  });

  it("migrates legacy v1 persisted { left, right } sessions seamlessly to competitors[]", () => {
    const legacyRaw = {
      id: "arena-legacy",
      environmentId: envId,
      projectId,
      projectCwd: "/repo",
      baseBranch: "main",
      promptPreview: "Legacy duel",
      createdAt: "2026-12-09T06:00:00.000Z",
      left: {
        side: "left",
        paneId: "pane-main",
        threadRef: { environmentId: envId, threadId: ThreadId.make("t-1") },
        driverKind: "codex",
        instanceId: "inst-1",
        model: "gpt-5.4",
        displayName: "GPT 5.4",
        branch: "arena/gpt-5-4-aa11",
        worktreePath: "/wt-1",
      },
      right: {
        side: "right",
        paneId: "pane-2",
        threadRef: { environmentId: envId, threadId: ThreadId.make("t-2") },
        driverKind: "antigravity",
        instanceId: "inst-2",
        model: "gemini-2.5-pro",
        displayName: "Gemini 2.5 Pro",
        branch: "arena/gemini-2-5-pro-aa11",
        worktreePath: "/wt-2",
      },
    };
    const normalized = normalizePersistedArenaSession(legacyRaw);
    expect(normalized).not.toBeNull();
    expect(normalized?.competitors).toHaveLength(2);
    expect(normalized?.competitors[0]?.slotLabel).toBe("A");
    expect(normalized?.competitors[1]?.slotLabel).toBe("B");
  });

  it("arranges 2-way (1x2), 3-way (balanced 1x3), and 4-way (exact 2x2 quadrants) split grids", () => {
    const makeTab = (id: string) => ({
      kind: "thread" as const,
      title: `Tab ${id}`,
      environmentId: envId,
      threadId: ThreadId.make(id),
    });

    // 4-way -> exact 2x2 grid: horizontal root split, each column split vertically at 0.5
    const fourPaneIds = arrangeArenaSplitPanes([
      makeTab("t1"),
      makeTab("t2"),
      makeTab("t3"),
      makeTab("t4"),
    ]);
    expect(fourPaneIds).toHaveLength(4);
    const fourLayout = useWorkspaceTabsStore.getState().layout;
    expect(listLeafPaneIds(fourLayout)).toHaveLength(4);
    expect(fourLayout.type).toBe("split");
    if (fourLayout.type === "split") {
      expect(fourLayout.direction).toBe("horizontal");
      expect(fourLayout.ratio).toBe(0.5);
      expect(fourLayout.first.type).toBe("split");
      expect(fourLayout.second.type).toBe("split");
      if (fourLayout.first.type === "split" && fourLayout.second.type === "split") {
        expect(fourLayout.first.direction).toBe("vertical");
        expect(fourLayout.second.direction).toBe("vertical");
      }
    }

    // 3-way -> balanced 1x3 columns (outer ratio ~1/3, inner ratio 0.5)
    useWorkspaceTabsStore.getState().resetWorkspace();
    const threePaneIds = arrangeArenaSplitPanes([makeTab("t1"), makeTab("t2"), makeTab("t3")]);
    expect(threePaneIds).toHaveLength(3);
    const threeLayout = useWorkspaceTabsStore.getState().layout;
    expect(listLeafPaneIds(threeLayout)).toHaveLength(3);
    expect(threeLayout.type).toBe("split");
    if (threeLayout.type === "split") {
      expect(threeLayout.direction).toBe("horizontal");
      expect(threeLayout.ratio).toBeCloseTo(1 / 3, 2);
      expect(threeLayout.second.type).toBe("split");
    }
  });
});
