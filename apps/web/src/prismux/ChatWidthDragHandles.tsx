import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import {
  CHAT_OVERVIEW_COLLISION_GAP_PX,
  CHAT_RAIL_HANDLE_WIDTH_PX,
  CHAT_WIDTH_KEYBOARD_STEP_PX,
  DEFAULT_CHAT_CONTENT_MAX_WIDTH_PX,
  MAX_CHAT_CONTENT_WIDTH_PX,
  MIN_CHAT_CONTENT_WIDTH_PX,
  OVERVIEW_FALLBACK_RIGHT_OCCUPANCY_PX,
  computeCollisionAwareDragWidth,
  computeRailHandleOffsets,
  resolveChatCollisionLayout,
  resolveChatContentMaxWidthCss,
  type ChatCollisionLayoutResult,
  type ChatWidthSettingMode,
} from "./chatWidthController";

export interface ChatWidthDragHandlesProps {
  /** Reference to the `[data-pmx-glass-zone="mainCanvas"]` inner stage container. */
  readonly stageRef: RefObject<HTMLDivElement | null>;
  /** Current persisted width in exact pixels (`0` = default 960px, `480..2400` = custom px). */
  readonly widthPx: number;
  /** Optional T3 `chatWidth` setting fallback (`comfortable` / `wide` / `full`). */
  readonly settingMode?: ChatWidthSettingMode;
  /** Whether the floating right-side overview panel is currently open inside this stage. */
  readonly overviewOpen?: boolean;
  /** Commits the finalized pixel width (`0` resets to default). */
  readonly onCommitWidthPx: (nextWidthPx: number) => void;
  /** Disabled for embedded split/side chats or maximized right panels. */
  readonly disabled?: boolean;
}

interface ActiveBadgeState {
  readonly left: number;
  readonly top: number;
  readonly text: string;
}

function findTrackedColumn(stage: HTMLElement): HTMLElement | null {
  return (
    stage.querySelector<HTMLElement>('[data-chat-composer-stack="true"]') ??
    stage.querySelector<HTMLElement>('[data-pmx-welcome-bottom="1"]') ??
    stage.querySelector<HTMLElement>('[data-pmx-composer-layout="agy"]')
  );
}

/**
 * Full-height invisible vertical drag rails flanking the centered conversation & composer column.
 * - Hover/focus reveals a glowing accent vertical bar aligned to the pointer's Y coordinate (`--pmx-rail-y`).
 * - Dragging symmetrically updates `--pmx-chat-content-max-width` & `--chat-content-max-width` at 60fps
 *   using exact `min(100%, <N>px)` values so nested containers never compound-shrink.
 * - Double-clicking (or pressing `Home`/`0`) restores the default elongated 960px AGY width.
 * - Automatically coordinates with left sidebar drag/collapse & right panel animations via ResizeObserver.
 */
