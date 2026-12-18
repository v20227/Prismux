import { scopedThreadKey } from "@prismux/client-runtime/environment";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ScopedThreadRef,
  ThreadId,
} from "@prismux/core-contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type ComposerThreadDraftState,
  type DraftId,
  type DraftSessionState,
} from "../../composerDraftStore";
import { resolveStorage } from "../../lib/storage";
import { containsUuidNoise, formatAgentBrandName } from "../../prismux/agentBrand";
import type { ThreadRouteTarget } from "../../threadRoutes";
import {
  buildOpenTabInputFromSplitPayload,
  resolveSplitPlacementFromZone,
  type SplitDragPayload,
  type SplitDropZone,
  type SplitInsertPosition,
} from "./splitAnything.logic";
import {
  DEFAULT_TAB_GROUP_COLOR,
  isWorkspaceTabGroupColor,
  normalizePaneTabGroupContiguity,
  pickNextTabGroupColor,
  type WorkspaceTabGroupColor,
} from "./tabGroups.logic";

export type { SplitDragPayload, SplitDropZone, SplitInsertPosition, WorkspaceTabGroupColor };

export const WORKSPACE_TABS_STORAGE_KEY = "prismux.workspaceTabs.v1";
export const WORKSPACE_MAX_SPLIT_PANES = 8;
export const WORKSPACE_MIN_SPLIT_RATIO = 0.18;
export const WORKSPACE_MAX_SPLIT_RATIO = 0.82;
export const DEFAULT_PRIMARY_PANE_ID = "pane-main";

export type SplitDirection = "horizontal" | "vertical";

export type WorkspaceSplitLayoutNode =
  | { readonly type: "leaf"; readonly paneId: string }
  | {
      readonly type: "split";
      readonly id: string;
      readonly direction: SplitDirection;
      readonly first: WorkspaceSplitLayoutNode;
      readonly second: WorkspaceSplitLayoutNode;
      /** Flex ratio of the first child in [0.18, 0.82]. */
      readonly ratio: number;
    };

export type WorkspaceTabKind =
  | "thread"
  | "draft"
  | "agent"
  | "terminal"
  | "diff"
  | "browser"
  | "simulator"
  | "files"
  | "related"
  | "device"
  | "side-chat";

export interface WorkspaceTab {
  readonly id: string;
  readonly kind: WorkspaceTabKind;
  readonly title: string;
  /** Canonical provider/agent identifier (e.g. "codex", "claudeAgent", "antigravity"). */
  readonly providerId?: string | null | undefined;
  /** Bound Prismux provider instance ID when applicable. */
  readonly instanceId?: ProviderInstanceId | null | undefined;
  /** Preferred default model slug for quick-launched agent tabs. */
  readonly model?: string | null | undefined;
  /** Server thread coordinates when kind === "thread" or host thread for tools. */
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  /** Draft ID when kind === "draft". */
  readonly draftId?: DraftId | null | undefined;
  /** Pure UI-only temporary new-session placeholder tab; auto-destroyed on switching to an existing thread. */
  readonly ephemeral?: boolean | undefined;
  /** URL when kind === "browser". */
  readonly url?: string | null | undefined;
  /** Shell label when kind === "terminal" (e.g. "PowerShell"). */
  readonly shell?: string | null | undefined;
  /** Pure CLI terminal mode launched for a specific Agent from the top `+` quick launcher. */
  readonly cliMode?: boolean | undefined;
  /** CLI command executed inside the PTY for `cliMode` sessions (e.g. "claude", "codex", "agy"). */
  readonly cliCommand?: string | null | undefined;
  /** Manually selected workspace path for a `cliMode` tab; null means unowned (defaults to Prismux data dir). */
  readonly cliCwd?: string | null | undefined;
  /** Display title of the manually chosen workspace for a `cliMode` tab. */
  readonly cliProjectTitle?: string | null | undefined;
  /** Associated thread ref for embedded tool panes (terminal/diff/browser/simulator). */
  readonly hostThreadRef?: ScopedThreadRef | null | undefined;
  /** Optional terminal resource ID to keep multiple terminals distinct. */
  readonly resourceId?: string | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly groupId?: string | null | undefined;
  readonly createdAt: number;
  readonly lastActiveAt: number;
}

export interface WorkspaceTabGroup {
  readonly id: string;
  readonly title: string;
  readonly color: WorkspaceTabGroupColor;
  readonly collapsed: boolean;
  readonly createdAt: number;
}

export interface WorkspacePane {
  readonly id: string;
  readonly tabIds: ReadonlyArray<string>;
  readonly activeTabId: string | null;
}

export interface OpenWorkspaceTabInput {
  readonly kind: WorkspaceTabKind;
  readonly title: string;
  readonly providerId?: string | null | undefined;
  readonly instanceId?: ProviderInstanceId | null | undefined;
  readonly model?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly draftId?: DraftId | null | undefined;
  readonly ephemeral?: boolean | undefined;
  readonly url?: string | null | undefined;
  readonly shell?: string | null | undefined;
  readonly cliMode?: boolean | undefined;
  readonly cliCommand?: string | null | undefined;
  readonly cliCwd?: string | null | undefined;
  readonly cliProjectTitle?: string | null | undefined;
  readonly hostThreadRef?: ScopedThreadRef | null | undefined;
  readonly resourceId?: string | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly groupId?: string | null | undefined;
  /** If true (default for thread/draft), focuses an existing matching tab instead of duplicating. */
  readonly reuseExisting?: boolean | undefined;
  /**
   * Optional unused draft/agent tab ID in the primary pane to reuse in-place when opening a draft
   * whose draftId does not yet match any existing tab.
   */
  readonly reuseUnusedDraftTabId?: string | null | undefined;
}

export interface SyncRouteTargetInput {
  readonly target: ThreadRouteTarget | null;
  readonly title?: string | undefined;
  readonly providerId?: string | null | undefined;
  readonly instanceId?: ProviderInstanceId | null | undefined;
  readonly model?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  /** Explicit ephemeral state for draft route targets; false/undefined solidifies on user content. */
  readonly ephemeral?: boolean | undefined;
  /** When false, syncs metadata without stealing focus from a tool tab in the same pane. */
  readonly activate?: boolean | undefined;
  /**
   * Optional unused draft/agent tab ID in the primary pane to bind/reuse in-place when syncing
   * a draft route target whose draftId does not yet match any existing tab.
   */
  readonly reuseUnusedDraftTabId?: string | null | undefined;
  /** Optional draft lookup override (defaults to live `useComposerDraftStore`). */
  readonly draftLookup?: WorkspaceDraftStateLookup | null | undefined;
}

export interface WorkspaceDraftStateLookup {
  readonly getDraftSession: (
    draftId: DraftId,
  ) => Pick<DraftSessionState, "promotedTo" | "ephemeral"> | null;
  readonly getComposerDraft: (draftId: DraftId) => ComposerThreadDraftState | null;
  readonly getPromotedDraftRedirect?: (draftId: DraftId) => ScopedThreadRef | null;
}

export interface PurgeEphemeralDraftTabsOptions {
  readonly draftIds?: ReadonlyArray<DraftId> | ReadonlySet<string> | undefined;
  readonly excludeDraftIds?: ReadonlyArray<DraftId> | ReadonlySet<string> | undefined;
  readonly excludeTabIds?: ReadonlyArray<string> | ReadonlySet<string> | undefined;
  readonly paneId?: string | null | undefined;
  readonly lookup?: WorkspaceDraftStateLookup | null | undefined;
  /** When true, also reclaim untouched unpinned placeholder draft/agent tabs with no user content. */
  readonly includeUnusedDrafts?: boolean | undefined;
}

export interface PromoteDraftTabMetadata {
  readonly title?: string | undefined;
  readonly providerId?: string | null | undefined;
  readonly instanceId?: ProviderInstanceId | null | undefined;
  readonly model?: string | null | undefined;
}

export interface ReconcileDraftTabsInput {
  readonly activeRouteTarget?: ThreadRouteTarget | null | undefined;
  readonly lookup?: WorkspaceDraftStateLookup | null | undefined;
  readonly resolveThreadMetadata?: (threadRef: ScopedThreadRef) => PromoteDraftTabMetadata | null;
}

export interface WorkspaceTabsStateData {
  readonly layout: WorkspaceSplitLayoutNode;
  readonly panes: Readonly<Record<string, WorkspacePane>>;
  readonly tabs: Readonly<Record<string, WorkspaceTab>>;
  readonly tabGroups: Readonly<Record<string, WorkspaceTabGroup>>;
  readonly focusedPaneId: string;
  readonly primaryPaneId: string;
  readonly terminalCounter: number;
}

export interface WorkspaceTabsStore extends WorkspaceTabsStateData {
  /** Transient non-persisted active Split Anything drag payload (excluded from `partialize`). */
  readonly activeDrag: SplitDragPayload | null;
  /** Transient non-persisted split-divider resize flag (excluded from `partialize`). */
  readonly isResizingSplit: boolean;
  setActiveDrag: (payload: SplitDragPayload | null) => void;
  setIsResizingSplit: (resizing: boolean) => void;
  syncRouteTarget: (input: SyncRouteTargetInput) => string | null;
  promoteDraftTab: (
    draftId: DraftId,
    threadRef: ScopedThreadRef,
    metadata?: PromoteDraftTabMetadata,
  ) => void;
  reconcileDraftTabs: (input?: ReconcileDraftTabsInput) => void;
  openTab: (input: OpenWorkspaceTabInput, targetPaneId?: string) => string;
  closeTab: (tabId: string, paneId?: string) => void;
  activateTab: (paneId: string, tabId: string) => void;
  deactivatePaneActiveTab: (paneId?: string) => void;
  focusPane: (paneId: string) => void;
  splitPane: (
    paneId: string,
    direction: SplitDirection,
    initialTab?: OpenWorkspaceTabInput,
    position?: SplitInsertPosition,
  ) => string | null;
  moveTabToNewSplit: (
    tabId: string,
    fromPaneId: string,
    direction: SplitDirection,
    position?: SplitInsertPosition,
  ) => string | null;
  moveTabToPane: (
    tabId: string,
    fromPaneId: string,
    toPaneId: string,
    insertIndex?: number,
  ) => void;
  dropItemIntoPane: (
    payload: SplitDragPayload,
    targetPaneId: string,
    zone: SplitDropZone,
    options?: { readonly fallbackHostThreadRef?: ScopedThreadRef | null | undefined },
  ) => { readonly paneId: string; readonly tabId: string } | null;
  reorderTab: (paneId: string, tabId: string, targetIndex: number) => void;
  createTabGroup: (
    paneId: string,
    tabIds: ReadonlyArray<string>,
    options?: {
      readonly title?: string | undefined;
      readonly color?: WorkspaceTabGroupColor | undefined;
      readonly collapsed?: boolean | undefined;
    },
  ) => string | null;
  updateTabGroup: (
    groupId: string,
    patch: Partial<Pick<WorkspaceTabGroup, "title" | "color" | "collapsed">>,
  ) => void;
  toggleTabGroupCollapsed: (groupId: string) => void;
  addTabToGroup: (tabId: string, groupId: string, insertIndex?: number) => void;
  removeTabFromGroup: (tabId: string) => void;
  ungroupTabGroup: (groupId: string) => void;
  closeTabGroup: (groupId: string) => void;
  reorderTabGroup: (paneId: string, groupId: string, targetIndex: number) => void;
  openTabInGroup: (groupId: string, input: OpenWorkspaceTabInput, targetPaneId?: string) => string;
  moveTabGroupToPane: (
    groupId: string,
    fromPaneId: string,
    toPaneId: string,
    insertIndex?: number,
  ) => void;
  moveTabGroupToNewSplit: (
    groupId: string,
    fromPaneId: string,
    direction: SplitDirection,
    position?: SplitInsertPosition,
  ) => string | null;
  closePane: (paneId: string, options?: { readonly mergeTabs?: boolean }) => void;
  /** 单次原子状态更新：批量关闭指定线程标签与多余分屏，避免循环关闭触发多次全树重渲染。 */
  closeThreadsAndPanes: (input: {
    readonly threadRefs?: ReadonlyArray<ScopedThreadRef> | undefined;
    readonly paneIds?: ReadonlyArray<string> | undefined;
    readonly keepPaneId?: string | null | undefined;
    readonly includePinned?: boolean | undefined;
  }) => ReadonlyArray<string>;
  setSplitRatio: (splitId: string, ratio: number) => void;
  resetSplitRatio: (splitId: string) => void;
  updateTab: (
    tabId: string,
    patch: Partial<
      Pick<
        WorkspaceTab,
        | "title"
        | "kind"
        | "providerId"
        | "instanceId"
        | "model"
        | "environmentId"
        | "threadId"
        | "draftId"
        | "ephemeral"
        | "url"
        | "shell"
        | "cliMode"
        | "cliCommand"
        | "cliCwd"
        | "cliProjectTitle"
        | "hostThreadRef"
        | "resourceId"
        | "pinned"
      >
    >,
  ) => void;
  /** 单次原子状态更新：批量合并多个标签页元数据补丁，减少分屏同步重渲染次数。 */
  updateTabsBatch: (
    patches: ReadonlyArray<{
      readonly tabId: string;
      readonly patch: Partial<
        Pick<
          WorkspaceTab,
          | "title"
          | "kind"
          | "providerId"
          | "instanceId"
          | "model"
          | "environmentId"
          | "threadId"
          | "draftId"
          | "ephemeral"
          | "url"
          | "shell"
          | "hostThreadRef"
          | "resourceId"
          | "pinned"
        >
      >;
    }>,
  ) => void;
  purgeEphemeralDraftTabs: (options?: PurgeEphemeralDraftTabsOptions) => ReadonlyArray<string>;
  closeThreadTabs: (
    threadRef: ScopedThreadRef,
    options?: {
      readonly includePinned?: boolean | undefined;
      readonly activateFallback?: boolean | undefined;
    },
  ) => ReadonlyArray<string>;
  pruneDuplicateDraftTabs: (options?: {
    readonly lookup?: WorkspaceDraftStateLookup | null | undefined;
    readonly keepTabId?: string | null | undefined;
  }) => void;
  resetWorkspace: () => void;
}

let uidSequence = 0;

