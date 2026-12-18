import {
  presentThreadShell,
  type EnvironmentWorkspace,
} from "@prismux/client-runtime/state/models";
import {
  EnvironmentId,
  primaryWorkspaceId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WorkspaceId,
  type OrchestrationV2ThreadShell,
} from "@prismux/core-contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { GTProvider, initializeGT } from "gt-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { TooltipProvider } from "../ui/tooltip";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { SidebarEmptyProjectWorkspaceCard } from "./SidebarEmptyProjectWorkspaceCard";
import { SidebarHostGroupCapsule } from "./SidebarHostGroupCapsule";
import { SidebarProjectFolderHeader } from "./SidebarProjectFolderHeader";
import { SidebarThreadRow, type SidebarProviderEntry } from "./SidebarThreadRow";
import { SidebarWorkspaceCard } from "./SidebarWorkspaceCard";
import {
  canDropSidebarHost,
  canDropSidebarProject,
  canReorderSidebarProject,
  computeAdjacentMoveTarget,
  computeSidebarDropPlacement,
  dispatchSidebarSplitDragEvent,
  groupProjectFoldersByHost,
  groupProjectThreadsByWorkspace,
  PRISMUX_SPLIT_DRAG_EVENT,
  PRISMUX_SPLIT_ITEM_MIME,
  resolveSidebarModelShortName,
  type PrismuxSplitDragEventDetail,
  type SidebarHostDescriptor,
  type SidebarThreadSplitDragPayload,
} from "./sidebarWorkspaceGrouping";
import { SidebarChiefWorkspaceCapsule } from "./SidebarChiefWorkspaceCapsule";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
});

const LOCAL_ENV = EnvironmentId.make("env-local");
const REMOTE_ENV = EnvironmentId.make("env-mac-mini");

function makeShell(overrides: Partial<OrchestrationV2ThreadShell> = {}, envId = LOCAL_ENV) {
  const base = makeThreadFixture({
    environmentId: envId,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
    },
  }).source;
  return presentThreadShell(envId, {
    ...base,
    title: "Tighten address validation",
    branch: "feature/checkout-flow-v2",
    worktreePath: null,
    createdAt: DateTime.makeUnsafe("2026-11-24T10:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-11-24T11:00:00.000Z"),
    lastVisitedAt: DateTime.makeUnsafe("2026-11-24T11:05:00.000Z"),
    ...overrides,
  });
}

function wrap(node: React.ReactNode, locale: "zh" | "en" = "zh"): string {
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const RouterContextWrapper = RouterContextProvider as React.ComponentType<{
    readonly router: unknown;
    readonly children?: React.ReactNode;
  }>;
  return renderToStaticMarkup(
    createElement(
      RouterContextWrapper,
      { router },
      <GTProvider locale={locale} translations={{}}>
        <TooltipProvider>{node}</TooltipProvider>
      </GTProvider>,
    ),
  );
}