export const ChatWidthDragHandles = memo(function ChatWidthDragHandles({
  stageRef,
  widthPx,
  settingMode,
  overviewOpen = false,
  onCommitWidthPx,
  disabled = false,
}: ChatWidthDragHandlesProps) {
  const leftHandleRef = useRef<HTMLDivElement | null>(null);
  const rightHandleRef = useRef<HTMLDivElement | null>(null);
  const draggingSideRef = useRef<"left" | "right" | null>(null);
  const liveDragWidthPxRef = useRef<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const resetBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const observedColumnRef = useRef<HTMLElement | null>(null);
  const observedParentRef = useRef<HTMLElement | null>(null);
  const observedOverviewRef = useRef<HTMLElement | null>(null);
  const [draggingSide, setDraggingSide] = useState<"left" | "right" | null>(null);
  const [badge, setBadge] = useState<ActiveBadgeState | null>(null);

  const resolveStage = useCallback((): HTMLElement | null => {
    return (
      stageRef.current ??
      leftHandleRef.current?.closest<HTMLElement>(
        '[data-pmx-inner-stage="1"], [data-pmx-split-inner-stage="1"]',
      ) ??
      leftHandleRef.current?.parentElement ??
      null
    );
  }, [stageRef]);

  const measureCollisionEnvironment = useCallback(
    (
      stage: HTMLElement,
      column: HTMLElement | null,
    ): {
      readonly stageRect: DOMRect;
      readonly safeLeftMarginPx: number;
      readonly overviewEl: HTMLElement | null;
      readonly overviewLeftInStagePx: number | null;
    } => {
      const stageRect = stage.getBoundingClientRect();
      const stageW = stageRect.width || stage.clientWidth;
      // Read ONLY paddingLeft (never paddingRight) so collisionInsetEndPx never forms a feedback loop.
      let safeLeftMarginPx = stageW >= 640 ? 48 : 12;
      const laneParent = column?.parentElement;
      if (laneParent && typeof getComputedStyle === "function") {
        const padLeft = Number.parseFloat(getComputedStyle(laneParent).paddingLeft);
        if (Number.isFinite(padLeft) && padLeft >= 8) {
          safeLeftMarginPx = Math.round(padLeft);
        }
      }
      const overviewEl = overviewOpen
        ? stage.querySelector<HTMLElement>('[data-overview-floating-shell="true"]')
        : null;
      let overviewLeftInStagePx: number | null = null;
      if (overviewOpen && stageW > 0) {
        if (overviewEl) {
          const ovRect = overviewEl.getBoundingClientRect();
          if (ovRect.width > 0) {
            overviewLeftInStagePx = ovRect.left - stageRect.left;
          }
        }
        if (overviewLeftInStagePx === null) {
          overviewLeftInStagePx = Math.max(0, stageW - OVERVIEW_FALLBACK_RIGHT_OCCUPANCY_PX);
        }
      }
      return { stageRect, safeLeftMarginPx, overviewEl, overviewLeftInStagePx };
    },
    [overviewOpen],
  );

  const applyCollisionLayoutToStage = useCallback(
    (
      stage: HTMLElement,
      column: HTMLElement | null,
      preferredOverride?: number,
    ): ChatCollisionLayoutResult => {
      const env = measureCollisionEnvironment(stage, column);
      const effectivePreferred =
        preferredOverride !== undefined
          ? preferredOverride
          : (liveDragWidthPxRef.current ?? widthPx);
      const layout = resolveChatCollisionLayout({
        stageWidthPx: env.stageRect.width || stage.clientWidth,
        safeLeftMarginPx: env.safeLeftMarginPx,
        preferredWidthPx: effectivePreferred,
        settingMode,
        overviewLeftInStagePx: env.overviewLeftInStagePx,
        overviewGapPx: CHAT_OVERVIEW_COLLISION_GAP_PX,
      });

      const stageWidthCss =
        layout.isCompressed || liveDragWidthPxRef.current !== null
          ? `min(100%, ${Math.max(MIN_CHAT_CONTENT_WIDTH_PX, layout.effectiveWidthPx)}px)`
          : resolveChatContentMaxWidthCss(effectivePreferred, settingMode);
      // If compressed below 480px inside a tight corridor, honor the exact corridor width.
      const finalWidthCss = layout.isCompressed
        ? `min(100%, ${layout.effectiveWidthPx}px)`
        : stageWidthCss;

      stage.style.setProperty("--pmx-chat-content-max-width", finalWidthCss);
      stage.style.setProperty("--chat-content-max-width", finalWidthCss);
      stage.style.setProperty("--pmx-chat-collision-inset-end", `${layout.collisionInsetEndPx}px`);
      return layout;
    },
    [measureCollisionEnvironment, settingMode, widthPx],
  );

  const syncRailPositions = useCallback(() => {
    const stage = resolveStage();
    const leftEl = leftHandleRef.current;
    const rightEl = rightHandleRef.current;
    if (!stage || !leftEl || !rightEl) return;

    const column = findTrackedColumn(stage);
    const env = measureCollisionEnvironment(stage, column);
    const observer = resizeObserverRef.current;
    if (observer && column !== observedColumnRef.current) {
      if (observedColumnRef.current) {
        observer.unobserve(observedColumnRef.current);
      }
      if (observedParentRef.current) {
        observer.unobserve(observedParentRef.current);
      }
      observedColumnRef.current = column;
      observedParentRef.current = column?.parentElement ?? null;
      if (column) {
        observer.observe(column);
        if (column.parentElement && column.parentElement !== stage) {
          observer.observe(column.parentElement);
        }
      }
    }
    if (observer && env.overviewEl !== observedOverviewRef.current) {
      if (observedOverviewRef.current) {
        observer.unobserve(observedOverviewRef.current);
      }
      observedOverviewRef.current = env.overviewEl;
      if (env.overviewEl) {
        observer.observe(env.overviewEl);
      }
    }

    const layout = applyCollisionLayoutToStage(stage, column);

    if (!column) {
      leftEl.style.display = "none";
      rightEl.style.display = "none";
      return;
    }
    const stageRect = stage.getBoundingClientRect();
    const columnRect = column.getBoundingClientRect();
    const offsets = computeRailHandleOffsets({
      stageLeft: stageRect.left,
      stageWidth: stageRect.width,
      columnLeft: columnRect.left,
      columnRight: columnRect.right,
      handleWidth: CHAT_RAIL_HANDLE_WIDTH_PX,
    });
    if (!offsets.visible) {
      leftEl.style.display = "none";
      rightEl.style.display = "none";
      return;
    }
    leftEl.style.display = "";
    rightEl.style.display = "";
    leftEl.style.left = `${offsets.leftX}px`;
    leftEl.style.right = "auto";
    rightEl.style.left = `${offsets.rightX}px`;
    rightEl.style.right = "auto";
    if (layout.isRightBlocked) {
      rightEl.dataset.collisionBlocked = "1";
    } else {
      delete rightEl.dataset.collisionBlocked;
    }
  }, [applyCollisionLayoutToStage, measureCollisionEnvironment, resolveStage]);

  // Keep rail handles glued to column edges across window, sidebar, right-panel, and width changes.
  // Uses `useEffect` (not `useLayoutEffect`) so ancestor `stageRef` (e.g. `PrismuxStageFrame.innerRef`)
  // is guaranteed attached before observers bind, with DOM ancestor fallback via `resolveStage()`.
  useEffect(() => {
    if (disabled) return;
    const stage = resolveStage();
    if (!stage) return;

    let rafId = 0;
    const scheduleSync = () => {
      if (rafId || typeof requestAnimationFrame !== "function") return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncRailPositions();
      });
    };

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(scheduleSync);
      resizeObserverRef.current = observer;
      observer.observe(stage);
    }

    let mutationObserver: MutationObserver | null = null;
    if (overviewOpen && typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        if (!observedOverviewRef.current) {
          scheduleSync();
        }
      });
      mutationObserver.observe(stage, { childList: true, subtree: true });
    }

    syncRailPositions();
    // Catch any sibling layout inset update (e.g. ChatCanvas measuring inline Overview panel on mount).
    scheduleSync();

    // Coordinate smoothly while left sidebar or right panel width CSS transition runs.
    let animRaf = 0;
    let animatingCount = 0;
    const tickAnimation = () => {
      syncRailPositions();
      if (animatingCount > 0 && typeof requestAnimationFrame === "function") {
        animRaf = requestAnimationFrame(tickAnimation);
      } else {
        animRaf = 0;
      }
    };
    const isPanelTransition = (ev: TransitionEvent) => {
      if (ev.propertyName !== "width") return false;
      const target = ev.target as HTMLElement | null;
      return Boolean(
        target?.closest?.('[data-slot="sidebar-gap"], [data-preview-panel-mode="inline"]'),
      );
    };
    const onTransitionStart = (ev: TransitionEvent) => {
      if (!isPanelTransition(ev)) return;
      animatingCount += 1;
      if (!animRaf && typeof requestAnimationFrame === "function") {
        animRaf = requestAnimationFrame(tickAnimation);
      }
    };
    const onTransitionEnd = (ev: TransitionEvent) => {
      if (!isPanelTransition(ev)) return;
      animatingCount = Math.max(0, animatingCount - 1);
      scheduleSync();
    };

    window.addEventListener("resize", scheduleSync);
    document.addEventListener("transitionstart", onTransitionStart, true);
    document.addEventListener("transitionend", onTransitionEnd, true);
    document.addEventListener("transitioncancel", onTransitionEnd, true);

    return () => {
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      if (animRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(animRaf);
      observer?.disconnect();
      mutationObserver?.disconnect();
      resizeObserverRef.current = null;
      observedColumnRef.current = null;
      observedParentRef.current = null;
      observedOverviewRef.current = null;
      stage.style.setProperty("--pmx-chat-collision-inset-end", "0px");
      window.removeEventListener("resize", scheduleSync);
      document.removeEventListener("transitionstart", onTransitionStart, true);
      document.removeEventListener("transitionend", onTransitionEnd, true);
      document.removeEventListener("transitioncancel", onTransitionEnd, true);
    };
  }, [disabled, overviewOpen, resolveStage, syncRailPositions, widthPx, settingMode]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      if (resetBadgeTimerRef.current !== null) {
        clearTimeout(resetBadgeTimerRef.current);
      }
    };
  }, []);

  const flashResetBadge = useCallback((clientX: number, clientY: number) => {
    if (resetBadgeTimerRef.current !== null) {
      clearTimeout(resetBadgeTimerRef.current);
    }
    setBadge({
      left: clientX,
      top: Math.max(40, clientY - 12),
      text: `已还原默认宽度 (${DEFAULT_CHAT_CONTENT_MAX_WIDTH_PX}px)`,
    });
    resetBadgeTimerRef.current = setTimeout(() => {
      resetBadgeTimerRef.current = null;
      setBadge(null);
    }, 900);
  }, []);

  const handlePointerMoveHover = useCallback((ev: ReactPointerEvent<HTMLDivElement>) => {
    if (draggingSideRef.current !== null) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    ev.currentTarget.style.setProperty("--pmx-rail-y", `${Math.round(ev.clientY - rect.top)}px`);
  }, []);

  const handleDoubleClick = useCallback(
    (ev: React.MouseEvent<HTMLDivElement>) => {
      ev.preventDefault();
      ev.stopPropagation();
      const stage = resolveStage();
      liveDragWidthPxRef.current = null;
      const defaultCss = resolveChatContentMaxWidthCss(0, settingMode);
      document.documentElement.style.setProperty("--pmx-chat-content-max-width", defaultCss);
      if (stage) {
        applyCollisionLayoutToStage(stage, findTrackedColumn(stage), 0);
      }
      onCommitWidthPx(0);
      flashResetBadge(ev.clientX, ev.clientY);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(syncRailPositions);
      }
    },
    [
      applyCollisionLayoutToStage,
      flashResetBadge,
      onCommitWidthPx,
      resolveStage,
      settingMode,
      syncRailPositions,
    ],
  );

  const handlePointerDown = useCallback(
    (side: "left" | "right", ev: ReactPointerEvent<HTMLDivElement>) => {
      if (ev.button !== 0) return;
      const stage = resolveStage();
      if (!stage) return;
      ev.preventDefault();
      ev.stopPropagation();

      dragCleanupRef.current?.();
      if (resetBadgeTimerRef.current !== null) {
        clearTimeout(resetBadgeTimerRef.current);
        resetBadgeTimerRef.current = null;
      }

      const handleEl = ev.currentTarget;
      const pointerId = ev.pointerId;
      const initialButtons = ev.buttons;
      const column = findTrackedColumn(stage);
      const startEnv = measureCollisionEnvironment(stage, column);
      const startLayout = resolveChatCollisionLayout({
        stageWidthPx: startEnv.stageRect.width || stage.clientWidth,
        safeLeftMarginPx: startEnv.safeLeftMarginPx,
        preferredWidthPx: widthPx,
        settingMode,
        overviewLeftInStagePx: startEnv.overviewLeftInStagePx,
        overviewGapPx: CHAT_OVERVIEW_COLLISION_GAP_PX,
      });
      const columnRect = column?.getBoundingClientRect() ?? null;
      const measuredColumnW = columnRect?.width ?? 0;
      const startW =
        measuredColumnW >= 240 ? Math.round(measuredColumnW) : startLayout.effectiveWidthPx;
      const startLeftInStage =
        columnRect && measuredColumnW >= 240
          ? columnRect.left - startEnv.stageRect.left
          : startLayout.leftPx;
      const startRightInStage = startLeftInStage + startW;
      const wasCompressedAtStart = startLayout.isCompressed;
      const startX = ev.clientX;
      let moveClientX = ev.clientX;
      let moveClientY = ev.clientY;
      let latestTargetPx = startW;
      let latestHitRightWall = false;
      let didMove = false;
      let moveRaf = 0;
      let finished = false;

      const prevBodyUserSelect = document.body.style.userSelect;
      const prevBodyCursor = document.body.style.cursor;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "ew-resize";

      try {
        handleEl.setPointerCapture(pointerId);
      } catch {
        // Synthetic test environments may not implement pointer capture.
      }

      draggingSideRef.current = side;
      setDraggingSide(side);

      const applyLiveFrame = () => {
        moveRaf = 0;
        const liveEnv = measureCollisionEnvironment(stage, column);
        const { targetPx, pct, hitRightWall } = computeCollisionAwareDragWidth({
          side,
          stageWidthPx: liveEnv.stageRect.width || stage.clientWidth,
          safeLeftMarginPx: liveEnv.safeLeftMarginPx,
          overviewLeftInStagePx: liveEnv.overviewLeftInStagePx,
          startLeftPx: startLeftInStage,
          startRightPx: startRightInStage,
          deltaX: moveClientX - startX,
          overviewGapPx: CHAT_OVERVIEW_COLLISION_GAP_PX,
        });
        latestTargetPx = targetPx;
        latestHitRightWall = hitRightWall;
        liveDragWidthPxRef.current = targetPx;
        applyCollisionLayoutToStage(stage, column, targetPx);
        const hr = handleEl.getBoundingClientRect();
        handleEl.style.setProperty("--pmx-rail-y", `${Math.round(moveClientY - hr.top)}px`);
        syncRailPositions();
        setBadge({
          left: moveClientX,
          top: Math.max(40, moveClientY - 12),
          text:
            hitRightWall && side === "right"
              ? `对话宽度 ${targetPx}px · 已贴近概览（可拖左侧加宽）`
              : `对话宽度 ${targetPx}px · ${pct}%`,
        });
      };

      const teardown = () => {
        if (moveRaf && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(moveRaf);
          moveRaf = 0;
        }
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onCancel, true);
        window.removeEventListener("blur", onCancel);
        try {
          if (handleEl.hasPointerCapture?.(pointerId)) {
            handleEl.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore pointer capture release failures.
        }
        document.body.style.userSelect = prevBodyUserSelect;
        document.body.style.cursor = prevBodyCursor;
        draggingSideRef.current = null;
        liveDragWidthPxRef.current = null;
        setDraggingSide(null);
        setBadge(null);
        dragCleanupRef.current = null;
      };

      const commitDrag = () => {
        if (finished) return;
        finished = true;
        if (didMove) {
          applyLiveFrame();
        }
        teardown();
        if (!didMove) {
          return;
        }
        // If the lane was temporarily compressed by a side panel + overview and dragging the right
        // handle hit the wall without changing width, preserve the user's original stored preference.
        if (wasCompressedAtStart && latestHitRightWall && latestTargetPx === startW) {
          applyCollisionLayoutToStage(stage, column);
          if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(syncRailPositions);
          }
          return;
        }
        const committedCss = resolveChatContentMaxWidthCss(latestTargetPx, settingMode);
        document.documentElement.style.setProperty("--pmx-chat-content-max-width", committedCss);
        applyCollisionLayoutToStage(stage, column, latestTargetPx);
        onCommitWidthPx(latestTargetPx);
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(syncRailPositions);
        }
      };

      const onMove = (mv: PointerEvent) => {
        if (mv.pointerId !== pointerId) return;
        if (initialButtons > 0 && mv.buttons === 0) {
          commitDrag();
          return;
        }
        moveClientX = mv.clientX;
        moveClientY = mv.clientY;
        if (Math.abs(moveClientX - startX) >= 1) {
          didMove = true;
        }
        if (!moveRaf) {
          if (typeof requestAnimationFrame === "function") {
            moveRaf = requestAnimationFrame(applyLiveFrame);
          } else {
            applyLiveFrame();
          }
        }
      };

      const onUp = (up: PointerEvent) => {
        if (up.pointerId !== pointerId) return;
        if (Number.isFinite(up.clientX)) {
          moveClientX = up.clientX;
          moveClientY = up.clientY;
          if (Math.abs(moveClientX - startX) >= 1) {
            didMove = true;
          }
        }
        commitDrag();
      };

      const onCancel = () => {
        commitDrag();
      };

      dragCleanupRef.current = teardown;
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onCancel, true);
      window.addEventListener("blur", onCancel);
    },
    [
      applyCollisionLayoutToStage,
      measureCollisionEnvironment,
      onCommitWidthPx,
      resolveStage,
      settingMode,
      syncRailPositions,
      widthPx,
    ],
  );

  const handleKeyDown = useCallback(
    (side: "left" | "right", ev: KeyboardEvent<HTMLDivElement>) => {
      if (ev.key === "Home" || ev.key === "0") {
        ev.preventDefault();
        onCommitWidthPx(0);
        return;
      }
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      ev.preventDefault();
      const stage = resolveStage();
      const column = stage ? findTrackedColumn(stage) : null;
      if (stage) {
        const env = measureCollisionEnvironment(stage, column);
        const layout = resolveChatCollisionLayout({
          stageWidthPx: env.stageRect.width || stage.clientWidth,
          safeLeftMarginPx: env.safeLeftMarginPx,
          preferredWidthPx: widthPx,
          settingMode,
          overviewLeftInStagePx: env.overviewLeftInStagePx,
          overviewGapPx: CHAT_OVERVIEW_COLLISION_GAP_PX,
        });
        const expand =
          (side === "right" && ev.key === "ArrowRight") ||
          (side === "left" && ev.key === "ArrowLeft");
        const deltaX =
          side === "left"
            ? expand
              ? -CHAT_WIDTH_KEYBOARD_STEP_PX
              : CHAT_WIDTH_KEYBOARD_STEP_PX
            : expand
              ? CHAT_WIDTH_KEYBOARD_STEP_PX
              : -CHAT_WIDTH_KEYBOARD_STEP_PX;
        const { targetPx, hitRightWall } = computeCollisionAwareDragWidth({
          side,
          stageWidthPx: env.stageRect.width || stage.clientWidth,
          safeLeftMarginPx: env.safeLeftMarginPx,
          overviewLeftInStagePx: env.overviewLeftInStagePx,
          startLeftPx: layout.leftPx,
          startRightPx: layout.rightPx,
          deltaX,
          overviewGapPx: CHAT_OVERVIEW_COLLISION_GAP_PX,
        });
        if (layout.isCompressed && hitRightWall && targetPx === layout.effectiveWidthPx) {
          return;
        }
        onCommitWidthPx(targetPx);
        return;
      }
      const availableW = MAX_CHAT_CONTENT_WIDTH_PX;
      const basePx =
        widthPx >= MIN_CHAT_CONTENT_WIDTH_PX ? widthPx : DEFAULT_CHAT_CONTENT_MAX_WIDTH_PX;
      const expand =
        (side === "right" && ev.key === "ArrowRight") ||
        (side === "left" && ev.key === "ArrowLeft");
      const maxPx = Math.min(MAX_CHAT_CONTENT_WIDTH_PX, availableW);
      const minPx = Math.min(MIN_CHAT_CONTENT_WIDTH_PX, maxPx);
      const nextPx = Math.max(
        minPx,
        Math.min(
          maxPx,
          basePx + (expand ? CHAT_WIDTH_KEYBOARD_STEP_PX : -CHAT_WIDTH_KEYBOARD_STEP_PX),
        ),
      );
      onCommitWidthPx(nextPx);
    },
    [measureCollisionEnvironment, onCommitWidthPx, resolveStage, settingMode, widthPx],
  );

  if (disabled) return null;

  return (
    <>
      {(["left", "right"] as const).map((side) => (
        <div
          key={side}
          ref={side === "left" ? leftHandleRef : rightHandleRef}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="左右拖动调整对话内容宽度（双击还原默认宽度）"
          aria-valuemin={MIN_CHAT_CONTENT_WIDTH_PX}
          aria-valuemax={MAX_CHAT_CONTENT_WIDTH_PX}
          aria-valuenow={
            widthPx >= MIN_CHAT_CONTENT_WIDTH_PX ? widthPx : DEFAULT_CHAT_CONTENT_MAX_WIDTH_PX
          }
          title="左右拖动调整对话宽度（双击还原默认）"
          className="[-webkit-app-region:no-drag]"
          data-pmx-chat-width-handle=""
          data-side={side}
          data-mode="rail"
          data-dragging={draggingSide === side ? "1" : undefined}
          onPointerMove={handlePointerMoveHover}
          onPointerDown={(ev) => handlePointerDown(side, ev)}
          onDoubleClick={handleDoubleClick}
          onKeyDown={(ev) => handleKeyDown(side, ev)}
        />
      ))}

      {badge && typeof document !== "undefined"
        ? createPortal(
            <div
              data-pmx-chat-width-badge="1"
              role="status"
              aria-live="polite"
              style={{
                left: `${badge.left}px`,
                top: `${badge.top}px`,
                transform: "translate(-50%, -100%)",
              }}
            >
              {badge.text}
            </div>,
            document.body,
          )
        : null}
    </>
  );
});
