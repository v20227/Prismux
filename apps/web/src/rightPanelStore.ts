import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@prismux/client-runtime/environment";
import {
  EnvironmentId,
  PlanId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
} from "@prismux/core-contracts";
import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { useClosedViewStore } from "./closedViewStore";
import { m } from "./i18n/messages";
import { resolveStorage } from "./lib/storage";
import type { LinkedThreadTarget } from "@prismux/client-runtime/linked-thread";
import { decodeLinkedThreadSurface, linkedThreadSurface } from "./linkedThreadSurface";
import type { ThreadPanelPresentation } from "./rightPanelLayout";
import { resolveConfiguredProviderLabel } from "./providerInstances";
import type { ChatFileAttachment } from "./types";

import {
  decodeThreadSurface,
  RIGHT_PANEL_KINDS,
  threadSurface,
  type AgentAuxSurface,
  type AgentSessionSurface,
  type DeviceTabTarget,
  type OpenAgentAuxInput,
  type OpenAgentSessionInput,
  type OpenPlanInput,
  type PlanSurface,
  type PullRequestDetailTab,
  type RightPanelKind,
  type RightPanelSurface,
  type ThreadSurface,
} from "./rightPanelSurface";

export {
  decodeThreadSurface,
  RIGHT_PANEL_KINDS,
  type AgentAuxSurface,
  type AgentSessionSurface,
  type DeviceTabTarget,
  type OpenAgentAuxInput,
  type OpenAgentSessionInput,
  type OpenPlanInput,
  type PlanSurface,
  type PullRequestDetailTab,
  type RightPanelKind,
  type RightPanelSurface,
  type ThreadSurface,
};

export const DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER = [
  "session-assets",
  "pull-requests",
  "diff",
  "files",
  "terminal",
  "preview",
  "mobile-simulator",
  "side-chat",
] as const;

export type RightPanelActivityItemId = (typeof DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER)[number];

export const RIGHT_PANEL_ACTIVITY_ORDER_STORAGE_KEY = "prismux.rightPanel.activityOrder.v5";
const LEGACY_RIGHT_PANEL_ACTIVITY_ORDER_STORAGE_KEYS = [
  "prismux.rightPanel.activityOrder.v4",
  "prismux.rightPanel.activityOrder.v3",
  "prismux.rightPanel.activityOrder.v2",
  "prismux.rightPanel.activityOrder.v1",
] as const;

const LEGACY_DEFAULT_ACTIVITY_ORDERS: ReadonlyArray<readonly string[]> = [
  ["pull-requests", "diff", "files", "terminal", "preview", "mobile-simulator", "side-chat"],
  [
    "pull-request",
    "diff",
    "files",
    "terminal",
    "side-chat",
    "preview",
    "mobile-simulator",
    "pull-requests",
    "wallpaper",
  ],
  ["diff", "files", "terminal", "preview", "mobile-simulator", "wallpaper"],
  ["mobile-simulator", "preview", "wallpaper", "diff", "terminal", "device", "files"],
  ["mobile-simulator", "preview", "wallpaper", "diff", "terminal", "devices", "files"],
  ["mobile-simulator", "preview", "wallpaper", "diff", "terminal", "files"],
];

function isLegacyDefaultActivityOrder(items: readonly string[]): boolean {
  return LEGACY_DEFAULT_ACTIVITY_ORDERS.some(
    (legacy) =>
      legacy.length === items.length && legacy.every((value, index) => items[index] === value),
  );
}

export interface ActivityOrderStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultActivityStorage(): ActivityOrderStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeRightPanelActivityOrder(raw: unknown): RightPanelActivityItemId[] {
  const validSet = new Set<string>(DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER);
  if (Array.isArray(raw)) {
    const rawStrings = raw.filter((item): item is string => typeof item === "string");
    if (isLegacyDefaultActivityOrder(rawStrings)) {
      return [...DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER];
    }
  }
  const next: RightPanelActivityItemId[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        typeof item === "string" &&
        item !== "pull-request" &&
        item !== "wallpaper" &&
        item !== "device" &&
        item !== "devices" &&
        validSet.has(item) &&
        !next.includes(item as RightPanelActivityItemId)
      ) {
        next.push(item as RightPanelActivityItemId);
      }
    }
  }
  if (isLegacyDefaultActivityOrder(next)) {
    return [...DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER];
  }
  if (!next.includes("session-assets")) {
    const pullRequestsIndex = next.indexOf("pull-requests");
    if (pullRequestsIndex >= 0) {
      next.splice(pullRequestsIndex, 0, "session-assets");
    } else {
      next.unshift("session-assets");
    }
  }
  for (const fallback of DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER) {
    if (!next.includes(fallback)) {
      next.push(fallback);
    }
  }
  return next;
}

export function loadRightPanelActivityOrder(
  storage: ActivityOrderStorageLike | null = getDefaultActivityStorage(),
): RightPanelActivityItemId[] {
  if (!storage) return [...DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER];
  try {
    const raw = storage.getItem(RIGHT_PANEL_ACTIVITY_ORDER_STORAGE_KEY);
    if (raw) {
      return normalizeRightPanelActivityOrder(JSON.parse(raw));
    }
    for (const legacyKey of LEGACY_RIGHT_PANEL_ACTIVITY_ORDER_STORAGE_KEYS) {
      const legacyRaw = storage.getItem(legacyKey);
      if (legacyRaw) {
        const migrated = normalizeRightPanelActivityOrder(JSON.parse(legacyRaw));
        saveRightPanelActivityOrder(migrated, storage);
        return migrated;
      }
    }
    return [...DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER];
  } catch {
    return [...DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER];
  }
}

export function saveRightPanelActivityOrder(
  order: readonly RightPanelActivityItemId[],
  storage: ActivityOrderStorageLike | null = getDefaultActivityStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(
      RIGHT_PANEL_ACTIVITY_ORDER_STORAGE_KEY,
      JSON.stringify(normalizeRightPanelActivityOrder(order)),
    );
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function reorderRightPanelActivityItems(
  order: readonly RightPanelActivityItemId[],
  fromId: RightPanelActivityItemId,
  toId: RightPanelActivityItemId,
): RightPanelActivityItemId[] {
  const normalized = normalizeRightPanelActivityOrder(order);
  const fromIndex = normalized.indexOf(fromId);
  const toIndex = normalized.indexOf(toId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
    return normalized;
  }
  const next = [...normalized];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return normalized;
  next.splice(toIndex, 0, moved);
  return next;
}

export function partitionActivityBarOverflow<T>(
  items: readonly T[],
  availableWidth: number,
  itemSlotWidth = 30,
  overflowTriggerWidth = 28,
): { readonly visible: readonly T[]; readonly overflow: readonly T[] } {
  if (items.length === 0) return { visible: [], overflow: [] };
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) {
    return { visible: items, overflow: [] };
  }
  const fullWidth = items.length * itemSlotWidth;
  if (fullWidth <= availableWidth) {
    return { visible: items, overflow: [] };
  }
  const budgetForItems = Math.max(0, availableWidth - overflowTriggerWidth);
  const visibleCount = Math.max(0, Math.floor(budgetForItems / itemSlotWidth));
  return {
    visible: items.slice(0, visibleCount),
    overflow: items.slice(visibleCount),
  };
}

export interface ActivityBarLayoutItem {
  readonly id: RightPanelActivityItemId;
  readonly label: string;
  readonly active?: boolean;
}

export interface RightPanelActivityBarLayout<T extends ActivityBarLayoutItem> {
  readonly visible: readonly T[];
  readonly overflow: readonly T[];
  /** Non-active items shrunk to icon-only before any item spills into `More`. */
  readonly compactIds: ReadonlySet<RightPanelActivityItemId>;
}

const ACTIVITY_BAR_LABELED_CHROME_PX = 26;
const ACTIVITY_BAR_ASCII_CHAR_PX = 7;
const ACTIVITY_BAR_WIDE_CHAR_PX = 11.5;
const ACTIVITY_BAR_COMPACT_WIDTH_PX = 26;
const ACTIVITY_BAR_MORE_WIDTH_PX = 26;
const ACTIVITY_BAR_GAP_PX = 2;

function estimateActivityLabelWidth(label: string): number {
  let width = 0;
  for (const ch of label) {
    width += /[^\u0000-\u00ff]/.test(ch) ? ACTIVITY_BAR_WIDE_CHAR_PX : ACTIVITY_BAR_ASCII_CHAR_PX;
  }
  return Math.min(88, ACTIVITY_BAR_LABELED_CHROME_PX + Math.ceil(width));
}

/**
 * Two-stage compact-before-overflow Activity Bar layout: show all labels when
 * space permits, then collapse inactive items to icons before overflowing into `More`.
 */
export function resolveRightPanelActivityBarLayout<T extends ActivityBarLayoutItem>(
  items: readonly T[],
  availableWidth: number,
  stripPadding = 12,
): RightPanelActivityBarLayout<T> {
  const compactIds = new Set<RightPanelActivityItemId>();
  if (items.length === 0) {
    return { visible: [], overflow: [], compactIds };
  }
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) {
    return { visible: [...items], overflow: [], compactIds };
  }

  const labeledWidth = (item: T): number => estimateActivityLabelWidth(item.label);
  const itemWidth = (item: T, compact: boolean): number =>
    (compact ? ACTIVITY_BAR_COMPACT_WIDTH_PX : labeledWidth(item)) + ACTIVITY_BAR_GAP_PX;

  let totalWidth = items.reduce((sum, item) => sum + itemWidth(item, false), 0);
  if (stripPadding + totalWidth <= availableWidth) {
    return { visible: [...items], overflow: [], compactIds };
  }

  const activeItem = items.find((item) => item.active);
  for (const item of items) {
    if (item.id !== activeItem?.id) {
      compactIds.add(item.id);
      totalWidth += itemWidth(item, true) - itemWidth(item, false);
    }
  }
  if (compactIds.size > 0 && stripPadding + totalWidth <= availableWidth) {
    return { visible: [...items], overflow: [], compactIds };
  }

  // Stage 3: pin the active item + More trigger, then pack remaining items in order.
  const visibleIds = new Set<RightPanelActivityItemId>();
  let used = stripPadding + ACTIVITY_BAR_MORE_WIDTH_PX;
  if (activeItem) {
    visibleIds.add(activeItem.id);
    used += itemWidth(activeItem, false);
  }
  for (const item of items) {
    if (item.id === activeItem?.id) continue;
    const width = itemWidth(item, compactIds.has(item.id));
    if (used + width > availableWidth) {
      break;
    }
    used += width;
    visibleIds.add(item.id);
  }
  if (visibleIds.size === 0 && items[0]) {
    visibleIds.add(items[0].id);
  }

  return {
    visible: items.filter((item) => visibleIds.has(item.id)),
    overflow: items.filter((item) => !visibleIds.has(item.id)),
    compactIds,
  };
}

