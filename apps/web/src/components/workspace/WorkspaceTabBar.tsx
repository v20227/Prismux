/* oxlint-disable prismux/no-untranslated-copy -- WorkspaceTabBar uses concise Chinese workspace labels (en.json/zh.json out of scope) */
import {
  ArrowRightLeftIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  FilesIcon,
  FolderMinusIcon,
  FolderPlusIcon,
  GitCompareArrowsIcon,
  GlobeIcon,
  Link2Icon,
  Maximize2Icon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  Minimize2Icon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCcwIcon,
  Rows2Icon,
  SmartphoneIcon,
  TabletSmartphoneIcon,
  TerminalIcon,
  Trash2Icon,
  UngroupIcon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
} from "react";

import { isElectron } from "../../env";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { AgentBrandLogo } from "../../prismux/agentBrand";
import { ChiefSecretaryAvatar, isChiefSessionTab } from "../../prismux/ChiefSecretaryAvatar";
import { useOptionalPrismuxChiefSlot } from "../../prismux/PrismuxRuntimeProvider";
import { OverviewPanelIcon } from "../../prismux/PrismuxWallpaperBridge";
import { prefetchThreadSnapshot } from "../../state/threads";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  dispatchSplitDragEvent,
  hasSplitDragMime,
  readSplitDragDataTransfer,
  WORKSPACE_TAB_DRAG_MIME,
  writeSplitDragDataTransfer,
  type SplitDragPayload,
  type SplitDropZone,
} from "./splitAnything.logic";
import {
  buildPaneTabRenderItems,
  computeReorderTargetIndex,
  computeTabStripDragScrollDelta,
  computeTabStripScrollEdges,
  getTabGroupColorMeta,
  getTabGroupColorTokens,
  resolveTabDropIntent,
  TAB_STRIP_SCROLL_EDGE_EPSILON_PX,
  WORKSPACE_TAB_GROUP_COLORS,
  type TabDropIntent,
  type TabGroupSurfaceMode,
  type WorkspaceTabGroupColor,
} from "./tabGroups.logic";
import { WorkspaceNewTabPopover, type WorkspaceNewTabPopoverProps } from "./WorkspaceNewTabPopover";
import {
  useWorkspaceTabsStore,
  WORKSPACE_MAX_SPLIT_PANES,
  type SplitDirection,
  type WorkspacePane,
  type WorkspaceTab,
  type WorkspaceTabGroup,
} from "./workspaceTabsStore";

export { WORKSPACE_TAB_DRAG_MIME };

const SCROLL_EDGE_EPSILON = TAB_STRIP_SCROLL_EDGE_EPSILON_PX;
const GROUP_TOGGLE_DOUBLE_CLICK_COOLDOWN_MS = 350;
const TAB_STRIP_EDGE_FADE_PX = 28;
const TAB_SCROLL_EDGE_CLEARANCE_PX = 36;
const WHEEL_SMOOTH_TAU_MS = 48;
const WHEEL_LINE_HEIGHT_PX = 16;
const TAB_INDICATOR_INSET_PX = 8;
const DRAG_AUTO_SCROLL_EDGE_PX = 36;
const EMPTY_TAB_GROUPS: Readonly<Record<string, WorkspaceTabGroup>> = {};

interface ScrollEdgeState {
  readonly left: boolean;
  readonly right: boolean;
}

interface ActiveIndicatorMetrics {
  readonly left: number;
  readonly width: number;
  readonly animate: boolean;
  readonly color?: string | undefined;
}

interface WheelKineticState {
  rafId: number | null;
  target: number;
  current: number;
  lastTime: number | null;
}

interface DragAutoScrollState {
  rafId: number | null;
  delta: number;
}

interface RevealTrackingState {
  initialized: boolean;
  tabId: string | null;
  index: number;
}

type TabDropTargetState =
  | { readonly kind: "tab"; readonly tabId: string; readonly intent: TabDropIntent }
  | {
      readonly kind: "group-badge";
      readonly groupId: string;
      readonly intent: "into" | "before" | "after";
    }
  | null;

interface GroupPopoverState {
  readonly groupId: string;
  readonly anchorEl: HTMLElement | null;
}

interface TabContextMenuState {
  readonly tabId: string;
  readonly x: number;
  readonly y: number;
}

function cancelWheelKinetic(state: WheelKineticState): void {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
    state.lastTime = null;
  }
}

function cancelDragAutoScroll(state: DragAutoScrollState): void {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  state.delta = 0;
}

function detectTabBarSurfaceMode(el: HTMLElement | null): TabGroupSurfaceMode {
  if (typeof document === "undefined") return "light";
  const docEl = document.documentElement;
  const isDark = docEl.classList.contains("dark") || Boolean(el?.closest(".dark"));
  const isGlass =
    docEl.getAttribute("data-pmx-glass") === "1" || Boolean(el?.closest('[data-pmx-glass="1"]'));
  if (isGlass) {
    return isDark ? "glass-dark" : "glass-light";
  }
  return isDark ? "dark" : "light";
}

function getOffsetLeftWithin(el: HTMLElement, ancestor: HTMLElement | null): number {
  if (!ancestor) return el.offsetLeft;
  let total = 0;
  let current: HTMLElement | null = el;
  while (current && current !== ancestor) {
    total += current.offsetLeft;
    current = current.offsetParent as HTMLElement | null;
  }
  return current === ancestor ? total : el.offsetLeft;
}