describe("Orca Compact Sidebar workspace & host grouping", () => {
  it("coalesces all primary checkout branches into a single unique primary workspace card and keeps worktrees/empty persisted workspaces separate", () => {
    const worktreeNewest = makeShell({
      id: ThreadId.make("t-wt-1"),
      title: "Fix ACME-412: EU promo",
      worktreePath: "/worktrees/eu-promo-checkout",
      branch: "fix/eu-promo-checkout",
      updatedAt: DateTime.makeUnsafe("2026-11-24T12:00:00.000Z"),
      latestRunId: RunId.make("run-1"),
      status: "completed",
    });
    const worktreeSibling = makeShell({
      id: ThreadId.make("t-wt-2"),
      title: "tax-rules",
      worktreePath: "/worktrees/eu-promo-checkout",
      branch: "fix/eu-promo-checkout",
      updatedAt: DateTime.makeUnsafe("2026-11-24T11:55:00.000Z"),
      latestRunId: RunId.make("run-2"),
      status: "completed",
    });
    const primaryWorking = makeShell({
      id: ThreadId.make("t-primary-1"),
      title: "Tighten address validation",
      worktreePath: null,
      branch: "feature/checkout-flow-v2",
      updatedAt: DateTime.makeUnsafe("2026-11-24T10:30:00.000Z"),
      latestRunId: RunId.make("run-3"),
      status: "running",
    });
    const primaryOlderBranch = makeShell({
      id: ThreadId.make("t-primary-2"),
      title: "Old main thread",
      worktreePath: null,
      branch: "main",
      updatedAt: DateTime.makeUnsafe("2026-11-24T09:00:00.000Z"),
      latestRunId: RunId.make("run-4"),
      status: "completed",
    });

    const workspaces = groupProjectThreadsByWorkspace(
      [worktreeNewest, worktreeSibling, primaryWorking, primaryOlderBranch],
      {
        projectDisplayName: "acme-web",
        activeThreadKey: `${LOCAL_ENV}:t-wt-2`,
      },
    );

    // Must never split primary checkout into multiple [主工作区] cards when branches differ!
    expect(workspaces).toHaveLength(2);
    expect(workspaces[0]!.isPrimary).toBe(true);
    expect(workspaces[0]!.title).toBe("acme-web");
    expect(workspaces[0]!.branch).toBe("feature/checkout-flow-v2");
    expect(workspaces[0]!.status).toBe("working");
    expect(workspaces[0]!.isSelected).toBe(false);
    expect(workspaces[0]!.threads.map((t) => t.id)).toEqual(["t-primary-1", "t-primary-2"]);

    // Selected worktree groups both threads together and marks isSelected=true.
    expect(workspaces[1]!.isPrimary).toBe(false);
    expect(workspaces[1]!.title).toBe("eu-promo-checkout");
    expect(workspaces[1]!.branch).toBe("fix/eu-promo-checkout");
    expect(workspaces[1]!.status).toBe("ready");
    expect(workspaces[1]!.isSelected).toBe(true);
    expect(workspaces[1]!.threads.map((t) => t.id)).toEqual(["t-wt-1", "t-wt-2"]);

    // Empty persisted workspaces (primary + newly created logical/worktree) stay visible with custom titles.
    const projId = ProjectId.make("proj-acme");
    const persisted: EnvironmentWorkspace[] = [
      {
        environmentId: LOCAL_ENV,
        id: primaryWorkspaceId(projId),
        projectId: projId,
        kind: "primary",
        title: "主工作区",
        worktreePath: null,
        branch: "main",
        pinnedAt: null,
        archivedAt: null,
        createdAt: "2026-11-24T08:00:00.000Z",
        updatedAt: "2026-11-24T08:00:00.000Z",
      },
      {
        environmentId: LOCAL_ENV,
        id: WorkspaceId.make("ws-logical-11"),
        projectId: projId,
        kind: "logical",
        title: "11",
        worktreePath: null,
        branch: null,
        pinnedAt: null,
        archivedAt: null,
        createdAt: "2026-11-24T12:30:00.000Z",
        updatedAt: "2026-11-24T12:30:00.000Z",
      },
    ];
    const emptyPersistedCards = groupProjectThreadsByWorkspace([], {
      projectDisplayName: "acme-web",
      activeThreadKey: null,
      activeWorkspaceKey: `${LOCAL_ENV}:ws-logical-11`,
      persistedWorkspaces: persisted,
      environmentId: LOCAL_ENV,
      projectId: projId,
    });
    expect(emptyPersistedCards).toHaveLength(2);
    expect(emptyPersistedCards[0]!.isPrimary).toBe(true);
    expect(emptyPersistedCards[0]!.title).toBe("acme-web");
    expect(emptyPersistedCards[1]!.isPrimary).toBe(false);
    expect(emptyPersistedCards[1]!.kind).toBe("logical");
    expect(emptyPersistedCards[1]!.title).toBe("11");
    expect(emptyPersistedCards[1]!.isSelected).toBe(true);
  });

  it("groups project folders by host environmentId and sums workspace counts accurately", () => {
    const localThread = makeShell({
      id: ThreadId.make("t-local"),
      branch: "main",
      worktreePath: null,
    });
    const remoteWt1 = makeShell(
      {
        id: ThreadId.make("t-r1"),
        branch: "fix/a",
        worktreePath: "/wt/a",
      },
      REMOTE_ENV,
    );
    const remoteWt2 = makeShell(
      {
        id: ThreadId.make("t-r2"),
        branch: "fix/b",
        worktreePath: "/wt/b",
      },
      REMOTE_ENV,
    );
    const remoteHidden = makeShell(
      {
        id: ThreadId.make("t-r3"),
        branch: "fix/c",
        worktreePath: "/wt/c",
      },
      REMOTE_ENV,
    );

    const hosts: SidebarHostDescriptor[] = [
      {
        environmentId: LOCAL_ENV,
        label: "Local Windows",
        hostname: "ROG-FISH",
        machine: "desktop",
        isPrimary: true,
        isConnected: true,
      },
      {
        environmentId: REMOTE_ENV,
        label: "mac-mini",
        hostname: "mac-mini.local",
        machine: "server",
        isPrimary: false,
        isConnected: true,
      },
    ];

    const grouped = groupProjectFoldersByHost({
      folders: [
        {
          group: {
            environmentId: REMOTE_ENV,
            projectKey: "remote:acme-internal",
            displayName: "acme-internal",
          },
          threads: [remoteWt1, remoteWt2],
          hiddenThreads: [remoteHidden],
        },
        {
          group: {
            environmentId: LOCAL_ENV,
            projectKey: "local:acme-web",
            displayName: "acme-web",
          },
          threads: [localThread],
        },
      ],
      hosts,
      activeThreadKey: null,
    });

    expect(grouped.map((g) => g.environmentId)).toEqual([LOCAL_ENV, REMOTE_ENV]);
    expect(grouped[0]!.label).toBe("Local Windows");
    expect(grouped[0]!.hostname).toBe("ROG-FISH");
    expect(grouped[0]!.workspaceCount).toBe(1);
    expect(grouped[1]!.label).toBe("mac-mini");
    expect(grouped[1]!.hostname).toBe("mac-mini.local");
    expect(grouped[1]!.workspaceCount).toBe(3);
  });

  it("collapses all workspace cards completely when a project folder is collapsed, even with an active thread or active draft workspace", () => {
    const projId = ProjectId.make("proj-dshpet");
    const activeThread = makeShell({
      id: ThreadId.make("t-active-1"),
      projectId: projId,
      branch: "main",
      worktreePath: null,
    });
    const worktreeThread = makeShell({
      id: ThreadId.make("t-wt-2"),
      projectId: projId,
      branch: "feat/collapse",
      worktreePath: "/wt/collapse",
    });
    const persistedPrimary: EnvironmentWorkspace = {
      environmentId: LOCAL_ENV,
      id: primaryWorkspaceId(projId),
      projectId: projId,
      kind: "primary",
      title: "主工作区",
      worktreePath: null,
      branch: "main",
      pinnedAt: null,
      archivedAt: null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };
    const hosts: SidebarHostDescriptor[] = [
      {
        environmentId: LOCAL_ENV,
        label: "本地 Windows",
        hostname: "ROG-FISH",
        machine: "windows",
        isPrimary: true,
        isConnected: true,
      },
    ];

    // Case 1: Active empty/draft session selected in the primary workspace (exact screenshot repro)
    const collapsedWithActiveDraft = groupProjectFoldersByHost({
      folders: [
        {
          group: {
            environmentId: LOCAL_ENV,
            id: projId,
            projectKey: `${LOCAL_ENV}:${projId}`,
            displayName: "dshpet-dshwe",
          },
          collapsed: true,
          threads: [],
          hiddenThreads: [],
        },
      ],
      hosts,
      activeThreadKey: null,
      activeWorkspaceKey: `${LOCAL_ENV}:${primaryWorkspaceId(projId)}`,
      workspacesByProjectKey: new Map([[`${LOCAL_ENV}:${projId}`, [persistedPrimary]]]),
    });
    expect(collapsedWithActiveDraft).toHaveLength(1);
    expect(collapsedWithActiveDraft[0]!.folders[0]!.workspaces).toEqual([]);
    expect(collapsedWithActiveDraft[0]!.workspaceCount).toBe(1);

    // Case 2: Active real thread inside the collapsed project (both hiddenThreads and even if active thread present)
    const collapsedWithActiveThread = groupProjectFoldersByHost({
      folders: [
        {
          group: {
            environmentId: LOCAL_ENV,
            id: projId,
            projectKey: `${LOCAL_ENV}:${projId}`,
            displayName: "dshpet-dshwe",
          },
          collapsed: true,
          threads: [],
          hiddenThreads: [activeThread, worktreeThread],
        },
      ],
      hosts,
      activeThreadKey: `${LOCAL_ENV}:${activeThread.id}`,
      activeWorkspaceKey: `${LOCAL_ENV}:${primaryWorkspaceId(projId)}`,
      workspacesByProjectKey: new Map([[`${LOCAL_ENV}:${projId}`, [persistedPrimary]]]),
    });
    expect(collapsedWithActiveThread).toHaveLength(1);
    expect(collapsedWithActiveThread[0]!.folders[0]!.workspaces).toEqual([]);
    expect(collapsedWithActiveThread[0]!.workspaceCount).toBe(2);

    // Case 3: Expanded folder still displays all workspace cards normally
    const expandedWithActiveDraft = groupProjectFoldersByHost({
      folders: [
        {
          group: {
            environmentId: LOCAL_ENV,
            id: projId,
            projectKey: `${LOCAL_ENV}:${projId}`,
            displayName: "dshpet-dshwe",
          },
          collapsed: false,
          threads: [],
          hiddenThreads: [],
        },
      ],
      hosts,
      activeThreadKey: null,
      activeWorkspaceKey: `${LOCAL_ENV}:${primaryWorkspaceId(projId)}`,
      workspacesByProjectKey: new Map([[`${LOCAL_ENV}:${projId}`, [persistedPrimary]]]),
    });
    expect(expandedWithActiveDraft[0]!.folders[0]!.workspaces).toHaveLength(1);
    expect(expandedWithActiveDraft[0]!.folders[0]!.workspaces[0]!.isSelected).toBe(true);
  });

  it("normalizes model short names cleanly and never leaks raw lowercase slugs", () => {
    expect(resolveSidebarModelShortName({ modelSlug: "gpt-6.2-astra" })).toBe("6.2 Astra");
    expect(resolveSidebarModelShortName({ modelSlug: "gpt-6-astra" })).toBe("6 Astra");
    expect(resolveSidebarModelShortName({ modelSlug: "dragonapi/gpt-promax/gpt-6.2-astra" })).toBe(
      "6.2 Astra",
    );
    expect(resolveSidebarModelShortName({ modelSlug: "claude-fable-5-2" })).toBe("Fable 5.2");
    expect(resolveSidebarModelShortName({ modelSlug: "fable-5.2" })).toBe("Fable 5.2");
    expect(resolveSidebarModelShortName({ modelSlug: "claude-opus-5-5" })).toBe("Opus 5.5");
    expect(resolveSidebarModelShortName({ modelSlug: "opus-5.5" })).toBe("Opus 5.5");
    expect(resolveSidebarModelShortName({ modelSlug: "gemini-4-neon" })).toBe("4 Neon");
    expect(resolveSidebarModelShortName({ modelSlug: "gemini 4 neon" })).toBe("4 Neon");
    expect(resolveSidebarModelShortName({ modelSlug: "grok-4.7" })).toBe("Grok 4.7");
  });
});