/**
 * Modeled after Orca `right-sidebar/activity-bar/activity-bar-arrangement.ts`:
 * Reorders visible strip items among strip slots first, leaving overflowed items in place
 * so dragging a strip item never unexpectedly ejects another strip item into `More`.
 */
export function moveStripActivityItems(
  fullOrder: readonly RightPanelActivityItemId[],
  stripIds: ReadonlySet<RightPanelActivityItemId>,
  fromId: RightPanelActivityItemId,
  toId: RightPanelActivityItemId,
): RightPanelActivityItemId[] | null {
  const normalized = normalizeRightPanelActivityOrder(fullOrder);
  const strip = normalized.filter((id) => stripIds.has(id));
  const fromIndex = strip.indexOf(fromId);
  const toIndex = strip.indexOf(toId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
    return null;
  }
  const nextStrip = [...strip];
  const [moved] = nextStrip.splice(fromIndex, 1);
  if (!moved) return null;
  nextStrip.splice(toIndex, 0, moved);
  return [...nextStrip, ...normalized.filter((id) => !stripIds.has(id))];
}

const RIGHT_PANEL_STORAGE_KEY = "prismux:right-panel-state:v2";
const RIGHT_PANEL_STORAGE_VERSION = 17;

export const MAX_DISMISSED_AGENT_AUX_ENTITY_IDS = 200;

/**
 * Appends unseen non-empty entity IDs in FIFO order and caps the queue at `limit` (default 200),
 * evicting the oldest entries first.
 */
export function mergeDismissedAgentAuxEntityIds(
  existing: readonly string[] | undefined,
  incoming: readonly string[] | undefined,
  limit = MAX_DISMISSED_AGENT_AUX_ENTITY_IDS,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const append = (list: readonly string[] | undefined) => {
    if (!list) return;
    for (const raw of list) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  };
  append(existing);
  append(incoming);
  if (limit <= 0) return [];
  return out.length > limit ? out.slice(out.length - limit) : out;
}

export const PULL_REQUESTS_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("pull-requests-panel"),
  ThreadId.make("pull-requests-panel"),
);

/** The issues page's shared panel, with the same fixed sentinel ref as the pull-request list. */
export const ISSUES_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("issues-panel"),
  ThreadId.make("issues-panel"),
);

/**
 * The pull-request and issues lists' shared panels are session
 * state: reopening the app should show the list, not last session's tabs and detail fetches.
 */
const isPullRequestsPanelKey = (threadKey: string) =>
  threadKey.endsWith(":pull-requests-panel") || threadKey.endsWith(":issues-panel");

export interface ThreadRightPanelState {
  isOpen: boolean;
  activeSurfaceId: string | null;
  surfaces: RightPanelSurface[];
  dismissedDeviceSurfaceIds?: string[];
  /** Per-thread persisted FIFO deduplicated queue (capped at 200) of dismissed ACP/swarm/subagent entity IDs. */
  dismissedAgentAuxEntityIds?: string[];
  /** True when the user explicitly closed, collapsed, or switched away from the `agent-aux` panel in this thread. */
  agentAuxUserClosed?: boolean;
  /** Plan IDs that have already auto-opened the right-sidebar Plan panel once. */
  autoOpenedPlanIds?: string[];
  /** Plan IDs explicitly closed/dismissed by the user so they never re-pop automatically. */
  dismissedPlanIds?: string[];
  maximized?: true;
  proactiveDiffTurnId?: RunId;
}

export interface ThreadPanelVisibility {
  inlineOpen: boolean;
  popoverOpen: boolean;
}

interface RightPanelStoreState {
  byThreadKey: Record<string, ThreadRightPanelState>;
  pendingMaximizeThreadKey: string | null;
  requestMaximize: (ref: ScopedThreadRef) => void;
  consumeMaximizeRequest: (ref: ScopedThreadRef) => boolean;
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>;
  /** Per-pane independent overview open/collapsed state under split view (keyed by paneId). */
  paneOverviewOpenByPaneId: Record<string, boolean>;
  setPaneOverviewOpen: (paneId: string, open: boolean) => void;
  togglePaneOverview: (paneId: string, fallbackOpen?: boolean) => void;
  clearPaneOverview: (paneId: string) => void;
  /** Unified split-view right sidebar dock transient state (never affects single-pane mode). */
  splitDockOpen: boolean;
  splitDockMaximized: boolean;
  splitGlobalWallpaperOpen: boolean;
  setSplitDockOpen: (open: boolean) => void;
  setSplitDockMaximized: (maximized: boolean) => void;
  setSplitGlobalWallpaperOpen: (open: boolean) => void;
  toggleSplitGlobalWallpaper: () => void;
  userActionRevisionByThreadKey: Record<string, number>;
  closeRevisionByThreadKey: Record<string, number>;
  /** Transient in-memory snapshot of known ACP/swarm/subagent entity IDs per thread for instant dismissal capture. */
  knownAgentAuxEntityIdsByThreadKey: Record<string, readonly string[]>;
  /** Syncs the thread's latest known agent-aux entity IDs so closing/switching/collapsing snapshots them immediately. */
  syncKnownAgentAuxEntityIds: (ref: ScopedThreadRef, entityIds: readonly string[]) => void;
  /** Explicitly records dismissed agent-aux entity IDs (and optional user-closed flag) for a thread. */
  dismissAgentAuxEntities: (
    ref: ScopedThreadRef,
    entityIds?: readonly string[],
    markUserClosed?: boolean,
  ) => void;
  getUserActionRevision: (ref: ScopedThreadRef) => number;
  markUserAction: (ref: ScopedThreadRef) => number;
  /** Refused if the user chose a panel after expectedUserActionRevision was read. */
  openProactive: (
    ref: ScopedThreadRef,
    request:
      | Extract<RightPanelSurface, { kind: "pull-request" | "pull-requests" }>
      | { kind: "diff"; turnId: RunId },
    expectedUserActionRevision: number,
    activateExisting?: boolean,
  ) => boolean;
  open: (
    ref: ScopedThreadRef,
    kind: Exclude<
      RightPanelKind,
      "file" | "terminal" | "pull-request" | "issue" | "thread" | "linked-thread"
    >,
  ) => void;
  /** Opens or focuses the thread-scoped Session Assets panel (documents, videos, images). */
  openSessionAssets: (ref: ScopedThreadRef) => void;
  /** Opens or focuses the AGY-style Plan review panel in the right sidebar. */
  openPlan: (ref: ScopedThreadRef, input?: OpenPlanInput, automatic?: boolean) => boolean;
  /** Opens a quick-launched multi-agent conversation smoothly inside the right sidebar. */
  openAgentSession: (ref: ScopedThreadRef, input: OpenAgentSessionInput) => string;
  /** Updates metadata or binds a created server thread to an open right-sidebar agent session tab. */
  updateAgentSession: (
    ref: ScopedThreadRef,
    surfaceId: string,
    patch: Partial<Omit<AgentSessionSurface, "id" | "kind">>,
  ) => void;
  /** Opens or focuses the read-only native multi-agent auxiliary sidebar (only when activated). */
  openAgentAux: (ref: ScopedThreadRef, input: OpenAgentAuxInput, automatic?: boolean) => void;
  /** Silently refreshes metadata on an already-open agent-aux surface without stealing focus. */
  updateAgentAux: (
    ref: ScopedThreadRef,
    patch: Partial<Omit<AgentAuxSurface, "id" | "kind">>,
  ) => void;
  /** Opens a side chat or subagent of `ref`'s environment as a tab; `ref` itself has no tab. */
  openThread: (ref: ScopedThreadRef, threadId: ThreadId) => void;
  openLinkedThread: (ref: ScopedThreadRef, target: LinkedThreadTarget) => void;
  /** Records the title the linked environment gave, so the tab and a reopened one show it. */
  setLinkedThreadTitle: (ref: ScopedThreadRef, surfaceId: string, title: string) => void;
  openDevice: (ref: ScopedThreadRef, target: DeviceTabTarget, automatic?: boolean) => void;
  openDevicePicker: (ref: ScopedThreadRef, automatic?: boolean) => void;
  renameDevice: (ref: ScopedThreadRef, surfaceId: string, title: string) => void;
  openBrowser: (ref: ScopedThreadRef, tabId: string | null) => void;
  openFile: (ref: ScopedThreadRef, relativePath: string, line?: number) => void;
  /** Moves in place; "" opens the root explorer. folderTrail keeps the return path; keepSource opens beside the source. */
  navigateFolder: (
    ref: ScopedThreadRef,
    surfaceId: string,
    relativePath: string,
    folderTrail: string,
    keepSource?: boolean,
  ) => void;
  openAttachment: (ref: ScopedThreadRef, attachment: ChatFileAttachment) => void;
  openPullRequest: (
    ref: ScopedThreadRef,
    target: {
      environmentId?: string;
      projectId: string;
      host?: string;
      repository: string;
      number: number;
      url?: string;
      /** A clicked link to reveal; reopening a surface passes only its `url`. */
      revealUrl?: string;
      detailTab?: PullRequestDetailTab;
    },
  ) => void;
  openIssue: (ref: ScopedThreadRef, target: IssueSurfaceTarget) => void;
  setPullRequestDetailTab: (
    ref: ScopedThreadRef,
    surfaceId: string,
    detailTab: PullRequestDetailTab,
  ) => void;
  /** Clears the surface's pending link only while it is still `revealUrl`. */
  settlePullRequestReveal: (ref: ScopedThreadRef, surfaceId: string, revealUrl: string) => void;
  openTerminal: (ref: ScopedThreadRef, terminalId: string) => void;
  splitTerminal: (
    ref: ScopedThreadRef,
    surfaceId: string,
    terminalId: string,
    direction?: "horizontal" | "vertical",
  ) => void;
  activateTerminal: (ref: ScopedThreadRef, surfaceId: string, terminalId: string) => void;
  closeTerminal: (ref: ScopedThreadRef, surfaceId: string, terminalId: string) => void;
  activateSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  /** Agent-driven activation. Not a user action, so it does not move keyboard focus. */
  revealSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeOtherSurfaces: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurfacesToRight: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeAllSurfaces: (ref: ScopedThreadRef) => void;
  moveSurface: (ref: ScopedThreadRef, surfaceId: string, toIndex: number) => void;
  reconcileBrowserSurfaces: (
    ref: ScopedThreadRef,
    tabIds: readonly string[],
    hiddenTabIds?: ReadonlySet<string>,
  ) => void;
  reconcileFileSurfaces: (ref: ScopedThreadRef, workspaceAvailable: boolean) => void;
  show: (ref: ScopedThreadRef) => void;
  close: (ref: ScopedThreadRef) => void;
  setMaximized: (ref: ScopedThreadRef, maximized: boolean) => void;
  toggleVisibility: (ref: ScopedThreadRef) => void;
  toggle: (
    ref: ScopedThreadRef,
    kind: Exclude<
      RightPanelKind,
      | "file"
      | "terminal"
      | "pull-request"
      | "issue"
      | "thread"
      | "linked-thread"
      | "agent-session"
      | "agent-aux"
    >,
  ) => void;
  setThreadPanelOpen: (
    ref: ScopedThreadRef,
    presentation: ThreadPanelPresentation,
    open: boolean,
  ) => void;
  toggleThreadPanel: (ref: ScopedThreadRef, presentation: ThreadPanelPresentation) => void;
  removeThread: (ref: ScopedThreadRef) => void;
  /** Persisted drag-and-drop ordering of right sidebar Activity Bar surface shortcuts. */
  activityBarOrder: RightPanelActivityItemId[];
  reorderActivityBar: (fromId: RightPanelActivityItemId, toId: RightPanelActivityItemId) => void;
  resetActivityBarOrder: () => void;
}