function measureActiveIndicatorBounds(
  targetEl: HTMLElement | null,
  tabListEl: HTMLElement | null,
  insetPx = TAB_INDICATOR_INSET_PX,
): { readonly left: number; readonly width: number } | null {
  if (!targetEl) return null;
  const targetRect = targetEl.getBoundingClientRect();
  const listRect = tabListEl?.getBoundingClientRect() ?? null;
  if (targetRect.width > 0 && listRect && listRect.width > 0) {
    const rawLeft = targetRect.left - listRect.left;
    const clampedInset = Math.min(insetPx, Math.max(2, Math.floor(targetRect.width * 0.2)));
    return {
      left: Math.round((rawLeft + clampedInset) * 100) / 100,
      width: Math.max(12, Math.round((targetRect.width - clampedInset * 2) * 100) / 100),
    };
  }
  const clampedInset = Math.min(insetPx, Math.max(2, Math.floor(targetEl.offsetWidth * 0.2)));
  return {
    left: getOffsetLeftWithin(targetEl, tabListEl) + clampedInset,
    width: Math.max(12, targetEl.offsetWidth - clampedInset * 2),
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function readMonotonicNowMs(): number {
  return performance.now();
}

function clampScrollLeft(value: number, maxScrollLeft: number): number {
  if (maxScrollLeft <= 0) return 0;
  return Math.max(0, Math.min(maxScrollLeft, value));
}

function measureScrollEdges(viewport: HTMLElement, tabList: HTMLElement | null): ScrollEdgeState {
  const viewportRect = viewport.getBoundingClientRect();
  const listRect = tabList?.getBoundingClientRect() ?? null;
  return computeTabStripScrollEdges(
    {
      scrollLeft: viewport.scrollLeft,
      scrollWidth: viewport.scrollWidth,
      clientWidth: viewport.clientWidth,
      contentRectWidth: listRect?.width ?? null,
      viewportRectWidth: viewportRect.width,
    },
    SCROLL_EDGE_EPSILON,
  );
}

function buildScrollEdgeMaskStyle(
  canScrollLeft: boolean,
  canScrollRight: boolean,
): CSSProperties | undefined {
  if (!canScrollLeft && !canScrollRight) return undefined;
  const fade = `${TAB_STRIP_EDGE_FADE_PX}px`;
  const gradient =
    canScrollLeft && canScrollRight
      ? `linear-gradient(to right, transparent 0px, black ${fade}, black calc(100% - ${fade}), transparent 100%)`
      : canScrollLeft
        ? `linear-gradient(to right, transparent 0px, black ${fade}, black 100%)`
        : `linear-gradient(to right, black 0px, black calc(100% - ${fade}), transparent 100%)`;
  return {
    maskImage: gradient,
    WebkitMaskImage: gradient,
  };
}

function normalizeWheelDelta(delta: number, deltaMode: number, pageSize: number): number {
  if (deltaMode === 1) return delta * WHEEL_LINE_HEIGHT_PX;
  if (deltaMode === 2) return delta * Math.max(1, pageSize);
  return delta;
}

function computeRevealScrollLeft(
  viewport: HTMLElement,
  targetEl: HTMLElement,
  tabListEl: HTMLElement | null,
): number | null {
  const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
  if (maxScrollLeft <= SCROLL_EDGE_EPSILON) return null;

  const viewWidth = viewport.clientWidth;
  const viewLeft = viewport.scrollLeft;
  const viewRight = viewLeft + viewWidth;
  const tabLeft = getOffsetLeftWithin(targetEl, tabListEl);
  const tabWidth = targetEl.offsetWidth;
  const tabRight = tabLeft + tabWidth;

  const clearance = Math.min(
    TAB_SCROLL_EDGE_CLEARANCE_PX,
    Math.max(8, Math.floor((viewWidth - tabWidth) / 2)),
  );

  const leftSafeBound = viewLeft <= SCROLL_EDGE_EPSILON ? 0 : viewLeft + clearance;
  const rightSafeBound =
    viewLeft >= maxScrollLeft - SCROLL_EDGE_EPSILON ? viewport.scrollWidth : viewRight - clearance;

  if (tabLeft >= leftSafeBound && tabRight <= rightSafeBound) {
    return null;
  }

  const completelyOutside = tabRight <= viewLeft || tabLeft >= viewRight;
  let target: number;
  if (completelyOutside) {
    target = tabLeft - (viewWidth - tabWidth) / 2;
  } else if (tabLeft < leftSafeBound) {
    target = tabLeft <= clearance ? 0 : tabLeft - clearance;
  } else {
    target =
      tabRight >= viewport.scrollWidth - clearance
        ? maxScrollLeft
        : tabRight - viewWidth + clearance;
  }

  const clamped = clampScrollLeft(target, maxScrollLeft);
  if (clamped <= clearance && tabLeft <= clearance) {
    return 0;
  }
  if (maxScrollLeft - clamped <= clearance && viewport.scrollWidth - tabRight <= clearance) {
    return maxScrollLeft;
  }
  return Math.abs(clamped - viewLeft) <= SCROLL_EDGE_EPSILON ? null : clamped;
}

export interface WorkspaceTabBarProps {
  readonly pane: WorkspacePane;
  readonly tabs: ReadonlyArray<WorkspaceTab>;
  readonly tabGroups?: Readonly<Record<string, WorkspaceTabGroup>> | undefined;
  readonly chiefThreadIds?: ReadonlySet<string> | undefined;
  readonly isFocused: boolean;
  readonly paneCount: number;
  readonly otherPaneIds: ReadonlyArray<string>;
  readonly touchesTopEdge: boolean;
  readonly touchesLeftEdge: boolean;
  readonly touchesRightEdge: boolean;
  readonly tabBarRef?: Ref<HTMLDivElement> | undefined;
  readonly topbarRightSlotRef?: Ref<HTMLDivElement> | undefined;
  readonly fallbackRightControls?: ReactNode | undefined;
  readonly showSplitControls?: boolean | undefined;
  readonly paneOverviewAvailable?: boolean | undefined;
  readonly paneOverviewOpen?: boolean | undefined;
  readonly onTogglePaneOverview?: ((paneId: string) => void) | undefined;
  readonly newTabPopover: Omit<WorkspaceNewTabPopoverProps, "paneId" | "canSplit">;
  readonly onActivateTab: (paneId: string, tabId: string) => void;
  readonly onCloseTab: (paneId: string, tabId: string) => void;
  readonly onCloseOtherTabs?: ((paneId: string, keepTabId: string) => void) | undefined;
  readonly onSplitPane: (paneId: string, direction: SplitDirection) => void;
  readonly onMoveTabToNewSplit?:
    | ((tabId: string, fromPaneId: string, direction: SplitDirection) => void)
    | undefined;
  readonly onResetSplitRatio?: (() => void) | undefined;
  readonly onClosePane: (paneId: string) => void;
  readonly onMoveTabToPane: (
    tabId: string,
    fromPaneId: string,
    toPaneId: string,
    insertIndex?: number,
  ) => void;
  readonly onReorderTab: (paneId: string, tabId: string, targetIndex: number) => void;
  readonly onDropItemIntoPane?:
    | ((payload: SplitDragPayload, targetPaneId: string, zone: SplitDropZone) => void)
    | undefined;
  readonly onCreateTabGroup?:
    | ((
        paneId: string,
        tabIds: ReadonlyArray<string>,
        options?: {
          readonly title?: string | undefined;
          readonly color?: WorkspaceTabGroupColor | undefined;
          readonly collapsed?: boolean | undefined;
        },
      ) => string | null)
    | undefined;
  readonly onUpdateTabGroup?:
    | ((
        groupId: string,
        patch: Partial<Pick<WorkspaceTabGroup, "title" | "color" | "collapsed">>,
      ) => void)
    | undefined;
  readonly onToggleTabGroupCollapsed?: ((groupId: string) => void) | undefined;
  readonly onAddTabToGroup?:
    | ((tabId: string, groupId: string, insertIndex?: number) => void)
    | undefined;
  readonly onRemoveTabFromGroup?: ((tabId: string) => void) | undefined;
  readonly onUngroupTabGroup?: ((groupId: string) => void) | undefined;
  readonly onCloseTabGroup?: ((groupId: string) => void) | undefined;
  readonly onReorderTabGroup?:
    | ((paneId: string, groupId: string, targetIndex: number) => void)
    | undefined;
  readonly onMoveTabGroupToPane?:
    | ((groupId: string, fromPaneId: string, toPaneId: string, insertIndex?: number) => void)
    | undefined;
  readonly onOpenTabInGroup?: ((groupId: string, paneId: string) => void) | undefined;
}

function renderTabLeadingIcon(
  tab: WorkspaceTab,
  chiefContext?: {
    readonly chiefServerThreadId?: string | null | undefined;
    readonly chiefThreadIds?: ReadonlySet<string> | undefined;
  },
): ReactNode {
  switch (tab.kind) {
    case "terminal":
      if (tab.cliMode && tab.providerId) {
        return (
          <span className="inline-flex shrink-0 items-center gap-0.5">
            <AgentBrandLogo provider={tab.providerId} size={13} className="shrink-0" />
            <TerminalIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          </span>
        );
      }
      return <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "diff":
      return (
        <GitCompareArrowsIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      );
    case "browser":
      return <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "simulator":
      return <SmartphoneIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "files":
      return <FilesIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "related":
      return <Link2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "device":
      return (
        <TabletSmartphoneIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      );
    case "side-chat":
      return (
        <MessageSquarePlusIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      );
    case "thread":
    case "draft":
    case "agent":
      if (isChiefSessionTab(tab, chiefContext?.chiefServerThreadId, chiefContext?.chiefThreadIds)) {
        return <ChiefSecretaryAvatar size={15} alt={tab.title || "主秘书会话"} />;
      }
      return tab.providerId ? (
        <AgentBrandLogo provider={tab.providerId} size={13} className="shrink-0" />
      ) : (
        <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      );
  }
}

interface TabGroupManagePopoverContentProps {
  readonly group: WorkspaceTabGroup;
  readonly groupTabs: ReadonlyArray<WorkspaceTab>;
  readonly chiefContext?: {
    readonly chiefServerThreadId?: string | null | undefined;
    readonly chiefThreadIds?: ReadonlySet<string> | undefined;
  };
  readonly activeTabId: string | null;
  readonly surfaceMode: TabGroupSurfaceMode;
  readonly onUpdateGroup: (
    patch: Partial<Pick<WorkspaceTabGroup, "title" | "color" | "collapsed">>,
  ) => void;
  readonly onActivateMemberTab: (tabId: string) => void;
  readonly onRemoveMemberFromGroup: (tabId: string) => void;
  readonly onCloseMemberTab: (tabId: string) => void;
  readonly onNewTabInGroup: () => void;
  readonly onToggleCollapsed: () => void;
  readonly onUngroup: () => void;
  readonly onCloseGroup: () => void;
  readonly onClosePopover: () => void;
}

function TabGroupManagePopoverContent(props: TabGroupManagePopoverContentProps) {
  const {
    group,
    groupTabs,
    chiefContext,
    activeTabId,
    surfaceMode,
    onUpdateGroup,
    onActivateMemberTab,
    onRemoveMemberFromGroup,
    onCloseMemberTab,
    onNewTabInGroup,
    onToggleCollapsed,
    onUngroup,
    onCloseGroup,
    onClosePopover,
  } = props;
  const tokens = getTabGroupColorTokens(group.color, surfaceMode);

  return (
    <div
      data-workspace-tab-group-editor={group.id}
      className="flex flex-col gap-1.5 p-1"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      {/* Top inline rename + 8-color dot palette */}
      <div className="flex flex-col gap-2">
        <input
          type="text"
          value={group.title}
          placeholder="输入组名..."
          aria-label="标签组名称"
          data-workspace-tab-group-title-input={group.id}
          autoFocus
          onChange={(event) => {
            onUpdateGroup({ title: event.target.value });
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              onClosePopover();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClosePopover();
            }
          }}
          className="h-7 min-w-0 w-full rounded-md border border-border/75 bg-background/80 px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground/75 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        />

        <div
          role="radiogroup"
          aria-label="选择标签组颜色"
          className="grid grid-cols-8 gap-1 px-0.5 py-0.5"
        >
          {WORKSPACE_TAB_GROUP_COLORS.map((colorOption) => {
            const meta = getTabGroupColorMeta(colorOption);
            const colorTokens = getTabGroupColorTokens(colorOption, surfaceMode);
            const selected = group.color === colorOption;
            return (
              <button
                key={colorOption}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={meta.colorName}
                data-workspace-tab-group-color-option={colorOption}
                onClick={() => onUpdateGroup({ color: colorOption })}
                style={{
                  backgroundColor: colorTokens.swatchBg,
                  boxShadow: selected
                    ? `0 0 0 2px var(--background), 0 0 0 3.5px ${colorTokens.ringBorder}`
                    : undefined,
                }}
                className="flex size-5 cursor-pointer items-center justify-center rounded-full outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
              >
                {selected ? (
                  <CheckIcon className="size-3" style={{ color: colorTokens.pillFg }} aria-hidden />
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="my-0.5 h-px bg-border/65" />

      {/* Middle member tabs list */}
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center justify-between gap-2 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              style={{ backgroundColor: tokens.swatchBg }}
              className="size-2 shrink-0 rounded-full"
            />
            <span className="truncate">组内标签</span>
          </span>
          <span className="shrink-0 tabular-nums">{groupTabs.length} 项</span>
        </div>

        <div className="flex max-h-52 flex-col gap-0.5 overflow-y-auto py-0.5">
          {groupTabs.map((memberTab) => {
            const memberActive = activeTabId === memberTab.id;
            return (
              <div
                key={memberTab.id}
                data-workspace-tab-group-popover-tab={memberTab.id}
                data-active={memberActive ? "true" : "false"}
                className={cn(
                  "group/row flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors",
                  memberActive
                    ? "bg-accent/75 font-medium text-foreground"
                    : "text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground",
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    onActivateMemberTab(memberTab.id);
                    onClosePopover();
                  }}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {renderTabLeadingIcon(memberTab, chiefContext)}
                  <span className="min-w-0 flex-1 truncate">{memberTab.title}</span>
                </button>
                <button
                  type="button"
                  aria-label={`将「${memberTab.title}」移出分组`}
                  data-workspace-tab-group-popover-ungroup-tab={memberTab.id}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemoveMemberFromGroup(memberTab.id);
                  }}
                  className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground/75 opacity-60 outline-none transition-opacity hover:bg-foreground/12 hover:text-foreground hover:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <FolderMinusIcon className="size-3" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label={`关闭标签页 ${memberTab.title}`}
                  data-workspace-tab-group-popover-close-tab={memberTab.id}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCloseMemberTab(memberTab.id);
                  }}
                  className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground/75 opacity-60 outline-none transition-opacity hover:bg-foreground/12 hover:text-foreground hover:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <XIcon className="size-3" aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="my-0.5 h-px bg-border/65" />

      {/* Bottom group actions */}
      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          data-workspace-tab-group-action="new-tab"
          onClick={() => {
            onNewTabInGroup();
            onClosePopover();
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground outline-none transition-colors hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span>在组中新建标签页</span>
        </button>

        <button
          type="button"
          data-workspace-tab-group-action="toggle-collapse"
          onClick={() => {
            onToggleCollapsed();
            onClosePopover();
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground outline-none transition-colors hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {group.collapsed ? (
            <Maximize2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <Minimize2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span>{group.collapsed ? "展开分组" : "收起分组"}</span>
        </button>

        <button
          type="button"
          data-workspace-tab-group-action="ungroup"
          onClick={() => {
            onUngroup();
            onClosePopover();
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground outline-none transition-colors hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <UngroupIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span>取消分组</span>
        </button>

        <button
          type="button"
          data-workspace-tab-group-action="close-group"
          onClick={() => {
            onCloseGroup();
            onClosePopover();
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-destructive outline-none transition-colors hover:bg-destructive/12 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <Trash2Icon className="size-3.5 shrink-0" aria-hidden />
          <span>关闭整组</span>
        </button>
      </div>
    </div>
  );
}

export const WorkspaceTabBar = memo(function WorkspaceTabBar(props: WorkspaceTabBarProps) {
  const chiefSlice = useOptionalPrismuxChiefSlot();
  const {
    pane,
    tabs,
    tabGroups = EMPTY_TAB_GROUPS,
    chiefThreadIds,
    isFocused,
    paneCount,
    otherPaneIds,
    touchesTopEdge,
    touchesLeftEdge,
    touchesRightEdge,
    tabBarRef,
    topbarRightSlotRef,
    fallbackRightControls,
    showSplitControls = true,
    paneOverviewAvailable = false,
    paneOverviewOpen = false,
    onTogglePaneOverview,
    newTabPopover,
    onActivateTab,
    onCloseTab,
    onCloseOtherTabs,
    onSplitPane,
    onMoveTabToNewSplit,
    onResetSplitRatio,
    onClosePane,
    onMoveTabToPane,
    onReorderTab,
    onDropItemIntoPane,
    onCreateTabGroup,
    onUpdateTabGroup,
    onToggleTabGroupCollapsed,
    onAddTabToGroup,
    onRemoveTabFromGroup,
    onUngroupTabGroup,
    onCloseTabGroup,
    onReorderTabGroup,
    onMoveTabGroupToPane,
    onOpenTabInGroup,
  } = props;

  const [dropActive, setDropActive] = useState(false);
  const [tabDropTarget, setTabDropTarget] = useState<TabDropTargetState>(null);
  const [draggingGroupedTabId, setDraggingGroupedTabId] = useState<string | null>(null);
  const [ungroupZoneHover, setUngroupZoneHover] = useState(false);
  const [scrollEdges, setScrollEdges] = useState<ScrollEdgeState>({ left: false, right: false });
  const [activeIndicator, setActiveIndicator] = useState<ActiveIndicatorMetrics | null>(null);
  const [surfaceMode, setSurfaceMode] = useState<TabGroupSurfaceMode>(() =>
    detectTabBarSurfaceMode(null),
  );
  const [groupPopover, setGroupPopover] = useState<GroupPopoverState | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null);

  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const tabElementsRef = useRef(new Map<string, HTMLDivElement>());
  const groupBadgeElementsRef = useRef(new Map<string, HTMLButtonElement>());
  const localDragPayloadRef = useRef<SplitDragPayload | null>(null);
  const lastGroupToggleRef = useRef<{ readonly groupId: string; readonly at: number } | null>(null);
  const lastRevealedRef = useRef<RevealTrackingState>({
    initialized: false,
    tabId: null,
    index: -1,
  });
  const wheelKineticRef = useRef<WheelKineticState>({
    rafId: null,
    target: 0,
    current: 0,
    lastTime: null,
  });
  const dragAutoScrollRef = useRef<DragAutoScrollState>({
    rafId: null,
    delta: 0,
  });

  const canSplit = paneCount < WORKSPACE_MAX_SPLIT_PANES;
  const isSplit = paneCount > 1;
  const firstOtherPaneId = otherPaneIds[0] ?? null;
  const renderItems = buildPaneTabRenderItems(tabs, tabGroups, pane.activeTabId);

  const paneGroupsInOrder: WorkspaceTabGroup[] = [];
  const seenPaneGroupIds = new Set<string>();
  for (const item of renderItems) {
    if (item.kind !== "tab" && !seenPaneGroupIds.has(item.group.id)) {
      seenPaneGroupIds.add(item.group.id);
      paneGroupsInOrder.push(item.group);
    }
  }

  const handleCreateTabGroup = (
    paneId: string,
    tabIds: ReadonlyArray<string>,
    options?: {
      readonly title?: string | undefined;
      readonly color?: WorkspaceTabGroupColor | undefined;
      readonly collapsed?: boolean | undefined;
    },
  ) => {
    if (onCreateTabGroup) return onCreateTabGroup(paneId, tabIds, options);
    return useWorkspaceTabsStore.getState().createTabGroup(paneId, tabIds, options);
  };

  const handleUpdateTabGroup = (
    groupId: string,
    patch: Partial<Pick<WorkspaceTabGroup, "title" | "color" | "collapsed">>,
  ) => {
    if (onUpdateTabGroup) {
      onUpdateTabGroup(groupId, patch);
      return;
    }
    useWorkspaceTabsStore.getState().updateTabGroup(groupId, patch);
  };

  const handleToggleTabGroupCollapsed = (groupId: string) => {
    if (onToggleTabGroupCollapsed) {
      onToggleTabGroupCollapsed(groupId);
      return;
    }
    useWorkspaceTabsStore.getState().toggleTabGroupCollapsed(groupId);
  };

  const openGroupManagePopover = (groupId: string, anchorEl: HTMLElement | null) => {
    setTabContextMenu(null);
    setGroupPopover({
      groupId,
      anchorEl,
    });
  };

  const handleGroupBadgeClick = (event: ReactMouseEvent<HTMLButtonElement>, groupId: string) => {
    event.stopPropagation();
    // Ignore the second click of a native double-click so rapid double-clicks never bounce back.
    if (event.detail > 1) {
      return;
    }
    setGroupPopover(null);
    setTabContextMenu(null);
    lastGroupToggleRef.current = { groupId, at: readMonotonicNowMs() };
    handleToggleTabGroupCollapsed(groupId);
  };

  const handleGroupBadgeDoubleClick = (
    event: ReactMouseEvent<HTMLButtonElement>,
    groupId: string,
  ) => {
    // Prevent text selection AND stop bubbling to Electron's drag-region titlebar maximize handler.
    event.preventDefault();
    event.stopPropagation();
    const last = lastGroupToggleRef.current;
    const now = readMonotonicNowMs();
    if (
      last &&
      last.groupId === groupId &&
      now - last.at <= GROUP_TOGGLE_DOUBLE_CLICK_COOLDOWN_MS
    ) {
      return;
    }
    setGroupPopover(null);
    setTabContextMenu(null);
    lastGroupToggleRef.current = { groupId, at: now };
    handleToggleTabGroupCollapsed(groupId);
  };

  const handleGroupBadgeKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    groupId: string,
  ) => {
    if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault();
      event.stopPropagation();
      openGroupManagePopover(groupId, event.currentTarget);
    }
  };

  const handleAddTabToGroup = (tabId: string, groupId: string, insertIndex?: number) => {
    if (onAddTabToGroup) {
      onAddTabToGroup(tabId, groupId, insertIndex);
      return;
    }
    useWorkspaceTabsStore.getState().addTabToGroup(tabId, groupId, insertIndex);
  };

  const handleRemoveTabFromGroup = (tabId: string) => {
    if (onRemoveTabFromGroup) {
      onRemoveTabFromGroup(tabId);
      return;
    }
    useWorkspaceTabsStore.getState().removeTabFromGroup(tabId);
  };

  const handleUngroupTabGroup = (groupId: string) => {
    if (onUngroupTabGroup) {
      onUngroupTabGroup(groupId);
      return;
    }
    useWorkspaceTabsStore.getState().ungroupTabGroup(groupId);
  };

  const handleCloseTabGroup = (groupId: string) => {
    if (onCloseTabGroup) {
      onCloseTabGroup(groupId);
      return;
    }
    useWorkspaceTabsStore.getState().closeTabGroup(groupId);
  };

  const handleReorderTabGroup = (paneId: string, groupId: string, targetIndex: number) => {
    if (onReorderTabGroup) {
      onReorderTabGroup(paneId, groupId, targetIndex);
      return;
    }
    useWorkspaceTabsStore.getState().reorderTabGroup(paneId, groupId, targetIndex);
  };

  const handleMoveTabGroupToPane = (
    groupId: string,
    fromPaneId: string,
    toPaneId: string,
    insertIndex?: number,
  ) => {
    if (onMoveTabGroupToPane) {
      onMoveTabGroupToPane(groupId, fromPaneId, toPaneId, insertIndex);
      return;
    }
    useWorkspaceTabsStore.getState().moveTabGroupToPane(groupId, fromPaneId, toPaneId, insertIndex);
  };

  const handleOpenTabInGroup = (groupId: string) => {
    if (onOpenTabInGroup) {
      onOpenTabInGroup(groupId, pane.id);
      return;
    }
    useWorkspaceTabsStore
      .getState()
      .openTabInGroup(groupId, { kind: "agent", title: "新标签页", reuseExisting: false }, pane.id);
  };

  const handleCloseOtherTabs = (keepTabId: string) => {
    if (onCloseOtherTabs) {
      onCloseOtherTabs(pane.id, keepTabId);
      return;
    }
    for (const candidate of tabs) {
      if (candidate.id !== keepTabId) {
        onCloseTab(pane.id, candidate.id);
      }
    }
  };

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- tracks document/ancestor dark & liquid-glass mode switches so tab group capsule tokens maintain >= 4.5:1 WCAG contrast
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const syncMode = () => {
      const next = detectTabBarSurfaceMode(scrollViewportRef.current);
      setSurfaceMode((prev) => (prev === next ? prev : next));
    };
    syncMode();
    const observer = new MutationObserver(syncMode);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-pmx-glass"],
    });
    const ancestorRoot = scrollViewportRef.current?.closest(".dark, [data-pmx-glass]");
    if (ancestorRoot && ancestorRoot !== document.documentElement) {
      observer.observe(ancestorRoot, {
        attributes: true,
        attributeFilter: ["class", "data-pmx-glass"],
      });
    }
    return () => {
      observer.disconnect();
    };
  }, []);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- mounts DOM ResizeObserver, passive scroll, font-load, and non-passive wheel listeners once on the tab viewport for zero-churn overflow detection, edge masks, and kinetic horizontal wheel scroll
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    const tabList = tabListRef.current;
    if (!viewport || !tabList) return;

    const syncEdges = () => {
      const next = measureScrollEdges(viewport, tabList);
      setScrollEdges((prev) =>
        prev.left === next.left && prev.right === next.right ? prev : next,
      );
    };

    const syncIndicatorOnResize = () => {
      const activeEl =
        tabList.querySelector<HTMLElement>('[data-workspace-tab][data-active="true"]') ??
        tabList.querySelector<HTMLElement>(
          '[data-workspace-tab-group-badge][data-collapsed="true"][data-has-active-tab="true"]',
        );
      const next = measureActiveIndicatorBounds(activeEl, tabList);
      setActiveIndicator((prev) => {
        if (!next) return prev === null ? prev : null;
        if (
          prev &&
          Math.abs(prev.left - next.left) < 0.5 &&
          Math.abs(prev.width - next.width) < 0.5
        ) {
          return prev;
        }
        return {
          left: next.left,
          width: next.width,
          animate: false,
          ...(prev?.color ? { color: prev.color } : {}),
        };
      });
    };

    const handleLayoutMeasure = () => {
      syncEdges();
      syncIndicatorOnResize();
    };

    const stepKineticScroll = (now: number) => {
      const state = wheelKineticRef.current;
      const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      state.target = clampScrollLeft(state.target, maxScrollLeft);

      const dt = state.lastTime === null ? 16.67 : Math.min(Math.max(now - state.lastTime, 1), 64);
      state.lastTime = now;

      const alpha = 1 - Math.exp(-dt / WHEEL_SMOOTH_TAU_MS);
      state.current += (state.target - state.current) * alpha;

      if (Math.abs(state.target - state.current) <= 0.5) {
        viewport.scrollLeft = state.target;
        state.current = state.target;
        state.rafId = null;
        state.lastTime = null;
        return;
      }

      viewport.scrollLeft = state.current;
      state.rafId = requestAnimationFrame(stepKineticScroll);
    };

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      const maxScrollLeft = viewport.scrollWidth - viewport.clientWidth;
      if (maxScrollLeft <= SCROLL_EDGE_EPSILON) return;

      const deltaX = normalizeWheelDelta(event.deltaX, event.deltaMode, viewport.clientWidth);
      const deltaY = normalizeWheelDelta(event.deltaY, event.deltaMode, viewport.clientWidth);

      if (Math.abs(deltaY) <= Math.abs(deltaX) || deltaY === 0) {
        cancelWheelKinetic(wheelKineticRef.current);
        return;
      }

      event.preventDefault();

      if (prefersReducedMotion()) {
        cancelWheelKinetic(wheelKineticRef.current);
        viewport.scrollLeft = clampScrollLeft(viewport.scrollLeft + deltaY, maxScrollLeft);
        syncEdges();
        return;
      }

      const state = wheelKineticRef.current;
      if (state.rafId === null) {
        state.current = viewport.scrollLeft;
        state.target = viewport.scrollLeft;
        state.lastTime = null;
      }

      state.target = clampScrollLeft(state.target + deltaY, maxScrollLeft);
      if (Math.abs(state.target - viewport.scrollLeft) <= 0.5) {
        viewport.scrollLeft = state.target;
        cancelWheelKinetic(wheelKineticRef.current);
        syncEdges();
        return;
      }

      if (state.rafId === null) {
        state.rafId = requestAnimationFrame(stepKineticScroll);
      }
    };

    const handleInterrupt = () => {
      cancelWheelKinetic(wheelKineticRef.current);
    };

    const handleGlobalDragCleanup = () => {
      cancelDragAutoScroll(dragAutoScrollRef.current);
      localDragPayloadRef.current = null;
      setDropActive(false);
      setTabDropTarget(null);
      setDraggingGroupedTabId(null);
      setUngroupZoneHover(false);
    };

    const stopObserving = observeResize([viewport, tabList], handleLayoutMeasure);
    viewport.addEventListener("scroll", syncEdges, { passive: true });
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    viewport.addEventListener("pointerdown", handleInterrupt, { passive: true });
    viewport.addEventListener("dragstart", handleInterrupt, { passive: true });
    document.fonts?.addEventListener("loadingdone", handleLayoutMeasure);
    window.addEventListener("dragend", handleGlobalDragCleanup);
    window.addEventListener("drop", handleGlobalDragCleanup);

    return () => {
      cancelWheelKinetic(wheelKineticRef.current);
      cancelDragAutoScroll(dragAutoScrollRef.current);
      stopObserving();
      viewport.removeEventListener("scroll", syncEdges);
      viewport.removeEventListener("wheel", handleWheel);
      viewport.removeEventListener("pointerdown", handleInterrupt);
      viewport.removeEventListener("dragstart", handleInterrupt);
      document.fonts?.removeEventListener("loadingdone", handleLayoutMeasure);
      window.removeEventListener("dragend", handleGlobalDragCleanup);
      window.removeEventListener("drop", handleGlobalDragCleanup);
    };
  }, []);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- synchronously clamps scrollLeft and re-measures indicator/overflow edges on expand/collapse before paint to eliminate transient false '>' arrows
  useLayoutEffect(() => {
    const viewport = scrollViewportRef.current;
    const tabList = tabListRef.current;
    if (!viewport || !tabList) return;

    const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    if (maxScrollLeft <= SCROLL_EDGE_EPSILON) {
      cancelWheelKinetic(wheelKineticRef.current);
      if (viewport.scrollLeft !== 0) {
        viewport.scrollLeft = 0;
      }
    } else {
      const clamped = clampScrollLeft(viewport.scrollLeft, maxScrollLeft);
      if (clamped !== viewport.scrollLeft) {
        viewport.scrollLeft = clamped;
      }
    }

    const activeId = pane.activeTabId;
    const activeTab = activeId ? (tabs.find((tab) => tab.id === activeId) ?? null) : null;
    const activeTabEl = activeId ? (tabElementsRef.current.get(activeId) ?? null) : null;
    const activeCollapsedBadgeEl =
      !activeTabEl && activeTab?.groupId && tabGroups[activeTab.groupId]?.collapsed
        ? (groupBadgeElementsRef.current.get(activeTab.groupId) ?? null)
        : null;
    const indicatorTargetEl = activeTabEl ?? activeCollapsedBadgeEl;
    const activeGroup =
      activeTab?.groupId && tabGroups[activeTab.groupId] ? tabGroups[activeTab.groupId]! : null;
    const indicatorColor = activeGroup
      ? getTabGroupColorTokens(activeGroup.color, surfaceMode).lineColor
      : undefined;
    const nextBounds = measureActiveIndicatorBounds(indicatorTargetEl, tabList);
    setActiveIndicator((prev) => {
      if (!nextBounds) return prev === null ? prev : null;
      if (
        prev &&
        Math.abs(prev.left - nextBounds.left) < 0.5 &&
        Math.abs(prev.width - nextBounds.width) < 0.5 &&
        prev.color === indicatorColor
      ) {
        return prev;
      }
      return {
        left: nextBounds.left,
        width: nextBounds.width,
        animate: prev !== null,
        ...(indicatorColor ? { color: indicatorColor } : {}),
      };
    });

    const nextEdges = measureScrollEdges(viewport, tabList);
    setScrollEdges((prev) =>
      prev.left === nextEdges.left && prev.right === nextEdges.right ? prev : nextEdges,
    );
  }, [pane.activeTabId, tabs, tabGroups, surfaceMode]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- reveals newly activated or reordered tabs inside the unmasked viewport and glides the GPU active indicator to the active tab geometry
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    const tabList = tabListRef.current;
    if (!viewport) return;

    const activeId = pane.activeTabId;
    const activeIdx = activeId ? tabs.findIndex((tab) => tab.id === activeId) : -1;
    const activeTab = activeIdx >= 0 ? tabs[activeIdx]! : null;
    const activeTabEl = activeId ? (tabElementsRef.current.get(activeId) ?? null) : null;
    const activeCollapsedBadgeEl =
      !activeTabEl && activeTab?.groupId && tabGroups[activeTab.groupId]?.collapsed
        ? (groupBadgeElementsRef.current.get(activeTab.groupId) ?? null)
        : null;
    const revealTargetEl = activeTabEl ?? activeCollapsedBadgeEl;

    const prevRevealed = lastRevealedRef.current;
    const isInitialReveal = !prevRevealed.initialized;
    const selectionMoved =
      isInitialReveal || prevRevealed.tabId !== activeId || prevRevealed.index !== activeIdx;
    lastRevealedRef.current = { initialized: true, tabId: activeId, index: activeIdx };

    if (selectionMoved && revealTargetEl) {
      const targetScrollLeft = computeRevealScrollLeft(viewport, revealTargetEl, tabList);
      if (targetScrollLeft !== null) {
        cancelWheelKinetic(wheelKineticRef.current);
        const behavior: ScrollBehavior =
          !isInitialReveal && !prefersReducedMotion() ? "smooth" : "auto";
        if (behavior === "auto") {
          viewport.scrollLeft = targetScrollLeft;
        } else if (typeof viewport.scrollTo === "function") {
          viewport.scrollTo({ left: targetScrollLeft, behavior: "smooth" });
        } else {
          viewport.scrollLeft = targetScrollLeft;
        }
      }
    }

    const frameId = requestAnimationFrame(() => {
      const currentViewport = scrollViewportRef.current;
      if (!currentViewport) return;
      const nextEdges = measureScrollEdges(currentViewport, tabListRef.current);
      setScrollEdges((prev) =>
        prev.left === nextEdges.left && prev.right === nextEdges.right ? prev : nextEdges,
      );
      const indicatorTargetEl = activeTabEl ?? activeCollapsedBadgeEl;
      const activeGroup =
        activeTab?.groupId && tabGroups[activeTab.groupId] ? tabGroups[activeTab.groupId]! : null;
      const indicatorColor = activeGroup
        ? getTabGroupColorTokens(activeGroup.color, surfaceMode).lineColor
        : undefined;
      const nextBounds = measureActiveIndicatorBounds(indicatorTargetEl, tabListRef.current);
      setActiveIndicator((prev) => {
        if (!nextBounds) return prev === null ? prev : null;
        if (
          prev &&
          Math.abs(prev.left - nextBounds.left) < 0.5 &&
          Math.abs(prev.width - nextBounds.width) < 0.5 &&
          prev.color === indicatorColor
        ) {
          return prev;
        }
        return {
          left: nextBounds.left,
          width: nextBounds.width,
          animate: prev !== null,
          ...(indicatorColor ? { color: indicatorColor } : {}),
        };
      });
    });

    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [pane.activeTabId, tabs, tabGroups, surfaceMode]);

  const updateDragAutoScroll = (clientX: number) => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    const maxScrollLeft = viewport.scrollWidth - viewport.clientWidth;
    if (maxScrollLeft <= SCROLL_EDGE_EPSILON) {
      cancelDragAutoScroll(dragAutoScrollRef.current);
      return;
    }
    const rect = viewport.getBoundingClientRect();
    const delta = computeTabStripDragScrollDelta(rect, clientX, DRAG_AUTO_SCROLL_EDGE_PX);
    if (delta === 0) {
      cancelDragAutoScroll(dragAutoScrollRef.current);
      return;
    }
    if (prefersReducedMotion()) {
      cancelDragAutoScroll(dragAutoScrollRef.current);
      viewport.scrollLeft = clampScrollLeft(viewport.scrollLeft + delta, maxScrollLeft);
      return;
    }

    const state = dragAutoScrollRef.current;
    state.delta = delta;
    if (state.rafId !== null) return;

    const step = () => {
      const currentViewport = scrollViewportRef.current;
      if (!currentViewport || state.delta === 0) {
        cancelDragAutoScroll(state);
        return;
      }
      const currentMax = Math.max(0, currentViewport.scrollWidth - currentViewport.clientWidth);
      if (currentMax <= SCROLL_EDGE_EPSILON) {
        cancelDragAutoScroll(state);
        return;
      }
      const nextScroll = clampScrollLeft(currentViewport.scrollLeft + state.delta, currentMax);
      if (Math.abs(nextScroll - currentViewport.scrollLeft) <= 0.1) {
        cancelDragAutoScroll(state);
        return;
      }
      currentViewport.scrollLeft = nextScroll;
      state.rafId = requestAnimationFrame(step);
    };
    state.rafId = requestAnimationFrame(step);
  };

  const handleStepScroll = (direction: -1 | 1) => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    cancelWheelKinetic(wheelKineticRef.current);
    const step = Math.max(96, Math.round(viewport.clientWidth * 0.7));
    const delta = direction * step;
    const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
    if (typeof viewport.scrollBy === "function") {
      viewport.scrollBy({ left: delta, behavior });
    } else {
      const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      viewport.scrollLeft = clampScrollLeft(viewport.scrollLeft + delta, maxScrollLeft);
    }
    if (behavior === "auto") {
      const next = measureScrollEdges(viewport, tabListRef.current);
      setScrollEdges((prev) =>
        prev.left === next.left && prev.right === next.right ? prev : next,
      );
    }
  };

  const resolveLiveDragPayload = (event: ReactDragEvent): SplitDragPayload | null => {
    return (
      localDragPayloadRef.current ??
      useWorkspaceTabsStore.getState().activeDrag ??
      readSplitDragDataTransfer(event.dataTransfer)
    );
  };

  const resolveDroppedPayload = (event: ReactDragEvent): SplitDragPayload | null => {
    return (
      readSplitDragDataTransfer(event.dataTransfer) ??
      localDragPayloadRef.current ??
      useWorkspaceTabsStore.getState().activeDrag
    );
  };

  const canAcceptDrag = (event: ReactDragEvent): boolean =>
    hasSplitDragMime(event.dataTransfer.types) ||
    localDragPayloadRef.current !== null ||
    useWorkspaceTabsStore.getState().activeDrag !== null;

  const clearDragVisualState = () => {
    cancelDragAutoScroll(dragAutoScrollRef.current);
    setDropActive(false);
    setTabDropTarget(null);
    setUngroupZoneHover(false);
  };

  const finishDragSession = () => {
    clearDragVisualState();
    setDraggingGroupedTabId(null);
    localDragPayloadRef.current = null;
    useWorkspaceTabsStore.getState().setActiveDrag(null);
    dispatchSplitDragEvent(false, null);
  };

  const handleStripDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!canAcceptDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (!dropActive) setDropActive(true);
    updateDragAutoScroll(event.clientX);
  };

  const handleStripDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget as Node | null;
    if (related && event.currentTarget.contains(related)) {
      return;
    }
    clearDragVisualState();
  };

  const handleStripDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const payload = resolveDroppedPayload(event);
    finishDragSession();
    if (!payload) return;
    event.preventDefault();
    event.stopPropagation();
    if (payload.kind === "pane-tab") {
      if (payload.fromPaneId !== pane.id) {
        onMoveTabToPane(payload.tabId, payload.fromPaneId, pane.id);
      } else {
        const draggedTab = tabs.find((candidate) => candidate.id === payload.tabId);
        if (draggedTab?.groupId && tabGroups[draggedTab.groupId]) {
          handleRemoveTabFromGroup(payload.tabId);
          if (tabs.length > 1) {
            onReorderTab(pane.id, payload.tabId, tabs.length - 1);
          }
        }
      }
      return;
    }
    if (payload.kind === "pane-tab-group") {
      if (payload.fromPaneId !== pane.id) {
        handleMoveTabGroupToPane(payload.groupId, payload.fromPaneId, pane.id);
      }
      return;
    }
    if (onDropItemIntoPane) {
      onDropItemIntoPane(payload, pane.id, "center");
    } else {
      useWorkspaceTabsStore.getState().dropItemIntoPane(payload, pane.id, "center");
    }
  };

  const getGroupSpanInPane = (
    groupId: string,
  ): { readonly start: number; readonly end: number } | null => {
    let start = -1;
    let end = -1;
    for (let i = 0; i < tabs.length; i += 1) {
      if (tabs[i]?.groupId === groupId) {
        if (start === -1) start = i;
        end = i;
      }
    }
    return start === -1 ? null : { start, end };
  };

  const handleDropOnTab = (
    event: ReactDragEvent<HTMLDivElement>,
    targetTab: WorkspaceTab,
    targetIndex: number,
  ) => {
    const previousTarget = tabDropTarget;
    const payload = resolveDroppedPayload(event);
    finishDragSession();
    if (!payload) return;
    event.preventDefault();
    event.stopPropagation();

    if (payload.kind === "pane-tab") {
      if (payload.tabId === targetTab.id && payload.fromPaneId === pane.id) {
        return;
      }
      const samePaneDraggedTab =
        payload.fromPaneId === pane.id
          ? (tabs.find((candidate) => candidate.id === payload.tabId) ?? null)
          : null;
      const targetGroupIdForAllow =
        targetTab.groupId && tabGroups[targetTab.groupId] ? targetTab.groupId : null;
      const sameGroupDrag =
        samePaneDraggedTab !== null &&
        targetGroupIdForAllow !== null &&
        samePaneDraggedTab.groupId === targetGroupIdForAllow;
      const allowGroup = payload.tabId !== targetTab.id && !sameGroupDrag;
      const intent: TabDropIntent =
        event.clientX === 0 &&
        event.clientY === 0 &&
        previousTarget?.kind === "tab" &&
        previousTarget.tabId === targetTab.id
          ? previousTarget.intent
          : resolveTabDropIntent({
              rect: event.currentTarget.getBoundingClientRect(),
              clientX: event.clientX,
              allowGroup,
            });

      if (intent === "group" && allowGroup) {
        if (payload.fromPaneId !== pane.id) {
          onMoveTabToPane(payload.tabId, payload.fromPaneId, pane.id);
        }
        const targetGroupId =
          targetTab.groupId && tabGroups[targetTab.groupId] ? targetTab.groupId : null;
        if (targetGroupId) {
          handleAddTabToGroup(payload.tabId, targetGroupId);
        } else {
          handleCreateTabGroup(pane.id, [targetTab.id, payload.tabId]);
        }
        return;
      }

      const targetGroupId =
        targetTab.groupId && tabGroups[targetTab.groupId] ? targetTab.groupId : null;
      const targetGroupSpan = targetGroupId ? getGroupSpanInPane(targetGroupId) : null;
      const desiredSlot = intent === "before" ? targetIndex : targetIndex + 1;

      if (payload.fromPaneId !== pane.id) {
        onMoveTabToPane(payload.tabId, payload.fromPaneId, pane.id, desiredSlot);
        if (
          targetGroupId &&
          targetGroupSpan &&
          desiredSlot > targetGroupSpan.start &&
          desiredSlot <= targetGroupSpan.end
        ) {
          handleAddTabToGroup(payload.tabId, targetGroupId, desiredSlot - targetGroupSpan.start);
        }
        return;
      }

      const fromIndex = tabs.findIndex((t) => t.id === payload.tabId);
      if (fromIndex === -1) return;
      const draggedTab = tabs[fromIndex]!;

      if (
        targetGroupId &&
        targetGroupSpan &&
        draggedTab.groupId !== targetGroupId &&
        desiredSlot > targetGroupSpan.start &&
        desiredSlot <= targetGroupSpan.end
      ) {
        handleAddTabToGroup(payload.tabId, targetGroupId, desiredSlot - targetGroupSpan.start);
        return;
      }

      if (
        draggedTab.groupId &&
        draggedTab.groupId !== targetGroupId &&
        tabGroups[draggedTab.groupId]
      ) {
        const draggedSpan = getGroupSpanInPane(draggedTab.groupId);
        if (
          draggedSpan &&
          (desiredSlot <= draggedSpan.start || desiredSlot >= draggedSpan.end + 1)
        ) {
          handleRemoveTabFromGroup(payload.tabId);
        }
      }

      const reorderTarget = computeReorderTargetIndex({
        fromStart: fromIndex,
        fromEnd: fromIndex,
        targetIndex,
        intent: intent === "after" ? "after" : "before",
      });
      if (reorderTarget !== null) {
        onReorderTab(pane.id, payload.tabId, reorderTarget);
      }
      return;
    }

    if (payload.kind === "pane-tab-group") {
      const intent: "before" | "after" =
        event.clientX === 0 &&
        event.clientY === 0 &&
        previousTarget?.kind === "tab" &&
        previousTarget.tabId === targetTab.id &&
        previousTarget.intent !== "group"
          ? previousTarget.intent
          : resolveTabDropIntent({
                rect: event.currentTarget.getBoundingClientRect(),
                clientX: event.clientX,
                allowGroup: false,
              }) === "after"
            ? "after"
            : "before";

      const targetGroupId =
        targetTab.groupId && tabGroups[targetTab.groupId] ? targetTab.groupId : null;
      if (targetGroupId === payload.groupId && payload.fromPaneId === pane.id) {
        return;
      }
      const targetGroupSpan = targetGroupId ? getGroupSpanInPane(targetGroupId) : null;
      const effectiveTargetIdx = targetGroupSpan
        ? intent === "before"
          ? targetGroupSpan.start
          : targetGroupSpan.end
        : targetIndex;

      if (payload.fromPaneId !== pane.id) {
        const insertAt = intent === "before" ? effectiveTargetIdx : effectiveTargetIdx + 1;
        handleMoveTabGroupToPane(payload.groupId, payload.fromPaneId, pane.id, insertAt);
        return;
      }

      const draggedSpan = getGroupSpanInPane(payload.groupId);
      if (!draggedSpan) return;
      const reorderTarget = computeReorderTargetIndex({
        fromStart: draggedSpan.start,
        fromEnd: draggedSpan.end,
        targetIndex: effectiveTargetIdx,
        intent,
      });
      if (reorderTarget !== null) {
        handleReorderTabGroup(pane.id, payload.groupId, reorderTarget);
      }
      return;
    }

    if (onDropItemIntoPane) {
      onDropItemIntoPane(payload, pane.id, "center");
    } else {
      useWorkspaceTabsStore.getState().dropItemIntoPane(payload, pane.id, "center");
    }
  };

  const handleDropOnGroupBadge = (
    event: ReactDragEvent<HTMLButtonElement>,
    group: WorkspaceTabGroup,
    startIndex: number,
    memberCount: number,
  ) => {
    const previousTarget = tabDropTarget;
    const payload = resolveDroppedPayload(event);
    finishDragSession();
    if (!payload) return;
    event.preventDefault();
    event.stopPropagation();

    if (payload.kind === "pane-tab") {
      const samePaneDraggedTab =
        payload.fromPaneId === pane.id
          ? (tabs.find((candidate) => candidate.id === payload.tabId) ?? null)
          : null;
      if (samePaneDraggedTab?.groupId === group.id) {
        handleRemoveTabFromGroup(payload.tabId);
        onReorderTab(pane.id, payload.tabId, startIndex);
        return;
      }
      handleAddTabToGroup(payload.tabId, group.id);
      return;
    }

    if (payload.kind === "pane-tab-group") {
      if (payload.groupId === group.id && payload.fromPaneId === pane.id) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const intent =
        event.clientX === 0 &&
        event.clientY === 0 &&
        previousTarget?.kind === "group-badge" &&
        previousTarget.groupId === group.id &&
        previousTarget.intent !== "into"
          ? previousTarget.intent
          : resolveTabDropIntent({ rect, clientX: event.clientX, allowGroup: false }) === "after"
            ? "after"
            : "before";

      if (payload.fromPaneId !== pane.id) {
        const insertAt = intent === "before" ? startIndex : startIndex + memberCount;
        handleMoveTabGroupToPane(payload.groupId, payload.fromPaneId, pane.id, insertAt);
        return;
      }
      const draggedSpan = getGroupSpanInPane(payload.groupId);
      if (!draggedSpan) return;
      const targetIndex = intent === "before" ? startIndex : startIndex + memberCount - 1;
      const reorderTarget = computeReorderTargetIndex({
        fromStart: draggedSpan.start,
        fromEnd: draggedSpan.end,
        targetIndex,
        intent,
      });
      if (reorderTarget !== null) {
        handleReorderTabGroup(pane.id, payload.groupId, reorderTarget);
      }
      return;
    }

    if (onDropItemIntoPane) {
      onDropItemIntoPane(payload, pane.id, "center");
    } else {
      useWorkspaceTabsStore.getState().dropItemIntoPane(payload, pane.id, "center");
    }
  };

  const viewportMaskStyle = buildScrollEdgeMaskStyle(scrollEdges.left, scrollEdges.right);
  const activeIndicatorStyle: CSSProperties = activeIndicator
    ? {
        transform: `translate3d(${activeIndicator.left}px, 0, 0)`,
        width: `${activeIndicator.width}px`,
        opacity: isFocused ? 1 : 0.4,
        ...(activeIndicator.color ? { backgroundColor: activeIndicator.color } : {}),
      }
    : {
        transform: "translate3d(0px, 0, 0)",
        width: "0px",
        opacity: 0,
      };

  const activeContextTab = tabContextMenu
    ? (tabs.find((candidate) => candidate.id === tabContextMenu.tabId) ?? null)
    : null;
  const activeContextAnchor = tabContextMenu
    ? {
        getBoundingClientRect: () => new DOMRect(tabContextMenu.x, tabContextMenu.y, 0, 0),
      }
    : undefined;

  const activeGroupPopoverGroup = groupPopover ? (tabGroups[groupPopover.groupId] ?? null) : null;
  const activeGroupPopoverTabs = activeGroupPopoverGroup
    ? tabs.filter((candidate) => candidate.groupId === activeGroupPopoverGroup.id)
    : [];

  const renderTabNode = (
    tab: WorkspaceTab,
    index: number,
    groupContext?: {
      readonly group: WorkspaceTabGroup;
      readonly tokens: ReturnType<typeof getTabGroupColorTokens>;
    },
  ) => {
    const isActive = pane.activeTabId === tab.id;
    const dropIntentForTab =
      tabDropTarget?.kind === "tab" && tabDropTarget.tabId === tab.id ? tabDropTarget.intent : null;

    const tabInlineStyle: CSSProperties | undefined = groupContext
      ? isActive
        ? undefined
        : {
            backgroundColor: "transparent",
          }
      : undefined;

    return (
      <div
        key={tab.id}
        ref={(node) => {
          if (node) {
            tabElementsRef.current.set(tab.id, node);
          } else {
            tabElementsRef.current.delete(tab.id);
          }
        }}
        role="tab"
        aria-selected={isActive}
        data-workspace-tab={tab.id}
        data-workspace-tab-kind={tab.kind}
        data-workspace-tab-group-member={groupContext?.group.id}
        data-active={isActive ? "true" : "false"}
        data-drop-intent={dropIntentForTab ?? undefined}
        style={tabInlineStyle}
        draggable
        onDragStart={(event) => {
          const payload: SplitDragPayload = {
            kind: "pane-tab",
            tabId: tab.id,
            fromPaneId: pane.id,
          };
          localDragPayloadRef.current = payload;
          if (tab.groupId && tabGroups[tab.groupId]) {
            setDraggingGroupedTabId(tab.id);
          } else {
            setDraggingGroupedTabId(null);
          }
          writeSplitDragDataTransfer(event.dataTransfer, payload);
          useWorkspaceTabsStore.getState().setActiveDrag(payload);
          dispatchSplitDragEvent(true, payload);
        }}
        onDragEnd={() => {
          finishDragSession();
        }}
        onDragOver={(event) => {
          if (!canAcceptDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "move";
          updateDragAutoScroll(event.clientX);
          if (!dropActive) setDropActive(true);

          const livePayload = resolveLiveDragPayload(event);
          if (
            livePayload?.kind === "pane-tab" &&
            livePayload.tabId === tab.id &&
            livePayload.fromPaneId === pane.id
          ) {
            if (tabDropTarget !== null) setTabDropTarget(null);
            return;
          }

          const draggedSamePaneTab =
            livePayload?.kind === "pane-tab" && livePayload.fromPaneId === pane.id
              ? (tabs.find((candidate) => candidate.id === livePayload.tabId) ?? null)
              : null;
          const sameGroupDrag =
            draggedSamePaneTab !== null &&
            Boolean(tab.groupId && tabGroups[tab.groupId]) &&
            draggedSamePaneTab.groupId === tab.groupId;
          const allowGroup =
            livePayload?.kind === "pane-tab" && livePayload.tabId !== tab.id && !sameGroupDrag;
          const nextIntent = resolveTabDropIntent({
            rect: event.currentTarget.getBoundingClientRect(),
            clientX: event.clientX,
            allowGroup,
          });
          setTabDropTarget((prev) =>
            prev?.kind === "tab" && prev.tabId === tab.id && prev.intent === nextIntent
              ? prev
              : { kind: "tab", tabId: tab.id, intent: nextIntent },
          );
        }}
        onDrop={(event) => handleDropOnTab(event, tab, index)}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setGroupPopover(null);
          setTabContextMenu({
            tabId: tab.id,
            x: event.clientX,
            y: event.clientY,
          });
        }}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            event.stopPropagation();
            onCloseTab(pane.id, tab.id);
          }
        }}
        onMouseEnter={() => {
          if (tab.kind === "thread" && tab.environmentId && tab.threadId) {
            prefetchThreadSnapshot(tab.environmentId, tab.threadId);
          }
        }}
        onMouseDown={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            return;
          }
          if (
            event.button === 0 &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            !event.altKey
          ) {
            const targetEl = event.target as HTMLElement | null;
            if (!targetEl?.closest("button")) {
              onActivateTab(pane.id, tab.id);
            }
          }
        }}
        className={cn(
          "group relative flex max-w-[196px] min-w-[76px] shrink-0 cursor-pointer items-center gap-1.5 border px-2 transition-[color,background-color,border-color,box-shadow] duration-150 motion-reduce:transition-none [-webkit-app-region:no-drag]",
          groupContext ? "h-6 rounded-md" : "h-7 rounded-md",
          isActive
            ? isFocused
              ? "border-border/80 bg-background/92 text-foreground shadow-xs dark:bg-background/80 [[data-pmx-glass='1']_&]:border-border/65 [[data-pmx-glass='1']_&]:bg-card/85"
              : "border-border/55 bg-background/60 text-foreground/90 [[data-pmx-glass='1']_&]:border-border/45 [[data-pmx-glass='1']_&]:bg-card/55"
            : "border-transparent bg-transparent text-muted-foreground hover:bg-foreground/6 hover:text-foreground dark:hover:bg-foreground/8 [[data-pmx-glass='1']_&]:hover:bg-card/45",
          dropIntentForTab === "group" && "ring-2 ring-inset ring-primary bg-primary/14",
        )}
        onClick={() => {
          if (!isActive) {
            onActivateTab(pane.id, tab.id);
          }
        }}
      >
        {dropIntentForTab === "before" ? (
          <span
            aria-hidden
            data-workspace-tab-drop-line="before"
            className="pointer-events-none absolute top-1 bottom-1 -left-0.5 z-30 w-0.5 rounded-full bg-primary"
          />
        ) : null}
        {dropIntentForTab === "after" ? (
          <span
            aria-hidden
            data-workspace-tab-drop-line="after"
            className="pointer-events-none absolute top-1 bottom-1 -right-0.5 z-30 w-0.5 rounded-full bg-primary"
          />
        ) : null}

        {renderTabLeadingIcon(tab, {
          chiefServerThreadId: chiefSlice?.chiefSlot.serverThreadId,
          chiefThreadIds,
        })}
        <Tooltip>
          <TooltipTrigger
            render={<span className="min-w-0 flex-1 truncate text-xs font-medium leading-none" />}
          >
            {tab.title}
          </TooltipTrigger>
          <TooltipPopup side="bottom">{tab.title}</TooltipPopup>
        </Tooltip>

        {isSplit && firstOtherPaneId ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={`将「${tab.title}」移至另一分屏`}
                  data-workspace-tab-move={tab.id}
                  onClick={(event) => {
                    event.stopPropagation();
                    onMoveTabToPane(tab.id, pane.id, firstOtherPaneId);
                  }}
                  className="hidden size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground/75 outline-none transition-colors hover:bg-foreground/10 hover:text-foreground group-hover:inline-flex focus-visible:inline-flex focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <ArrowRightLeftIcon className="size-2.5" aria-hidden />
                </button>
              }
            />
            <TooltipPopup side="bottom">移至另一分屏</TooltipPopup>
          </Tooltip>
        ) : null}

        <button
          type="button"
          aria-label={`关闭标签页 ${tab.title}`}
          data-workspace-tab-close={tab.id}
          onClick={(event) => {
            event.stopPropagation();
            onCloseTab(pane.id, tab.id);
          }}
          className={cn(
            "flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground/75 outline-none transition-opacity hover:bg-foreground/12 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
            isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-100",
          )}
        >
          <XIcon className="size-3" aria-hidden />
        </button>
      </div>
    );
  };

  const isSplitInteriorTabBar = isSplit && !touchesTopEdge;

  return (
    <div
      ref={tabBarRef}
      data-workspace-tabbar={pane.id}
      data-focused-pane={isFocused ? "true" : "false"}
      data-split-interior-tabbar={isSplitInteriorTabBar ? "1" : undefined}
      data-pmx-glass-zone={isSplitInteriorTabBar ? "workPanels" : "shellFrame"}
      onDragOver={handleStripDragOver}
      onDragLeave={handleStripDragLeave}
      onDrop={handleStripDrop}
      className={cn(
        "relative flex shrink-0 select-none items-center gap-1 bg-sidebar px-2 text-xs transition-colors",
        "[[data-pmx-glass='1']_&]:bg-transparent",
        isSplit && "rounded-none",
        touchesTopEdge
          ? cn(
              "h-[max(38px,env(titlebar-area-height,38px))] min-h-[38px]",
              isElectron && "drag-region",
              touchesLeftEdge && "max-md:pl-(--workspace-titlebar-content-left)",
              isElectron && touchesRightEdge && "wco:pr-(--workspace-native-controls-inset)",
            )
          : cn(
              "h-8 min-h-8 border-b border-border/55",
              isSplit && touchesLeftEdge && "border-l border-l-border/60",
              isSplit && touchesRightEdge && "border-r border-r-border/60",
            ),
        dropActive && "ring-1 ring-inset ring-primary/55 bg-primary/8",
      )}
    >
      {/* Left + Center: Smooth-Scrollable Tab Track + Fixed `+` Quick Launcher */}
      <div
        data-workspace-tabstrip-container={pane.id}
        className="flex min-w-0 flex-1 items-center gap-1"
      >
        <div
          data-workspace-tabstrip-shell={pane.id}
          onDoubleClick={(event) => event.stopPropagation()}
          className="relative flex min-w-0 max-w-full shrink items-center [-webkit-app-region:no-drag]"
        >
          <div className="pointer-events-none absolute inset-y-0 left-0 z-20 flex items-center pl-0.5">
            <button
              type="button"
              data-workspace-tabstrip-scroll-left={pane.id}
              aria-label="向左滚动标签页"
              aria-hidden={!scrollEdges.left || undefined}
              tabIndex={scrollEdges.left ? 0 : -1}
              disabled={!scrollEdges.left}
              onClick={() => handleStepScroll(-1)}
              className={cn(
                "flex size-6 cursor-pointer items-center justify-center rounded-md border border-border/75 bg-sidebar/95 text-muted-foreground shadow-xs outline-none transition-[opacity,transform,color,background-color] duration-150 ease-out motion-reduce:transition-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]",
                "[[data-pmx-glass='1']_&]:border-border/65 [[data-pmx-glass='1']_&]:bg-card/88 [[data-pmx-glass='1']_&]:text-foreground/85 [[data-pmx-glass='1']_&]:hover:bg-card/95 [[data-pmx-glass='1']_&]:hover:text-foreground",
                scrollEdges.left
                  ? "pointer-events-auto visible translate-x-0 scale-100 opacity-100"
                  : "pointer-events-none invisible -translate-x-1 scale-95 opacity-0",
              )}
            >
              <ChevronLeftIcon className="size-3.5" aria-hidden />
            </button>
          </div>

          <div
            ref={scrollViewportRef}
            data-workspace-tabstrip-viewport={pane.id}
            data-can-scroll-left={scrollEdges.left ? "true" : "false"}
            data-can-scroll-right={scrollEdges.right ? "true" : "false"}
            style={viewportMaskStyle}
            className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden py-0 scrollbar-none"
          >
            <div
              ref={tabListRef}
              role="tablist"
              aria-label="工作区标签页"
              className="relative flex w-max items-center gap-1"
            >
              <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
                <span
                  aria-hidden
                  data-workspace-active-indicator={pane.id}
                  data-visible={activeIndicator ? "true" : "false"}
                  style={activeIndicatorStyle}
                  className={cn(
                    "pointer-events-none absolute bottom-0 left-0 z-10 h-[2px] origin-left rounded-full will-change-transform",
                    isFocused
                      ? "bg-primary/90 [[data-pmx-glass='1']_&]:bg-primary"
                      : "bg-foreground/40 [[data-pmx-glass='1']_&]:bg-foreground/50",
                    activeIndicator?.animate
                      ? "transition-[transform,width,opacity] duration-200 ease-out"
                      : "transition-none",
                    "motion-reduce:transition-none",
                  )}
                />
              </div>

              {renderItems.map((item) => {
                if (item.kind === "tab") {
                  return renderTabNode(item.tab, item.index);
                }

                const { group, tabs: groupTabs, startIndex } = item;
                const tokens = getTabGroupColorTokens(group.color, surfaceMode);
                const badgeDropIntent =
                  tabDropTarget?.kind === "group-badge" && tabDropTarget.groupId === group.id
                    ? tabDropTarget.intent
                    : null;
                const trimmedTitle = group.title.trim();
                const groupAriaLabel = trimmedTitle ? `标签组 ${trimmedTitle}` : "未命名标签组";

                if (item.kind === "group-expanded") {
                  return (
                    <div
                      key={`group-${group.id}`}
                      data-workspace-tab-group={group.id}
                      data-group-color={group.color}
                      data-collapsed="false"
                      style={{
                        backgroundColor: tokens.memberBg,
                        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${tokens.lineColor} 38%, transparent)`,
                      }}
                      className="relative flex h-7 shrink-0 items-center gap-0.5 rounded-lg px-0.75"
                    >
                      <span
                        aria-hidden
                        data-workspace-tab-group-line={group.id}
                        style={{ backgroundColor: tokens.lineColor, height: "2px" }}
                        className="pointer-events-none absolute top-0 right-1.5 left-1.5 z-10 rounded-full opacity-90"
                      />

                      <button
                        ref={(node) => {
                          if (node) {
                            groupBadgeElementsRef.current.set(group.id, node);
                          } else {
                            groupBadgeElementsRef.current.delete(group.id);
                          }
                        }}
                        type="button"
                        data-workspace-tab-group-badge={group.id}
                        data-group-color={group.color}
                        data-collapsed="false"
                        data-drop-intent={badgeDropIntent ?? undefined}
                        aria-label={groupAriaLabel}
                        aria-expanded="true"
                        style={{
                          backgroundColor: tokens.pillBg,
                          color: tokens.pillFg,
                          boxShadow:
                            badgeDropIntent === "into"
                              ? `inset 0 0 0 2px ${tokens.ringBorder}`
                              : undefined,
                        }}
                        draggable
                        onDragStart={(event) => {
                          const payload: SplitDragPayload = {
                            kind: "pane-tab-group",
                            groupId: group.id,
                            fromPaneId: pane.id,
                          };
                          localDragPayloadRef.current = payload;
                          writeSplitDragDataTransfer(event.dataTransfer, payload);
                          useWorkspaceTabsStore.getState().setActiveDrag(payload);
                          dispatchSplitDragEvent(true, payload);
                        }}
                        onDragEnd={() => {
                          finishDragSession();
                        }}
                        onDragOver={(event) => {
                          if (!canAcceptDrag(event)) return;
                          event.preventDefault();
                          event.stopPropagation();
                          event.dataTransfer.dropEffect = "move";
                          updateDragAutoScroll(event.clientX);
                          if (!dropActive) setDropActive(true);
                          const livePayload = resolveLiveDragPayload(event);
                          if (
                            livePayload?.kind === "pane-tab-group" &&
                            livePayload.groupId === group.id &&
                            livePayload.fromPaneId === pane.id
                          ) {
                            return;
                          }
                          const draggedOwnMember =
                            livePayload?.kind === "pane-tab" &&
                            livePayload.fromPaneId === pane.id &&
                            tabs.find((candidate) => candidate.id === livePayload.tabId)
                              ?.groupId === group.id;
                          const nextIntent =
                            livePayload?.kind === "pane-tab-group"
                              ? resolveTabDropIntent({
                                  rect: event.currentTarget.getBoundingClientRect(),
                                  clientX: event.clientX,
                                  allowGroup: false,
                                }) === "after"
                                ? "after"
                                : "before"
                              : draggedOwnMember
                                ? "before"
                                : "into";
                          setTabDropTarget((prev) =>
                            prev?.kind === "group-badge" &&
                            prev.groupId === group.id &&
                            prev.intent === nextIntent
                              ? prev
                              : { kind: "group-badge", groupId: group.id, intent: nextIntent },
                          );
                        }}
                        onDrop={(event) =>
                          handleDropOnGroupBadge(event, group, startIndex, groupTabs.length)
                        }
                        onClick={(event) => handleGroupBadgeClick(event, group.id)}
                        onDoubleClick={(event) => handleGroupBadgeDoubleClick(event, group.id)}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          openGroupManagePopover(group.id, event.currentTarget);
                        }}
                        onKeyDown={(event) => handleGroupBadgeKeyDown(event, group.id)}
                        className="relative mr-0.5 inline-flex h-5.5 max-w-[120px] shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1.5 text-2xs font-semibold leading-none outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none [-webkit-app-region:no-drag]"
                      >
                        {badgeDropIntent === "before" ? (
                          <span
                            aria-hidden
                            className="pointer-events-none absolute top-0.5 bottom-0.5 -left-1 z-30 w-0.5 rounded-full bg-primary"
                          />
                        ) : null}
                        {badgeDropIntent === "after" ? (
                          <span
                            aria-hidden
                            className="pointer-events-none absolute top-0.5 bottom-0.5 -right-1 z-30 w-0.5 rounded-full bg-primary"
                          />
                        ) : null}
                        {trimmedTitle ? (
                          <span className="truncate">{trimmedTitle}</span>
                        ) : (
                          <>
                            <span
                              aria-hidden
                              className="size-1.5 shrink-0 rounded-full opacity-90"
                              style={{ backgroundColor: tokens.pillFg }}
                            />
                            <span className="tabular-nums">{groupTabs.length}</span>
                          </>
                        )}
                      </button>

                      {groupTabs.map((memberTab, offset) =>
                        renderTabNode(memberTab, startIndex + offset, { group, tokens }),
                      )}
                    </div>
                  );
                }

                // Collapsed tab group pill: left-click / double-click immediately expands;
                // right-click / Shift+F10 / ContextMenu opens the unified portaled manage popover.
                const collapsedLeadLabel = trimmedTitle || groupTabs[0]?.title.trim() || "分组";
                const stackedPreviewTabs = groupTabs.slice(0, 2);

                return (
                  <div
                    key={`group-collapsed-${group.id}`}
                    data-workspace-tab-group={group.id}
                    data-group-color={group.color}
                    data-collapsed="true"
                    className="relative flex h-7 shrink-0 items-center"
                  >
                    <button
                      ref={(node) => {
                        if (node) {
                          groupBadgeElementsRef.current.set(group.id, node);
                        } else {
                          groupBadgeElementsRef.current.delete(group.id);
                        }
                      }}
                      type="button"
                      data-workspace-tab-group-badge={group.id}
                      data-group-color={group.color}
                      data-collapsed="true"
                      data-has-active-tab={item.hasActiveTab ? "true" : "false"}
                      data-drop-intent={badgeDropIntent ?? undefined}
                      aria-label={`${groupAriaLabel}（${groupTabs.length} 个标签页）`}
                      aria-expanded="false"
                      style={{
                        backgroundColor:
                          surfaceMode === "light" || surfaceMode === "glass-light"
                            ? `color-mix(in srgb, ${tokens.lineColor} 12%, var(--card))`
                            : `color-mix(in srgb, ${tokens.lineColor} 18%, var(--card))`,
                        boxShadow:
                          badgeDropIntent === "into"
                            ? `inset 0 0 0 2px ${tokens.ringBorder}`
                            : item.hasActiveTab
                              ? `inset 0 0 0 1px color-mix(in srgb, ${tokens.lineColor} 70%, transparent)`
                              : `inset 0 0 0 1px color-mix(in srgb, ${tokens.lineColor} 38%, transparent)`,
                      }}
                      draggable
                      onDragStart={(event) => {
                        const payload: SplitDragPayload = {
                          kind: "pane-tab-group",
                          groupId: group.id,
                          fromPaneId: pane.id,
                        };
                        localDragPayloadRef.current = payload;
                        writeSplitDragDataTransfer(event.dataTransfer, payload);
                        useWorkspaceTabsStore.getState().setActiveDrag(payload);
                        dispatchSplitDragEvent(true, payload);
                      }}
                      onDragEnd={() => {
                        finishDragSession();
                      }}
                      onDragOver={(event) => {
                        if (!canAcceptDrag(event)) return;
                        event.preventDefault();
                        event.stopPropagation();
                        event.dataTransfer.dropEffect = "move";
                        updateDragAutoScroll(event.clientX);
                        if (!dropActive) setDropActive(true);
                        const livePayload = resolveLiveDragPayload(event);
                        if (
                          livePayload?.kind === "pane-tab-group" &&
                          livePayload.groupId === group.id &&
                          livePayload.fromPaneId === pane.id
                        ) {
                          return;
                        }
                        const nextIntent =
                          livePayload?.kind === "pane-tab-group"
                            ? resolveTabDropIntent({
                                rect: event.currentTarget.getBoundingClientRect(),
                                clientX: event.clientX,
                                allowGroup: false,
                              }) === "after"
                              ? "after"
                              : "before"
                            : "into";
                        setTabDropTarget((prev) =>
                          prev?.kind === "group-badge" &&
                          prev.groupId === group.id &&
                          prev.intent === nextIntent
                            ? prev
                            : { kind: "group-badge", groupId: group.id, intent: nextIntent },
                        );
                      }}
                      onDrop={(event) =>
                        handleDropOnGroupBadge(event, group, startIndex, groupTabs.length)
                      }
                      onClick={(event) => handleGroupBadgeClick(event, group.id)}
                      onDoubleClick={(event) => handleGroupBadgeDoubleClick(event, group.id)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        openGroupManagePopover(group.id, event.currentTarget);
                      }}
                      onKeyDown={(event) => handleGroupBadgeKeyDown(event, group.id)}
                      className="group/collapsed-pill relative inline-flex h-7 max-w-[184px] shrink-0 cursor-pointer items-center gap-1.5 overflow-hidden rounded-lg px-2.5 text-xs font-medium leading-none text-foreground outline-none transition-[background-color,box-shadow] duration-150 hover:brightness-105 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none [-webkit-app-region:no-drag]"
                    >
                      <span
                        aria-hidden
                        style={{ backgroundColor: tokens.lineColor }}
                        className="pointer-events-none absolute top-0 bottom-0 left-0 w-[3px]"
                      />
                      {badgeDropIntent === "before" ? (
                        <span
                          aria-hidden
                          className="pointer-events-none absolute top-0.5 bottom-0.5 -left-1 z-30 w-0.5 rounded-full bg-primary"
                        />
                      ) : null}
                      {badgeDropIntent === "after" ? (
                        <span
                          aria-hidden
                          className="pointer-events-none absolute top-0.5 bottom-0.5 -right-1 z-30 w-0.5 rounded-full bg-primary"
                        />
                      ) : null}
                      {item.hasActiveTab ? (
                        <span
                          aria-hidden
                          data-workspace-tab-group-active-dot={group.id}
                          style={{ backgroundColor: tokens.lineColor }}
                          className="size-1.5 shrink-0 rounded-full"
                        />
                      ) : null}
                      <span aria-hidden className="flex shrink-0 items-center -space-x-1">
                        {stackedPreviewTabs.map((previewTab) => (
                          <span
                            key={previewTab.id}
                            className="flex size-4 items-center justify-center rounded-full bg-background/85 ring-1 ring-border/60 dark:bg-card/90"
                          >
                            {renderTabLeadingIcon(previewTab, {
                              chiefServerThreadId: chiefSlice?.chiefSlot.serverThreadId,
                              chiefThreadIds,
                            })}
                          </span>
                        ))}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{collapsedLeadLabel}</span>
                      <span
                        style={{
                          backgroundColor: tokens.pillBg,
                          color: tokens.pillFg,
                        }}
                        className="inline-flex h-4 shrink-0 items-center rounded-full px-1.5 text-3xs font-semibold leading-none tabular-nums"
                      >
                        · {groupTabs.length}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="pointer-events-none absolute inset-y-0 right-0 z-20 flex items-center pr-0.5">
            <button
              type="button"
              data-workspace-tabstrip-scroll-right={pane.id}
              aria-label="向右滚动标签页"
              aria-hidden={!scrollEdges.right || undefined}
              tabIndex={scrollEdges.right ? 0 : -1}
              disabled={!scrollEdges.right}
              onClick={() => handleStepScroll(1)}
              className={cn(
                "flex size-6 cursor-pointer items-center justify-center rounded-md border border-border/75 bg-sidebar/95 text-muted-foreground shadow-xs outline-none transition-[opacity,transform,color,background-color] duration-150 ease-out motion-reduce:transition-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]",
                "[[data-pmx-glass='1']_&]:border-border/65 [[data-pmx-glass='1']_&]:bg-card/88 [[data-pmx-glass='1']_&]:text-foreground/85 [[data-pmx-glass='1']_&]:hover:bg-card/95 [[data-pmx-glass='1']_&]:hover:text-foreground",
                scrollEdges.right
                  ? "pointer-events-auto visible translate-x-0 scale-100 opacity-100"
                  : "pointer-events-none invisible translate-x-1 scale-95 opacity-0",
              )}
            >
              <ChevronRightIcon className="size-3.5" aria-hidden />
            </button>
          </div>
        </div>

        {/* Live "Ungroup / Split out" drop target pill shown while dragging a grouped tab */}
        {draggingGroupedTabId ? (
          <div
            data-workspace-tab-ungroup-dropzone={pane.id}
            data-drop-hover={ungroupZoneHover ? "true" : "false"}
            onDragOver={(event) => {
              if (!canAcceptDrag(event)) return;
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = "move";
              if (!ungroupZoneHover) setUngroupZoneHover(true);
            }}
            onDragLeave={(event) => {
              const related = event.relatedTarget as Node | null;
              if (related && event.currentTarget.contains(related)) return;
              setUngroupZoneHover(false);
            }}
            onDrop={(event) => {
              const payload = resolveDroppedPayload(event);
              finishDragSession();
              if (!payload || payload.kind !== "pane-tab") return;
              event.preventDefault();
              event.stopPropagation();
              if (payload.fromPaneId !== pane.id) {
                onMoveTabToPane(payload.tabId, payload.fromPaneId, pane.id);
              }
              handleRemoveTabFromGroup(payload.tabId);
              if (tabs.length > 1) {
                onReorderTab(pane.id, payload.tabId, tabs.length - 1);
              }
            }}
            className={cn(
              "inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-dashed px-2 text-2xs font-medium transition-colors [-webkit-app-region:no-drag]",
              ungroupZoneHover
                ? "border-primary bg-primary/18 text-foreground"
                : "border-border/80 bg-background/55 text-muted-foreground [[data-pmx-glass='1']_&]:bg-card/55",
            )}
          >
            <FolderMinusIcon className="size-3 shrink-0" aria-hidden />
            <span>移出分组</span>
          </div>
        ) : null}

        {/* Fixed `+` Omnibox Quick Launcher pinned immediately right of the scrolling tab track */}
        <div className="shrink-0 [-webkit-app-region:no-drag]">
          <WorkspaceNewTabPopover {...newTabPopover} paneId={pane.id} canSplit={canSplit} />
        </div>
      </div>

      {/* Unified Portaled Group Manage Popover (Right-Click / Shift+F10 / ContextMenu on Collapsed Pill or Expanded Badge) */}
      {activeGroupPopoverGroup && activeGroupPopoverTabs.length > 0 ? (
        <Popover
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setGroupPopover(null);
          }}
        >
          <PopoverPopup
            align="start"
            side="bottom"
            sideOffset={6}
            padding="none"
            width="sm"
            anchor={groupPopover?.anchorEl ?? undefined}
            data-workspace-tab-group-popover={activeGroupPopoverGroup.id}
          >
            <div className="flex w-full items-stretch">
              <div
                aria-hidden
                data-workspace-tab-group-popover-stripe={activeGroupPopoverGroup.id}
                style={{
                  backgroundColor: getTabGroupColorTokens(
                    activeGroupPopoverGroup.color,
                    surfaceMode,
                  ).lineColor,
                }}
                className="w-1 shrink-0"
              />
              <div className="min-w-0 flex-1 p-1.5">
                <TabGroupManagePopoverContent
                  group={activeGroupPopoverGroup}
                  groupTabs={activeGroupPopoverTabs}
                  chiefContext={{
                    chiefServerThreadId: chiefSlice?.chiefSlot.serverThreadId,
                    chiefThreadIds,
                  }}
                  activeTabId={pane.activeTabId}
                  surfaceMode={surfaceMode}
                  onUpdateGroup={(patch) => handleUpdateTabGroup(activeGroupPopoverGroup.id, patch)}
                  onActivateMemberTab={(tabId) => onActivateTab(pane.id, tabId)}
                  onRemoveMemberFromGroup={(tabId) => handleRemoveTabFromGroup(tabId)}
                  onCloseMemberTab={(tabId) => onCloseTab(pane.id, tabId)}
                  onNewTabInGroup={() => handleOpenTabInGroup(activeGroupPopoverGroup.id)}
                  onToggleCollapsed={() =>
                    handleToggleTabGroupCollapsed(activeGroupPopoverGroup.id)
                  }
                  onUngroup={() => handleUngroupTabGroup(activeGroupPopoverGroup.id)}
                  onCloseGroup={() => handleCloseTabGroup(activeGroupPopoverGroup.id)}
                  onClosePopover={() => setGroupPopover(null)}
                />
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}

      {/* Portaled Tab Right-Click Context Menu */}
      {activeContextTab && activeContextAnchor ? (
        <Menu
          open
          modal
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setTabContextMenu(null);
          }}
        >
          <MenuPopup
            anchor={activeContextAnchor}
            align="start"
            side="bottom"
            sideOffset={4}
            data-workspace-tab-context-menu={activeContextTab.id}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <MenuItem
              data-workspace-tab-menu-action="new-group"
              onClick={() => {
                handleCreateTabGroup(pane.id, [activeContextTab.id]);
                setTabContextMenu(null);
              }}
            >
              <FolderPlusIcon className="size-3.5" aria-hidden />
              <span>添加到新建组</span>
            </MenuItem>

            {paneGroupsInOrder.some((candidate) => candidate.id !== activeContextTab.groupId) ? (
              <MenuSub>
                <MenuSubTrigger data-workspace-tab-menu-action="add-to-existing-group">
                  <FolderPlusIcon className="size-3.5" aria-hidden />
                  <span>添加到现有组</span>
                </MenuSubTrigger>
                <MenuSubPopup>
                  {paneGroupsInOrder
                    .filter((candidate) => candidate.id !== activeContextTab.groupId)
                    .map((candidate) => {
                      const candidateTokens = getTabGroupColorTokens(candidate.color, surfaceMode);
                      return (
                        <MenuItem
                          key={candidate.id}
                          data-workspace-tab-menu-add-to-group={candidate.id}
                          onClick={() => {
                            handleAddTabToGroup(activeContextTab.id, candidate.id);
                            setTabContextMenu(null);
                          }}
                        >
                          <span
                            aria-hidden
                            style={{ backgroundColor: candidateTokens.swatchBg }}
                            className="size-2.5 shrink-0 rounded-full"
                          />
                          <span className="truncate">{candidate.title.trim() || "未命名组"}</span>
                        </MenuItem>
                      );
                    })}
                </MenuSubPopup>
              </MenuSub>
            ) : null}

            {activeContextTab.groupId && tabGroups[activeContextTab.groupId] ? (
              <MenuItem
                data-workspace-tab-menu-action="remove-from-group"
                onClick={() => {
                  handleRemoveTabFromGroup(activeContextTab.id);
                  setTabContextMenu(null);
                }}
              >
                <FolderMinusIcon className="size-3.5" aria-hidden />
                <span>移出分组</span>
              </MenuItem>
            ) : null}

            <MenuSeparator />

            <MenuItem
              data-workspace-tab-menu-action="split-right"
              disabled={!canSplit}
              onClick={() => {
                if (tabs.length >= 2 && onMoveTabToNewSplit) {
                  onMoveTabToNewSplit(activeContextTab.id, pane.id, "horizontal");
                } else {
                  onSplitPane(pane.id, "horizontal");
                }
                setTabContextMenu(null);
              }}
            >
              <Columns2Icon className="size-3.5" aria-hidden />
              <span>左右分屏</span>
            </MenuItem>

            <MenuItem
              data-workspace-tab-menu-action="split-bottom"
              disabled={!canSplit}
              onClick={() => {
                if (tabs.length >= 2 && onMoveTabToNewSplit) {
                  onMoveTabToNewSplit(activeContextTab.id, pane.id, "vertical");
                } else {
                  onSplitPane(pane.id, "vertical");
                }
                setTabContextMenu(null);
              }}
            >
              <Rows2Icon className="size-3.5" aria-hidden />
              <span>上下分屏</span>
            </MenuItem>

            {isSplit && firstOtherPaneId ? (
              <MenuItem
                data-workspace-tab-menu-action="move-to-other-pane"
                onClick={() => {
                  onMoveTabToPane(activeContextTab.id, pane.id, firstOtherPaneId);
                  setTabContextMenu(null);
                }}
              >
                <ArrowRightLeftIcon className="size-3.5" aria-hidden />
                <span>移至另一分屏</span>
              </MenuItem>
            ) : null}

            <MenuSeparator />

            <MenuItem
              data-workspace-tab-menu-action="close-tab"
              onClick={() => {
                onCloseTab(pane.id, activeContextTab.id);
                setTabContextMenu(null);
              }}
            >
              <XIcon className="size-3.5" aria-hidden />
              <span>关闭标签页</span>
            </MenuItem>

            <MenuItem
              data-workspace-tab-menu-action="close-other-tabs"
              disabled={tabs.length <= 1}
              onClick={() => {
                handleCloseOtherTabs(activeContextTab.id);
                setTabContextMenu(null);
              }}
            >
              <XIcon className="size-3.5" aria-hidden />
              <span>关闭其他标签页</span>
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}

      {/* Right: Unified Topbar Controls (Chief Pill + Overview + Right Panel) + Pane Menu */}
      <div
        data-workspace-split-controls={pane.id}
        className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]"
      >
        {touchesTopEdge && touchesRightEdge ? (
          <>
            <div
              ref={topbarRightSlotRef}
              data-workspace-topbar-right-slot="1"
              className="flex shrink-0 items-center gap-1 empty:hidden"
            />
            {fallbackRightControls}
          </>
        ) : null}

        {isSplit && paneOverviewAvailable && onTogglePaneOverview ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-workspace-pane-overview-toggle={pane.id}
                  aria-pressed={paneOverviewOpen}
                  aria-label={paneOverviewOpen ? "收起当前分屏概览" : "展开当前分屏概览"}
                  onClick={(event) => {
                    event.stopPropagation();
                    onTogglePaneOverview(pane.id);
                  }}
                  className={cn(
                    "flex size-6.5 cursor-pointer items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    paneOverviewOpen
                      ? "bg-accent/70 text-foreground"
                      : "text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                  )}
                >
                  <OverviewPanelIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">
              {paneOverviewOpen ? "收起当前分屏概览" : "展开当前分屏概览"}
            </TooltipPopup>
          </Tooltip>
        ) : null}

        {showSplitControls ? (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  data-workspace-pane-menu={pane.id}
                  aria-label="更多窗格操作"
                  className="flex size-6.5 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <MoreHorizontalIcon className="size-3.5" aria-hidden />
                </button>
              }
            />
            <MenuPopup align="end" side="bottom" sideOffset={4}>
              <MenuItem
                data-workspace-menu-split-horizontal={pane.id}
                disabled={!canSplit}
                onClick={() => onSplitPane(pane.id, "horizontal")}
              >
                <Columns2Icon className="size-3.5" aria-hidden />
                <span>左右分屏</span>
              </MenuItem>
              <MenuItem
                data-workspace-menu-split-vertical={pane.id}
                disabled={!canSplit}
                onClick={() => onSplitPane(pane.id, "vertical")}
              >
                <Rows2Icon className="size-3.5" aria-hidden />
                <span>上下分屏</span>
              </MenuItem>
              {isSplit ? (
                <>
                  <MenuSeparator />
                  {onResetSplitRatio ? (
                    <MenuItem
                      data-workspace-menu-reset-split-ratio={pane.id}
                      onClick={onResetSplitRatio}
                    >
                      <RotateCcwIcon className="size-3.5" aria-hidden />
                      <span>重置分屏比例</span>
                    </MenuItem>
                  ) : null}
                  <MenuItem
                    data-workspace-menu-close-pane={pane.id}
                    onClick={() => onClosePane(pane.id)}
                  >
                    <XIcon className="size-3.5" aria-hidden />
                    <span>关闭当前分屏</span>
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null}

        {isSplit ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-workspace-close-pane={pane.id}
                  aria-label="关闭当前分屏"
                  onClick={() => onClosePane(pane.id)}
                  className="flex size-6.5 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-destructive/15 hover:text-destructive focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <XIcon className="size-3.5" aria-hidden />
                </button>
              }
            />
            <TooltipPopup side="bottom">关闭当前分屏</TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
});