describe("Orca Compact Sidebar UI components & Split Anything HTML5 drag bridge", () => {
  it("renders SidebarHostGroupCapsule with host name, dimmed hostname, and count pill", () => {
    const html = wrap(
      <ul>
        <SidebarHostGroupCapsule
          environmentId={REMOTE_ENV}
          label="mac-mini"
          hostname="mac-mini.local"
          machine="server"
          workspaceCount={3}
          onToggle={vi.fn()}
        />
      </ul>,
      "zh",
    );
    expect(html).toContain(`data-testid="sidebar-host-group-${REMOTE_ENV}"`);
    expect(html).toContain(">mac-mini<");
    expect(html).toContain(">mac-mini.local<");
    expect(html).toContain('data-testid="sidebar-host-count"');
    expect(html).toContain(">3<");
  });

  it("renders selected vs unselected SidebarWorkspaceCard with localized primary pill, branch sub-row, and trailing doc icon", () => {
    const selectedZh = wrap(
      <ul>
        <SidebarWorkspaceCard
          workspace={{
            workspaceKey: "__primary__\0feature/checkout-flow-v2",
            title: "checkout-flow-v2",
            branch: "feature/checkout-flow-v2",
            isPrimary: true,
            isSelected: true,
            status: "working",
          }}
          onActivateWorkspace={vi.fn()}
          onOpenWorkspaceFiles={vi.fn()}
        >
          <li>child</li>
        </SidebarWorkspaceCard>
      </ul>,
      "zh",
    );
    expect(selectedZh).toContain('data-workspace-selected="true"');
    expect(selectedZh).toContain('data-workspace-primary="true"');
    expect(selectedZh).toContain("border-sidebar-border/80 bg-sidebar-row-active/45");
    expect(selectedZh).toContain(">主工作区<");
    expect(selectedZh).toContain(">feature/checkout-flow-v2<");
    expect(selectedZh).toContain('data-workspace-status="working"');
    expect(selectedZh).toContain('data-testid="sidebar-workspace-doc-button"');

    const unselectedEn = wrap(
      <ul>
        <SidebarWorkspaceCard
          workspace={{
            workspaceKey: "/wt/eu\0fix/eu-promo-checkout",
            title: "eu-promo-checkout",
            branch: "fix/eu-promo-checkout",
            isPrimary: false,
            isSelected: false,
            status: "ready",
          }}
        >
          <li>child</li>
        </SidebarWorkspaceCard>
      </ul>,
      "en",
    );
    expect(unselectedEn).toContain('data-workspace-selected="false"');
    expect(unselectedEn).toContain("border-transparent");
    expect(unselectedEn).not.toContain('data-testid="sidebar-workspace-primary-pill"');
    expect(unselectedEn).toContain('data-workspace-status="ready"');
  });

  it("renders SidebarThreadRow variant='orca-compact' as a 25px draggable dense row with normalized model short name", () => {
    const codexId = ProviderInstanceId.make("codex");
    const thread = makeShell({
      id: ThreadId.make("t-compact-1"),
      projectId: ProjectId.make("proj-1"),
      title: "Drafting handoff summary",
      providerInstanceId: codexId,
      modelSelection: {
        instanceId: codexId,
        model: "dragonapi/gpt-promax/gpt-6.2-astra",
      },
      latestRunId: RunId.make("run-9"),
      status: "completed",
    });
    const providerMap = new Map<string, SidebarProviderEntry>([
      [
        codexId,
        {
          instanceId: codexId,
          driverKind: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Codex",
          models: [],
        },
      ],
    ]);

    const html = wrap(
      <ul>
        <SidebarThreadRow
          thread={thread}
          variant="orca-compact"
          inWorkspaceCard
          variantAction="settle"
          settlementSupported
          pinningSupported
          isPinned={false}
          dropVerb={null}
          dragOverPinned={false}
          sweepAction={null}
          isActive
          isRouteThread
          readOpensPullRequestsInRightPanel={() => true}
          jumpLabel={null}
          environmentLabel="Local"
          environmentMachine="desktop"
          project={null}
          projectDisplayName="Prismux"
          providerEntryByInstanceId={providerMap}
          timestampFormat="24-hour"
          onThreadClick={vi.fn()}
          onThreadActivate={vi.fn()}
          onStartRename={vi.fn()}
          onRenameTitleChange={vi.fn()}
          onCommitRename={vi.fn()}
          onCancelRename={vi.fn()}
          isRenaming={false}
          renamingTitle=""
          onContextMenu={vi.fn()}
          onSettle={vi.fn()}
          onActionSweepStart={vi.fn()}
          onUnsettle={vi.fn()}
          onUnpin={vi.fn()}
        />
      </ul>,
      "zh",
    );

    expect(html).toContain('data-testid="sidebar-row-orca-compact"');
    expect(html).toContain("h-[25px]");
    expect(html).toContain('draggable="true"');
    expect(html).toContain('data-split-draggable="true"');
    expect(html).toContain("Drafting handoff summary");
    expect(html).toContain('data-testid="sidebar-row-model-name"');
    expect(html).toContain(">6.2 Astra<");
    expect(html).not.toContain("gpt-6.2-astra");
    expect(html).toContain('data-testid="sidebar-row-relative-time"');
  });

  it("emits prismux:split-drag CustomEvent on dragstart and clears on dragend with canonical SplitDragPayload", () => {
    const dispatched: CustomEvent<PrismuxSplitDragEventDetail>[] = [];
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      dispatchEvent: (event: Event) => {
        dispatched.push(event as CustomEvent<PrismuxSplitDragEventDetail>);
        return true;
      },
    };
    try {
      expect(PRISMUX_SPLIT_ITEM_MIME).toBe("application/x-prismux-split-item");
      expect(PRISMUX_SPLIT_DRAG_EVENT).toBe("prismux:split-drag");

      const payload: SidebarThreadSplitDragPayload = {
        kind: "sidebar-thread",
        environmentId: LOCAL_ENV,
        threadId: ThreadId.make("t-1"),
        title: "Refactor split tree",
        providerId: "claudeAgent",
        instanceId: ProviderInstanceId.make("claudeAgent"),
      };
      dispatchSidebarSplitDragEvent(true, payload);
      dispatchSidebarSplitDragEvent(false, null);

      expect(dispatched).toHaveLength(2);
      expect(dispatched[0]!.type).toBe("prismux:split-drag");
      expect(dispatched[0]!.detail).toEqual({ active: true, payload });
      expect(dispatched[1]!.type).toBe("prismux:split-drag");
      expect(dispatched[1]!.detail).toEqual({ active: false, payload: null });
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });

  it("reorders hosts via preferredHostOrder (including future remote machines), appends unseen hosts, and locks Chief capsule pinned at top", () => {
    const SSH_ENV = EnvironmentId.make("ssh-gpu-box");
    const hosts: SidebarHostDescriptor[] = [
      {
        environmentId: LOCAL_ENV,
        label: "本地 Windows",
        hostname: "ROG-FISH",
        machine: "windows",
        isPrimary: true,
        isConnected: true,
      },
      {
        environmentId: REMOTE_ENV,
        label: "Ubuntu-24.04",
        hostname: "wsl",
        machine: "linux",
        isPrimary: false,
        isConnected: true,
      },
      {
        environmentId: SSH_ENV,
        label: "GPU Server",
        hostname: "gpu.local",
        machine: "server",
        isPrimary: false,
        isConnected: true,
      },
    ];
    const folders = [
      {
        group: { environmentId: LOCAL_ENV, projectKey: "p-local", displayName: "Prismux" },
        threads: [],
      },
      {
        group: { environmentId: REMOTE_ENV, projectKey: "p-wsl", displayName: "wsl-repo" },
        threads: [],
      },
      {
        group: { environmentId: SSH_ENV, projectKey: "p-ssh", displayName: "gpu-repo" },
        threads: [],
      },
    ];

    // Default order keeps primary host first
    const defaultGrouped = groupProjectFoldersByHost({
      folders,
      hosts,
      activeThreadKey: null,
    });
    expect(defaultGrouped.map((g) => g.environmentId)).toEqual([LOCAL_ENV, REMOTE_ENV, SSH_ENV]);

    // Custom preferredHostOrder can move remote/future machines above Local Windows; unseen future machines append cleanly
    const customGrouped = groupProjectFoldersByHost({
      folders,
      hosts,
      preferredHostOrder: [REMOTE_ENV, LOCAL_ENV],
      activeThreadKey: null,
    });
    expect(customGrouped.map((g) => g.environmentId)).toEqual([REMOTE_ENV, LOCAL_ENV, SSH_ENV]);

    // Pure drag-and-drop placement & scope guards
    expect(computeSidebarDropPlacement(10, 0, 40)).toBe("before");
    expect(computeSidebarDropPlacement(25, 0, 40)).toBe("after");
    expect(
      canDropSidebarProject(
        { projectKey: "a", environmentId: LOCAL_ENV },
        { projectKey: "b", environmentId: LOCAL_ENV },
        true,
      ),
    ).toBe(true);
    expect(
      canDropSidebarProject(
        { projectKey: "a", environmentId: LOCAL_ENV },
        { projectKey: "b", environmentId: REMOTE_ENV },
        true,
      ),
    ).toBe(false);
    expect(
      canDropSidebarProject(
        { projectKey: "a", environmentId: LOCAL_ENV },
        { projectKey: "b", environmentId: REMOTE_ENV },
        false,
      ),
    ).toBe(true);
    expect(
      canDropSidebarProject(
        { projectKey: "a", environmentId: LOCAL_ENV, pinned: true },
        { projectKey: "b", environmentId: LOCAL_ENV, pinned: false },
        true,
      ),
    ).toBe(false);
    expect(
      canDropSidebarProject(
        { projectKey: "a", environmentId: LOCAL_ENV, pinned: false },
        { projectKey: "b", environmentId: LOCAL_ENV, pinned: true },
        true,
      ),
    ).toBe(false);
    // Multiple pinned projects can reorder strictly within the pinned zone on the same host.
    expect(
      canDropSidebarProject(
        { projectKey: "pin-a", environmentId: LOCAL_ENV, pinned: true },
        { projectKey: "pin-b", environmentId: LOCAL_ENV, pinned: true },
        true,
      ),
    ).toBe(true);
    expect(
      canDropSidebarProject(
        { projectKey: "pin-a", environmentId: LOCAL_ENV, pinned: true },
        { projectKey: "pin-remote", environmentId: REMOTE_ENV, pinned: true },
        true,
      ),
    ).toBe(false);
    // Single pinned project is locked; 2+ pinned projects are bounded-draggable; all unpinned projects stay draggable.
    expect(canReorderSidebarProject({ pinned: true, pinnedCount: 1 })).toBe(false);
    expect(canReorderSidebarProject({ pinned: true, pinnedCount: 2 })).toBe(true);
    expect(canReorderSidebarProject({ pinned: false, pinnedCount: 0 })).toBe(true);
    expect(canReorderSidebarProject({ pinned: false, pinnedCount: 1 })).toBe(true);
    expect(canDropSidebarHost(LOCAL_ENV, REMOTE_ENV)).toBe(true);
    expect(canDropSidebarHost(LOCAL_ENV, LOCAL_ENV)).toBe(false);
    expect(computeAdjacentMoveTarget(["a", "b", "c"], "b", "up")).toEqual({
      targetId: "a",
      placement: "before",
    });
    expect(computeAdjacentMoveTarget(["a", "b", "c"], "b", "down")).toEqual({
      targetId: "c",
      placement: "after",
    });
    expect(computeAdjacentMoveTarget(["a", "b"], "a", "up")).toBeNull();

    // Host capsule renders drag handle & drop indicator when reorderable
    const reorderableHostHtml = wrap(
      <ul>
        <SidebarHostGroupCapsule
          environmentId={REMOTE_ENV}
          label="mac-mini"
          machine="server"
          workspaceCount={2}
          canReorder
          dropIndicator="before"
          onToggle={vi.fn()}
        />
      </ul>,
      "zh",
    );
    expect(reorderableHostHtml).toContain('data-sidebar-reorderable="true"');
    expect(reorderableHostHtml).toContain('draggable="true"');
    expect(reorderableHostHtml).toContain(`data-testid="sidebar-host-drag-handle-${REMOTE_ENV}"`);
    expect(reorderableHostHtml).toContain('data-testid="sidebar-host-drop-indicator-before"');

    // Chief Secretary workspace capsule stays permanently pinned at top and non-draggable
    const chiefHtml = wrap(
      <ul>
        <SidebarChiefWorkspaceCapsule
          activeThreadId={null}
          activeEnvironmentId={null}
          primaryEnvironmentId={LOCAL_ENV}
          onNavigateToThread={vi.fn()}
          initialStatusOverride={{
            secretaryName: "区区",
            provider: "antigravity",
            model: "gemini-4-pro",
            serverEnvironmentId: LOCAL_ENV,
            serverProjectId: "p-chief",
            serverThreadId: "t-chief",
            activeSubagents: [],
          }}
        />
      </ul>,
      "zh",
    );
    expect(chiefHtml).toContain('data-sidebar-pinned-top="true"');
    expect(chiefHtml).toContain('draggable="false"');
    expect(chiefHtml).toContain(">区区的工作区<");

    // Pinned project folder always renders a clickable unpin icon on the left and disables dragging.
    const makeProjectGroup = (overrides: Partial<SidebarProjectSnapshot>): SidebarProjectSnapshot =>
      ({
        id: ProjectId.make("proj-1"),
        environmentId: LOCAL_ENV,
        projectKey: "proj-pinned",
        title: "FISH-Dock",
        displayName: "FISH-Dock",
        workspaceRoot: "D:/Fish-code/FISH-Dock",
        faviconPath: null,
        projectIcon: { kind: "emoji", emoji: "🐟" },
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
        archivedAt: null,
        pinnedAt: "2026-12-08T00:00:00.000Z",
        groupedProjectCount: 1,
        environmentPresence: "local-only",
        allRemoteMembersAreDesktopLocal: false,
        allRemoteMembersAreWsl: false,
        memberProjects: [],
        memberProjectRefs: [],
        remoteEnvironmentLabels: [],
        pinned: true,
        archived: false,
        ...overrides,
      }) as SidebarProjectSnapshot;

    // Single pinned project folder renders clickable unpin icon on the left and stays non-draggable.
    const singlePinnedFolderHtml = wrap(
      <ul>
        <SidebarProjectFolderHeader
          group={makeProjectGroup({ projectKey: "proj-pinned", pinned: true })}
          collapsed
          hiddenThreads={[]}
          onToggle={vi.fn()}
          onUnpin={vi.fn()}
          onContextMenu={vi.fn()}
          canReorder={false}
          dropIndicator="before"
        />
      </ul>,
      "zh",
    );
    expect(singlePinnedFolderHtml).toContain('data-sidebar-pinned="true"');
    expect(singlePinnedFolderHtml).toContain('data-sidebar-reorderable="false"');
    expect(singlePinnedFolderHtml).toContain('draggable="false"');
    expect(singlePinnedFolderHtml).toContain(
      'data-testid="sidebar-project-pin-button-proj-pinned"',
    );
    expect(singlePinnedFolderHtml).not.toContain(
      'data-testid="sidebar-project-drag-handle-proj-pinned"',
    );
    expect(singlePinnedFolderHtml).not.toContain(
      'data-testid="sidebar-project-drop-indicator-before"',
    );

    // Multiple pinned projects keep clickable unpin icon AND allow bounded drag with drop indicator & drag state.
    const multiPinnedFolderHtml = wrap(
      <ul>
        <SidebarProjectFolderHeader
          group={makeProjectGroup({ projectKey: "proj-pinned-2", pinned: true })}
          collapsed
          hiddenThreads={[]}
          onToggle={vi.fn()}
          onUnpin={vi.fn()}
          onContextMenu={vi.fn()}
          canReorder
          isDragging
          dropIndicator="before"
        />
      </ul>,
      "zh",
    );
    expect(multiPinnedFolderHtml).toContain('data-sidebar-pinned="true"');
    expect(multiPinnedFolderHtml).toContain('data-sidebar-reorderable="true"');
    expect(multiPinnedFolderHtml).toContain('data-sidebar-dragging="true"');
    expect(multiPinnedFolderHtml).toContain('draggable="true"');
    expect(multiPinnedFolderHtml).toContain(
      'data-testid="sidebar-project-pin-button-proj-pinned-2"',
    );
    expect(multiPinnedFolderHtml).toContain('data-testid="sidebar-project-drop-indicator-before"');

    // Unpinned project folder always keeps hover drag handle (preserving leading alignment gap) and drag state.
    const unpinnedFolderHtml = wrap(
      <ul>
        <SidebarProjectFolderHeader
          group={makeProjectGroup({ projectKey: "proj-free", pinned: false, pinnedAt: null })}
          collapsed
          hiddenThreads={[]}
          onToggle={vi.fn()}
          onUnpin={vi.fn()}
          onContextMenu={vi.fn()}
          canReorder
        />
      </ul>,
      "zh",
    );
    expect(unpinnedFolderHtml).toContain('data-sidebar-pinned="false"');
    expect(unpinnedFolderHtml).toContain('data-sidebar-reorderable="true"');
    expect(unpinnedFolderHtml).toContain('draggable="true"');
    expect(unpinnedFolderHtml).toContain('data-testid="sidebar-project-drag-handle-proj-free"');
    expect(unpinnedFolderHtml).not.toContain('data-testid="sidebar-project-pin-button-proj-free"');

    // Even if rendered with canReorder=false, an unpinned row preserves the leading alignment spacer.
    const unpinnedLockedFallbackHtml = wrap(
      <ul>
        <SidebarProjectFolderHeader
          group={makeProjectGroup({ projectKey: "proj-spacer", pinned: false, pinnedAt: null })}
          collapsed
          hiddenThreads={[]}
          onToggle={vi.fn()}
          onContextMenu={vi.fn()}
          canReorder={false}
        />
      </ul>,
      "zh",
    );
    expect(unpinnedLockedFallbackHtml).toContain(
      'data-testid="sidebar-project-leading-spacer-proj-spacer"',
    );

    // Empty project folder expands to a dashed create-session card (zh & en) without persisting an empty primary workspace.
    const emptyCardZh = wrap(
      <ul>
        <SidebarEmptyProjectWorkspaceCard
          group={makeProjectGroup({ projectKey: "proj-empty", displayName: "赛博斗蛐蛐" })}
          onStartSession={vi.fn()}
        />
      </ul>,
      "zh",
    );
    expect(emptyCardZh).toContain('data-testid="sidebar-empty-project-workspace-card"');
    expect(emptyCardZh).toContain('data-testid="sidebar-empty-project-create-session-proj-empty"');
    expect(emptyCardZh).toContain("border-dashed");
    expect(emptyCardZh).toContain(">新建对话<");
    expect(emptyCardZh).toContain(">主工作区<");

    const emptyCardEn = wrap(
      <ul>
        <SidebarEmptyProjectWorkspaceCard
          group={makeProjectGroup({ projectKey: "proj-empty", displayName: "cyber-arena" })}
          onStartSession={vi.fn()}
        />
      </ul>,
      "en",
    );
    expect(emptyCardEn).toContain(">New session<");
    expect(emptyCardEn).toContain(">primary<");

    // Project without primary workspace shows both quick New Thread & New Workspace hover actions side by side.
    const noPrimaryHeaderHtml = wrap(
      <ul>
        <SidebarProjectFolderHeader
          group={makeProjectGroup({ projectKey: "proj-arena-only" })}
          collapsed={false}
          hiddenThreads={[]}
          onToggle={vi.fn()}
          onCreateWorkspace={vi.fn()}
          onNewThread={vi.fn()}
          showQuickNewThreadAction
          onContextMenu={vi.fn()}
        />
      </ul>,
      "zh",
    );
    expect(noPrimaryHeaderHtml).toContain('data-testid="sidebar-project-new-thread"');
    expect(noPrimaryHeaderHtml).toContain('data-testid="sidebar-project-new-workspace"');

    // Primary workspace on a non-default feature branch renders one-click wrap-up reset button;
    // primary on default branch (`main`) or non-primary worktrees do NOT show it.
    const primaryFeatureCardHtml = wrap(
      <ul>
        <SidebarWorkspaceCard
          workspace={{
            workspaceKey: "local:primary:p1",
            title: "dsh-wallpaper-engine",
            branch: "docs/refine-agents-md",
            isPrimary: true,
            isSelected: false,
            status: "idle",
            kind: "primary",
          }}
          isEmpty
          onNewSession={vi.fn()}
          onResetDefaultBranch={vi.fn()}
        >
          {null}
        </SidebarWorkspaceCard>
      </ul>,
      "zh",
    );
    expect(primaryFeatureCardHtml).toContain('data-testid="sidebar-workspace-reset-branch"');
    expect(primaryFeatureCardHtml).toContain("切回默认分支");

    const primaryMainCardHtml = wrap(
      <ul>
        <SidebarWorkspaceCard
          workspace={{
            workspaceKey: "local:primary:p1",
            title: "dsh-wallpaper-engine",
            branch: "main",
            isPrimary: true,
            isSelected: false,
            status: "idle",
            kind: "primary",
          }}
          isEmpty
          onNewSession={vi.fn()}
          onResetDefaultBranch={vi.fn()}
        >
          {null}
        </SidebarWorkspaceCard>
      </ul>,
      "zh",
    );
    expect(primaryMainCardHtml).not.toContain('data-testid="sidebar-workspace-reset-branch"');
  });
});