const EMPTY_THREAD_STATE: ThreadRightPanelState = {
  isOpen: false,
  activeSurfaceId: null,
  surfaces: [],
};

const DEFAULT_THREAD_PANEL_VISIBILITY: ThreadPanelVisibility = {
  inlineOpen: true,
  popoverOpen: false,
};

const singletonSurface = (
  kind: Exclude<
    RightPanelKind,
    "file" | "preview" | "terminal" | "pull-request" | "issue" | "thread" | "linked-thread"
  >,
): RightPanelSurface => {
  switch (kind) {
    case "session-assets":
      return { id: "session-assets", kind };
    case "plan":
      return { id: "plan", kind };
    case "diff":
      return { id: "diff", kind };
    case "files":
      return { id: "files", kind };
    case "pull-request-empty":
      return { id: "pull-request:empty", kind };
    case "pull-requests":
      return { id: "pull-requests", kind };
    case "side-chat-empty":
      return { id: "side-chat:empty", kind };
    case "device":
      return { id: "device", kind };
    case "wallpaper":
      return { id: "wallpaper", kind };
    case "agent-session":
      return {
        id: `agent-session:${Date.now().toString(36)}`,
        kind: "agent-session",
        title: "Codex",
        providerId: "codex",
      };
    case "agent-aux":
      return {
        id: "agent-aux",
        kind: "agent-aux",
        title: m(msg("Agent collaboration")),
        auxKind: "provider-subagents",
      };
  }
};

const browserSurface = (tabId: string | null): RightPanelSurface =>
  tabId
    ? { id: `browser:${tabId}`, kind: "preview", resourceId: tabId }
    : { id: "browser:new", kind: "preview", resourceId: null };

const fileSurface = (
  relativePath: string,
  revealLine: number | null,
  revealRequestId: number,
): RightPanelSurface => ({
  id: `file:${relativePath}`,
  kind: "file",
  relativePath,
  revealLine,
  revealRequestId,
});

const attachmentSurface = (attachment: ChatFileAttachment): RightPanelSurface => ({
  id: `attachment:${attachment.id}`,
  kind: "file",
  relativePath: attachment.name,
  revealLine: null,
  revealRequestId: 0,
  attachment,
});

const terminalSurface = (terminalId: string): RightPanelSurface => ({
  id: `terminal:${terminalId}`,
  kind: "terminal",
  resourceId: terminalId,
  terminalIds: [terminalId],
  activeTerminalId: terminalId,
});

export type PullRequestSurface = Extract<RightPanelSurface, { kind: "pull-request" }>;

export function pullRequestSurfaceId(target: {
  environmentId?: string;
  projectId: string;
  host?: string;
  repository: string;
  number: number;
}): PullRequestSurface["id"] {
  const scope =
    target.environmentId === undefined ? "" : `${encodeURIComponent(target.environmentId)}:`;
  const host = target.host === undefined ? "" : `${encodeURIComponent(target.host.toLowerCase())}:`;
  return `pull-request:${scope}${encodeURIComponent(target.projectId)}:${host}${encodeURIComponent(target.repository)}:${target.number}`;
}

export type IssueSurface = Extract<RightPanelSurface, { kind: "issue" }>;

export interface IssueSurfaceTarget {
  environmentId?: string;
  projectId: string;
  tracker: string;
  host?: string;
  scope: string;
  key: string;
  url?: string;
}

function issueSurfaceId(target: Omit<IssueSurfaceTarget, "url">): IssueSurface["id"] {
  const environment =
    target.environmentId === undefined ? "" : `${encodeURIComponent(target.environmentId)}:`;
  const host = target.host === undefined ? "" : `${encodeURIComponent(target.host.toLowerCase())}:`;
  return `issue:${environment}${encodeURIComponent(target.projectId)}:${target.tracker}:${host}${encodeURIComponent(target.scope.toLowerCase())}:${encodeURIComponent(target.key)}`;
}

function issueSurface(target: IssueSurfaceTarget): IssueSurface {
  return {
    id: issueSurfaceId(target),
    kind: "issue",
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    projectId: target.projectId,
    tracker: target.tracker,
    ...(typeof target.host === "string" ? { host: target.host.toLowerCase() } : {}),
    scope: target.scope,
    key: target.key,
    ...(typeof target.url === "string" ? { url: target.url } : {}),
  };
}

export function pullRequestSurface(target: {
  environmentId?: string;
  projectId: string;
  host?: string;
  repository: string;
  number: number;
  url?: string;
  detailTab?: PullRequestDetailTab;
}): PullRequestSurface {
  return {
    id: pullRequestSurfaceId(target),
    kind: "pull-request",
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    projectId: target.projectId,
    ...(typeof target.host === "string" ? { host: target.host.toLowerCase() } : {}),
    repository: target.repository,
    number: target.number,
    ...(typeof target.url === "string" ? { url: target.url } : {}),
    ...(target.detailTab === undefined ? {} : { detailTab: target.detailTab }),
  };
}

/** A pending link belongs to the click that made it, not to a reload or a reopen. */
const withoutReveal = (surface: RightPanelSurface): RightPanelSurface => {
  if (surface.kind !== "pull-request" || surface.revealUrl === undefined) return surface;
  const { revealUrl: _pending, ...rest } = surface;
  return rest;
};

const upsertSurface = (
  current: ThreadRightPanelState,
  surface: RightPanelSurface,
  activate = true,
): ThreadRightPanelState => ({
  ...current,
  isOpen: true,
  surfaces: current.surfaces.some((entry) => entry.id === surface.id)
    ? current.surfaces
    : [...current.surfaces, surface],
  activeSurfaceId: activate ? surface.id : current.activeSurfaceId,
});

