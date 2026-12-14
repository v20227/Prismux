import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import { GTProvider, initializeGT } from "gt-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

const now = DateTime.makeUnsafe("2026-04-20T00:00:00.000Z");
const envId = EnvironmentId.make("env-local");
const projectId = ProjectId.make("project-archive");
const parentId = ThreadId.make("thread-parent");
const childId = ThreadId.make("thread-child");
const scheduledId = ThreadId.make("thread-scheduled");
const sideChatId = ThreadId.make("thread-side");

const mockSnapshot = {
  schemaVersion: 1,
  snapshotSequence: 10,
  projects: [
    {
      id: projectId,
      title: "Prismux",
      workspaceRoot: "/repo/prismux",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-04-20T00:00:00.000Z",
      updatedAt: "2026-04-20T00:00:00.000Z",
    },
  ],
  threads: [
    {
      createdBy: "user" as const,
      creationSource: "web" as const,
      id: parentId,
      projectId,
      archiveCategory: "conversation" as const,
      title: "Main Architecture Chat",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      branch: "main",
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: parentId },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "idle" as const,
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      pendingBackgroundTasks: [],
      providerInstanceHistory: [],
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: now,
      updatedAt: now,
      archivedAt: now,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    },
    {
      createdBy: "agent" as const,
      creationSource: "mcp" as const,
      id: childId,
      projectId,
      archiveCategory: "swarm_subagent" as const,
      title: "Worker Subagent",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      branch: "swarm/worker-1",
      worktreePath: "/repo/.worktrees/worker-1",
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "subagent" as const,
        rootThreadId: parentId,
      },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "idle" as const,
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      pendingBackgroundTasks: [],
      providerInstanceHistory: [],
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: now,
      updatedAt: now,
      archivedAt: now,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    },
    {
      createdBy: "system" as const,
      creationSource: "server" as const,
      id: scheduledId,
      projectId,
      archiveCategory: "scheduled" as const,
      title: "Nightly Scheduled Job",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      branch: null,
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: scheduledId },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "idle" as const,
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      pendingBackgroundTasks: [],
      providerInstanceHistory: [],
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: now,
      updatedAt: now,
      archivedAt: now,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    },
    {
      createdBy: "user" as const,
      creationSource: "web" as const,
      id: sideChatId,
      projectId,
      archiveCategory: "side_chat" as const,
      title: "Quick Side Chat",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      branch: null,
      worktreePath: null,
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "fork" as const,
        rootThreadId: parentId,
        sideChat: true,
      },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "idle" as const,
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      pendingBackgroundTasks: [],
      providerInstanceHistory: [],
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: now,
      updatedAt: now,
      archivedAt: now,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    },
  ],
};

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
  useLocation: (opts?: {
    select?: (loc: { hash: string; pathname: string; state: Record<string, unknown> }) => unknown;
  }) => {
    const loc = { hash: "", pathname: "/settings/archive", state: {} };
    return opts?.select ? opts.select(loc) : loc;
  },
}));

vi.mock("./SettingsScopeContext", () => ({
  useSettingsScope: () => ({
    scope: { kind: "all", environmentIds: [envId], members: [] },
    groups: [],
    environments: [],
  }),
  useOptionalSettingsScope: () => null,
}));

vi.mock("../../hooks/useThreadActions", () => ({
  useThreadActions: () => ({
    unarchiveThread: vi.fn(),
    confirmAndDeleteThread: vi.fn(),
    deleteThread: vi.fn(),
  }),
}));

vi.mock("../../lib/archivedThreadsState", () => ({
  useArchivedThreadSnapshots: () => ({
    snapshots: [{ environmentId: envId, snapshot: mockSnapshot }],
    error: null,
    isLoading: false,
    refresh: vi.fn(),
  }),
}));

vi.mock("../ProjectFavicon", () => ({
  ProjectFavicon: () => createElement("span", { "data-testid": "project-favicon" }),
}));

import {
  ARCHIVE_CATEGORY_TABS,
  ArchivedThreadsPanel,
  selectBulkDeleteTargets,
} from "./ArchivedThreadsPanel";

beforeAll(async () => {
  await initializeGT({
    defaultLocale: "en",
    locales: ["en", "zh"],
    loadTranslations: async () => ({}),
  });
});

describe("ArchivedThreadsPanel", () => {
  it("renders category tabs with counts, search box, bulk delete, and collapsed child subagent toggle under parent", () => {
    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <ArchivedThreadsPanel embedded />
      </GTProvider>,
    );

    for (const tab of ARCHIVE_CATEGORY_TABS) {
      expect(html).toContain(tab.label);
    }
    expect(html).toContain("搜索归档标题、分支或父对话");
    expect(html).toContain("批量清理 (4)");
    expect(html).toContain("Main Architecture Chat");
    expect(html).toContain("1 个子代理");
    // Child subagent is collapsed under its archived parent instead of flat-dumped.
    expect(html).not.toContain("Worker Subagent");
    expect(html).toContain("Nightly Scheduled Job");
    expect(html).toContain("Quick Side Chat");
  });

  it("deduplicates bulk-delete targets when both parent and delegated child are selected", () => {
    const deduped = selectBulkDeleteTargets([
      {
        environmentId: envId,
        id: parentId,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: parentId },
      },
      {
        environmentId: envId,
        id: childId,
        lineage: {
          parentThreadId: parentId,
          relationshipToParent: "subagent",
          rootThreadId: parentId,
        },
      },
      {
        environmentId: envId,
        id: scheduledId,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: scheduledId },
      },
    ]);
    expect(deduped.map((item) => item.id)).toEqual([parentId, scheduledId]);
  });
});