function nextUid(prefix: string): string {
  uidSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidSequence.toString(36)}`;
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(WORKSPACE_MAX_SPLIT_RATIO, Math.max(WORKSPACE_MIN_SPLIT_RATIO, ratio));
}

export function countLeafPanes(node: WorkspaceSplitLayoutNode): number {
  if (node.type === "leaf") return 1;
  return countLeafPanes(node.first) + countLeafPanes(node.second);
}

export function listLeafPaneIds(node: WorkspaceSplitLayoutNode): string[] {
  if (node.type === "leaf") return [node.paneId];
  return [...listLeafPaneIds(node.first), ...listLeafPaneIds(node.second)];
}

export function findFirstLeafPaneId(node: WorkspaceSplitLayoutNode): string {
  if (node.type === "leaf") return node.paneId;
  return findFirstLeafPaneId(node.first);
}

export function splitLeafNode(
  node: WorkspaceSplitLayoutNode,
  targetPaneId: string,
  newPaneId: string,
  direction: SplitDirection,
  splitId: string,
  ratio = 0.5,
  position: SplitInsertPosition = "after",
): { readonly node: WorkspaceSplitLayoutNode; readonly replaced: boolean } {
  if (node.type === "leaf") {
    if (node.paneId !== targetPaneId) {
      return { node, replaced: false };
    }
    const newLeaf: WorkspaceSplitLayoutNode = { type: "leaf", paneId: newPaneId };
    return {
      node: {
        type: "split",
        id: splitId,
        direction,
        first: position === "before" ? newLeaf : node,
        second: position === "before" ? node : newLeaf,
        ratio: clampSplitRatio(ratio),
      },
      replaced: true,
    };
  }
  const firstResult = splitLeafNode(
    node.first,
    targetPaneId,
    newPaneId,
    direction,
    splitId,
    ratio,
    position,
  );
  if (firstResult.replaced) {
    return {
      node: { ...node, first: firstResult.node },
      replaced: true,
    };
  }
  const secondResult = splitLeafNode(
    node.second,
    targetPaneId,
    newPaneId,
    direction,
    splitId,
    ratio,
    position,
  );
  if (secondResult.replaced) {
    return {
      node: { ...node, second: secondResult.node },
      replaced: true,
    };
  }
  return { node, replaced: false };
}

/**
 * Removes a leaf pane from the split tree, promoting its sibling node in place.
 * Returns null if the root itself is that leaf (caller must keep at least 1 leaf).
 */
export function removeLeafNode(
  node: WorkspaceSplitLayoutNode,
  targetPaneId: string,
): WorkspaceSplitLayoutNode | null {
  if (node.type === "leaf") {
    return node.paneId === targetPaneId ? null : node;
  }
  if (node.first.type === "leaf" && node.first.paneId === targetPaneId) {
    return node.second;
  }
  if (node.second.type === "leaf" && node.second.paneId === targetPaneId) {
    return node.first;
  }
  const nextFirst = removeLeafNode(node.first, targetPaneId);
  if (nextFirst === null) {
    return node.second;
  }
  if (nextFirst !== node.first) {
    return { ...node, first: nextFirst };
  }
  const nextSecond = removeLeafNode(node.second, targetPaneId);
  if (nextSecond === null) {
    return node.first;
  }
  if (nextSecond !== node.second) {
    return { ...node, second: nextSecond };
  }
  return node;
}

export function updateSplitRatioInTree(
  node: WorkspaceSplitLayoutNode,
  splitId: string,
  ratio: number,
): WorkspaceSplitLayoutNode {
  if (node.type === "leaf") return node;
  if (node.id === splitId) {
    const nextRatio = clampSplitRatio(ratio);
    return nextRatio === node.ratio ? node : { ...node, ratio: nextRatio };
  }
  const nextFirst = updateSplitRatioInTree(node.first, splitId, ratio);
  const nextSecond = updateSplitRatioInTree(node.second, splitId, ratio);
  if (nextFirst === node.first && nextSecond === node.second) {
    return node;
  }
  return { ...node, first: nextFirst, second: nextSecond };
}

export function findTabPaneId(
  panes: Readonly<Record<string, WorkspacePane>>,
  tabId: string,
): string | null {
  for (const pane of Object.values(panes)) {
    if (pane.tabIds.includes(tabId)) {
      return pane.id;
    }
  }
  return null;
}

export function workspaceTabDedupeKey(
  tab: Pick<WorkspaceTab, "kind" | "environmentId" | "threadId" | "draftId" | "resourceId">,
): string | null {
  if (tab.kind === "thread" && tab.environmentId && tab.threadId) {
    return `thread:${scopedThreadKey({ environmentId: tab.environmentId, threadId: tab.threadId })}`;
  }
  if (tab.kind === "draft" && tab.draftId) {
    return `draft:${tab.draftId}`;
  }
  if (tab.kind === "diff") {
    return tab.environmentId && tab.threadId
      ? `diff:${scopedThreadKey({ environmentId: tab.environmentId, threadId: tab.threadId })}`
      : "diff:workspace";
  }
  if (tab.kind === "simulator") {
    return "simulator:workspace";
  }
  if (tab.kind === "terminal" && tab.resourceId) {
    return `terminal:${tab.resourceId}`;
  }
  if (tab.kind === "files") {
    return tab.resourceId ? `files:${tab.resourceId}` : "files:workspace";
  }
  if (tab.kind === "related") {
    return tab.resourceId ? `related:${tab.resourceId}` : "related:workspace";
  }
  if (tab.kind === "device") {
    return tab.resourceId ? `device:${tab.resourceId}` : "device:workspace";
  }
  if (tab.kind === "side-chat") {
    if (tab.environmentId && tab.threadId) {
      return `side-chat:${scopedThreadKey({ environmentId: tab.environmentId, threadId: tab.threadId })}`;
    }
    return tab.resourceId ? `side-chat:${tab.resourceId}` : "side-chat:workspace";
  }
  return null;
}

export function createInitialWorkspaceTabsState(): WorkspaceTabsStateData {
  return {
    layout: { type: "leaf", paneId: DEFAULT_PRIMARY_PANE_ID },
    panes: {
      [DEFAULT_PRIMARY_PANE_ID]: {
        id: DEFAULT_PRIMARY_PANE_ID,
        tabIds: [],
        activeTabId: null,
      },
    },
    tabs: {},
    tabGroups: {},
    focusedPaneId: DEFAULT_PRIMARY_PANE_ID,
    primaryPaneId: DEFAULT_PRIMARY_PANE_ID,
    terminalCounter: 0,
  };
}

function stripTabGroupId(tab: WorkspaceTab): WorkspaceTab {
  if (tab.groupId === undefined) return tab;
  const { groupId: _removed, ...rest } = tab;
  return rest;
}

/**
 * Reconciles tab groups across all panes:
 * 1. Strips dangling or cross-pane-conflicting `tab.groupId` references.
 * 2. Normalizes per-pane group member contiguity.
 * 3. Removes zero-member empty groups.
 */
export function reconcileTabGroupsInState(state: WorkspaceTabsStateData): WorkspaceTabsStateData {
  const rawGroups = state.tabGroups ?? {};
  const leafIds = listLeafPaneIds(state.layout);
  const groupPaneCounts = new Map<string, Map<string, number>>();
  const tabPaneById = new Map<string, string>();

  for (const paneId of leafIds) {
    const pane = state.panes[paneId];
    if (!pane) continue;
    for (const tabId of pane.tabIds) {
      tabPaneById.set(tabId, paneId);
      const tab = state.tabs[tabId];
      if (!tab?.groupId || !Object.hasOwn(rawGroups, tab.groupId)) continue;
      let byPane = groupPaneCounts.get(tab.groupId);
      if (!byPane) {
        byPane = new Map();
        groupPaneCounts.set(tab.groupId, byPane);
      }
      byPane.set(paneId, (byPane.get(paneId) ?? 0) + 1);
    }
  }

  const ownerPaneByGroup = new Map<string, string>();
  for (const [groupId, byPane] of groupPaneCounts) {
    let bestPaneId: string | null = null;
    let bestCount = -1;
    for (const paneId of leafIds) {
      const count = byPane.get(paneId) ?? 0;
      if (count > bestCount) {
        bestCount = count;
        bestPaneId = paneId;
      }
    }
    if (bestPaneId) {
      ownerPaneByGroup.set(groupId, bestPaneId);
    }
  }

  let tabsChanged = false;
  const nextTabs: Record<string, WorkspaceTab> = { ...state.tabs };
  for (const [tabId, tab] of Object.entries(state.tabs)) {
    if (tab.groupId === undefined) continue;
    const ownerPane = tab.groupId ? ownerPaneByGroup.get(tab.groupId) : undefined;
    const tabPane = tabPaneById.get(tabId);
    const isValid =
      typeof tab.groupId === "string" &&
      tab.groupId.length > 0 &&
      Object.hasOwn(rawGroups, tab.groupId) &&
      ownerPane !== undefined &&
      tabPane === ownerPane;
    if (!isValid) {
      nextTabs[tabId] = stripTabGroupId(tab);
      tabsChanged = true;
    }
  }

  const activeGroupIds = new Set<string>();
  let panesChanged = false;
  const nextPanes: Record<string, WorkspacePane> = { ...state.panes };
  for (const [paneId, pane] of Object.entries(state.panes)) {
    const normalized = normalizePaneTabGroupContiguity(pane, nextTabs, rawGroups);
    if (normalized !== pane) {
      nextPanes[paneId] = normalized;
      panesChanged = true;
    }
    for (const tabId of normalized.tabIds) {
      const gid = nextTabs[tabId]?.groupId;
      if (gid && Object.hasOwn(rawGroups, gid)) {
        activeGroupIds.add(gid);
      }
    }
  }

  let groupsChanged = state.tabGroups === undefined;
  const nextGroups: Record<string, WorkspaceTabGroup> = {};
  for (const [groupId, group] of Object.entries(rawGroups)) {
    if (activeGroupIds.has(groupId)) {
      nextGroups[groupId] = group;
    } else {
      groupsChanged = true;
    }
  }

  if (!tabsChanged && !panesChanged && !groupsChanged) {
    return state;
  }

  return {
    ...state,
    tabs: tabsChanged ? nextTabs : state.tabs,
    panes: panesChanged ? nextPanes : state.panes,
    tabGroups: groupsChanged ? nextGroups : rawGroups,
  };
}

export function getLiveComposerDraftStateLookup(): WorkspaceDraftStateLookup {
  const draftStore = useComposerDraftStore.getState();
  return {
    getDraftSession: draftStore.getDraftSession,
    getComposerDraft: draftStore.getComposerDraft,
    getPromotedDraftRedirect: draftStore.getPromotedDraftRedirect,
  };
}

function getSafeLiveComposerDraftStateLookup(): WorkspaceDraftStateLookup | null {
  try {
    return getLiveComposerDraftStateLookup();
  } catch {
    return null;
  }
}

/**
 * Pure predicate deciding whether a workspace tab is an unused blank new-conversation slot:
 * - Any `kind === "agent"` tab, OR
 * - Any `kind === "draft"` tab that has not been promoted to a server thread and whose
 *   composer draft contains no user-authored content (prompt/images/files/attachments/contexts).
 */
export function isUnusedDraftTab(
  tab: WorkspaceTab | null | undefined,
  lookup?: WorkspaceDraftStateLookup | null,
): boolean {
  if (!tab) return false;
  if (tab.kind === "agent") return true;
  if (tab.kind !== "draft") return false;
  if (!tab.draftId) return true;
  if (!lookup) return true;
  if (lookup.getPromotedDraftRedirect?.(tab.draftId)) {
    return false;
  }
  const draftSession = lookup.getDraftSession(tab.draftId);
  if (draftSession?.promotedTo) {
    return false;
  }
  const composerDraft = lookup.getComposerDraft(tab.draftId);
  return !composerDraftHasUserContent(composerDraft);
}

/**
 * Pure predicate deciding whether a workspace tab is an empty ephemeral new-session placeholder:
 * - `kind === "draft"` marked ephemeral (on the tab or live draft session),
 * - NOT yet promoted to a server thread, and
 * - contains NO user-authored content (`!composerDraftHasUserContent`).
 */
export function isEphemeralDraftTab(
  tab: WorkspaceTab | null | undefined,
  lookup?: WorkspaceDraftStateLookup | null,
): boolean {
  if (!tab || tab.kind !== "draft") return false;
  if (tab.draftId && lookup) {
    if (lookup.getPromotedDraftRedirect?.(tab.draftId)) {
      return false;
    }
    const draftSession = lookup.getDraftSession(tab.draftId);
    if (draftSession?.promotedTo) {
      return false;
    }
    if (composerDraftHasUserContent(lookup.getComposerDraft(tab.draftId))) {
      return false;
    }
    if (draftSession !== null && draftSession.ephemeral === false) {
      return false;
    }
    return tab.ephemeral === true || draftSession?.ephemeral === true;
  }
  return tab.ephemeral === true;
}

function resolveEffectiveDraftTabEphemeral(input: {
  readonly draftId: DraftId | null | undefined;
  readonly explicitEphemeral?: boolean | undefined;
  readonly fallbackEphemeral?: boolean | undefined;
  readonly lookup?: WorkspaceDraftStateLookup | null | undefined;
}): true | undefined {
  const { draftId, explicitEphemeral, fallbackEphemeral, lookup } = input;
  const session = draftId && lookup ? lookup.getDraftSession(draftId) : null;
  if (draftId && lookup) {
    if (lookup.getPromotedDraftRedirect?.(draftId)) return undefined;
    if (session?.promotedTo) return undefined;
    if (composerDraftHasUserContent(lookup.getComposerDraft(draftId))) return undefined;
  }
  if (explicitEphemeral !== undefined) {
    return explicitEphemeral ? true : undefined;
  }
  if (session?.ephemeral === true) {
    return true;
  }
  return fallbackEphemeral === true ? true : undefined;
}

function toStringSet(
  values: ReadonlyArray<string> | ReadonlySet<string> | undefined,
): ReadonlySet<string> | null {
  if (!values) return null;
  return values instanceof Set ? values : new Set(values);
}

/**
 * Pure removal of empty ephemeral draft tabs from workspace tab state.
 * Never removes regular draft tabs, solidified drafts with user content, or server threads.
 */
export function purgeEphemeralDraftTabsInState(
  state: WorkspaceTabsStateData,
  options?: PurgeEphemeralDraftTabsOptions,
): { readonly state: WorkspaceTabsStateData; readonly removedTabIds: ReadonlyArray<string> } {
  const lookup = options?.lookup ?? null;
  const targetDraftIds = toStringSet(options?.draftIds);
  const excludeDraftIds = toStringSet(options?.excludeDraftIds);
  const excludeTabIds = toStringSet(options?.excludeTabIds);
  const targetPaneId = options?.paneId ?? null;

  const removedIds = new Set<string>();
  for (const pane of Object.values(state.panes)) {
    if (targetPaneId && pane.id !== targetPaneId) continue;
    for (const tabId of pane.tabIds) {
      if (excludeTabIds?.has(tabId)) continue;
      const tab = state.tabs[tabId];
      if (!tab) continue;
      if (tab.draftId && excludeDraftIds?.has(tab.draftId)) continue;
      if (targetDraftIds && (!tab.draftId || !targetDraftIds.has(tab.draftId))) continue;
      if (
        isEphemeralDraftTab(tab, lookup) ||
        (options?.includeUnusedDrafts === true && !tab.pinned && isUnusedDraftTab(tab, lookup))
      ) {
        removedIds.add(tabId);
      }
    }
  }

  if (removedIds.size === 0) {
    return { state, removedTabIds: [] };
  }

  const nextTabs: Record<string, WorkspaceTab> = { ...state.tabs };
  for (const id of removedIds) {
    delete nextTabs[id];
  }

  const nextPanes: Record<string, WorkspacePane> = { ...state.panes };
  for (const [paneId, pane] of Object.entries(state.panes)) {
    if (!pane.tabIds.some((id) => removedIds.has(id))) continue;
    const removedActiveIdx = pane.activeTabId ? pane.tabIds.indexOf(pane.activeTabId) : -1;
    const nextTabIds = pane.tabIds.filter((id) => !removedIds.has(id));
    let nextActiveTabId = pane.activeTabId;
    if (pane.activeTabId && removedIds.has(pane.activeTabId)) {
      const preferredExcluded =
        excludeTabIds !== null ? (nextTabIds.find((id) => excludeTabIds.has(id)) ?? null) : null;
      nextActiveTabId =
        preferredExcluded ??
        (removedActiveIdx >= 0
          ? (nextTabIds[Math.min(removedActiveIdx, nextTabIds.length - 1)] ?? null)
          : (nextTabIds[0] ?? null));
    }
    nextPanes[paneId] = {
      ...pane,
      tabIds: nextTabIds,
      activeTabId: nextActiveTabId,
    };
  }

  return {
    state: reconcileTabGroupsInState({
      ...state,
      tabs: nextTabs,
      panes: nextPanes,
    }),
    removedTabIds: [...removedIds],
  };
}

/**
 * Strips empty ephemeral new-session tabs prior to persisting workspace state into `localStorage`
 * so temporary UI-only placeholders never accumulate across reloads.
 */
export function stripEphemeralTabsForPersistence(
  state: WorkspaceTabsStateData,
  lookup?: WorkspaceDraftStateLookup | null,
): WorkspaceTabsStateData {
  const base: WorkspaceTabsStateData = {
    layout: state.layout,
    panes: state.panes,
    tabs: state.tabs,
    tabGroups: state.tabGroups ?? {},
    focusedPaneId: state.focusedPaneId,
    primaryPaneId: state.primaryPaneId,
    terminalCounter: state.terminalCounter,
  };
  return purgeEphemeralDraftTabsInState(base, { lookup }).state;
}

function pickPreferredUnusedDraftTab(
  unusedTabs: ReadonlyArray<WorkspaceTab>,
  activeTabId: string | null,
  lookup?: WorkspaceDraftStateLookup | null,
  preferredTabId?: string | null,
): WorkspaceTab | null {
  if (unusedTabs.length === 0) return null;

  if (preferredTabId) {
    const preferred = unusedTabs.find((tab) => tab.id === preferredTabId);
    if (preferred) return preferred;
  }

  if (activeTabId) {
    const activeUnused = unusedTabs.find((tab) => tab.id === activeTabId);
    if (activeUnused) return activeUnused;
  }

  if (lookup) {
    const liveUnused = unusedTabs.filter(
      (tab) =>
        tab.kind === "draft" &&
        tab.draftId != null &&
        lookup.getDraftSession(tab.draftId) !== null &&
        !lookup.getDraftSession(tab.draftId)?.promotedTo &&
        !lookup.getPromotedDraftRedirect?.(tab.draftId),
    );
    if (liveUnused.length > 0) {
      return liveUnused.reduce((best, candidate) =>
        candidate.lastActiveAt > best.lastActiveAt ? candidate : best,
      );
    }
  }

  return unusedTabs.reduce((best, candidate) => {
    if (candidate.lastActiveAt !== best.lastActiveAt) {
      return candidate.lastActiveAt > best.lastActiveAt ? candidate : best;
    }
    if (best.kind === "agent" && candidate.kind === "draft") {
      return candidate;
    }
    return best;
  });
}

export function findPrimaryUnusedDraftTab(
  state: Pick<WorkspaceTabsStateData, "layout" | "panes" | "tabs" | "primaryPaneId">,
  lookup?: WorkspaceDraftStateLookup | null,
  preferredTabId?: string | null,
): WorkspaceTab | null {
  const primaryPane =
    state.panes[state.primaryPaneId] ?? state.panes[findFirstLeafPaneId(state.layout)];
  if (!primaryPane) return null;

  const unusedTabs: WorkspaceTab[] = [];
  for (const tabId of primaryPane.tabIds) {
    const tab = state.tabs[tabId];
    if (tab && isUnusedDraftTab(tab, lookup)) {
      unusedTabs.push(tab);
    }
  }
  return pickPreferredUnusedDraftTab(unusedTabs, primaryPane.activeTabId, lookup, preferredTabId);
}

/**
 * Enforces the primary-pane singleton invariant: at most 1 unused blank draft/agent tab
 * may exist in `primaryPaneId`. Drafts with user-authored content and real server threads
 * are never touched.
 */
export function pruneDuplicateDraftTabsInState(
  state: WorkspaceTabsStateData,
  options?: {
    readonly lookup?: WorkspaceDraftStateLookup | null | undefined;
    readonly keepTabId?: string | null | undefined;
  },
): WorkspaceTabsStateData {
  const primaryPane =
    state.panes[state.primaryPaneId] ?? state.panes[findFirstLeafPaneId(state.layout)];
  if (!primaryPane) return state;

  const lookup = options?.lookup ?? null;
  const unusedTabs: WorkspaceTab[] = [];
  for (const tabId of primaryPane.tabIds) {
    const tab = state.tabs[tabId];
    if (tab && isUnusedDraftTab(tab, lookup)) {
      unusedTabs.push(tab);
    }
  }
  if (unusedTabs.length <= 1) {
    return state;
  }

  const keeper = pickPreferredUnusedDraftTab(
    unusedTabs,
    primaryPane.activeTabId,
    lookup,
    options?.keepTabId,
  );
  if (!keeper) return state;

  const removedIds = new Set(unusedTabs.filter((tab) => tab.id !== keeper.id).map((tab) => tab.id));
  if (removedIds.size === 0) return state;

  const nextTabIds = primaryPane.tabIds.filter((id) => !removedIds.has(id));
  const nextTabs: Record<string, WorkspaceTab> = { ...state.tabs };
  for (const id of removedIds) {
    delete nextTabs[id];
  }
  const nextActiveTabId =
    primaryPane.activeTabId && removedIds.has(primaryPane.activeTabId)
      ? keeper.id
      : primaryPane.activeTabId;

  return reconcileTabGroupsInState({
    ...state,
    tabs: nextTabs,
    panes: {
      ...state.panes,
      [primaryPane.id]: {
        ...primaryPane,
        tabIds: nextTabIds,
        activeTabId: nextActiveTabId,
      },
    },
  });
}

export function sanitizePersistedWorkspaceTabsState(
  raw: Partial<WorkspaceTabsStateData> | undefined,
  lookup?: WorkspaceDraftStateLookup | null,
): WorkspaceTabsStateData {
  const initial = createInitialWorkspaceTabsState();
  if (!raw || !raw.layout || !raw.panes || !raw.tabs) {
    return initial;
  }

  const leafIds = listLeafPaneIds(raw.layout);
  if (leafIds.length === 0 || leafIds.length > WORKSPACE_MAX_SPLIT_PANES) {
    return initial;
  }

  const firstPaneId = leafIds[0]!;
  const resolvedPrimaryPaneId =
    raw.primaryPaneId && leafIds.includes(raw.primaryPaneId) ? raw.primaryPaneId : firstPaneId;
  const primaryPaneRawTabIds = new Set(raw.panes[resolvedPrimaryPaneId]?.tabIds ?? []);

  const cleanTabGroups: Record<string, WorkspaceTabGroup> = {};
  if (raw.tabGroups && typeof raw.tabGroups === "object" && !Array.isArray(raw.tabGroups)) {
    for (const [key, candidate] of Object.entries(raw.tabGroups)) {
      if (!key || !candidate || typeof candidate !== "object") continue;
      const groupObj = candidate as Partial<WorkspaceTabGroup>;
      if (typeof groupObj.id === "string" && groupObj.id.length > 0 && groupObj.id !== key) {
        continue;
      }
      cleanTabGroups[key] = {
        id: key,
        title: typeof groupObj.title === "string" ? groupObj.title : "",
        color: isWorkspaceTabGroupColor(groupObj.color) ? groupObj.color : DEFAULT_TAB_GROUP_COLOR,
        collapsed: Boolean(groupObj.collapsed),
        createdAt:
          typeof groupObj.createdAt === "number" && Number.isFinite(groupObj.createdAt)
            ? groupObj.createdAt
            : 0,
      };
    }
  }

  const cleanTabs: Record<string, WorkspaceTab> = {};
  for (const [id, tab] of Object.entries(raw.tabs)) {
    if (
      !tab ||
      typeof tab !== "object" ||
      typeof tab.id !== "string" ||
      typeof tab.kind !== "string"
    ) {
      continue;
    }
    // Purge legacy unbacked "agent" tabs in the primary pane left over from retired blank-stage builds
    // so main workspace tabs always converge cleanly onto full ChatView drafts/threads.
    if (tab.kind === "agent" && !tab.threadId && !tab.draftId && primaryPaneRawTabIds.has(id)) {
      continue;
    }
    // Never rehydrate empty ephemeral new-session placeholder tabs across cold starts.
    if (isEphemeralDraftTab(tab, lookup)) {
      continue;
    }
    const needsUuidHeal =
      (tab.kind === "agent" || tab.kind === "draft") &&
      typeof tab.title === "string" &&
      containsUuidNoise(tab.title);
    const hasValidGroup =
      typeof tab.groupId === "string" &&
      tab.groupId.length > 0 &&
      Object.hasOwn(cleanTabGroups, tab.groupId);
    const { groupId: _rawGroupId, ...tabWithoutGroup } = tab;
    const baseTab: WorkspaceTab = {
      ...tabWithoutGroup,
      ...(hasValidGroup ? { groupId: tab.groupId } : {}),
    };
    cleanTabs[id] = needsUuidHeal
      ? {
          ...baseTab,
          title: formatAgentBrandName(tab.providerId ?? tab.instanceId ?? tab.title, tab.title),
        }
      : baseTab;
  }

  const cleanPanes: Record<string, WorkspacePane> = {};
  const referencedTabIds = new Set<string>();
  for (const paneId of leafIds) {
    const pane = raw.panes[paneId];
    const seenIds = new Set<string>();
    const keyToKeeperId = new Map<string, string>();
    const rawValidIds = (pane?.tabIds ?? []).filter((tabId) => {
      if (!Object.hasOwn(cleanTabs, tabId) || seenIds.has(tabId)) {
        return false;
      }
      seenIds.add(tabId);
      return true;
    });

    // Prefer the pane's active tab when deduplicating identical dedupe keys (e.g. duplicate draftId/threadId).
    const activeCandidateId = pane?.activeTabId ?? null;
    if (activeCandidateId && rawValidIds.includes(activeCandidateId)) {
      const activeTab = cleanTabs[activeCandidateId];
      const activeKey = activeTab ? workspaceTabDedupeKey(activeTab) : null;
      if (activeKey) {
        keyToKeeperId.set(activeKey, activeCandidateId);
      }
    }

    const validTabIds: string[] = [];
    for (const tabId of rawValidIds) {
      const tab = cleanTabs[tabId]!;
      const key = workspaceTabDedupeKey(tab);
      if (key) {
        const existingKeeper = keyToKeeperId.get(key);
        if (existingKeeper && existingKeeper !== tabId) {
          continue;
        }
        keyToKeeperId.set(key, tabId);
      }
      validTabIds.push(tabId);
      referencedTabIds.add(tabId);
    }

    const activeTabId =
      pane?.activeTabId && validTabIds.includes(pane.activeTabId)
        ? pane.activeTabId
        : (validTabIds[0] ?? null);
    cleanPanes[paneId] = {
      id: paneId,
      tabIds: validTabIds,
      activeTabId,
    };
  }

  for (const id of Object.keys(cleanTabs)) {
    if (!referencedTabIds.has(id)) {
      delete cleanTabs[id];
    }
  }

  const focusedPaneId =
    raw.focusedPaneId && Object.hasOwn(cleanPanes, raw.focusedPaneId)
      ? raw.focusedPaneId
      : firstPaneId;
  const primaryPaneId = Object.hasOwn(cleanPanes, resolvedPrimaryPaneId)
    ? resolvedPrimaryPaneId
    : firstPaneId;

  const baseState: WorkspaceTabsStateData = {
    layout: raw.layout,
    panes: cleanPanes,
    tabs: cleanTabs,
    tabGroups: cleanTabGroups,
    focusedPaneId,
    primaryPaneId,
    terminalCounter:
      typeof raw.terminalCounter === "number" && Number.isFinite(raw.terminalCounter)
        ? Math.max(0, Math.floor(raw.terminalCounter))
        : 0,
  };

  return reconcileTabGroupsInState(pruneDuplicateDraftTabsInState(baseState, { lookup }));
}

export const sanitizeRehydratedState = sanitizePersistedWorkspaceTabsState;

function findMatchingTabInState(
  state: WorkspaceTabsStateData,
  input: Pick<
    OpenWorkspaceTabInput,
    "kind" | "environmentId" | "threadId" | "draftId" | "resourceId"
  >,
  preferredPaneId?: string,
): { readonly tab: WorkspaceTab; readonly paneId: string } | null {
  const dedupeKey = workspaceTabDedupeKey(input);
  if (!dedupeKey) return null;

  if (preferredPaneId && state.panes[preferredPaneId]) {
    for (const tabId of state.panes[preferredPaneId]!.tabIds) {
      const candidate = state.tabs[tabId];
      if (candidate && workspaceTabDedupeKey(candidate) === dedupeKey) {
        return { tab: candidate, paneId: preferredPaneId };
      }
    }
  }

  for (const pane of Object.values(state.panes)) {
    for (const tabId of pane.tabIds) {
      const candidate = state.tabs[tabId];
      if (candidate && workspaceTabDedupeKey(candidate) === dedupeKey) {
        return { tab: candidate, paneId: pane.id };
      }
    }
  }
  return null;
}

function collapsePaneInState(
  state: WorkspaceTabsStateData,
  paneIdToRemove: string,
  mergeTabs: boolean,
): WorkspaceTabsStateData {
  if (countLeafPanes(state.layout) <= 1) {
    return state;
  }
  const removedPane = state.panes[paneIdToRemove];
  if (!removedPane) return state;

  const nextLayout = removeLeafNode(state.layout, paneIdToRemove);
  if (!nextLayout) return state;

  const remainingPaneIds = listLeafPaneIds(nextLayout);
  const fallbackPaneId =
    remainingPaneIds.find((id) => id === state.primaryPaneId) ??
    remainingPaneIds.find((id) => id === state.focusedPaneId) ??
    remainingPaneIds[0]!;

  const nextPanes: Record<string, WorkspacePane> = {};
  for (const id of remainingPaneIds) {
    const existing = state.panes[id];
    if (existing) {
      nextPanes[id] = existing;
    }
  }

  const nextTabs: Record<string, WorkspaceTab> = { ...state.tabs };
  const targetPane = nextPanes[fallbackPaneId]!;
  const existingKeys = new Set(
    targetPane.tabIds
      .map((id) => nextTabs[id])
      .filter((t): t is WorkspaceTab => Boolean(t))
      .map((t) => workspaceTabDedupeKey(t))
      .filter((k): k is string => k !== null),
  );

  const mergedTabIds = [...targetPane.tabIds];
  for (const tabId of removedPane.tabIds) {
    const tab = nextTabs[tabId];
    if (!tab) continue;
    const key = workspaceTabDedupeKey(tab);
    const shouldMerge =
      mergeTabs &&
      !(tab.kind === "agent" && !tab.threadId && !tab.draftId) &&
      (key === null || !existingKeys.has(key));
    if (shouldMerge) {
      mergedTabIds.push(tabId);
      if (key) existingKeys.add(key);
    } else {
      delete nextTabs[tabId];
    }
  }

  nextPanes[fallbackPaneId] = {
    ...targetPane,
    tabIds: mergedTabIds,
    activeTabId: targetPane.activeTabId ?? mergedTabIds[0] ?? null,
  };

  const collapsed: WorkspaceTabsStateData = {
    ...state,
    layout: nextLayout,
    panes: nextPanes,
    tabs: nextTabs,
    focusedPaneId: state.focusedPaneId === paneIdToRemove ? fallbackPaneId : state.focusedPaneId,
    primaryPaneId: state.primaryPaneId === paneIdToRemove ? fallbackPaneId : state.primaryPaneId,
  };

  const pruned =
    fallbackPaneId === collapsed.primaryPaneId
      ? pruneDuplicateDraftTabsInState(collapsed, {
          lookup: getSafeLiveComposerDraftStateLookup(),
        })
      : collapsed;
  return reconcileTabGroupsInState(pruned);
}

function matchesScopedThreadRef(
  candidate: ScopedThreadRef | null | undefined,
  target: ScopedThreadRef,
): boolean {
  return (
    candidate != null &&
    candidate.environmentId === target.environmentId &&
    candidate.threadId === target.threadId
  );
}

function resolveDraftTabPromotedTarget(
  tab: WorkspaceTab,
  lookup?: WorkspaceDraftStateLookup | null,
): ScopedThreadRef | null {
  if (tab.kind !== "draft" || !tab.draftId || !lookup) {
    return null;
  }
  return (
    lookup.getPromotedDraftRedirect?.(tab.draftId) ??
    lookup.getDraftSession(tab.draftId)?.promotedTo ??
    null
  );
}

function draftTabMatchesServerThreadRef(
  tab: WorkspaceTab,
  threadRef: ScopedThreadRef,
  lookup?: WorkspaceDraftStateLookup | null,
): boolean {
  if (tab.kind !== "draft") return false;
  if (tab.environmentId === threadRef.environmentId && tab.threadId === threadRef.threadId) {
    return true;
  }
  return matchesScopedThreadRef(resolveDraftTabPromotedTarget(tab, lookup), threadRef);
}

function findMatchingDraftTabForServerRef(
  state: WorkspaceTabsStateData,
  threadRef: ScopedThreadRef,
  preferredPaneId?: string,
  lookup?: WorkspaceDraftStateLookup | null,
): { readonly tab: WorkspaceTab; readonly paneId: string } | null {
  if (preferredPaneId && state.panes[preferredPaneId]) {
    for (const tabId of state.panes[preferredPaneId]!.tabIds) {
      const candidate = state.tabs[tabId];
      if (candidate && draftTabMatchesServerThreadRef(candidate, threadRef, lookup)) {
        return { tab: candidate, paneId: preferredPaneId };
      }
    }
  }
  for (const pane of Object.values(state.panes)) {
    if (pane.id === preferredPaneId) continue;
    for (const tabId of pane.tabIds) {
      const candidate = state.tabs[tabId];
      if (candidate && draftTabMatchesServerThreadRef(candidate, threadRef, lookup)) {
        return { tab: candidate, paneId: pane.id };
      }
    }
  }
  return null;
}

function removeDuplicateDraftTabsForServerRefInState(
  state: WorkspaceTabsStateData,
  keepTabId: string,
  threadRef: ScopedThreadRef,
  lookup?: WorkspaceDraftStateLookup | null,
): WorkspaceTabsStateData {
  const duplicateIds = new Set<string>();
  for (const tab of Object.values(state.tabs)) {
    if (tab.id === keepTabId) continue;
    if (draftTabMatchesServerThreadRef(tab, threadRef, lookup)) {
      duplicateIds.add(tab.id);
    }
  }
  if (duplicateIds.size === 0) return state;

  const nextTabs: Record<string, WorkspaceTab> = { ...state.tabs };
  for (const id of duplicateIds) {
    delete nextTabs[id];
  }
  const nextPanes: Record<string, WorkspacePane> = { ...state.panes };
  for (const [paneId, pane] of Object.entries(state.panes)) {
    if (!pane.tabIds.some((id) => duplicateIds.has(id))) continue;
    const nextTabIds = pane.tabIds.filter((id) => !duplicateIds.has(id));
    const nextActiveTabId =
      pane.activeTabId && duplicateIds.has(pane.activeTabId)
        ? nextTabIds.includes(keepTabId)
          ? keepTabId
          : (nextTabIds[0] ?? null)
        : pane.activeTabId;
    nextPanes[paneId] = {
      ...pane,
      tabIds: nextTabIds,
      activeTabId: nextActiveTabId,
    };
  }
  return {
    ...state,
    tabs: nextTabs,
    panes: nextPanes,
  };
}

export function promoteDraftTabInState(
  state: WorkspaceTabsStateData,
  draftId: DraftId,
  threadRef: ScopedThreadRef,
  metadata?: PromoteDraftTabMetadata,
): WorkspaceTabsStateData {
  const draftTab = Object.values(state.tabs).find(
    (tab) => tab.kind === "draft" && tab.draftId === draftId,
  );
  if (!draftTab) return state;

  const promotedKey = workspaceTabDedupeKey({
    kind: "thread",
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
  });
  const duplicateServerTab = Object.values(state.tabs).find(
    (tab) => tab.id !== draftTab.id && workspaceTabDedupeKey(tab) === promotedKey,
  );

  const nextProviderId =
    metadata?.providerId !== undefined ? metadata.providerId : draftTab.providerId;
  const nextInstanceId =
    metadata?.instanceId !== undefined ? metadata.instanceId : draftTab.instanceId;
  const providerChanged =
    nextProviderId !== draftTab.providerId || nextInstanceId !== draftTab.instanceId;
  const nextModel =
    metadata?.model !== undefined ? metadata.model : providerChanged ? null : draftTab.model;

  if (duplicateServerTab) {
    // Merge into existing server tab (preserving harness metadata) and remove the stale draft tab.
    const paneId = findTabPaneId(state.panes, draftTab.id);
    const nextTabs = { ...state.tabs };
    delete nextTabs[draftTab.id];

    const mergedTitle = metadata?.title?.trim() || duplicateServerTab.title;
    const mergedProviderId =
      metadata?.providerId !== undefined
        ? metadata.providerId
        : (duplicateServerTab.providerId ?? draftTab.providerId);
    const mergedInstanceId =
      metadata?.instanceId !== undefined
        ? metadata.instanceId
        : (duplicateServerTab.instanceId ?? draftTab.instanceId);
    const mergedProviderChanged =
      mergedProviderId !== duplicateServerTab.providerId ||
      mergedInstanceId !== duplicateServerTab.instanceId;
    const mergedModel =
      metadata?.model !== undefined
        ? metadata.model
        : mergedProviderChanged
          ? (draftTab.model ?? null)
          : (duplicateServerTab.model ?? draftTab.model);

    nextTabs[duplicateServerTab.id] = {
      ...duplicateServerTab,
      title: mergedTitle,
      providerId: mergedProviderId,
      instanceId: mergedInstanceId,
      model: mergedModel,
    };

    if (!paneId) return { ...state, tabs: nextTabs };
    const pane = state.panes[paneId]!;
    const nextTabIds = pane.tabIds.filter((id) => id !== draftTab.id);
    return reconcileTabGroupsInState({
      ...state,
      tabs: nextTabs,
      panes: {
        ...state.panes,
        [paneId]: {
          ...pane,
          tabIds: nextTabIds,
          activeTabId:
            pane.activeTabId === draftTab.id
              ? duplicateServerTab.id in nextTabs && nextTabIds.includes(duplicateServerTab.id)
                ? duplicateServerTab.id
                : (nextTabIds[0] ?? null)
              : pane.activeTabId,
        },
      },
    });
  }

  const { ephemeral: _promotedEphemeral, ...promotedBaseTab } = draftTab;
  return {
    ...state,
    tabs: {
      ...state.tabs,
      [draftTab.id]: {
        ...promotedBaseTab,
        kind: "thread",
        draftId: null,
        environmentId: threadRef.environmentId,
        threadId: threadRef.threadId,
        title: metadata?.title?.trim() || draftTab.title,
        providerId: nextProviderId,
        instanceId: nextInstanceId,
        model: nextModel,
      },
    },
  };
}

/**
 * Reconciles all open draft tabs against live composerDraftStore state:
 * 1. Immediately promotes/merges any `draft` tab whose draftId already promoted (`promotedTo` or
 *    `promotedDraftRedirect`), preventing zombie `"新会话"` tabs from lingering until clicked.
 * 2. Prunes non-active orphan `draft` tabs whose draft session no longer exists and contains no
 *    user-authored composer content (e.g. after a send failure or cleared draft).
 * 3. Enforces the primary-pane single unused draft tab invariant.
 */
export function reconcileDraftTabsInState(
  state: WorkspaceTabsStateData,
  input?: ReconcileDraftTabsInput,
): WorkspaceTabsStateData {
  const lookup = input?.lookup ?? null;
  const activeRouteTarget = input?.activeRouteTarget ?? null;
  let nextState = state;

  // Pass 1: Auto-promote / merge any draft tab that already promoted to a server thread.
  if (lookup) {
    const promotedCandidates: Array<{
      readonly draftId: DraftId;
      readonly promotedTo: ScopedThreadRef;
    }> = [];
    for (const tab of Object.values(nextState.tabs)) {
      if (tab.kind !== "draft" || !tab.draftId) continue;
      const promotedTo = resolveDraftTabPromotedTarget(tab, lookup);
      if (promotedTo) {
        promotedCandidates.push({ draftId: tab.draftId, promotedTo });
      }
    }
    for (const candidate of promotedCandidates) {
      const metadata = input?.resolveThreadMetadata?.(candidate.promotedTo) ?? undefined;
      nextState = promoteDraftTabInState(
        nextState,
        candidate.draftId,
        candidate.promotedTo,
        metadata,
      );
    }
  }

  // Pass 1.5: Clear stale `ephemeral` flag on any draft tab that gained user content or solidified.
  if (lookup) {
    let solidifiedTabs: Record<string, WorkspaceTab> | null = null;
    for (const [tabId, tab] of Object.entries(nextState.tabs)) {
      if (tab.kind !== "draft" || tab.ephemeral !== true || !tab.draftId) continue;
      const session = lookup.getDraftSession(tab.draftId);
      const hasContent = composerDraftHasUserContent(lookup.getComposerDraft(tab.draftId));
      if (hasContent || session?.ephemeral === false) {
        if (solidifiedTabs === null) {
          solidifiedTabs = { ...nextState.tabs };
        }
        const { ephemeral: _ephemeral, ...solidifiedTab } = tab;
        solidifiedTabs[tabId] = solidifiedTab;
      }
    }
    if (solidifiedTabs !== null) {
      nextState = {
        ...nextState,
        tabs: solidifiedTabs,
      };
    }
  }

  // Pass 2: Prune non-active orphan draft tabs whose draft session disappeared and have no content.
  if (lookup) {
    const orphanIds = new Set<string>();
    for (const pane of Object.values(nextState.panes)) {
      for (const tabId of pane.tabIds) {
        const tab = nextState.tabs[tabId];
        if (!tab || tab.kind !== "draft") continue;
        const isActiveInPane = pane.activeTabId === tab.id;
        const isActiveRouteDraft =
          activeRouteTarget?.kind === "draft" &&
          tab.draftId != null &&
          activeRouteTarget.draftId === tab.draftId;
        if (isActiveInPane || isActiveRouteDraft) continue;

        if (!tab.draftId) {
          orphanIds.add(tab.id);
          continue;
        }
        const session = lookup.getDraftSession(tab.draftId);
        if (session !== null) continue;
        const composerDraft = lookup.getComposerDraft(tab.draftId);
        if (!composerDraftHasUserContent(composerDraft)) {
          orphanIds.add(tab.id);
        }
      }
    }

    if (orphanIds.size > 0) {
      const nextTabs: Record<string, WorkspaceTab> = { ...nextState.tabs };
      for (const id of orphanIds) {
        delete nextTabs[id];
      }
      const nextPanes: Record<string, WorkspacePane> = { ...nextState.panes };
      for (const [paneId, pane] of Object.entries(nextState.panes)) {
        if (!pane.tabIds.some((id) => orphanIds.has(id))) continue;
        const nextTabIds = pane.tabIds.filter((id) => !orphanIds.has(id));
        const nextActiveTabId =
          pane.activeTabId && orphanIds.has(pane.activeTabId)
            ? (nextTabIds[0] ?? null)
            : pane.activeTabId;
        nextPanes[paneId] = {
          ...pane,
          tabIds: nextTabIds,
          activeTabId: nextActiveTabId,
        };
      }
      nextState = reconcileTabGroupsInState({
        ...nextState,
        tabs: nextTabs,
        panes: nextPanes,
      });
    }
  }

  // Pass 2.5: When an existing server thread is active, remove any lingering empty ephemeral draft tabs.
  if (activeRouteTarget?.kind === "server") {
    nextState = purgeEphemeralDraftTabsInState(nextState, { lookup }).state;
  }

  // Pass 3: Collapse any duplicate blank draft tabs in primary pane.
  return reconcileTabGroupsInState(pruneDuplicateDraftTabsInState(nextState, { lookup }));
}

function buildWorkspaceTabFromInput(
  input: OpenWorkspaceTabInput,
  options: {
    readonly now: number;
    readonly terminalCounter: number;
    readonly draftLookup: WorkspaceDraftStateLookup | null;
    readonly groupId?: string | undefined;
  },
): { readonly tab: WorkspaceTab; readonly nextTerminalCounter: number } {
  let nextTerminalCounter = options.terminalCounter;
  let title = input.title.trim();
  let resourceId = input.resourceId ?? null;
  if (input.kind === "terminal") {
    nextTerminalCounter += 1;
    if (!title) {
      title = `Terminal ${nextTerminalCounter}`;
    }
    if (!resourceId) {
      resourceId = `ws-term-${nextTerminalCounter}`;
    }
  }

  const tabId = nextUid("tab");
  const tabEphemeral =
    input.kind === "draft"
      ? resolveEffectiveDraftTabEphemeral({
          draftId: input.draftId,
          explicitEphemeral: input.ephemeral,
          lookup: options.draftLookup,
        })
      : undefined;

  return {
    nextTerminalCounter,
    tab: {
      id: tabId,
      kind: input.kind,
      title: title || "新标签页",
      providerId: input.providerId ?? null,
      instanceId: input.instanceId ?? null,
      model: input.model ?? null,
      environmentId: input.environmentId ?? input.hostThreadRef?.environmentId ?? null,
      threadId: input.threadId ?? input.hostThreadRef?.threadId ?? null,
      draftId: input.draftId ?? null,
      ...(tabEphemeral ? { ephemeral: true } : {}),
      url: input.url ?? null,
      shell: input.shell ?? null,
      ...(input.cliMode ? { cliMode: true } : {}),
      ...(input.cliCommand !== undefined ? { cliCommand: input.cliCommand } : {}),
      ...(input.cliCwd !== undefined ? { cliCwd: input.cliCwd } : {}),
      ...(input.cliProjectTitle !== undefined ? { cliProjectTitle: input.cliProjectTitle } : {}),
      hostThreadRef: input.hostThreadRef ?? null,
      resourceId,
      pinned: input.pinned ?? false,
      ...(options.groupId ? { groupId: options.groupId } : {}),
      createdAt: options.now,
      lastActiveAt: options.now,
    },
  };
}

function findGroupOwnerPaneId(
  state: Pick<WorkspaceTabsStateData, "panes" | "tabs">,
  groupId: string,
): string | null {
  for (const pane of Object.values(state.panes)) {
    for (const tabId of pane.tabIds) {
      if (state.tabs[tabId]?.groupId === groupId) {
        return pane.id;
      }
    }
  }
  return null;
}

function createDebouncedWorkspaceStorage(
  rawStorage: Storage | null,
): ReturnType<typeof resolveStorage> {
  const base = resolveStorage(rawStorage);
  // Keep Vitest / non-browser environments synchronous so storage assertions remain deterministic.
  const isBrowserRuntime =
    typeof window !== "undefined" &&
    typeof window.setTimeout === "function" &&
    !(import.meta as { env?: { VITEST?: unknown } }).env?.VITEST;
  if (!isBrowserRuntime) {
    return base;
  }
  const pendingWrites = new Map<string, string>();
  let flushTimer: number | null = null;
  const flush = () => {
    if (flushTimer !== null) {
      window.clearTimeout(flushTimer);
      flushTimer = null;
    }
    for (const [k, v] of pendingWrites) {
      try {
        base.setItem(k, v);
      } catch {
        // Ignore quota / storage errors
      }
    }
    pendingWrites.clear();
  };
  window.addEventListener("pagehide", flush);
  window.addEventListener("beforeunload", flush);
  return {
    getItem(name) {
      if (pendingWrites.has(name)) {
        return pendingWrites.get(name) ?? null;
      }
      return base.getItem(name);
    },
    setItem(name, value) {
      pendingWrites.set(name, value);
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
      }
      flushTimer = window.setTimeout(flush, 150);
    },
    removeItem(name) {
      pendingWrites.delete(name);
      base.removeItem(name);
    },
  };
}

export const useWorkspaceTabsStore = create<WorkspaceTabsStore>()(
  persist(
    (set, get) => ({
      ...createInitialWorkspaceTabsState(),
      activeDrag: null,
      isResizingSplit: false,

      setActiveDrag(payload) {
        set((current) => (current.activeDrag === payload ? current : { activeDrag: payload }));
      },

      setIsResizingSplit(resizing) {
        set((current) =>
          current.isResizingSplit === resizing ? current : { isResizingSplit: resizing },
        );
      },

      syncRouteTarget(input) {
        const { target } = input;
        if (!target) return null;
        const now = Date.now();
        const draftLookup =
          input.draftLookup !== undefined
            ? input.draftLookup
            : getSafeLiveComposerDraftStateLookup();

        const lookupInput =
          target.kind === "server"
            ? {
                kind: "thread" as const,
                environmentId: target.threadRef.environmentId,
                threadId: target.threadRef.threadId,
              }
            : {
                kind: "draft" as const,
                draftId: target.draftId,
              };

        let resultTabId: string | null = null;
        set((current) => {
          const primaryPane =
            current.panes[current.primaryPaneId] ??
            current.panes[findFirstLeafPaneId(current.layout)]!;
          const primaryPaneId = primaryPane.id;

          const existing = findMatchingTabInState(current, lookupInput, primaryPaneId);
          if (existing) {
            resultTabId = existing.tab.id;
            const prevTab = existing.tab;
            const nextTitle = input.title?.trim() || prevTab.title;
            const nextProviderId =
              input.providerId !== undefined ? input.providerId : prevTab.providerId;
            const nextInstanceId =
              input.instanceId !== undefined ? input.instanceId : prevTab.instanceId;
            const providerChanged =
              nextProviderId !== prevTab.providerId || nextInstanceId !== prevTab.instanceId;
            const nextModel =
              input.model !== undefined ? input.model : providerChanged ? null : prevTab.model;
            const nextEnvId =
              input.environmentId !== undefined ? input.environmentId : prevTab.environmentId;
            const nextThreadId = input.threadId !== undefined ? input.threadId : prevTab.threadId;
            const nextEphemeral =
              target.kind === "draft"
                ? resolveEffectiveDraftTabEphemeral({
                    draftId: target.draftId,
                    explicitEphemeral: input.ephemeral,
                    fallbackEphemeral: prevTab.ephemeral,
                    lookup: draftLookup,
                  })
                : undefined;

            const metadataChanged =
              nextTitle !== prevTab.title ||
              nextProviderId !== prevTab.providerId ||
              nextInstanceId !== prevTab.instanceId ||
              nextModel !== prevTab.model ||
              nextEnvId !== prevTab.environmentId ||
              nextThreadId !== prevTab.threadId ||
              (nextEphemeral === true) !== (prevTab.ephemeral === true);

            const shouldActivate = input.activate !== false;
            const targetPane = current.panes[existing.paneId]!;
            const needsActivation =
              shouldActivate &&
              (targetPane.activeTabId !== prevTab.id || current.focusedPaneId !== existing.paneId);

            const { ephemeral: _prevEphemeral, ...prevTabWithoutEphemeral } = prevTab;
            const baseUpdated: WorkspaceTabsStateData =
              !metadataChanged && !needsActivation
                ? current
                : {
                    ...current,
                    ...(shouldActivate ? { focusedPaneId: existing.paneId } : {}),
                    tabs: {
                      ...current.tabs,
                      [prevTab.id]: {
                        ...prevTabWithoutEphemeral,
                        ...(nextEphemeral ? { ephemeral: true } : {}),
                        title: nextTitle,
                        providerId: nextProviderId,
                        instanceId: nextInstanceId,
                        model: nextModel,
                        environmentId: nextEnvId,
                        threadId: nextThreadId,
                        lastActiveAt: shouldActivate ? now : prevTab.lastActiveAt,
                      },
                    },
                    panes: shouldActivate
                      ? {
                          ...current.panes,
                          [existing.paneId]: {
                            ...targetPane,
                            activeTabId: prevTab.id,
                          },
                        }
                      : current.panes,
                  };

            if (target.kind === "server") {
              const deduped = removeDuplicateDraftTabsForServerRefInState(
                baseUpdated,
                prevTab.id,
                target.threadRef,
                draftLookup,
              );
              return purgeEphemeralDraftTabsInState(deduped, {
                lookup: draftLookup,
                excludeTabIds: [prevTab.id],
              }).state;
            }

            const cleanedDraftState = !nextEphemeral
              ? purgeEphemeralDraftTabsInState(baseUpdated, {
                  lookup: draftLookup,
                  excludeTabIds: [prevTab.id],
                  excludeDraftIds: [target.draftId],
                }).state
              : baseUpdated;

            return existing.paneId === primaryPaneId && target.kind === "draft"
              ? pruneDuplicateDraftTabsInState(cleanedDraftState, {
                  lookup: draftLookup,
                  keepTabId: prevTab.id,
                })
              : cleanedDraftState;
          }

          // Before creating a brand-new server thread tab, promote any existing draft tab whose
          // thread coordinates or promoted redirect already point to this server thread in-place!
          if (target.kind === "server") {
            const matchingDraft = findMatchingDraftTabForServerRef(
              current,
              target.threadRef,
              primaryPaneId,
              draftLookup,
            );
            if (matchingDraft) {
              const draftTab = matchingDraft.tab;
              resultTabId = draftTab.id;
              const targetPane = current.panes[matchingDraft.paneId]!;
              const shouldActivate = input.activate !== false || targetPane.activeTabId === null;
              const nextTitle = input.title?.trim() || draftTab.title;
              const nextProviderId =
                input.providerId !== undefined ? input.providerId : draftTab.providerId;
              const nextInstanceId =
                input.instanceId !== undefined ? input.instanceId : draftTab.instanceId;
              const providerChanged =
                nextProviderId !== draftTab.providerId || nextInstanceId !== draftTab.instanceId;
              const nextModel =
                input.model !== undefined ? input.model : providerChanged ? null : draftTab.model;

              const { ephemeral: _draftEphemeral, ...draftTabWithoutEphemeral } = draftTab;
              const promotedState: WorkspaceTabsStateData = {
                ...current,
                tabs: {
                  ...current.tabs,
                  [draftTab.id]: {
                    ...draftTabWithoutEphemeral,
                    kind: "thread",
                    draftId: null,
                    environmentId: target.threadRef.environmentId,
                    threadId: target.threadRef.threadId,
                    title: nextTitle,
                    providerId: nextProviderId,
                    instanceId: nextInstanceId,
                    model: nextModel,
                    lastActiveAt: shouldActivate ? now : draftTab.lastActiveAt,
                  },
                },
                panes: shouldActivate
                  ? {
                      ...current.panes,
                      [matchingDraft.paneId]: {
                        ...targetPane,
                        activeTabId: draftTab.id,
                      },
                    }
                  : current.panes,
              };

              const deduped = removeDuplicateDraftTabsForServerRefInState(
                promotedState,
                draftTab.id,
                target.threadRef,
                draftLookup,
              );
              return purgeEphemeralDraftTabsInState(deduped, {
                lookup: draftLookup,
                excludeTabIds: [draftTab.id],
              }).state;
            }
          }

          if (target.kind === "draft") {
            const reusableTab = findPrimaryUnusedDraftTab(
              current,
              draftLookup,
              input.reuseUnusedDraftTabId,
            );
            if (reusableTab) {
              resultTabId = reusableTab.id;
              const shouldActivate = input.activate !== false || primaryPane.activeTabId === null;
              const nextProviderId =
                input.providerId !== undefined ? input.providerId : reusableTab.providerId;
              const nextInstanceId =
                input.instanceId !== undefined ? input.instanceId : reusableTab.instanceId;
              const providerChanged =
                nextProviderId !== reusableTab.providerId ||
                nextInstanceId !== reusableTab.instanceId;
              const nextModel =
                input.model !== undefined
                  ? input.model
                  : providerChanged
                    ? null
                    : reusableTab.model;
              const nextEphemeral = resolveEffectiveDraftTabEphemeral({
                draftId: target.draftId,
                explicitEphemeral: input.ephemeral,
                lookup: draftLookup,
              });
              const { ephemeral: _reusableEphemeral, ...reusableWithoutEphemeral } = reusableTab;

              const updatedState: WorkspaceTabsStateData = {
                ...current,
                tabs: {
                  ...current.tabs,
                  [reusableTab.id]: {
                    ...reusableWithoutEphemeral,
                    ...(nextEphemeral ? { ephemeral: true } : {}),
                    kind: "draft",
                    draftId: target.draftId,
                    environmentId: input.environmentId !== undefined ? input.environmentId : null,
                    threadId: input.threadId !== undefined ? input.threadId : null,
                    providerId: nextProviderId,
                    instanceId: nextInstanceId,
                    model: nextModel,
                    title: input.title?.trim() || reusableTab.title || "新会话",
                    lastActiveAt: shouldActivate ? now : reusableTab.lastActiveAt,
                  },
                },
                panes: shouldActivate
                  ? {
                      ...current.panes,
                      [primaryPaneId]: {
                        ...primaryPane,
                        activeTabId: reusableTab.id,
                      },
                    }
                  : current.panes,
              };

              return pruneDuplicateDraftTabsInState(updatedState, {
                lookup: draftLookup,
                keepTabId: reusableTab.id,
              });
            }
          }

          const newTabId = nextUid("tab");
          resultTabId = newTabId;
          const shouldActivate = input.activate !== false || primaryPane.activeTabId === null;
          const newTabEphemeral =
            target.kind === "draft"
              ? resolveEffectiveDraftTabEphemeral({
                  draftId: target.draftId,
                  explicitEphemeral: input.ephemeral,
                  lookup: draftLookup,
                })
              : undefined;
          const newTab: WorkspaceTab = {
            id: newTabId,
            kind: target.kind === "server" ? "thread" : "draft",
            title: input.title?.trim() || (target.kind === "draft" ? "新会话" : "会话"),
            providerId: input.providerId ?? null,
            instanceId: input.instanceId ?? null,
            model: input.model ?? null,
            environmentId:
              target.kind === "server"
                ? target.threadRef.environmentId
                : (input.environmentId ?? null),
            threadId:
              target.kind === "server" ? target.threadRef.threadId : (input.threadId ?? null),
            draftId: target.kind === "draft" ? target.draftId : null,
            ...(newTabEphemeral ? { ephemeral: true } : {}),
            createdAt: now,
            lastActiveAt: now,
          };

          const createdState: WorkspaceTabsStateData = {
            ...current,
            tabs: {
              ...current.tabs,
              [newTabId]: newTab,
            },
            panes: {
              ...current.panes,
              [primaryPaneId]: {
                ...primaryPane,
                tabIds: [...primaryPane.tabIds, newTabId],
                activeTabId: shouldActivate ? newTabId : primaryPane.activeTabId,
              },
            },
          };

          if (target.kind === "server") {
            return purgeEphemeralDraftTabsInState(createdState, {
              lookup: draftLookup,
              excludeTabIds: [newTabId],
            }).state;
          }
          return createdState;
        });
        return resultTabId;
      },

      promoteDraftTab(draftId, threadRef, metadata) {
        set((current) => promoteDraftTabInState(current, draftId, threadRef, metadata));
      },

      reconcileDraftTabs(input) {
        const lookup =
          input?.lookup !== undefined ? input.lookup : getSafeLiveComposerDraftStateLookup();
        set((current) =>
          reconcileDraftTabsInState(current, {
            ...input,
            lookup,
          }),
        );
      },

      openTab(input, requestedPaneId) {
        const now = Date.now();
        const draftLookup = getSafeLiveComposerDraftStateLookup();
        let resultTabId = "";

        set((current) => {
          const resolvedPaneId =
            requestedPaneId && current.panes[requestedPaneId]
              ? requestedPaneId
              : current.panes[current.focusedPaneId]
                ? current.focusedPaneId
                : findFirstLeafPaneId(current.layout);

          const isPrimaryPane = resolvedPaneId === current.primaryPaneId;
          const reuseExisting =
            input.reuseExisting ??
            (input.kind === "thread" ||
              input.kind === "draft" ||
              input.kind === "diff" ||
              input.kind === "simulator" ||
              (input.kind === "agent" && isPrimaryPane));

          if (reuseExisting) {
            const existing = findMatchingTabInState(current, input, resolvedPaneId);
            if (existing) {
              resultTabId = existing.tab.id;
              const targetPane = current.panes[existing.paneId];
              const existingTab = current.tabs[existing.tab.id];
              if (!targetPane || !existingTab) return current;
              const nextProviderId =
                input.providerId !== undefined ? input.providerId : existingTab.providerId;
              const nextInstanceId =
                input.instanceId !== undefined ? input.instanceId : existingTab.instanceId;
              const providerChanged =
                nextProviderId !== existingTab.providerId ||
                nextInstanceId !== existingTab.instanceId;
              const nextModel =
                input.model !== undefined
                  ? input.model
                  : providerChanged
                    ? null
                    : existingTab.model;
              const nextEphemeral =
                existingTab.kind === "draft"
                  ? resolveEffectiveDraftTabEphemeral({
                      draftId: input.draftId !== undefined ? input.draftId : existingTab.draftId,
                      explicitEphemeral: input.ephemeral,
                      fallbackEphemeral: existingTab.ephemeral,
                      lookup: draftLookup,
                    })
                  : undefined;
              const { ephemeral: _existingEphemeral, ...existingTabWithoutEphemeral } = existingTab;
              const updatedState: WorkspaceTabsStateData = {
                ...current,
                focusedPaneId: existing.paneId,
                tabs: {
                  ...current.tabs,
                  [existing.tab.id]: {
                    ...existingTabWithoutEphemeral,
                    ...(nextEphemeral ? { ephemeral: true } : {}),
                    title: input.title.trim() || existingTab.title,
                    providerId: nextProviderId,
                    instanceId: nextInstanceId,
                    model: nextModel,
                    ...(input.environmentId !== undefined
                      ? { environmentId: input.environmentId }
                      : {}),
                    ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
                    ...(input.draftId !== undefined ? { draftId: input.draftId } : {}),
                    ...(input.url !== undefined ? { url: input.url } : {}),
                    ...(input.hostThreadRef !== undefined
                      ? { hostThreadRef: input.hostThreadRef }
                      : {}),
                    lastActiveAt: now,
                  },
                },
                panes: {
                  ...current.panes,
                  [existing.paneId]: {
                    ...targetPane,
                    activeTabId: existing.tab.id,
                  },
                },
              };
              if (existingTab.kind === "thread" && existing.paneId === current.primaryPaneId) {
                return purgeEphemeralDraftTabsInState(updatedState, {
                  lookup: draftLookup,
                  excludeTabIds: [existing.tab.id],
                }).state;
              }
              return existing.paneId === current.primaryPaneId && existingTab.kind === "draft"
                ? pruneDuplicateDraftTabsInState(updatedState, {
                    lookup: draftLookup,
                    keepTabId: existing.tab.id,
                  })
                : updatedState;
            }

            if (isPrimaryPane && (input.kind === "draft" || input.kind === "agent")) {
              const reusableTab = findPrimaryUnusedDraftTab(
                current,
                draftLookup,
                input.reuseUnusedDraftTabId,
              );
              if (reusableTab) {
                resultTabId = reusableTab.id;
                const targetPane =
                  current.panes[resolvedPaneId] ??
                  current.panes[findFirstLeafPaneId(current.layout)]!;
                const nextProviderId =
                  input.providerId !== undefined ? input.providerId : reusableTab.providerId;
                const nextInstanceId =
                  input.instanceId !== undefined ? input.instanceId : reusableTab.instanceId;
                const providerChanged =
                  nextProviderId !== reusableTab.providerId ||
                  nextInstanceId !== reusableTab.instanceId;
                const nextModel =
                  input.model !== undefined
                    ? input.model
                    : providerChanged
                      ? null
                      : reusableTab.model;
                const nextEphemeral =
                  input.kind === "draft"
                    ? resolveEffectiveDraftTabEphemeral({
                        draftId: input.draftId,
                        explicitEphemeral: input.ephemeral,
                        fallbackEphemeral:
                          input.draftId && input.draftId === reusableTab.draftId
                            ? reusableTab.ephemeral
                            : undefined,
                        lookup: draftLookup,
                      })
                    : undefined;
                const { ephemeral: _reusableOpenEphemeral, ...reusableOpenBase } = reusableTab;

                const updatedState: WorkspaceTabsStateData = {
                  ...current,
                  focusedPaneId: targetPane.id,
                  tabs: {
                    ...current.tabs,
                    [reusableTab.id]: {
                      ...reusableOpenBase,
                      ...(nextEphemeral ? { ephemeral: true } : {}),
                      kind: input.kind,
                      title: input.title.trim() || reusableTab.title || "新会话",
                      providerId: nextProviderId,
                      instanceId: nextInstanceId,
                      model: nextModel,
                      environmentId:
                        input.environmentId !== undefined
                          ? input.environmentId
                          : (input.hostThreadRef?.environmentId ?? null),
                      threadId:
                        input.threadId !== undefined
                          ? input.threadId
                          : (input.hostThreadRef?.threadId ?? null),
                      draftId: input.draftId !== undefined ? input.draftId : null,
                      ...(input.url !== undefined ? { url: input.url } : {}),
                      ...(input.hostThreadRef !== undefined
                        ? { hostThreadRef: input.hostThreadRef }
                        : {}),
                      lastActiveAt: now,
                    },
                  },
                  panes: {
                    ...current.panes,
                    [targetPane.id]: {
                      ...targetPane,
                      activeTabId: reusableTab.id,
                    },
                  },
                };
                return pruneDuplicateDraftTabsInState(updatedState, {
                  lookup: draftLookup,
                  keepTabId: reusableTab.id,
                });
              }
            }
          }

          const pane =
            current.panes[resolvedPaneId] ?? current.panes[findFirstLeafPaneId(current.layout)]!;
          const requestedGroupId =
            input.groupId && current.tabGroups?.[input.groupId]
              ? (() => {
                  const ownerPane = findGroupOwnerPaneId(current, input.groupId);
                  return ownerPane === null || ownerPane === pane.id ? input.groupId : undefined;
                })()
              : undefined;

          const { tab, nextTerminalCounter } = buildWorkspaceTabFromInput(input, {
            now,
            terminalCounter: current.terminalCounter,
            draftLookup,
            ...(requestedGroupId ? { groupId: requestedGroupId } : {}),
          });
          const tabId = tab.id;
          resultTabId = tabId;

          const openedState = reconcileTabGroupsInState({
            ...current,
            terminalCounter: nextTerminalCounter,
            focusedPaneId: pane.id,
            tabs: {
              ...current.tabs,
              [tabId]: tab,
            },
            panes: {
              ...current.panes,
              [pane.id]: {
                ...pane,
                tabIds: [...pane.tabIds, tabId],
                activeTabId: tabId,
              },
            },
          });
          if (input.kind === "thread" && isPrimaryPane) {
            return purgeEphemeralDraftTabsInState(openedState, {
              lookup: draftLookup,
              excludeTabIds: [tabId],
            }).state;
          }
          return openedState;
        });
        return resultTabId;
      },

      closeTab(tabId, explicitPaneId) {
        set((current) => {
          const paneId = explicitPaneId ?? findTabPaneId(current.panes, tabId);
          if (!paneId) return current;
          const pane = current.panes[paneId];
          if (!pane) return current;
          const idx = pane.tabIds.indexOf(tabId);
          if (idx === -1) return current;

          const nextTabIds = pane.tabIds.filter((id) => id !== tabId);
          const nextTabs = { ...current.tabs };
          delete nextTabs[tabId];

          let nextActiveTabId = pane.activeTabId;
          if (pane.activeTabId === tabId) {
            nextActiveTabId = nextTabIds[Math.min(idx, nextTabIds.length - 1)] ?? null;
          }

          const updatedState: WorkspaceTabsStateData = {
            ...current,
            tabs: nextTabs,
            panes: {
              ...current.panes,
              [paneId]: {
                ...pane,
                tabIds: nextTabIds,
                activeTabId: nextActiveTabId,
              },
            },
          };

          // Auto-collapse empty split pane when > 1 pane exists (Orca/VS Code behavior).
          if (nextTabIds.length === 0 && countLeafPanes(updatedState.layout) > 1) {
            return collapsePaneInState(updatedState, paneId, false);
          }
          return reconcileTabGroupsInState(updatedState);
        });
      },

      activateTab(paneId, tabId) {
        const now = Date.now();
        const draftLookup = getSafeLiveComposerDraftStateLookup();
        set((current) => {
          const pane = current.panes[paneId];
          const tab = current.tabs[tabId];
          if (!pane || !tab || !pane.tabIds.includes(tabId)) return current;
          const activatedState: WorkspaceTabsStateData = {
            ...current,
            focusedPaneId: paneId,
            tabs: {
              ...current.tabs,
              [tabId]: {
                ...tab,
                lastActiveAt: now,
              },
            },
            panes: {
              ...current.panes,
              [paneId]: {
                ...pane,
                activeTabId: tabId,
              },
            },
          };
          if (tab.kind === "thread") {
            return purgeEphemeralDraftTabsInState(activatedState, {
              lookup: draftLookup,
              paneId,
              excludeTabIds: [tabId],
            }).state;
          }
          return activatedState;
        });
      },

      deactivatePaneActiveTab(paneId) {
        set((current) => {
          const targetPaneId = paneId ?? current.primaryPaneId;
          const pane = current.panes[targetPaneId];
          if (!pane || pane.activeTabId === null) return current;
          return {
            ...current,
            panes: {
              ...current.panes,
              [targetPaneId]: {
                ...pane,
                activeTabId: null,
              },
            },
          };
        });
      },

      focusPane(paneId) {
        set((current) => {
          if (!current.panes[paneId] || current.focusedPaneId === paneId) return current;
          return { ...current, focusedPaneId: paneId };
        });
      },

      splitPane(paneId, direction, initialTab, position = "after") {
        const state = get();
        if (!state.panes[paneId]) return null;
        if (countLeafPanes(state.layout) >= WORKSPACE_MAX_SPLIT_PANES) {
          return null;
        }

        const newPaneId = nextUid("pane");
        const splitId = nextUid("split");
        const { node: nextLayout, replaced } = splitLeafNode(
          state.layout,
          paneId,
          newPaneId,
          direction,
          splitId,
          0.5,
          position,
        );
        if (!replaced) return null;

        const now = Date.now();
        let nextTerminalCounter = state.terminalCounter;
        const newTabId = nextUid("tab");

        const seedTab: WorkspaceTab = initialTab
          ? (() => {
              let title = initialTab.title.trim();
              let resourceId = initialTab.resourceId ?? null;
              if (initialTab.kind === "terminal") {
                nextTerminalCounter += 1;
                if (!title) title = `Terminal ${nextTerminalCounter}`;
                if (!resourceId) resourceId = `ws-term-${nextTerminalCounter}`;
              }
              return {
                id: newTabId,
                kind: initialTab.kind,
                title: title || "新标签页",
                providerId: initialTab.providerId ?? null,
                instanceId: initialTab.instanceId ?? null,
                model: initialTab.model ?? null,
                environmentId:
                  initialTab.environmentId ?? initialTab.hostThreadRef?.environmentId ?? null,
                threadId: initialTab.threadId ?? initialTab.hostThreadRef?.threadId ?? null,
                draftId: initialTab.draftId ?? null,
                url: initialTab.url ?? null,
                shell: initialTab.shell ?? null,
                hostThreadRef: initialTab.hostThreadRef ?? null,
                resourceId,
                pinned: initialTab.pinned ?? false,
                createdAt: now,
                lastActiveAt: now,
              };
            })()
          : (() => {
              const sourcePane = state.panes[paneId];
              const sourceTab = sourcePane?.activeTabId ? state.tabs[sourcePane.activeTabId] : null;
              const inheritedProviderId =
                sourceTab &&
                (sourceTab.kind === "thread" ||
                  sourceTab.kind === "draft" ||
                  sourceTab.kind === "agent")
                  ? (sourceTab.providerId ?? null)
                  : null;
              const inheritedInstanceId =
                sourceTab &&
                (sourceTab.kind === "thread" ||
                  sourceTab.kind === "draft" ||
                  sourceTab.kind === "agent")
                  ? (sourceTab.instanceId ?? null)
                  : null;
              return {
                id: newTabId,
                kind: "agent" as const,
                title: inheritedProviderId ? formatAgentBrandName(inheritedProviderId) : "新会话",
                providerId: inheritedProviderId,
                instanceId: inheritedInstanceId,
                model: null,
                environmentId: null,
                threadId: null,
                draftId: null,
                url: null,
                shell: null,
                hostThreadRef: null,
                resourceId: null,
                pinned: false,
                createdAt: now,
                lastActiveAt: now,
              };
            })();

        set((current) => ({
          ...current,
          terminalCounter: nextTerminalCounter,
          layout: nextLayout,
          focusedPaneId: newPaneId,
          tabs: {
            ...current.tabs,
            [newTabId]: seedTab,
          },
          panes: {
            ...current.panes,
            [newPaneId]: {
              id: newPaneId,
              tabIds: [newTabId],
              activeTabId: newTabId,
            },
          },
        }));

        return newPaneId;
      },

      moveTabToNewSplit(tabId, fromPaneId, direction, position = "after") {
        const state = get();
        const fromPane = state.panes[fromPaneId];
        if (!fromPane || !fromPane.tabIds.includes(tabId) || fromPane.tabIds.length < 2) {
          return null;
        }
        if (countLeafPanes(state.layout) >= WORKSPACE_MAX_SPLIT_PANES) {
          return null;
        }
        const newPaneId = nextUid("pane");
        const splitId = nextUid("split");
        const { node: nextLayout, replaced } = splitLeafNode(
          state.layout,
          fromPaneId,
          newPaneId,
          direction,
          splitId,
          0.5,
          position,
        );
        if (!replaced) return null;

        set((current) => {
          const currentFromPane = current.panes[fromPaneId];
          if (!currentFromPane || !currentFromPane.tabIds.includes(tabId)) return current;
          const removedIdx = currentFromPane.tabIds.indexOf(tabId);
          const remainingTabIds = currentFromPane.tabIds.filter((id) => id !== tabId);
          const nextFromActiveId =
            currentFromPane.activeTabId === tabId
              ? (remainingTabIds[Math.min(removedIdx, remainingTabIds.length - 1)] ?? null)
              : currentFromPane.activeTabId;
          const movedTab = current.tabs[tabId];
          const nextTabs =
            movedTab && movedTab.groupId !== undefined
              ? { ...current.tabs, [tabId]: stripTabGroupId(movedTab) }
              : current.tabs;

          return reconcileTabGroupsInState({
            ...current,
            layout: nextLayout,
            tabs: nextTabs,
            focusedPaneId: newPaneId,
            panes: {
              ...current.panes,
              [fromPaneId]: {
                ...currentFromPane,
                tabIds: remainingTabIds,
                activeTabId: nextFromActiveId,
              },
              [newPaneId]: {
                id: newPaneId,
                tabIds: [tabId],
                activeTabId: tabId,
              },
            },
          });
        });
        return newPaneId;
      },

      moveTabToPane(tabId, fromPaneId, toPaneId, insertIndex) {
        if (fromPaneId === toPaneId) return;
        set((current) => {
          const fromPane = current.panes[fromPaneId];
          const toPane = current.panes[toPaneId];
          if (!fromPane || !toPane || !fromPane.tabIds.includes(tabId)) return current;

          const removedIdx = fromPane.tabIds.indexOf(tabId);
          const nextFromIds = fromPane.tabIds.filter((id) => id !== tabId);
          const nextFromActiveId =
            fromPane.activeTabId === tabId
              ? (nextFromIds[Math.min(removedIdx, nextFromIds.length - 1)] ?? null)
              : fromPane.activeTabId;

          const nextToIds = toPane.tabIds.filter((id) => id !== tabId);
          const clampedIndex =
            insertIndex === undefined
              ? nextToIds.length
              : Math.max(0, Math.min(nextToIds.length, insertIndex));
          nextToIds.splice(clampedIndex, 0, tabId);

          const movedTab = current.tabs[tabId];
          const nextTabs =
            movedTab && movedTab.groupId !== undefined
              ? { ...current.tabs, [tabId]: stripTabGroupId(movedTab) }
              : current.tabs;

          const movedState: WorkspaceTabsStateData = {
            ...current,
            tabs: nextTabs,
            focusedPaneId: toPaneId,
            panes: {
              ...current.panes,
              [fromPaneId]: {
                ...fromPane,
                tabIds: nextFromIds,
                activeTabId: nextFromActiveId,
              },
              [toPaneId]: {
                ...toPane,
                tabIds: nextToIds,
                activeTabId: tabId,
              },
            },
          };

          const collapsedState =
            nextFromIds.length === 0 && countLeafPanes(movedState.layout) > 1
              ? collapsePaneInState(movedState, fromPaneId, false)
              : movedState;

          const dedupedState =
            toPaneId === collapsedState.primaryPaneId
              ? pruneDuplicateDraftTabsInState(collapsedState, {
                  lookup: getSafeLiveComposerDraftStateLookup(),
                  keepTabId: tabId,
                })
              : collapsedState;

          return reconcileTabGroupsInState(dedupedState);
        });
      },

      dropItemIntoPane(payload, targetPaneId, zone, options) {
        const initial = get();
        if (!initial.panes[targetPaneId]) {
          if (initial.activeDrag !== null) {
            set({ activeDrag: null });
          }
          return null;
        }

        if (payload.kind === "pane-tab") {
          const fromPane = initial.panes[payload.fromPaneId];
          if (!fromPane || !fromPane.tabIds.includes(payload.tabId)) {
            if (initial.activeDrag !== null) {
              set({ activeDrag: null });
            }
            return null;
          }

          if (zone === "center") {
            if (payload.fromPaneId === targetPaneId) {
              initial.activateTab(targetPaneId, payload.tabId);
            } else {
              initial.moveTabToPane(payload.tabId, payload.fromPaneId, targetPaneId);
            }
            set({ activeDrag: null });
            return { paneId: targetPaneId, tabId: payload.tabId };
          }

          // Cannot split a pane with its own sole tab.
          if (payload.fromPaneId === targetPaneId && fromPane.tabIds.length < 2) {
            initial.activateTab(targetPaneId, payload.tabId);
            set({ activeDrag: null });
            return { paneId: targetPaneId, tabId: payload.tabId };
          }

          const willCollapseSource =
            payload.fromPaneId !== targetPaneId && fromPane.tabIds.length === 1;
          if (countLeafPanes(initial.layout) >= WORKSPACE_MAX_SPLIT_PANES && !willCollapseSource) {
            if (payload.fromPaneId !== targetPaneId) {
              initial.moveTabToPane(payload.tabId, payload.fromPaneId, targetPaneId);
            } else {
              initial.activateTab(targetPaneId, payload.tabId);
            }
            set({ activeDrag: null });
            return { paneId: targetPaneId, tabId: payload.tabId };
          }

          const { direction, position } = resolveSplitPlacementFromZone(zone);
          const newPaneId = nextUid("pane");
          const splitId = nextUid("split");
          let succeeded = false;

          set((current) => {
            const currentFromPane = current.panes[payload.fromPaneId];
            if (
              !currentFromPane ||
              !currentFromPane.tabIds.includes(payload.tabId) ||
              !current.panes[targetPaneId]
            ) {
              return { ...current, activeDrag: null };
            }

            const { node: splitLayout, replaced } = splitLeafNode(
              current.layout,
              targetPaneId,
              newPaneId,
              direction,
              splitId,
              0.5,
              position,
            );
            if (!replaced) {
              return { ...current, activeDrag: null };
            }

            const removedIdx = currentFromPane.tabIds.indexOf(payload.tabId);
            const remainingFromIds = currentFromPane.tabIds.filter((id) => id !== payload.tabId);
            const nextFromActiveId =
              currentFromPane.activeTabId === payload.tabId
                ? (remainingFromIds[Math.min(removedIdx, remainingFromIds.length - 1)] ?? null)
                : currentFromPane.activeTabId;

            const movedTab = current.tabs[payload.tabId];
            const nextTabs =
              movedTab && movedTab.groupId !== undefined
                ? { ...current.tabs, [payload.tabId]: stripTabGroupId(movedTab) }
                : current.tabs;

            const nextState: WorkspaceTabsStateData = {
              layout: splitLayout,
              tabs: nextTabs,
              tabGroups: current.tabGroups ?? {},
              focusedPaneId: newPaneId,
              primaryPaneId: current.primaryPaneId,
              terminalCounter: current.terminalCounter,
              panes: {
                ...current.panes,
                [payload.fromPaneId]: {
                  ...currentFromPane,
                  tabIds: remainingFromIds,
                  activeTabId: nextFromActiveId,
                },
                [newPaneId]: {
                  id: newPaneId,
                  tabIds: [payload.tabId],
                  activeTabId: payload.tabId,
                },
              },
            };

            succeeded = true;
            const collapsedData =
              remainingFromIds.length === 0 && countLeafPanes(nextState.layout) > 1
                ? collapsePaneInState(nextState, payload.fromPaneId, false)
                : nextState;
            const finalData = reconcileTabGroupsInState(collapsedData);
            return {
              ...current,
              ...finalData,
              activeDrag: null,
            };
          });

          return succeeded ? { paneId: newPaneId, tabId: payload.tabId } : null;
        }

        if (payload.kind === "pane-tab-group") {
          const group = (initial.tabGroups ?? {})[payload.groupId];
          const fromPane = initial.panes[payload.fromPaneId];
          const groupMemberIds = fromPane
            ? fromPane.tabIds.filter((id) => initial.tabs[id]?.groupId === payload.groupId)
            : [];
          if (!group || !fromPane || groupMemberIds.length === 0) {
            if (initial.activeDrag !== null) {
              set({ activeDrag: null });
            }
            return null;
          }

          const preferredActiveTabId =
            fromPane.activeTabId && groupMemberIds.includes(fromPane.activeTabId)
              ? fromPane.activeTabId
              : groupMemberIds[0]!;

          if (zone === "center") {
            if (payload.fromPaneId === targetPaneId) {
              initial.activateTab(targetPaneId, preferredActiveTabId);
            } else {
              initial.moveTabGroupToPane(payload.groupId, payload.fromPaneId, targetPaneId);
            }
            set({ activeDrag: null });
            return { paneId: targetPaneId, tabId: preferredActiveTabId };
          }

          if (
            payload.fromPaneId === targetPaneId &&
            groupMemberIds.length >= fromPane.tabIds.length
          ) {
            initial.activateTab(targetPaneId, preferredActiveTabId);
            set({ activeDrag: null });
            return { paneId: targetPaneId, tabId: preferredActiveTabId };
          }

          const willCollapseSource =
            payload.fromPaneId !== targetPaneId && groupMemberIds.length >= fromPane.tabIds.length;
          if (countLeafPanes(initial.layout) >= WORKSPACE_MAX_SPLIT_PANES && !willCollapseSource) {
            if (payload.fromPaneId !== targetPaneId) {
              initial.moveTabGroupToPane(payload.groupId, payload.fromPaneId, targetPaneId);
            } else {
              initial.activateTab(targetPaneId, preferredActiveTabId);
            }
            set({ activeDrag: null });
            return { paneId: targetPaneId, tabId: preferredActiveTabId };
          }

          const { direction, position } = resolveSplitPlacementFromZone(zone);
          const newPaneId = nextUid("pane");
          const splitId = nextUid("split");
          let succeeded = false;

          set((current) => {
            const currentFromPane = current.panes[payload.fromPaneId];
            if (!currentFromPane || !current.panes[targetPaneId]) {
              return { ...current, activeDrag: null };
            }
            const currentMemberIds = currentFromPane.tabIds.filter(
              (id) => current.tabs[id]?.groupId === payload.groupId,
            );
            if (currentMemberIds.length === 0) {
              return { ...current, activeDrag: null };
            }

            const { node: splitLayout, replaced } = splitLeafNode(
              current.layout,
              targetPaneId,
              newPaneId,
              direction,
              splitId,
              0.5,
              position,
            );
            if (!replaced) {
              return { ...current, activeDrag: null };
            }

            const memberSet = new Set(currentMemberIds);
            const firstRemovedIdx = currentFromPane.tabIds.findIndex((id) => memberSet.has(id));
            const remainingFromIds = currentFromPane.tabIds.filter((id) => !memberSet.has(id));
            const nextFromActiveId =
              currentFromPane.activeTabId && memberSet.has(currentFromPane.activeTabId)
                ? (remainingFromIds[Math.min(firstRemovedIdx, remainingFromIds.length - 1)] ?? null)
                : currentFromPane.activeTabId;
            const nextNewActiveId =
              currentFromPane.activeTabId && memberSet.has(currentFromPane.activeTabId)
                ? currentFromPane.activeTabId
                : currentMemberIds[0]!;

            const nextState: WorkspaceTabsStateData = {
              layout: splitLayout,
              tabs: current.tabs,
              tabGroups: current.tabGroups ?? {},
              focusedPaneId: newPaneId,
              primaryPaneId: current.primaryPaneId,
              terminalCounter: current.terminalCounter,
              panes: {
                ...current.panes,
                [payload.fromPaneId]: {
                  ...currentFromPane,
                  tabIds: remainingFromIds,
                  activeTabId: nextFromActiveId,
                },
                [newPaneId]: {
                  id: newPaneId,
                  tabIds: currentMemberIds,
                  activeTabId: nextNewActiveId,
                },
              },
            };

            succeeded = true;
            const collapsedData =
              remainingFromIds.length === 0 && countLeafPanes(nextState.layout) > 1
                ? collapsePaneInState(nextState, payload.fromPaneId, false)
                : nextState;
            const finalData = reconcileTabGroupsInState(collapsedData);
            return {
              ...current,
              ...finalData,
              activeDrag: null,
            };
          });

          return succeeded ? { paneId: newPaneId, tabId: preferredActiveTabId } : null;
        }

        const openInput = buildOpenTabInputFromSplitPayload(
          payload,
          options?.fallbackHostThreadRef,
        );

        // Center merge or at max split panes -> open/focus inside targetPaneId without stealing another pane.
        if (zone === "center" || countLeafPanes(initial.layout) >= WORKSPACE_MAX_SPLIT_PANES) {
          const targetPane = initial.panes[targetPaneId]!;
          const dedupeKey = workspaceTabDedupeKey(openInput);
          if (dedupeKey) {
            for (const existingTabId of targetPane.tabIds) {
              const candidate = initial.tabs[existingTabId];
              if (candidate && workspaceTabDedupeKey(candidate) === dedupeKey) {
                initial.activateTab(targetPaneId, existingTabId);
                set({ activeDrag: null });
                return { paneId: targetPaneId, tabId: existingTabId };
              }
            }
          }
          const createdTabId = initial.openTab(
            { ...openInput, reuseExisting: false },
            targetPaneId,
          );
          set({ activeDrag: null });
          return { paneId: targetPaneId, tabId: createdTabId };
        }

        const { direction, position } = resolveSplitPlacementFromZone(zone);
        const newPaneId = initial.splitPane(targetPaneId, direction, openInput, position);
        set({ activeDrag: null });
        if (!newPaneId) return null;
        const createdTabId = get().panes[newPaneId]?.activeTabId;
        return createdTabId ? { paneId: newPaneId, tabId: createdTabId } : null;
      },

      reorderTab(paneId, tabId, targetIndex) {
        set((current) => {
          const pane = current.panes[paneId];
          if (!pane) return current;
          const fromIndex = pane.tabIds.indexOf(tabId);
          if (fromIndex === -1) return current;
          const clampedTarget = Math.max(0, Math.min(pane.tabIds.length - 1, targetIndex));
          if (fromIndex === clampedTarget) return current;
          const nextIds = [...pane.tabIds];
          const [moved] = nextIds.splice(fromIndex, 1);
          nextIds.splice(clampedTarget, 0, moved!);

          const movedTab = current.tabs[tabId];
          let nextTabs = current.tabs;
          if (movedTab?.groupId && current.tabGroups?.[movedTab.groupId]) {
            const otherMemberExists = nextIds.some(
              (id, idx) => idx !== clampedTarget && current.tabs[id]?.groupId === movedTab.groupId,
            );
            if (otherMemberExists) {
              const leftNeighbor =
                clampedTarget > 0 ? current.tabs[nextIds[clampedTarget - 1]!] : null;
              const rightNeighbor =
                clampedTarget + 1 < nextIds.length
                  ? current.tabs[nextIds[clampedTarget + 1]!]
                  : null;
              const stillAdjacentToGroup =
                leftNeighbor?.groupId === movedTab.groupId ||
                rightNeighbor?.groupId === movedTab.groupId;
              if (!stillAdjacentToGroup) {
                nextTabs = { ...current.tabs, [tabId]: stripTabGroupId(movedTab) };
              }
            }
          }

          return reconcileTabGroupsInState({
            ...current,
            tabs: nextTabs,
            panes: {
              ...current.panes,
              [paneId]: {
                ...pane,
                tabIds: nextIds,
              },
            },
          });
        });
      },

      createTabGroup(paneId, tabIds, options) {
        let createdGroupId: string | null = null;
        const now = Date.now();
        set((current) => {
          const pane = current.panes[paneId];
          if (!pane) return current;
          const seen = new Set<string>();
          const memberIds: string[] = [];
          for (const tabId of tabIds) {
            if (seen.has(tabId)) continue;
            if (!pane.tabIds.includes(tabId) || !current.tabs[tabId]) continue;
            seen.add(tabId);
            memberIds.push(tabId);
          }
          if (memberIds.length === 0) return current;

          const groupId = nextUid("tabgrp");
          createdGroupId = groupId;
          const existingGroups = current.tabGroups ?? {};
          const color =
            options?.color && isWorkspaceTabGroupColor(options.color)
              ? options.color
              : pickNextTabGroupColor(existingGroups);
          const group: WorkspaceTabGroup = {
            id: groupId,
            title: typeof options?.title === "string" ? options.title.trim() : "",
            color,
            collapsed: Boolean(options?.collapsed),
            createdAt: now,
          };

          const memberSet = new Set(memberIds);
          const anchorTabId = memberIds[0]!;
          const anchorIdx = pane.tabIds.indexOf(anchorTabId);
          const prefixNonMembersBeforeAnchor = pane.tabIds
            .slice(0, anchorIdx)
            .filter((id) => !memberSet.has(id)).length;
          const remainingIds = pane.tabIds.filter((id) => !memberSet.has(id));
          remainingIds.splice(prefixNonMembersBeforeAnchor, 0, ...memberIds);

          const nextTabs: Record<string, WorkspaceTab> = { ...current.tabs };
          for (const memberId of memberIds) {
            const tab = nextTabs[memberId];
            if (tab) {
              nextTabs[memberId] = { ...tab, groupId };
            }
          }

          return reconcileTabGroupsInState({
            ...current,
            tabs: nextTabs,
            tabGroups: {
              ...existingGroups,
              [groupId]: group,
            },
            panes: {
              ...current.panes,
              [paneId]: {
                ...pane,
                tabIds: remainingIds,
              },
            },
          });
        });
        return createdGroupId;
      },

      updateTabGroup(groupId, patch) {
        set((current) => {
          const existing = (current.tabGroups ?? {})[groupId];
          if (!existing) return current;
          const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
          const nextColor =
            patch.color !== undefined && isWorkspaceTabGroupColor(patch.color)
              ? patch.color
              : existing.color;
          const nextCollapsed =
            patch.collapsed !== undefined ? Boolean(patch.collapsed) : existing.collapsed;
          if (
            nextTitle === existing.title &&
            nextColor === existing.color &&
            nextCollapsed === existing.collapsed
          ) {
            return current;
          }
          return {
            ...current,
            tabGroups: {
              ...current.tabGroups,
              [groupId]: {
                ...existing,
                title: nextTitle,
                color: nextColor,
                collapsed: nextCollapsed,
              },
            },
          };
        });
      },

      toggleTabGroupCollapsed(groupId) {
        set((current) => {
          const existing = (current.tabGroups ?? {})[groupId];
          if (!existing) return current;
          return {
            ...current,
            tabGroups: {
              ...current.tabGroups,
              [groupId]: {
                ...existing,
                collapsed: !existing.collapsed,
              },
            },
          };
        });
      },

      addTabToGroup(tabId, groupId, insertIndex) {
        set((current) => {
          const group = (current.tabGroups ?? {})[groupId];
          const tab = current.tabs[tabId];
          const fromPaneId = findTabPaneId(current.panes, tabId);
          if (!group || !tab || !fromPaneId) return current;

          const ownerPaneId = findGroupOwnerPaneId(current, groupId) ?? fromPaneId;
          const fromPane = current.panes[fromPaneId];
          const targetPane = current.panes[ownerPaneId];
          if (!fromPane || !targetPane) return current;

          const nextTabs: Record<string, WorkspaceTab> = {
            ...current.tabs,
            [tabId]: { ...tab, groupId },
          };
          const nextPanes: Record<string, WorkspacePane> = { ...current.panes };

          if (fromPaneId !== ownerPaneId) {
            const removedIdx = fromPane.tabIds.indexOf(tabId);
            const nextFromIds = fromPane.tabIds.filter((id) => id !== tabId);
            const nextFromActive =
              fromPane.activeTabId === tabId
                ? (nextFromIds[Math.min(removedIdx, nextFromIds.length - 1)] ?? null)
                : fromPane.activeTabId;
            nextPanes[fromPaneId] = {
              ...fromPane,
              tabIds: nextFromIds,
              activeTabId: nextFromActive,
            };
          }

          const baseTargetIds = (nextPanes[ownerPaneId] ?? targetPane).tabIds.filter(
            (id) => id !== tabId,
          );
          const groupIndices: number[] = [];
          for (let i = 0; i < baseTargetIds.length; i += 1) {
            if (nextTabs[baseTargetIds[i]!]?.groupId === groupId) {
              groupIndices.push(i);
            }
          }

          let absoluteInsertIndex: number;
          if (groupIndices.length === 0) {
            absoluteInsertIndex =
              insertIndex === undefined
                ? baseTargetIds.length
                : Math.max(0, Math.min(baseTargetIds.length, insertIndex));
          } else {
            const groupStart = groupIndices[0]!;
            const localOffset =
              insertIndex === undefined
                ? groupIndices.length
                : Math.max(0, Math.min(groupIndices.length, insertIndex));
            absoluteInsertIndex = groupStart + localOffset;
          }
          baseTargetIds.splice(absoluteInsertIndex, 0, tabId);

          const latestTargetPane = nextPanes[ownerPaneId] ?? targetPane;
          nextPanes[ownerPaneId] = {
            ...latestTargetPane,
            tabIds: baseTargetIds,
            activeTabId:
              fromPaneId !== ownerPaneId ? tabId : (latestTargetPane.activeTabId ?? tabId),
          };

          let nextState: WorkspaceTabsStateData = {
            ...current,
            tabs: nextTabs,
            panes: nextPanes,
            focusedPaneId: ownerPaneId,
          };
          if (
            fromPaneId !== ownerPaneId &&
            (nextPanes[fromPaneId]?.tabIds.length ?? 0) === 0 &&
            countLeafPanes(nextState.layout) > 1
          ) {
            nextState = collapsePaneInState(nextState, fromPaneId, false);
          }

          return reconcileTabGroupsInState(nextState);
        });
      },

      removeTabFromGroup(tabId) {
        set((current) => {
          const tab = current.tabs[tabId];
          if (!tab || !tab.groupId) return current;
          const groupId = tab.groupId;
          const paneId = findTabPaneId(current.panes, tabId);
          const nextTabs: Record<string, WorkspaceTab> = {
            ...current.tabs,
            [tabId]: stripTabGroupId(tab),
          };

          if (!paneId || !current.panes[paneId]) {
            return reconcileTabGroupsInState({ ...current, tabs: nextTabs });
          }

          const pane = current.panes[paneId]!;
          const remainingGroupMembers = pane.tabIds.filter(
            (id) => id !== tabId && nextTabs[id]?.groupId === groupId,
          );
          if (remainingGroupMembers.length === 0) {
            return reconcileTabGroupsInState({ ...current, tabs: nextTabs });
          }

          const withoutTab = pane.tabIds.filter((id) => id !== tabId);
          const firstGroupIdx = withoutTab.findIndex((id) => nextTabs[id]?.groupId === groupId);
          const lastGroupIdx = withoutTab.reduce(
            (acc, id, idx) => (nextTabs[id]?.groupId === groupId ? idx : acc),
            -1,
          );
          const origIdx = pane.tabIds.indexOf(tabId);
          const groupEndOrig = pane.tabIds.reduce(
            (acc, id, idx) => (id === tabId || nextTabs[id]?.groupId === groupId ? idx : acc),
            -1,
          );
          const insertIdx =
            origIdx < groupEndOrig &&
            origIdx ===
              pane.tabIds.findIndex((id) => id === tabId || nextTabs[id]?.groupId === groupId)
              ? firstGroupIdx
              : lastGroupIdx + 1;
          withoutTab.splice(Math.max(0, insertIdx), 0, tabId);

          return reconcileTabGroupsInState({
            ...current,
            tabs: nextTabs,
            panes: {
              ...current.panes,
              [paneId]: {
                ...pane,
                tabIds: withoutTab,
              },
            },
          });
        });
      },

      ungroupTabGroup(groupId) {
        set((current) => {
          const existingGroups = current.tabGroups ?? {};
          if (!existingGroups[groupId]) return current;
          const nextTabs: Record<string, WorkspaceTab> = { ...current.tabs };
          for (const [id, tab] of Object.entries(current.tabs)) {
            if (tab.groupId === groupId) {
              nextTabs[id] = stripTabGroupId(tab);
            }
          }
          const nextGroups = { ...existingGroups };
          delete nextGroups[groupId];
          return {
            ...current,
            tabs: nextTabs,
            tabGroups: nextGroups,
          };
        });
      },

      closeTabGroup(groupId) {
        set((current) => {
          const existingGroups = current.tabGroups ?? {};
          const closingSet = new Set<string>();
          for (const [id, tab] of Object.entries(current.tabs)) {
            if (tab.groupId === groupId) {
              closingSet.add(id);
            }
          }
          if (closingSet.size === 0 && !existingGroups[groupId]) {
            return current;
          }

          const nextTabs: Record<string, WorkspaceTab> = { ...current.tabs };
          for (const id of closingSet) {
            delete nextTabs[id];
          }
          const nextGroups = { ...existingGroups };
          delete nextGroups[groupId];

          const nextPanes: Record<string, WorkspacePane> = { ...current.panes };
          const emptiedPaneIds: string[] = [];
          for (const [paneId, pane] of Object.entries(current.panes)) {
            if (!pane.tabIds.some((id) => closingSet.has(id))) continue;
            const activeIdx = pane.activeTabId ? pane.tabIds.indexOf(pane.activeTabId) : -1;
            const nextTabIds = pane.tabIds.filter((id) => !closingSet.has(id));
            const nextActiveTabId =
              pane.activeTabId && closingSet.has(pane.activeTabId)
                ? activeIdx >= 0
                  ? (nextTabIds[Math.min(activeIdx, nextTabIds.length - 1)] ?? null)
                  : (nextTabIds[0] ?? null)
                : pane.activeTabId;
            nextPanes[paneId] = {
              ...pane,
              tabIds: nextTabIds,
              activeTabId: nextActiveTabId,
            };
            if (nextTabIds.length === 0) {
              emptiedPaneIds.push(paneId);
            }
          }

          let updatedState: WorkspaceTabsStateData = {
            ...current,
            tabs: nextTabs,
            tabGroups: nextGroups,
            panes: nextPanes,
          };
          for (const paneId of emptiedPaneIds) {
            if (countLeafPanes(updatedState.layout) > 1) {
              updatedState = collapsePaneInState(updatedState, paneId, false);
            }
          }
          return reconcileTabGroupsInState(updatedState);
        });
      },

      reorderTabGroup(paneId, groupId, targetIndex) {
        set((current) => {
          const pane = current.panes[paneId];
          if (!pane || !(current.tabGroups ?? {})[groupId]) return current;

          const groupIndices: number[] = [];
          const memberIds: string[] = [];
          for (let i = 0; i < pane.tabIds.length; i += 1) {
            const tabId = pane.tabIds[i]!;
            if (current.tabs[tabId]?.groupId === groupId) {
              groupIndices.push(i);
              memberIds.push(tabId);
            }
          }
          if (memberIds.length === 0) return current;

          const groupStart = groupIndices[0]!;
          const groupEnd = groupIndices[groupIndices.length - 1]!;
          const clampedTarget = Math.max(0, Math.min(pane.tabIds.length - 1, targetIndex));
          if (clampedTarget >= groupStart && clampedTarget <= groupEnd) {
            return current;
          }

          const memberSet = new Set(memberIds);
          const remainingIds = pane.tabIds.filter((id) => !memberSet.has(id));
          const insertAt =
            clampedTarget > groupEnd
              ? Math.max(0, Math.min(remainingIds.length, clampedTarget - (memberIds.length - 1)))
              : Math.max(0, Math.min(remainingIds.length, clampedTarget));
          remainingIds.splice(insertAt, 0, ...memberIds);

          return reconcileTabGroupsInState({
            ...current,
            panes: {
              ...current.panes,
              [paneId]: {
                ...pane,
                tabIds: remainingIds,
              },
            },
          });
        });
      },

      openTabInGroup(groupId, input, requestedPaneId) {
        const now = Date.now();
        const draftLookup = getSafeLiveComposerDraftStateLookup();
        let resultTabId = "";

        set((current) => {
          const group = (current.tabGroups ?? {})[groupId];
          if (!group) return current;
          const ownerPaneId = findGroupOwnerPaneId(current, groupId);
          const resolvedPaneId =
            ownerPaneId ??
            (requestedPaneId && current.panes[requestedPaneId]
              ? requestedPaneId
              : current.panes[current.focusedPaneId]
                ? current.focusedPaneId
                : findFirstLeafPaneId(current.layout));
          const pane = current.panes[resolvedPaneId];
          if (!pane) return current;

          if (input.reuseExisting) {
            const existing = findMatchingTabInState(current, input, resolvedPaneId);
            if (existing && existing.paneId === resolvedPaneId) {
              resultTabId = existing.tab.id;
              const withoutExisting = pane.tabIds.filter((id) => id !== existing.tab.id);
              const lastGroupIdx = withoutExisting.reduce(
                (acc, id, idx) => (current.tabs[id]?.groupId === groupId ? idx : acc),
                -1,
              );
              const insertIdx = lastGroupIdx >= 0 ? lastGroupIdx + 1 : withoutExisting.length;
              withoutExisting.splice(insertIdx, 0, existing.tab.id);
              return reconcileTabGroupsInState({
                ...current,
                focusedPaneId: resolvedPaneId,
                tabs: {
                  ...current.tabs,
                  [existing.tab.id]: {
                    ...existing.tab,
                    groupId,
                    lastActiveAt: now,
                  },
                },
                panes: {
                  ...current.panes,
                  [resolvedPaneId]: {
                    ...pane,
                    tabIds: withoutExisting,
                    activeTabId: existing.tab.id,
                  },
                },
              });
            }
          }

          const { tab, nextTerminalCounter } = buildWorkspaceTabFromInput(input, {
            now,
            terminalCounter: current.terminalCounter,
            draftLookup,
            groupId,
          });
          resultTabId = tab.id;

          const lastGroupIdx = pane.tabIds.reduce(
            (acc, id, idx) => (current.tabs[id]?.groupId === groupId ? idx : acc),
            -1,
          );
          const nextTabIds = [...pane.tabIds];
          const insertIdx = lastGroupIdx >= 0 ? lastGroupIdx + 1 : nextTabIds.length;
          nextTabIds.splice(insertIdx, 0, tab.id);

          return reconcileTabGroupsInState({
            ...current,
            terminalCounter: nextTerminalCounter,
            focusedPaneId: resolvedPaneId,
            tabs: {
              ...current.tabs,
              [tab.id]: tab,
            },
            panes: {
              ...current.panes,
              [resolvedPaneId]: {
                ...pane,
                tabIds: nextTabIds,
                activeTabId: tab.id,
              },
            },
          });
        });

        return resultTabId;
      },

      moveTabGroupToPane(groupId, fromPaneId, toPaneId, insertIndex) {
        if (fromPaneId === toPaneId) {
          if (insertIndex !== undefined) {
            get().reorderTabGroup(fromPaneId, groupId, insertIndex);
          }
          return;
        }
        set((current) => {
          const group = (current.tabGroups ?? {})[groupId];
          const fromPane = current.panes[fromPaneId];
          const toPane = current.panes[toPaneId];
          if (!group || !fromPane || !toPane) return current;

          const memberIds = fromPane.tabIds.filter((id) => current.tabs[id]?.groupId === groupId);
          if (memberIds.length === 0) return current;
          const memberSet = new Set(memberIds);

          const firstRemovedIdx = fromPane.tabIds.findIndex((id) => memberSet.has(id));
          const nextFromIds = fromPane.tabIds.filter((id) => !memberSet.has(id));
          const nextFromActiveId =
            fromPane.activeTabId && memberSet.has(fromPane.activeTabId)
              ? (nextFromIds[Math.min(firstRemovedIdx, nextFromIds.length - 1)] ?? null)
              : fromPane.activeTabId;

          const nextToIds = toPane.tabIds.filter((id) => !memberSet.has(id));
          const clampedIndex =
            insertIndex === undefined
              ? nextToIds.length
              : Math.max(0, Math.min(nextToIds.length, insertIndex));
          nextToIds.splice(clampedIndex, 0, ...memberIds);

          const nextToActiveId =
            fromPane.activeTabId && memberSet.has(fromPane.activeTabId)
              ? fromPane.activeTabId
              : memberIds[0]!;

          const movedState: WorkspaceTabsStateData = {
            ...current,
            focusedPaneId: toPaneId,
            panes: {
              ...current.panes,
              [fromPaneId]: {
                ...fromPane,
                tabIds: nextFromIds,
                activeTabId: nextFromActiveId,
              },
              [toPaneId]: {
                ...toPane,
                tabIds: nextToIds,
                activeTabId: nextToActiveId,
              },
            },
          };

          const collapsedState =
            nextFromIds.length === 0 && countLeafPanes(movedState.layout) > 1
              ? collapsePaneInState(movedState, fromPaneId, false)
              : movedState;

          return reconcileTabGroupsInState(collapsedState);
        });
      },

      moveTabGroupToNewSplit(groupId, fromPaneId, direction, position = "after") {
        const state = get();
        const group = (state.tabGroups ?? {})[groupId];
        const fromPane = state.panes[fromPaneId];
        if (!group || !fromPane) return null;
        const memberIds = fromPane.tabIds.filter((id) => state.tabs[id]?.groupId === groupId);
        if (memberIds.length === 0 || fromPane.tabIds.length - memberIds.length < 1) {
          return null;
        }
        if (countLeafPanes(state.layout) >= WORKSPACE_MAX_SPLIT_PANES) {
          return null;
        }

        const newPaneId = nextUid("pane");
        const splitId = nextUid("split");
        const { node: nextLayout, replaced } = splitLeafNode(
          state.layout,
          fromPaneId,
          newPaneId,
          direction,
          splitId,
          0.5,
          position,
        );
        if (!replaced) return null;

        set((current) => {
          const currentFromPane = current.panes[fromPaneId];
          if (!currentFromPane) return current;
          const currentMembers = currentFromPane.tabIds.filter(
            (id) => current.tabs[id]?.groupId === groupId,
          );
          if (currentMembers.length === 0) return current;
          const memberSet = new Set(currentMembers);
          const firstRemovedIdx = currentFromPane.tabIds.findIndex((id) => memberSet.has(id));
          const remainingFromIds = currentFromPane.tabIds.filter((id) => !memberSet.has(id));
          const nextFromActiveId =
            currentFromPane.activeTabId && memberSet.has(currentFromPane.activeTabId)
              ? (remainingFromIds[Math.min(firstRemovedIdx, remainingFromIds.length - 1)] ?? null)
              : currentFromPane.activeTabId;
          const nextNewActiveId =
            currentFromPane.activeTabId && memberSet.has(currentFromPane.activeTabId)
              ? currentFromPane.activeTabId
              : currentMembers[0]!;

          return reconcileTabGroupsInState({
            ...current,
            layout: nextLayout,
            focusedPaneId: newPaneId,
            panes: {
              ...current.panes,
              [fromPaneId]: {
                ...currentFromPane,
                tabIds: remainingFromIds,
                activeTabId: nextFromActiveId,
              },
              [newPaneId]: {
                id: newPaneId,
                tabIds: currentMembers,
                activeTabId: nextNewActiveId,
              },
            },
          });
        });

        return newPaneId;
      },

      closePane(paneId, options) {
        const mergeTabs = options?.mergeTabs ?? true;
        set((current) => collapsePaneInState(current, paneId, mergeTabs));
      },

      closeThreadsAndPanes(input) {
        const includePinned = input.includePinned ?? true;
        const threadKeySet = new Set((input.threadRefs ?? []).map((ref) => scopedThreadKey(ref)));
        const requestedPaneIds = input.paneIds ?? [];
        const keepPaneId = input.keepPaneId ?? null;
        const closedIds: string[] = [];

        set((current) => {
          const closingTabIds = new Set<string>();
          if (threadKeySet.size > 0) {
            for (const pane of Object.values(current.panes)) {
              for (const tabId of pane.tabIds) {
                const tab = current.tabs[tabId];
                if (!tab || tab.kind !== "thread" || !tab.environmentId || !tab.threadId) {
                  continue;
                }
                if (tab.pinned === true && !includePinned) continue;
                const key = scopedThreadKey({
                  environmentId: tab.environmentId,
                  threadId: tab.threadId,
                });
                if (threadKeySet.has(key)) {
                  closingTabIds.add(tabId);
                  closedIds.push(tabId);
                }
              }
            }
          }

          let updatedState: WorkspaceTabsStateData = current;
          const emptiedPaneIds: string[] = [];

          if (closingTabIds.size > 0) {
            const nextTabs: Record<string, WorkspaceTab> = { ...current.tabs };
            for (const tabId of closingTabIds) {
              delete nextTabs[tabId];
            }
            const nextPanes: Record<string, WorkspacePane> = { ...current.panes };
            for (const [paneId, pane] of Object.entries(current.panes)) {
              if (!pane.tabIds.some((id) => closingTabIds.has(id))) continue;
              const activeIdx = pane.activeTabId ? pane.tabIds.indexOf(pane.activeTabId) : -1;
              const nextTabIds = pane.tabIds.filter((id) => !closingTabIds.has(id));
              const nextActiveTabId =
                pane.activeTabId && closingTabIds.has(pane.activeTabId)
                  ? activeIdx >= 0
                    ? (nextTabIds[Math.min(activeIdx, nextTabIds.length - 1)] ?? null)
                    : (nextTabIds[0] ?? null)
                  : pane.activeTabId;
              nextPanes[paneId] = {
                ...pane,
                tabIds: nextTabIds,
                activeTabId: nextActiveTabId,
              };
              if (nextTabIds.length === 0) {
                emptiedPaneIds.push(paneId);
              }
            }
            updatedState = {
              ...current,
              tabs: nextTabs,
              panes: nextPanes,
            };
          }

          const panesToCollapse = new Set<string>();
          for (const paneId of emptiedPaneIds) {
            if (paneId !== keepPaneId) panesToCollapse.add(paneId);
          }
          for (const paneId of requestedPaneIds) {
            if (paneId !== keepPaneId) panesToCollapse.add(paneId);
          }

          for (const paneId of panesToCollapse) {
            if (updatedState.panes[paneId] && countLeafPanes(updatedState.layout) > 1) {
              updatedState = collapsePaneInState(updatedState, paneId, false);
            }
          }

          if (updatedState === current) {
            return current;
          }
          return reconcileTabGroupsInState(updatedState);
        });

        return closedIds;
      },

      setSplitRatio(splitId, ratio) {
        set((current) => {
          const nextLayout = updateSplitRatioInTree(current.layout, splitId, ratio);
          return nextLayout === current.layout ? current : { ...current, layout: nextLayout };
        });
      },

      resetSplitRatio(splitId) {
        set((current) => {
          const nextLayout = updateSplitRatioInTree(current.layout, splitId, 0.5);
          return nextLayout === current.layout ? current : { ...current, layout: nextLayout };
        });
      },

      updateTab(tabId, patch) {
        set((current) => {
          const existing = current.tabs[tabId];
          if (!existing) return current;
          return {
            ...current,
            tabs: {
              ...current.tabs,
              [tabId]: {
                ...existing,
                ...patch,
              },
            },
          };
        });
      },

      updateTabsBatch(patches) {
        if (patches.length === 0) return;
        set((current) => {
          let nextTabs: Record<string, WorkspaceTab> | null = null;
          for (const entry of patches) {
            const existing = (nextTabs ?? current.tabs)[entry.tabId];
            if (!existing) continue;
            if (nextTabs === null) {
              nextTabs = { ...current.tabs };
            }
            nextTabs[entry.tabId] = {
              ...existing,
              ...entry.patch,
            };
          }
          return nextTabs === null ? current : { ...current, tabs: nextTabs };
        });
      },

      purgeEphemeralDraftTabs(options) {
        const lookup =
          options?.lookup !== undefined ? options.lookup : getSafeLiveComposerDraftStateLookup();
        let removedTabIds: ReadonlyArray<string> = [];
        set((current) => {
          const result = purgeEphemeralDraftTabsInState(current, {
            ...options,
            lookup,
          });
          removedTabIds = result.removedTabIds;
          return result.state;
        });
        return removedTabIds;
      },

      closeThreadTabs(threadRef, options) {
        const includePinned = options?.includePinned ?? false;
        const activateFallback = options?.activateFallback ?? true;
        const closedIds: string[] = [];
        set((current) => {
          const closingSet = new Set<string>();
          for (const pane of Object.values(current.panes)) {
            for (const tabId of pane.tabIds) {
              const tab = current.tabs[tabId];
              if (
                !tab ||
                tab.kind !== "thread" ||
                tab.environmentId !== threadRef.environmentId ||
                tab.threadId !== threadRef.threadId
              ) {
                continue;
              }
              if (tab.pinned === true && !includePinned) {
                continue;
              }
              closingSet.add(tabId);
              closedIds.push(tabId);
            }
          }
          if (closingSet.size === 0) {
            return current;
          }
          const nextTabs: Record<string, WorkspaceTab> = { ...current.tabs };
          for (const tabId of closingSet) {
            delete nextTabs[tabId];
          }
          const nextPanes: Record<string, WorkspacePane> = { ...current.panes };
          const emptiedPaneIds: string[] = [];
          for (const [paneId, pane] of Object.entries(current.panes)) {
            if (!pane.tabIds.some((id) => closingSet.has(id))) {
              continue;
            }
            const activeIdx = pane.activeTabId ? pane.tabIds.indexOf(pane.activeTabId) : -1;
            const nextTabIds = pane.tabIds.filter((id) => !closingSet.has(id));
            const nextActiveTabId =
              pane.activeTabId && closingSet.has(pane.activeTabId)
                ? !activateFallback
                  ? null
                  : activeIdx >= 0
                    ? (nextTabIds[Math.min(activeIdx, nextTabIds.length - 1)] ?? null)
                    : (nextTabIds[0] ?? null)
                : pane.activeTabId;
            nextPanes[paneId] = {
              ...pane,
              tabIds: nextTabIds,
              activeTabId: nextActiveTabId,
            };
            if (nextTabIds.length === 0) {
              emptiedPaneIds.push(paneId);
            }
          }
          let updatedState: WorkspaceTabsStateData = {
            ...current,
            tabs: nextTabs,
            panes: nextPanes,
          };
          for (const paneId of emptiedPaneIds) {
            if (countLeafPanes(updatedState.layout) > 1) {
              updatedState = collapsePaneInState(updatedState, paneId, false);
            }
          }
          return reconcileTabGroupsInState(updatedState);
        });
        return closedIds;
      },

      pruneDuplicateDraftTabs(options) {
        const lookup =
          options?.lookup !== undefined ? options.lookup : getSafeLiveComposerDraftStateLookup();
        set((current) =>
          pruneDuplicateDraftTabsInState(current, {
            lookup,
            keepTabId: options?.keepTabId,
          }),
        );
      },

      resetWorkspace() {
        set({
          ...createInitialWorkspaceTabsState(),
          activeDrag: null,
          isResizingSplit: false,
        });
      },
    }),
    {
      name: WORKSPACE_TABS_STORAGE_KEY,
      storage: createJSONStorage(() =>
        createDebouncedWorkspaceStorage(
          typeof globalThis !== "undefined" ? globalThis.localStorage : null,
        ),
      ),
      partialize: (state): WorkspaceTabsStateData =>
        stripEphemeralTabsForPersistence(state, getSafeLiveComposerDraftStateLookup()),
      merge: (persisted, current) => {
        const sanitized = sanitizePersistedWorkspaceTabsState(
          persisted as Partial<WorkspaceTabsStateData>,
          getSafeLiveComposerDraftStateLookup(),
        );
        return {
          ...current,
          ...sanitized,
          activeDrag: null,
          isResizingSplit: false,
        };
      },
    },
  ),
);