const updateThreadStateMap = (
  byThreadKey: Record<string, ThreadRightPanelState>,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Record<string, ThreadRightPanelState> => {
  const current = byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  const next = updater(current);
  if (
    !next.isOpen &&
    next.activeSurfaceId === null &&
    next.surfaces.length === 0 &&
    !next.dismissedDeviceSurfaceIds?.length &&
    !next.dismissedAgentAuxEntityIds?.length &&
    !next.agentAuxUserClosed &&
    !next.autoOpenedPlanIds?.length &&
    !next.dismissedPlanIds?.length &&
    next.proactiveDiffTurnId === undefined
  ) {
    if (!(threadKey in byThreadKey)) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  if (next === current) return byThreadKey;
  return { ...byThreadKey, [threadKey]: next };
};

const updateThreadPanelVisibilityMap = (
  byThreadKey: Record<string, ThreadPanelVisibility>,
  threadKey: string,
  updater: (current: ThreadPanelVisibility) => ThreadPanelVisibility,
): Record<string, ThreadPanelVisibility> => {
  const current = byThreadKey[threadKey] ?? DEFAULT_THREAD_PANEL_VISIBILITY;
  const next = updater(current);
  if (next.inlineOpen && !next.popoverOpen) {
    if (!(threadKey in byThreadKey)) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  if (next === current) return byThreadKey;
  return { ...byThreadKey, [threadKey]: next };
};

type RightPanelStoreData = Pick<
  RightPanelStoreState,
  "byThreadKey" | "threadPanelVisibilityByThreadKey"
>;

const updateThread = (
  state: RightPanelStoreData,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): RightPanelStoreData => {
  const current = state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  const byThreadKey = updateThreadStateMap(state.byThreadKey, threadKey, updater);
  const next = byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  let threadPanelVisibilityByThreadKey = state.threadPanelVisibilityByThreadKey;

  if (!current.isOpen && next.isOpen) {
    threadPanelVisibilityByThreadKey = updateThreadPanelVisibilityMap(
      threadPanelVisibilityByThreadKey,
      threadKey,
      (visibility) => (visibility.popoverOpen ? { ...visibility, popoverOpen: false } : visibility),
    );
  } else if (current.isOpen && !next.isOpen) {
    threadPanelVisibilityByThreadKey = updateThreadPanelVisibilityMap(
      threadPanelVisibilityByThreadKey,
      threadKey,
      (visibility) =>
        visibility.popoverOpen && !visibility.inlineOpen
          ? { ...visibility, inlineOpen: true }
          : visibility,
    );
  }

  return { byThreadKey, threadPanelVisibilityByThreadKey };
};

const automaticUpdate = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Partial<RightPanelStoreState> => ({
  ...updateThread(state, threadKey, updater),
});

// A side chat pane has no panel of its own, so its panel actions open in its parent's panel.
const panelHosts = new Map<string, ScopedThreadRef>();

/** Routes `guest`'s panel actions to `host`'s panel until the returned cleanup runs. */
export function hostRightPanel(guest: ScopedThreadRef, host: ScopedThreadRef): () => void {
  const guestKey = scopedThreadKey(guest);
  panelHosts.set(guestKey, host);
  return () => {
    if (panelHosts.get(guestKey) === host) panelHosts.delete(guestKey);
  };
}

/** The thread whose panel shows `ref`'s panel actions, so it also owns their browser tabs. */
export function rightPanelHostRef(ref: ScopedThreadRef): ScopedThreadRef {
  return panelHosts.get(scopedThreadKey(ref)) ?? ref;
}

const userAction = (
  state: RightPanelStoreState,
  guestKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  closesView = false,
  revealsView = !closesView,
): Partial<RightPanelStoreState> => {
  const host = panelHosts.get(guestKey);
  const threadKey = host === undefined ? guestKey : scopedThreadKey(host);
  return userActionOnThread(state, threadKey, updater, closesView, revealsView);
};

const userActionOnThread = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  closesView: boolean,
  revealsView: boolean,
): Partial<RightPanelStoreState> => {
  const before = state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  const knownAuxEntityIds = state.knownAgentAuxEntityIdsByThreadKey[threadKey] ?? [];
  const updated = updateThread(state, threadKey, (current) => {
    const next = updater(current);
    if (next === current) return current;
    let resolved = next;
    const removedDevices = current.surfaces.filter(
      (surface) =>
        surface.kind === "device" && !next.surfaces.some((entry) => entry.id === surface.id),
    );
    if (removedDevices.length > 0) {
      resolved = {
        ...resolved,
        dismissedDeviceSurfaceIds: [
          ...new Set([
            ...(resolved.dismissedDeviceSurfaceIds ?? []),
            ...removedDevices.map((surface) => surface.id),
          ]),
        ],
      };
    }

    const beforeHadAux = current.surfaces.some((surface) => surface.id === "agent-aux");
    const afterHasAux = resolved.surfaces.some((surface) => surface.id === "agent-aux");
    const userDismissedAgentAux =
      (beforeHadAux && !afterHasAux) ||
      (current.isOpen &&
        current.activeSurfaceId === "agent-aux" &&
        (!resolved.isOpen || resolved.activeSurfaceId !== "agent-aux")) ||
      (beforeHadAux && current.isOpen && !resolved.isOpen);

    if (userDismissedAgentAux) {
      const mergedDismissed = mergeDismissedAgentAuxEntityIds(
        resolved.dismissedAgentAuxEntityIds,
        knownAuxEntityIds,
      );
      resolved = {
        ...resolved,
        agentAuxUserClosed: true,
        ...(mergedDismissed.length > 0 ? { dismissedAgentAuxEntityIds: mergedDismissed } : {}),
      };
    } else if (
      !closesView &&
      revealsView &&
      resolved.isOpen &&
      resolved.activeSurfaceId === "agent-aux" &&
      resolved.agentAuxUserClosed
    ) {
      const { agentAuxUserClosed: _cleared, ...rest } = resolved;
      resolved = rest;
    }

    const beforePlanSurface = current.surfaces.find(
      (surface): surface is PlanSurface => surface.kind === "plan",
    );
    const afterHasPlan = resolved.surfaces.some((surface) => surface.kind === "plan");
    const userDismissedPlan =
      beforePlanSurface !== undefined &&
      (!afterHasPlan || (current.isOpen && current.activeSurfaceId === "plan" && !resolved.isOpen));
    if (userDismissedPlan && beforePlanSurface.planId !== undefined) {
      const planIdStr = String(beforePlanSurface.planId);
      const nextDismissed = [...new Set([...(resolved.dismissedPlanIds ?? []), planIdStr])].slice(
        -50,
      );
      resolved = {
        ...resolved,
        dismissedPlanIds: nextDismissed,
      };
    }

    return resolved;
  });
  const after = updated.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  const activeAfter = after.surfaces.find((surface) => surface.id === after.activeSurfaceId);
  const hasThreadScopedSurfaceAfter =
    after.isOpen && activeAfter !== undefined && activeAfter.kind !== "wallpaper";
  const threadSurfaceChanged =
    !before.isOpen ||
    before.activeSurfaceId !== after.activeSurfaceId ||
    before.surfaces.length !== after.surfaces.length;
  const openedThreadScopedSurface =
    !closesView &&
    hasThreadScopedSurfaceAfter &&
    (threadSurfaceChanged ||
      (revealsView && (!state.splitDockOpen || state.splitGlobalWallpaperOpen)));
  const closedThreadPanel = before.isOpen && !after.isOpen;

  return {
    ...updated,
    ...(openedThreadScopedSurface
      ? { splitDockOpen: true, splitGlobalWallpaperOpen: false }
      : closedThreadPanel && !state.splitGlobalWallpaperOpen
        ? { splitDockOpen: false, splitDockMaximized: false }
        : {}),
    userActionRevisionByThreadKey: {
      ...state.userActionRevisionByThreadKey,
      [threadKey]: (state.userActionRevisionByThreadKey[threadKey] ?? 0) + 1,
    },
    ...(closesView
      ? {
          closeRevisionByThreadKey: {
            ...state.closeRevisionByThreadKey,
            [threadKey]: (state.closeRevisionByThreadKey[threadKey] ?? 0) + 1,
          },
        }
      : {}),
  };
};

const activated = (current: ThreadRightPanelState, surfaceId: string): ThreadRightPanelState =>
  current.surfaces.some((surface) => surface.id === surfaceId)
    ? { ...current, isOpen: true, activeSurfaceId: surfaceId }
    : current;

const closeAction = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Partial<RightPanelStoreState> => userAction(state, threadKey, updater, true);

function normalizeRevealLine(line: number | undefined): number | null {
  if (line === undefined || !Number.isFinite(line)) return null;
  return Math.max(1, Math.trunc(line));
}

export function migratePersistedRightPanelState(persistedState: unknown): {
  byThreadKey: Record<string, ThreadRightPanelState>;
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>;
} {
  if (!persistedState || typeof persistedState !== "object") {
    return { byThreadKey: {}, threadPanelVisibilityByThreadKey: {} };
  }
  const byThreadKey =
    "byThreadKey" in persistedState &&
    persistedState.byThreadKey &&
    typeof persistedState.byThreadKey === "object"
      ? Object.fromEntries(
          Object.entries(persistedState.byThreadKey as Record<string, ThreadRightPanelState>)
            .filter(([threadKey]) => !isPullRequestsPanelKey(threadKey))
            .map(([threadKey, threadState]) => {
              const validThreadState =
                threadState && typeof threadState === "object" ? threadState : null;
              const surfaces = Array.isArray(validThreadState?.surfaces)
                ? validThreadState.surfaces.flatMap<RightPanelSurface>((surface) => {
                    if (!surface || typeof surface !== "object") return [];
                    const kind = (surface as { kind?: string }).kind;
                    if (kind === "thread" || kind === "side-chat") {
                      const decoded = decodeThreadSurface(surface);
                      return decoded === null ? [] : [decoded];
                    }
                    // Also drops kinds this build does not know, such as one a newer build saved.
                    if (!(RIGHT_PANEL_KINDS as ReadonlyArray<unknown>).includes(kind)) return [];
                    if (surface.kind === "linked-thread") {
                      const decoded = decodeLinkedThreadSurface(surface);
                      return decoded === null ? [] : [decoded];
                    }
                    if (
                      (surface.kind === "file" || surface.kind === "files") &&
                      "folderTrail" in surface &&
                      typeof surface.folderTrail !== "string"
                    ) {
                      const { folderTrail: _invalid, ...rest } = surface;
                      surface = rest;
                    }
                    if (surface.kind === "file") {
                      const revealLine =
                        typeof surface.revealLine === "number" &&
                        Number.isFinite(surface.revealLine)
                          ? Math.max(1, Math.trunc(surface.revealLine))
                          : null;
                      const revealRequestId =
                        typeof surface.revealRequestId === "number" &&
                        Number.isSafeInteger(surface.revealRequestId) &&
                        surface.revealRequestId >= 0
                          ? surface.revealRequestId
                          : 0;
                      return [{ ...surface, revealLine, revealRequestId }];
                    }
                    if (surface.kind === "pull-request") {
                      if (
                        typeof surface.projectId !== "string" ||
                        typeof surface.repository !== "string" ||
                        typeof surface.number !== "number" ||
                        !Number.isSafeInteger(surface.number) ||
                        surface.number < 1
                      ) {
                        return [];
                      }
                      const { environmentId, ...rest } = surface;
                      return [
                        pullRequestSurface({
                          ...rest,
                          ...(typeof environmentId === "string" ? { environmentId } : {}),
                        }),
                      ];
                    }
                    if (surface.kind === "issue") {
                      if (
                        typeof surface.projectId !== "string" ||
                        typeof surface.tracker !== "string" ||
                        typeof surface.scope !== "string" ||
                        typeof surface.key !== "string"
                      ) {
                        return [];
                      }
                      const { environmentId, ...rest } = surface;
                      return [
                        issueSurface({
                          ...rest,
                          ...(typeof environmentId === "string" ? { environmentId } : {}),
                        }),
                      ];
                    }
                    if (surface.kind === "agent-session") {
                      if (
                        typeof surface.id !== "string" ||
                        !surface.id.startsWith("agent-session:") ||
                        typeof surface.title !== "string" ||
                        typeof surface.providerId !== "string"
                      ) {
                        return [];
                      }
                      return [surface];
                    }
                    if (surface.kind === "agent-aux") {
                      if (
                        surface.id !== "agent-aux" ||
                        typeof surface.title !== "string" ||
                        typeof surface.auxKind !== "string"
                      ) {
                        return [];
                      }
                      const rawBrand = (surface as { providerBrand?: unknown }).providerBrand;
                      if (
                        rawBrand !== undefined &&
                        rawBrand !== null &&
                        typeof rawBrand !== "string"
                      ) {
                        const { providerBrand: _invalidBrand, ...rest } = surface;
                        return [rest];
                      }
                      return [surface];
                    }
                    if (surface.kind === "plan") {
                      if (surface.id !== "plan") return [];
                      const rawPlanId = (surface as { planId?: unknown }).planId;
                      const rawTitle = (surface as { title?: unknown }).title;
                      return [
                        {
                          id: "plan",
                          kind: "plan",
                          ...(typeof rawPlanId === "string" && rawPlanId.length > 0
                            ? { planId: PlanId.make(rawPlanId) }
                            : {}),
                          ...(typeof rawTitle === "string" && rawTitle.trim().length > 0
                            ? { title: rawTitle.trim() }
                            : {}),
                        },
                      ];
                    }
                    if (surface.kind !== "terminal") return [surface];
                    if (
                      !("resourceId" in surface) ||
                      typeof surface.resourceId !== "string" ||
                      surface.id !== `terminal:${surface.resourceId}`
                    ) {
                      return [];
                    }
                    const terminalIds =
                      "terminalIds" in surface && Array.isArray(surface.terminalIds)
                        ? [
                            ...new Set(
                              surface.terminalIds.filter(
                                (terminalId): terminalId is string =>
                                  typeof terminalId === "string",
                              ),
                            ),
                          ]
                        : [surface.resourceId];
                    const activeTerminalId =
                      "activeTerminalId" in surface &&
                      typeof surface.activeTerminalId === "string" &&
                      terminalIds.includes(surface.activeTerminalId)
                        ? surface.activeTerminalId
                        : (terminalIds[0] ?? surface.resourceId);
                    return [
                      {
                        ...surface,
                        terminalIds: terminalIds.length > 0 ? terminalIds : [surface.resourceId],
                        activeTerminalId,
                      },
                    ];
                  })
                : [];
              const savedActiveSurfaceId = validThreadState?.activeSurfaceId;
              const rawActiveSurfaceId =
                typeof savedActiveSurfaceId === "string" &&
                savedActiveSurfaceId.startsWith("side-chat:")
                  ? `thread:${savedActiveSurfaceId.slice("side-chat:".length)}`
                  : savedActiveSurfaceId;
              const persistedActiveSurfaceId = surfaces.some(
                (surface) => surface.id === rawActiveSurfaceId,
              )
                ? (rawActiveSurfaceId ?? null)
                : rawActiveSurfaceId === "pull-request"
                  ? (surfaces.find((surface) => surface.kind === "pull-request")?.id ?? null)
                  : null;
              const isOpen =
                surfaces.length > 0 &&
                (typeof validThreadState?.isOpen === "boolean"
                  ? validThreadState.isOpen
                  : persistedActiveSurfaceId !== null);
              const activeSurfaceId =
                persistedActiveSurfaceId ??
                (isOpen || rawActiveSurfaceId === "agents" ? (surfaces[0]?.id ?? null) : null);
              const dismissedAgentAuxEntityIds = Array.isArray(
                validThreadState?.dismissedAgentAuxEntityIds,
              )
                ? mergeDismissedAgentAuxEntityIds(
                    undefined,
                    validThreadState.dismissedAgentAuxEntityIds,
                  )
                : [];
              return [
                threadKey,
                {
                  isOpen,
                  surfaces,
                  activeSurfaceId,
                  ...(typeof validThreadState?.proactiveDiffTurnId === "string"
                    ? { proactiveDiffTurnId: RunId.make(validThreadState.proactiveDiffTurnId) }
                    : {}),
                  ...(Array.isArray(validThreadState?.dismissedDeviceSurfaceIds)
                    ? {
                        dismissedDeviceSurfaceIds:
                          validThreadState.dismissedDeviceSurfaceIds.filter(
                            (id): id is string => typeof id === "string",
                          ),
                      }
                    : {}),
                  ...(dismissedAgentAuxEntityIds.length > 0 ? { dismissedAgentAuxEntityIds } : {}),
                  ...(validThreadState?.agentAuxUserClosed === true
                    ? { agentAuxUserClosed: true }
                    : {}),
                  ...(Array.isArray(validThreadState?.autoOpenedPlanIds)
                    ? {
                        autoOpenedPlanIds: validThreadState.autoOpenedPlanIds
                          .filter((id): id is string => typeof id === "string" && id.length > 0)
                          .slice(-50),
                      }
                    : {}),
                  ...(Array.isArray(validThreadState?.dismissedPlanIds)
                    ? {
                        dismissedPlanIds: validThreadState.dismissedPlanIds
                          .filter((id): id is string => typeof id === "string" && id.length > 0)
                          .slice(-50),
                      }
                    : {}),
                  ...(validThreadState?.maximized === true ? { maximized: true as const } : {}),
                },
              ];
            }),
        )
      : {};
  const threadPanelVisibilityByThreadKey =
    "threadPanelVisibilityByThreadKey" in persistedState &&
    persistedState.threadPanelVisibilityByThreadKey &&
    typeof persistedState.threadPanelVisibilityByThreadKey === "object"
      ? Object.fromEntries(
          Object.entries(
            persistedState.threadPanelVisibilityByThreadKey as Record<string, unknown>,
          ).flatMap(([threadKey, value]) => {
            if (!value || typeof value !== "object" || !("inlineOpen" in value)) return [];
            return value.inlineOpen === false
              ? [[threadKey, { inlineOpen: false, popoverOpen: false }]]
              : [];
          }),
        )
      : {};
  return { byThreadKey, threadPanelVisibilityByThreadKey };
}

export const useRightPanelStore = create<RightPanelStoreState>()(
  persist(
    (set, get) => ({
      byThreadKey: {},
      pendingMaximizeThreadKey: null,
      requestMaximize: (ref) => set({ pendingMaximizeThreadKey: scopedThreadKey(ref) }),
      consumeMaximizeRequest: (ref) => {
        if (get().pendingMaximizeThreadKey !== scopedThreadKey(ref)) return false;
        set({ pendingMaximizeThreadKey: null });
        return true;
      },
      threadPanelVisibilityByThreadKey: {},
      paneOverviewOpenByPaneId: {},
      setPaneOverviewOpen: (paneId, open) =>
        set((state) => {
          if (state.paneOverviewOpenByPaneId[paneId] === open) return state;
          return {
            paneOverviewOpenByPaneId: {
              ...state.paneOverviewOpenByPaneId,
              [paneId]: open,
            },
          };
        }),
      togglePaneOverview: (paneId, fallbackOpen = true) =>
        set((state) => {
          const current = state.paneOverviewOpenByPaneId[paneId] ?? fallbackOpen;
          return {
            paneOverviewOpenByPaneId: {
              ...state.paneOverviewOpenByPaneId,
              [paneId]: !current,
            },
          };
        }),
      clearPaneOverview: (paneId) =>
        set((state) => {
          if (!(paneId in state.paneOverviewOpenByPaneId)) return state;
          const { [paneId]: _removed, ...rest } = state.paneOverviewOpenByPaneId;
          return { paneOverviewOpenByPaneId: rest };
        }),
      splitDockOpen: false,
      splitDockMaximized: false,
      splitGlobalWallpaperOpen: false,
      setSplitDockOpen: (open) =>
        set((state) =>
          state.splitDockOpen === open && (open || !state.splitDockMaximized)
            ? state
            : {
                splitDockOpen: open,
                ...(open ? {} : { splitDockMaximized: false }),
              },
        ),
      setSplitDockMaximized: (maximized) =>
        set((state) =>
          state.splitDockMaximized === maximized ? state : { splitDockMaximized: maximized },
        ),
      setSplitGlobalWallpaperOpen: (open) =>
        set((state) =>
          state.splitGlobalWallpaperOpen === open
            ? state
            : {
                splitGlobalWallpaperOpen: open,
                ...(open ? { splitDockOpen: true, splitDockMaximized: false } : {}),
              },
        ),
      toggleSplitGlobalWallpaper: () =>
        set((state) =>
          state.splitGlobalWallpaperOpen
            ? {
                splitGlobalWallpaperOpen: false,
                splitDockOpen: false,
                splitDockMaximized: false,
              }
            : {
                splitGlobalWallpaperOpen: true,
                splitDockOpen: true,
                splitDockMaximized: false,
              },
        ),
      userActionRevisionByThreadKey: {},
      closeRevisionByThreadKey: {},
      knownAgentAuxEntityIdsByThreadKey: {},
      syncKnownAgentAuxEntityIds: (ref, entityIds) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const normalized = mergeDismissedAgentAuxEntityIds(undefined, entityIds);
          const existing = state.knownAgentAuxEntityIdsByThreadKey[threadKey];
          if (normalized.length === 0) {
            if (!existing) return state;
            const { [threadKey]: _removed, ...rest } = state.knownAgentAuxEntityIdsByThreadKey;
            return { knownAgentAuxEntityIdsByThreadKey: rest };
          }
          if (
            existing &&
            existing.length === normalized.length &&
            existing.every((id, index) => id === normalized[index])
          ) {
            return state;
          }
          return {
            knownAgentAuxEntityIdsByThreadKey: {
              ...state.knownAgentAuxEntityIdsByThreadKey,
              [threadKey]: normalized,
            },
          };
        }),
      dismissAgentAuxEntities: (ref, entityIds, markUserClosed = true) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const snapshot =
            entityIds !== undefined
              ? entityIds
              : (state.knownAgentAuxEntityIdsByThreadKey[threadKey] ?? []);
          return automaticUpdate(state, threadKey, (current) => {
            const merged = mergeDismissedAgentAuxEntityIds(
              current.dismissedAgentAuxEntityIds,
              snapshot,
            );
            const nextUserClosed = markUserClosed ? true : current.agentAuxUserClosed;
            const prevDismissed = current.dismissedAgentAuxEntityIds ?? [];
            const dismissedUnchanged =
              merged.length === prevDismissed.length &&
              merged.every((id, idx) => id === prevDismissed[idx]);
            if (dismissedUnchanged && nextUserClosed === current.agentAuxUserClosed) {
              return current;
            }
            return {
              ...current,
              ...(merged.length > 0 ? { dismissedAgentAuxEntityIds: merged } : {}),
              ...(nextUserClosed ? { agentAuxUserClosed: true } : {}),
            };
          });
        }),
      getUserActionRevision: (ref) =>
        get().userActionRevisionByThreadKey[scopedThreadKey(ref)] ?? 0,
      markUserAction: (ref) => {
        const revision = get().getUserActionRevision(ref) + 1;
        set((state) => ({
          userActionRevisionByThreadKey: {
            ...state.userActionRevisionByThreadKey,
            [scopedThreadKey(ref)]: revision,
          },
        }));
        return revision;
      },
      openProactive: (ref, request, expectedUserActionRevision, activateExisting = false) => {
        let opened = false;
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          if (request.kind === "diff") {
            const current = selectThreadRightPanelState(state.byThreadKey, ref);
            if (current.proactiveDiffTurnId === request.turnId) return state;
            const activePanel = selectActiveRightPanel(state.byThreadKey, ref);
            const pullRequestActive =
              activePanel === "pull-request" || activePanel === "pull-requests";
            opened =
              (state.userActionRevisionByThreadKey[threadKey] ?? 0) ===
                expectedUserActionRevision &&
              activePanel !== "diff" &&
              !pullRequestActive;
            // Record the offer even when refused, so a revisit does not retry this turn.
            return automaticUpdate(state, threadKey, (thread) => ({
              ...(opened ? upsertSurface(thread, singletonSurface("diff")) : thread),
              proactiveDiffTurnId: request.turnId,
            }));
          }
          if (
            (state.userActionRevisionByThreadKey[threadKey] ?? 0) !== expectedUserActionRevision
          ) {
            return state;
          }
          // Keep an existing PR tab where the user left it when revisiting a thread.
          if (
            !activateExisting &&
            selectThreadRightPanelState(state.byThreadKey, ref).surfaces.some(
              (entry) => entry.id === request.id,
            )
          ) {
            return state;
          }
          opened = true;
          return automaticUpdate(state, threadKey, (current) => upsertSurface(current, request));
        });
        return opened;
      },
      open: (ref, kind) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            if (kind === "preview") {
              const existing = current.surfaces.find((surface) => surface.kind === "preview");
              return upsertSurface(current, existing ?? browserSurface(null));
            }
            return upsertSurface(current, singletonSurface(kind));
          }),
        ),
      openSessionAssets: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            upsertSurface(current, singletonSurface("session-assets")),
          ),
        ),
      openPlan: (ref, input, automatic = false) => {
        let opened = false;
        set((state) =>
          (automatic ? automaticUpdate : userAction)(state, scopedThreadKey(ref), (current) => {
            const planIdStr = input?.planId !== undefined ? String(input.planId) : undefined;
            if (automatic && planIdStr !== undefined) {
              if (
                current.dismissedPlanIds?.includes(planIdStr) ||
                current.autoOpenedPlanIds?.includes(planIdStr)
              ) {
                return current;
              }
            }
            opened = true;
            const nextSurface: PlanSurface = {
              id: "plan",
              kind: "plan",
              ...(input?.planId !== undefined ? { planId: input.planId } : {}),
              ...(input?.title?.trim() ? { title: input.title.trim() } : {}),
              ...(input?.artifactKind !== undefined ? { artifactKind: input.artifactKind } : {}),
              ...(input?.walkthroughMarkdown !== undefined
                ? { walkthroughMarkdown: input.walkthroughMarkdown }
                : {}),
            };
            const exists = current.surfaces.some((entry) => entry.id === "plan");
            const nextAutoOpened =
              automatic && planIdStr !== undefined
                ? [...new Set([...(current.autoOpenedPlanIds ?? []), planIdStr])].slice(-50)
                : current.autoOpenedPlanIds;
            const nextDismissed =
              !automatic && planIdStr !== undefined && current.dismissedPlanIds
                ? current.dismissedPlanIds.filter((id) => id !== planIdStr)
                : current.dismissedPlanIds;
            const { dismissedPlanIds: _prevDismissed, ...baseCurrent } = current;
            return {
              ...baseCurrent,
              isOpen: true,
              activeSurfaceId: "plan",
              surfaces: exists
                ? current.surfaces.map((entry) => (entry.id === "plan" ? nextSurface : entry))
                : [...current.surfaces, nextSurface],
              ...(nextAutoOpened && nextAutoOpened.length > 0
                ? { autoOpenedPlanIds: nextAutoOpened }
                : {}),
              ...(nextDismissed && nextDismissed.length > 0
                ? { dismissedPlanIds: nextDismissed }
                : {}),
            };
          }),
        );
        return opened;
      },
      openAgentSession: (ref, input) => {
        const surfaceId: `agent-session:${string}` =
          input.id ??
          (`agent-session:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}` as const);
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            // Deduplicate if targeting an already-open real server thread inside this panel.
            if (input.environmentId && input.threadId) {
              const existingByThread = current.surfaces.find(
                (entry): entry is AgentSessionSurface =>
                  entry.kind === "agent-session" &&
                  entry.environmentId === input.environmentId &&
                  entry.threadId === input.threadId,
              );
              if (existingByThread) {
                return {
                  ...current,
                  isOpen: true,
                  activeSurfaceId: existingByThread.id,
                };
              }
            }
            const nextSurface: AgentSessionSurface = {
              id: surfaceId,
              kind: "agent-session",
              title:
                input.title.trim() ||
                resolveConfiguredProviderLabel(
                  input.instanceId ?? input.providerId,
                  input.providerEntries ?? [],
                ),
              providerId: input.providerId,
              ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
              ...(input.model !== undefined ? { model: input.model } : {}),
              ...(input.environmentId !== undefined ? { environmentId: input.environmentId } : {}),
              ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
            };
            const exists = current.surfaces.some((entry) => entry.id === surfaceId);
            return {
              ...current,
              isOpen: true,
              activeSurfaceId: surfaceId,
              surfaces: exists
                ? current.surfaces.map((entry) => (entry.id === surfaceId ? nextSurface : entry))
                : [...current.surfaces, nextSurface],
            };
          }),
        );
        return surfaceId;
      },
      updateAgentSession: (ref, surfaceId, patch) =>
        set((state) =>
          userAction(
            state,
            scopedThreadKey(ref),
            (current) => {
              let changed = false;
              const surfaces = current.surfaces.map((surface) => {
                if (surface.id !== surfaceId || surface.kind !== "agent-session") {
                  return surface;
                }
                changed = true;
                return {
                  ...surface,
                  ...(patch.title !== undefined ? { title: patch.title } : {}),
                  ...(patch.providerId !== undefined ? { providerId: patch.providerId } : {}),
                  ...(patch.instanceId !== undefined ? { instanceId: patch.instanceId } : {}),
                  ...(patch.model !== undefined ? { model: patch.model } : {}),
                  ...(patch.environmentId !== undefined
                    ? { environmentId: patch.environmentId }
                    : {}),
                  ...(patch.threadId !== undefined ? { threadId: patch.threadId } : {}),
                };
              });
              return changed ? { ...current, surfaces } : current;
            },
            false,
            false,
          ),
        ),
      openAgentAux: (ref, input, automatic = false) =>
        set((state) =>
          (automatic ? automaticUpdate : userAction)(state, scopedThreadKey(ref), (current) => {
            const nextSurface: AgentAuxSurface = {
              id: "agent-aux",
              kind: "agent-aux",
              title: input.title.trim() || m(msg("Agent collaboration")),
              auxKind: input.auxKind,
              ...(input.provider !== undefined ? { provider: input.provider } : {}),
              ...(input.providerBrand !== undefined ? { providerBrand: input.providerBrand } : {}),
              ...(input.activeCount !== undefined ? { activeCount: input.activeCount } : {}),
            };
            const exists = current.surfaces.some((entry) => entry.id === "agent-aux");
            const { agentAuxUserClosed: _cleared, ...restCurrent } = current;
            return {
              ...restCurrent,
              isOpen: true,
              activeSurfaceId: "agent-aux",
              surfaces: exists
                ? current.surfaces.map((entry) => (entry.id === "agent-aux" ? nextSurface : entry))
                : [...current.surfaces, nextSurface],
            };
          }),
        ),
      updateAgentAux: (ref, patch) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface): surface is AgentAuxSurface =>
              surface.id === "agent-aux" && surface.kind === "agent-aux",
          );
          if (!existing) return state;
          const nextTitle =
            patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
          const nextAuxKind = patch.auxKind !== undefined ? patch.auxKind : existing.auxKind;
          const nextProvider = patch.provider !== undefined ? patch.provider : existing.provider;
          const nextProviderBrand =
            patch.providerBrand !== undefined ? patch.providerBrand : existing.providerBrand;
          const nextActiveCount =
            patch.activeCount !== undefined ? patch.activeCount : existing.activeCount;
          if (
            nextTitle === existing.title &&
            nextAuxKind === existing.auxKind &&
            nextProvider === existing.provider &&
            nextProviderBrand === existing.providerBrand &&
            nextActiveCount === existing.activeCount
          ) {
            return state;
          }
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === "agent-aux" && surface.kind === "agent-aux"
                ? {
                    ...surface,
                    title: nextTitle,
                    auxKind: nextAuxKind,
                    ...(nextProvider !== undefined ? { provider: nextProvider } : {}),
                    ...(nextProviderBrand !== undefined
                      ? { providerBrand: nextProviderBrand }
                      : {}),
                    ...(nextActiveCount !== undefined ? { activeCount: nextActiveCount } : {}),
                  }
                : surface,
            ),
          }));
        }),
      openDevice: (ref, target, automatic = false) =>
        set((state) =>
          (automatic ? automaticUpdate : userAction)(state, scopedThreadKey(ref), (current) => {
            const id =
              `device:${encodeURIComponent(target.hostId)}:${encodeURIComponent(target.deviceId)}` as const;
            if (automatic && current.dismissedDeviceSurfaceIds?.includes(id)) return current;
            const surface: RightPanelSurface = { id, kind: "device", target };
            const existing = current.surfaces.find((entry) => entry.id === id);
            const surfaces = existing
              ? current.surfaces.filter((entry) => entry.id !== "device")
              : current.surfaces.map((entry) => (entry.id === "device" ? surface : entry));
            return upsertSurface(
              {
                ...current,
                surfaces,
                dismissedDeviceSurfaceIds: (current.dismissedDeviceSurfaceIds ?? []).filter(
                  (entry) => entry !== id,
                ),
              },
              existing ?? surface,
            );
          }),
        ),
      openDevicePicker: (ref, automatic = false) =>
        set((state) =>
          (automatic ? automaticUpdate : userAction)(state, scopedThreadKey(ref), (current) => {
            const existing = current.surfaces.find((entry) => entry.kind === "device");
            return upsertSurface(current, existing ?? singletonSurface("device"));
          }),
        ),
      openThread: (ref, threadId) =>
        set((state) =>
          rightPanelHostRef(ref).threadId === threadId
            ? state
            : userAction(state, scopedThreadKey(ref), (current) => {
                const withoutEmptySideChat = current.surfaces.filter(
                  (surface) => surface.kind !== "side-chat-empty",
                );
                return upsertSurface(
                  { ...current, surfaces: withoutEmptySideChat },
                  threadSurface(threadId),
                );
              }),
        ),
      openLinkedThread: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = linkedThreadSurface(target);
            const next = upsertSurface(current, surface);
            return {
              ...next,
              // A later click may know the title or label an earlier one did not.
              surfaces: next.surfaces.map((entry) =>
                entry.id === surface.id && entry.kind === "linked-thread"
                  ? { ...surface, title: surface.title ?? entry.title }
                  : entry,
              ),
            };
          }),
        ),
      setLinkedThreadTitle: (ref, surfaceId, title) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "linked-thread" || existing.title === title) return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "linked-thread"
                ? { ...surface, title }
                : surface,
            ),
          }));
        }),
      renameDevice: (ref, surfaceId, title) =>
        set((state) =>
          userAction(
            state,
            scopedThreadKey(ref),
            (current) => ({
              ...current,
              surfaces: current.surfaces.map((surface) =>
                surface.id === surfaceId && surface.kind === "device"
                  ? {
                      ...surface,
                      title:
                        title.trim() ||
                        surface.target?.name ||
                        m(msg("Device", { $context: "a simulator or emulator" })),
                    }
                  : surface,
              ),
            }),
            false,
            false,
          ),
        ),
      openBrowser: (ref, tabId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = browserSurface(tabId);
            const withoutPlaceholder = tabId
              ? current.surfaces.filter((entry) => entry.id !== "browser:new")
              : current.surfaces;
            return upsertSurface({ ...current, surfaces: withoutPlaceholder }, surface);
          }),
        ),
      openPullRequest: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = pullRequestSurface(target);
            const withoutEmptyPullRequest = current.surfaces.filter(
              (entry) => entry.kind !== "pull-request-empty",
            );
            const next = upsertSurface({ ...current, surfaces: withoutEmptyPullRequest }, surface);
            const { url, revealUrl } = target;
            if (!url && !revealUrl) return next;
            return {
              ...next,
              surfaces: next.surfaces.map((entry) => {
                if (entry.id !== surface.id || entry.kind !== "pull-request") return entry;
                // A later link replaces one not yet shown.
                const { revealUrl: _previous, ...rest } = entry;
                return { ...rest, ...surface, ...(revealUrl ? { revealUrl } : {}) };
              }),
            };
          }),
        ),
      openIssue: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = issueSurface(target);
            const next = upsertSurface(current, surface);
            return target.url
              ? {
                  ...next,
                  surfaces: next.surfaces.map((entry) =>
                    entry.id === surface.id ? surface : entry,
                  ),
                }
              : next;
          }),
        ),
      setPullRequestDetailTab: (ref, surfaceId, detailTab) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "pull-request" || (existing.detailTab ?? "summary") === detailTab)
            return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "pull-request"
                ? { ...surface, detailTab }
                : surface,
            ),
          }));
        }),
      settlePullRequestReveal: (ref, surfaceId, revealUrl) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "pull-request" || existing.revealUrl !== revealUrl) return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId ? withoutReveal(surface) : surface,
            ),
          }));
        }),
      openFile: (ref, requestedPath, line) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            if (requestedPath === ".") {
              return upsertSurface(current, singletonSurface("files"));
            }
            // Workspace entry paths use '/', including on Windows.
            const relativePath = /^[A-Za-z]:\/+$/.test(requestedPath)
              ? requestedPath
              : requestedPath.replace(/\/+$/, "") || requestedPath;
            const withoutStandaloneExplorer = current.surfaces.filter(
              (surface) => surface.kind !== "files",
            );
            const surfaceId = `file:${relativePath}` as const;
            const existing = withoutStandaloneExplorer.find(
              (surface): surface is Extract<RightPanelSurface, { kind: "file" }> =>
                surface.id === surfaceId && surface.kind === "file",
            );
            const surface = fileSurface(
              relativePath,
              normalizeRevealLine(line),
              (existing?.revealRequestId ?? 0) + 1,
            );
            return {
              ...current,
              isOpen: true,
              activeSurfaceId: surface.id,
              surfaces: existing
                ? withoutStandaloneExplorer.map((entry) =>
                    entry.id === surface.id ? surface : entry,
                  )
                : [...withoutStandaloneExplorer, surface],
            };
          }),
        ),
      navigateFolder: (ref, surfaceId, relativePath, folderTrail, keepSource = false) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0) return current;
            const trail = folderTrail === relativePath ? {} : { folderTrail };
            const target: RightPanelSurface =
              relativePath === ""
                ? { ...singletonSurface("files"), ...trail }
                : { ...fileSurface(relativePath, null, 1), ...trail };
            const source = current.surfaces[index]!;
            const existing = current.surfaces.some(
              (surface, i) => i !== index && surface.id === target.id,
            );
            const surfaces = current.surfaces.flatMap((surface, i) => {
              if (i === index) {
                const kept = keepSource ? [source] : [];
                return existing ? kept : [...kept, target];
              }
              return !existing && target.kind === "file" && surface.kind === "files"
                ? []
                : [surface];
            });
            return { ...current, isOpen: true, activeSurfaceId: target.id, surfaces };
          }),
        ),
      openAttachment: (ref, attachment) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const withoutStandaloneExplorer = current.surfaces.filter(
              (surface) => surface.kind !== "files",
            );
            return upsertSurface(
              { ...current, surfaces: withoutStandaloneExplorer },
              attachmentSurface(attachment),
            );
          }),
        ),
      openTerminal: (ref, terminalId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            upsertSurface(current, terminalSurface(terminalId)),
          ),
        ),
      splitTerminal: (ref, surfaceId, terminalId, direction = "horizontal") =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            isOpen: true,
            activeSurfaceId: surfaceId,
            surfaces: current.surfaces.map((surface) => {
              if (surface.id !== surfaceId || surface.kind !== "terminal") return surface;
              const { splitDirection: _splitDirection, ...baseSurface } = surface;
              return {
                ...baseSurface,
                terminalIds: surface.terminalIds.includes(terminalId)
                  ? surface.terminalIds
                  : [...surface.terminalIds, terminalId],
                activeTerminalId: terminalId,
                ...(direction === "vertical" ? { splitDirection: "vertical" as const } : {}),
              };
            }),
          })),
        ),
      activateTerminal: (ref, surfaceId, terminalId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            activeSurfaceId: surfaceId,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId &&
              surface.kind === "terminal" &&
              surface.terminalIds.includes(terminalId)
                ? { ...surface, activeTerminalId: terminalId }
                : surface,
            ),
          })),
        ),
      closeTerminal: (ref, surfaceId, terminalId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            const surface = current.surfaces.find(
              (entry) => entry.id === surfaceId && entry.kind === "terminal",
            );
            if (!surface || surface.kind !== "terminal") return current;
            const terminalIds = surface.terminalIds.filter((id) => id !== terminalId);
            if (terminalIds.length === 0) {
              const index = current.surfaces.findIndex((entry) => entry.id === surfaceId);
              const surfaces = current.surfaces.filter((entry) => entry.id !== surfaceId);
              const fallback = surfaces[Math.min(index, surfaces.length - 1)] ?? null;
              return {
                ...current,
                isOpen: surfaces.length > 0 && current.isOpen,
                surfaces,
                activeSurfaceId:
                  current.activeSurfaceId === surfaceId
                    ? (fallback?.id ?? null)
                    : current.activeSurfaceId,
              };
            }
            return {
              ...current,
              surfaces: current.surfaces.map((entry) =>
                entry.id === surfaceId && entry.kind === "terminal"
                  ? {
                      ...entry,
                      terminalIds,
                      activeTerminalId:
                        entry.activeTerminalId === terminalId
                          ? (terminalIds.at(-1) ?? terminalIds[0]!)
                          : entry.activeTerminalId,
                    }
                  : entry,
              ),
            };
          }),
        ),
      activateSurface: (ref, surfaceId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => activated(current, surfaceId)),
        ),
      revealSurface: (ref, surfaceId) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => activated(current, surfaceId)),
        ),
      closeSurface: (ref, surfaceId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0) return current;
            const surfaces = current.surfaces.filter((surface) => surface.id !== surfaceId);
            const next = {
              ...current,
              isOpen: surfaces.length > 0 && current.isOpen,
              surfaces,
            };
            if (current.activeSurfaceId !== surfaceId) {
              return next;
            }
            const fallback = surfaces[Math.min(index, surfaces.length - 1)] ?? null;
            return {
              ...next,
              activeSurfaceId: fallback?.id ?? null,
            };
          }),
        ),
      closeOtherSurfaces: (ref, surfaceId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            const surface = current.surfaces.find((entry) => entry.id === surfaceId);
            if (!surface || current.surfaces.length === 1) return current;
            return {
              ...current,
              isOpen: true,
              surfaces: [surface],
              activeSurfaceId: surface.id,
            };
          }),
        ),
      closeSurfacesToRight: (ref, surfaceId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0 || index === current.surfaces.length - 1) return current;
            const surfaces = current.surfaces.slice(0, index + 1);
            const activeStillExists = surfaces.some(
              (surface) => surface.id === current.activeSurfaceId,
            );
            return {
              ...current,
              surfaces,
              activeSurfaceId: activeStillExists ? current.activeSurfaceId : surfaceId,
            };
          }),
        ),
      closeAllSurfaces: (ref) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) =>
            current.surfaces.length === 0
              ? current
              : { ...current, isOpen: false, surfaces: [], activeSurfaceId: null },
          ),
        ),
      moveSurface: (ref, surfaceId, toIndex) =>
        set((state) =>
          updateThread(state, scopedThreadKey(ref), (current) => {
            const fromIndex = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (fromIndex < 0 || fromIndex === toIndex) return current;
            const surfaces = [...current.surfaces];
            surfaces.splice(toIndex, 0, ...surfaces.splice(fromIndex, 1));
            return { ...current, surfaces };
          }),
        ),
      reconcileBrowserSurfaces: (ref, tabIds, hiddenTabIds) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            const validIds = new Set(tabIds.map((tabId) => `browser:${tabId}`));
            const kept = current.surfaces.filter(
              (surface) =>
                surface.kind !== "preview" ||
                (surface.id !== "browser:new" && validIds.has(surface.id)),
            );
            const knownIds = new Set(kept.map((surface) => surface.id));
            const added = tabIds
              .filter((tabId) => !knownIds.has(`browser:${tabId}`) && !hiddenTabIds?.has(tabId))
              .map((tabId) => browserSurface(tabId));
            const surfaces = [...kept, ...added];
            const activeStillExists = surfaces.some(
              (surface) => surface.id === current.activeSurfaceId,
            );
            const fallbackBrowser = surfaces.find((surface) => surface.kind === "preview");
            // A closed session tab was the last surface: hide the panel rather than leave it on
            // the empty picker, as a user close would. A dropped `browser:new` placeholder does not count.
            const closedLastSessionTab =
              surfaces.length === 0 &&
              current.surfaces.some((surface) => surface.kind === "preview" && surface.resourceId);
            return {
              ...current,
              isOpen: closedLastSessionTab ? false : current.isOpen,
              surfaces,
              activeSurfaceId: activeStillExists
                ? current.activeSurfaceId
                : (fallbackBrowser?.id ?? surfaces[0]?.id ?? null),
            };
          }),
        ),
      reconcileFileSurfaces: (ref, workspaceAvailable) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            if (workspaceAvailable) return current;
            const surfaces = current.surfaces.filter(
              (surface) =>
                surface.kind !== "files" &&
                (surface.kind !== "file" || surface.attachment !== undefined),
            );
            if (surfaces.length === current.surfaces.length) return current;
            const activeStillExists = surfaces.some(
              (surface) => surface.id === current.activeSurfaceId,
            );
            return {
              ...current,
              isOpen: surfaces.length > 0 ? current.isOpen : false,
              surfaces,
              activeSurfaceId: activeStillExists
                ? current.activeSurfaceId
                : (surfaces.at(-1)?.id ?? null),
            };
          }),
        ),
      show: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            current.isOpen ? current : { ...current, isOpen: true },
          ),
        ),
      close: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            current.isOpen ? { ...current, isOpen: false } : current,
          ),
        ),
      setMaximized: (ref, maximized) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            if ((current.maximized ?? false) === maximized) return current;
            const { maximized: _maximized, ...rest } = current;
            return maximized ? { ...rest, maximized: true } : rest;
          }),
        ),
      toggleVisibility: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            isOpen: !current.isOpen,
          })),
        ),
      toggle: (ref, kind) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const active = current.surfaces.find(
              (surface) => surface.id === current.activeSurfaceId,
            );
            if (current.isOpen && active?.kind === kind) {
              return { ...current, isOpen: false };
            }
            if (kind === "preview") {
              const existing = current.surfaces.find((surface) => surface.kind === "preview");
              return upsertSurface(current, existing ?? browserSurface(null));
            }
            return upsertSurface(current, singletonSurface(kind));
          }),
        ),
      setThreadPanelOpen: (ref, presentation, open) =>
        set((state) => ({
          threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
            state.threadPanelVisibilityByThreadKey,
            scopedThreadKey(ref),
            (visibility) => {
              const key = presentation === "inline" ? "inlineOpen" : "popoverOpen";
              return visibility[key] === open ? visibility : { ...visibility, [key]: open };
            },
          ),
        })),
      toggleThreadPanel: (ref, presentation) =>
        set((state) => ({
          threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
            state.threadPanelVisibilityByThreadKey,
            scopedThreadKey(ref),
            (visibility) =>
              presentation === "inline"
                ? { ...visibility, inlineOpen: !visibility.inlineOpen }
                : { ...visibility, popoverOpen: !visibility.popoverOpen },
          ),
        })),
      removeThread: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          if (
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.threadPanelVisibilityByThreadKey) &&
            !(threadKey in state.userActionRevisionByThreadKey) &&
            !(threadKey in state.closeRevisionByThreadKey) &&
            !(threadKey in state.knownAgentAuxEntityIdsByThreadKey)
          ) {
            return state;
          }
          const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
          const { [threadKey]: _visibility, ...threadPanelVisibilityByThreadKey } =
            state.threadPanelVisibilityByThreadKey;
          const { [threadKey]: _revision, ...userActionRevisionByThreadKey } =
            state.userActionRevisionByThreadKey;
          const { [threadKey]: _closeRevision, ...closeRevisionByThreadKey } =
            state.closeRevisionByThreadKey;
          const { [threadKey]: _knownAux, ...knownAgentAuxEntityIdsByThreadKey } =
            state.knownAgentAuxEntityIdsByThreadKey;
          return {
            byThreadKey,
            threadPanelVisibilityByThreadKey,
            userActionRevisionByThreadKey,
            closeRevisionByThreadKey,
            knownAgentAuxEntityIdsByThreadKey,
          };
        }),
      activityBarOrder: loadRightPanelActivityOrder(),
      reorderActivityBar: (fromId, toId) =>
        set((state) => {
          const next = reorderRightPanelActivityItems(state.activityBarOrder, fromId, toId);
          saveRightPanelActivityOrder(next);
          return { activityBarOrder: next };
        }),
      resetActivityBarOrder: () =>
        set(() => {
          const next = [...DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER];
          saveRightPanelActivityOrder(next);
          return { activityBarOrder: next };
        }),
    }),
    {
      name: RIGHT_PANEL_STORAGE_KEY,
      version: RIGHT_PANEL_STORAGE_VERSION,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byThreadKey: Object.fromEntries(
          Object.entries(state.byThreadKey).flatMap(([threadKey, threadState]) =>
            isPullRequestsPanelKey(threadKey)
              ? []
              : [
                  [
                    threadKey,
                    { ...threadState, surfaces: threadState.surfaces.map(withoutReveal) },
                  ],
                ],
          ),
        ),
        threadPanelVisibilityByThreadKey: Object.fromEntries(
          Object.entries(state.threadPanelVisibilityByThreadKey).flatMap(
            ([threadKey, visibility]) =>
              visibility.inlineOpen ? [] : [[threadKey, { inlineOpen: false, popoverOpen: false }]],
          ),
        ),
      }),
      migrate: migratePersistedRightPanelState,
    },
  ),
);

useRightPanelStore.subscribe((next, previous) => {
  if (next.closeRevisionByThreadKey === previous.closeRevisionByThreadKey) return;
  for (const [threadKey, revision] of Object.entries(next.closeRevisionByThreadKey)) {
    if (revision === previous.closeRevisionByThreadKey[threadKey]) continue;
    const threadRef = parseScopedThreadKey(threadKey);
    if (!threadRef) continue;
    const before = previous.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
    const after = next.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
    const removed = before.surfaces.filter(
      (surface) => !after.surfaces.some((entry) => entry.id === surface.id),
    );
    const closedInOrder = [
      ...removed.filter((surface) => surface.id !== before.activeSurfaceId),
      ...removed.filter((surface) => surface.id === before.activeSurfaceId),
    ];
    for (const surface of closedInOrder.map(withoutReveal)) {
      if (
        surface.kind === "terminal" ||
        surface.kind === "agent-session" ||
        surface.kind === "agent-aux" ||
        surface.kind === "pull-request-empty" ||
        surface.kind === "side-chat-empty" ||
        (surface.kind === "preview" && surface.resourceId !== null)
      )
        continue;
      useClosedViewStore.getState().remember({ kind: "panel-tab", threadRef, surface });
    }
  }
});

export function selectThreadRightPanelState(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): ThreadRightPanelState {
  if (!ref) return EMPTY_THREAD_STATE;
  return byThreadKey[scopedThreadKey(ref)] ?? EMPTY_THREAD_STATE;
}

export function selectThreadPanelVisibility(
  byThreadKey: Record<string, ThreadPanelVisibility>,
  ref: ScopedThreadRef | null | undefined,
): ThreadPanelVisibility {
  if (!ref) return DEFAULT_THREAD_PANEL_VISIBILITY;
  return byThreadKey[scopedThreadKey(ref)] ?? DEFAULT_THREAD_PANEL_VISIBILITY;
}

export function selectThreadPanelOpen(
  byThreadKey: Record<string, ThreadPanelVisibility>,
  ref: ScopedThreadRef | null | undefined,
  presentation: ThreadPanelPresentation,
): boolean {
  const visibility = selectThreadPanelVisibility(byThreadKey, ref);
  return presentation === "inline" ? visibility.inlineOpen : visibility.popoverOpen;
}

/**
 * Resolves overview panel visibility for either single-pane mode (keyed by threadRef) or
 * split-pane mode (independently keyed by `paneId`, so collapsing Pane A never collapses Pane B).
 */
export function selectPaneOverviewOpen(
  paneOverviewOpenByPaneId: Readonly<Record<string, boolean>>,
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>,
  paneId: string | null | undefined,
  ref: ScopedThreadRef | null | undefined,
  inSplit: boolean,
  defaultSplitOpen = true,
): boolean {
  if (inSplit && paneId) {
    const explicit = paneOverviewOpenByPaneId[paneId];
    if (explicit !== undefined) return explicit;
    return defaultSplitOpen;
  }
  return selectThreadPanelOpen(threadPanelVisibilityByThreadKey, ref, "inline");
}

export function selectActiveRightPanel(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelKind | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (!state.isOpen) return null;
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId)?.kind ?? null;
}

export function selectActiveRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (!state.isOpen) return null;
  return selectSelectedRightPanelSurface(byThreadKey, ref);
}

export function selectSelectedRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId) ?? null;
}
