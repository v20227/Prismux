import {
  computeReasoningEffortFillScale,
  computeReasoningEffortFillWidth,
  computeReasoningEffortStopProgress,
  computeReasoningEffortThumbAnchorX,
  resolveReasoningEffortContinuousIndexFromPointer,
  stepReasoningVisualProgress,
  type NormalizedReasoningEffortOption,
} from "./effortLevels.js";
import type { ReasoningModelFamily } from "./modelThemeMeta.js";
import {
  createReasoningRadiationClock,
  detectReasoningSliderDarkPolarity,
  drawReasoningRadiation,
  stepReasoningRadiationClock,
  type ReasoningRadiationState,
} from "./radiation.js";
import type { ReasoningRunnerId } from "./runnerSprites.js";
import { drawRunningSpeedLinesOverlay, drawWinterSnowOverlay } from "./runnerTrail.js";

const IDLE_FRAME_INTERVAL_MS = 1000 / 30;

export interface ReasoningSliderDomRefs {
  readonly getRoot: () => HTMLDivElement | null;
  readonly getSlider: () => HTMLDivElement | null;
  readonly getCurrentLabel: () => HTMLSpanElement | null;
  readonly getCanvas: () => HTMLCanvasElement | null;
  readonly getSpeedCanvas: () => HTMLCanvasElement | null;
  readonly getSnowCanvas: () => HTMLCanvasElement | null;
  readonly getInput: () => HTMLInputElement | null;
}

export interface ReasoningSliderRuntimeProps {
  readonly activeFamily: ReasoningModelFamily;
  readonly activeRunnerId: ReasoningRunnerId | null;
  readonly runnerVisualScale: number;
  readonly effectiveShowRunner: boolean;
  readonly stops: readonly NormalizedReasoningEffortOption[];
  readonly committedIndex: number;
  readonly thumbInsetPx: number;
  readonly interactive: boolean;
  readonly onChange: ((nextValue: string) => void) | undefined;
  readonly onPreviewChange: ((previewValue: string | null) => void) | undefined;
  readonly onDraggingChange: (dragging: boolean) => void;
}

export interface ReasoningSliderController {
  readonly attachDom: (dom: ReasoningSliderDomRefs) => void;
  readonly syncProps: (props: ReasoningSliderRuntimeProps) => void;
  readonly mount: () => () => void;
  readonly startDrag: (input: HTMLInputElement, pointerId: number, clientX: number) => void;
  readonly handleInputChange: (rawValue: number) => void;
  readonly handleBlur: () => void;
  readonly commitStop: (rawIndex: number) => void;
  readonly isDragging: () => boolean;
}

function clampStopIndex(raw: number, count: number): number {
  if (count <= 1) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(raw)));
}

function clampContinuousIndex(raw: number, count: number): number {
  if (count <= 1 || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(count - 1, raw));
}

function formatCurrentStopLabel(stop: NormalizedReasoningEffortOption | undefined): string {
  if (!stop) return "";
  return stop.value === "persistent" && stop.label === "∞" ? "Persistent ∞" : stop.label;
}

export function isGpuDisabledOnDocument(doc?: Document | null): boolean {
  const target = doc ?? (typeof document !== "undefined" ? document : null);
  if (!target) return false;
  const root = target.documentElement;
  return (
    root.getAttribute("data-pmx-gpu") === "0" ||
    root.getAttribute("data-prismux-gpu") === "0" ||
    root.getAttribute("data-pmx-reduced-motion") === "1"
  );
}

const EMPTY_DOM_REFS: ReasoningSliderDomRefs = {
  getRoot: () => null,
  getSlider: () => null,
  getCurrentLabel: () => null,
  getCanvas: () => null,
  getSpeedCanvas: () => null,
  getSnowCanvas: () => null,
  getInput: () => null,
};

/**
 * Module-level imperative controller for Canvas rAF, observers, and rAF-batched pointer drag.
 * Keeps all mutable handles outside React render for `react(immutability)` and zero-rerender drag.
 */
export function createReasoningSliderController(
  initialProps: ReasoningSliderRuntimeProps,
  initialDom: ReasoningSliderDomRefs = EMPTY_DOM_REFS,
): ReasoningSliderController {
  let dom = initialDom;
  let latest = initialProps;
  let width = 1;
  let height = 1;
  let measuredWidth = 0;

  let pointerActive = false;
  let activePointerId: number | null = null;
  let cachedDragRect: { readonly left: number; readonly width: number } | null = null;
  let previewValue = initialProps.committedIndex;
  let lastSnappedIdx = initialProps.committedIndex;
  let pendingDragClientX: number | null = null;
  let dragRafId = 0;

  const initialProgress = computeReasoningEffortStopProgress(
    initialProps.committedIndex,
    initialProps.stops.length,
  );
  const radiation: ReasoningRadiationState = {
    progress: initialProgress,
    dragging: false,
    thumbInsetPx: initialProps.thumbInsetPx,
    isMax:
      initialProps.stops.length >= 2 &&
      initialProps.committedIndex === initialProps.stops.length - 1,
    showRunner: initialProps.effectiveShowRunner,
    runner: initialProps.activeRunnerId,
  };
  let visualProgress = initialProgress;
  let requestStaticRedraw: (() => void) | null = null;

  const applyDomProgress = (
    continuousIndex: number,
    isDragActive: boolean,
    forceStopSync: boolean,
  ) => {
    const stops = latest.stops;
    const count = stops.length;
    if (count === 0) return;
    const clamped = clampContinuousIndex(continuousIndex, count);
    const snapped = clampStopIndex(clamped, count);
    const progressRatio = computeReasoningEffortStopProgress(clamped, count);
    const isMin = count >= 1 && snapped === 0 && progressRatio <= 1e-4;
    const isTop = count >= 2 && (isDragActive ? progressRatio >= 1 - 1e-4 : snapped === count - 1);
    const fillScale = computeReasoningEffortFillScale(
      progressRatio,
      measuredWidth,
      latest.thumbInsetPx,
      isTop,
    );

    radiation.progress = progressRatio;
    radiation.isMax = isTop;
    if (isDragActive) {
      visualProgress = progressRatio;
    }

    const rootEl = dom.getRoot();
    if (rootEl) {
      rootEl.style.setProperty("--pmx-progress", String(progressRatio));
      rootEl.style.setProperty("--pmx-re-progress", `${progressRatio * 100}%`);
      rootEl.style.setProperty("--pmx-re-fill-scale", String(fillScale));
      rootEl.style.setProperty("--pmx-re-fill", isTop ? "100%" : "var(--pmx-re-anchor)");
      if (isMin) {
        rootEl.setAttribute("data-pmx-re-min", "1");
      } else {
        rootEl.removeAttribute("data-pmx-re-min");
      }
      if (isTop) {
        rootEl.setAttribute("data-pmx-re-top", "1");
      } else {
        rootEl.removeAttribute("data-pmx-re-top");
      }
    }

    const sliderEl = dom.getSlider();
    if (sliderEl) {
      if (isTop) {
        sliderEl.setAttribute("data-top", "true");
      } else {
        sliderEl.removeAttribute("data-top");
      }
    }

    const inputEl = dom.getInput();
    if (inputEl && inputEl.value !== String(clamped)) {
      inputEl.value = String(clamped);
    }

    if (forceStopSync || lastSnappedIdx !== snapped) {
      const stopChanged = lastSnappedIdx !== snapped;
      lastSnappedIdx = snapped;
      const stop = stops[snapped];
      if (stop) {
        if (rootEl) {
          rootEl.setAttribute("data-pmx-re-value", stop.value);
          const stopButtons = rootEl.querySelectorAll<HTMLButtonElement>("[data-pmx-re-stop]");
          stopButtons.forEach((btn, idx) => {
            const active = idx === snapped;
            btn.classList.toggle("is-active", active);
            btn.setAttribute("aria-pressed", active ? "true" : "false");
          });
          const scaleTicks = rootEl.querySelectorAll<HTMLElement>("[data-pmx-re-scale-tick]");
          scaleTicks.forEach((tick, idx) => {
            tick.classList.toggle("is-active", idx === snapped);
          });
        }
        const labelEl = dom.getCurrentLabel();
        if (labelEl) {
          labelEl.textContent = formatCurrentStopLabel(stop);
        }
        if (inputEl) {
          inputEl.setAttribute("aria-valuetext", stop.label);
        }
        if (isDragActive && stopChanged) {
          latest.onPreviewChange?.(stop.value);
        }
      }
    }
    requestStaticRedraw?.();
  };

  const continuousIndexFromClientX = (
    clientX: number,
    fallbackInput?: HTMLInputElement,
  ): number => {
    const count = latest.stops.length;
    if (count < 2) {
      return radiation.dragging ? previewValue : latest.committedIndex;
    }
    const rect = cachedDragRect ?? (fallbackInput ? fallbackInput.getBoundingClientRect() : null);
    if (!rect || rect.width <= 0) {
      return radiation.dragging ? previewValue : latest.committedIndex;
    }
    return resolveReasoningEffortContinuousIndexFromPointer(
      clientX,
      rect,
      count,
      latest.thumbInsetPx,
    );
  };

  const cancelPendingDragFrame = () => {
    if (
      dragRafId !== 0 &&
      typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
    ) {
      window.cancelAnimationFrame(dragRafId);
    }
    dragRafId = 0;
    pendingDragClientX = null;
  };

  const flushPendingDragMove = () => {
    dragRafId = 0;
    if (!pointerActive || pendingDragClientX === null) return;
    const clientX = pendingDragClientX;
    pendingDragClientX = null;
    const nextRaw = continuousIndexFromClientX(clientX, dom.getInput() ?? undefined);
    previewValue = clampContinuousIndex(nextRaw, latest.stops.length);
    applyDomProgress(previewValue, true, false);
  };

  const commitStop = (rawIndex: number) => {
    const stops = latest.stops;
    if (stops.length === 0) return;
    const nextIdx = clampStopIndex(rawIndex, stops.length);
    const nextStop = stops[nextIdx];
    previewValue = nextIdx;
    applyDomProgress(nextIdx, false, true);
    latest.onPreviewChange?.(null);
    if (nextStop) {
      latest.onChange?.(nextStop.value);
    }
  };

  const releaseCaptureIfHeld = (pointerId: number | undefined) => {
    const input = dom.getInput();
    if (!input || pointerId === undefined || typeof input.hasPointerCapture !== "function") {
      return;
    }
    try {
      if (input.hasPointerCapture(pointerId)) {
        input.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore release failures when element unmounts mid-gesture.
    }
  };

  const finishDrag = (pointerId?: number, clientX?: number) => {
    if (!pointerActive) return;
    if (pointerId !== undefined && activePointerId !== pointerId) return;
    const pendingX = pendingDragClientX;
    cancelPendingDragFrame();
    const resolvedX = clientX ?? pendingX ?? undefined;
    const raw =
      resolvedX === undefined
        ? previewValue
        : continuousIndexFromClientX(resolvedX, dom.getInput() ?? undefined);
    // Keep visualProgress at release point so canvas glides smoothly into the snapped stop.
    visualProgress = computeReasoningEffortStopProgress(raw, latest.stops.length);
    pointerActive = false;
    activePointerId = null;
    cachedDragRect = null;
    radiation.dragging = false;
    latest.onDraggingChange(false);
    releaseCaptureIfHeld(pointerId);
    commitStop(raw);
  };

  const cancelDrag = () => {
    if (!pointerActive) return;
    const heldId = activePointerId ?? undefined;
    cancelPendingDragFrame();
    pointerActive = false;
    activePointerId = null;
    cachedDragRect = null;
    radiation.dragging = false;
    latest.onDraggingChange(false);
    releaseCaptureIfHeld(heldId);
    previewValue = latest.committedIndex;
    applyDomProgress(latest.committedIndex, false, true);
    latest.onPreviewChange?.(null);
  };

  return {
    attachDom(nextDom) {
      dom = nextDom;
    },

    syncProps(nextProps) {
      latest = nextProps;
      radiation.thumbInsetPx = nextProps.thumbInsetPx;
      radiation.showRunner = nextProps.effectiveShowRunner;
      radiation.runner = nextProps.activeRunnerId;
      if (!pointerActive) {
        previewValue = nextProps.committedIndex;
        applyDomProgress(nextProps.committedIndex, false, true);
      } else {
        requestStaticRedraw?.();
      }
    },

    startDrag(input, pointerId, clientX) {
      if (!latest.interactive) return;
      const bounds = input.getBoundingClientRect();
      cachedDragRect = bounds.width > 0 ? { left: bounds.left, width: bounds.width } : null;
      pointerActive = true;
      activePointerId = pointerId;
      radiation.dragging = true;
      lastSnappedIdx = latest.committedIndex;
      previewValue = clampContinuousIndex(
        continuousIndexFromClientX(clientX, input),
        latest.stops.length,
      );
      latest.onDraggingChange(true);
      applyDomProgress(previewValue, true, true);
      if (typeof input.setPointerCapture === "function") {
        try {
          if (!input.hasPointerCapture(pointerId)) {
            input.setPointerCapture(pointerId);
          }
        } catch {
          // Window capture fallback covers environments without pointer capture.
        }
      }
    },

    handleInputChange(rawValue) {
      if (!latest.interactive) return;
      if (pointerActive) {
        previewValue = clampContinuousIndex(rawValue, latest.stops.length);
        applyDomProgress(previewValue, true, false);
      } else {
        commitStop(rawValue);
      }
    },

    handleBlur() {
      finishDrag();
    },

    commitStop,

    isDragging() {
      return pointerActive;
    },

    mount() {
      const handleWindowPointerMove = (event: PointerEvent) => {
        if (!pointerActive || activePointerId !== event.pointerId) return;
        pendingDragClientX = event.clientX;
        if (dragRafId !== 0) return;
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          dragRafId = window.requestAnimationFrame(flushPendingDragMove);
        } else {
          flushPendingDragMove();
        }
      };
      const handleWindowPointerUp = (event: PointerEvent) => {
        finishDrag(event.pointerId, event.clientX);
      };
      const handleWindowPointerCancel = (event: PointerEvent) => {
        if (activePointerId !== event.pointerId) return;
        cancelDrag();
      };

      if (typeof window !== "undefined") {
        window.addEventListener("pointermove", handleWindowPointerMove, true);
        window.addEventListener("pointerup", handleWindowPointerUp, true);
        window.addEventListener("pointercancel", handleWindowPointerCancel, true);
      }

      const canvas = dom.getCanvas();
      const context = canvas?.getContext("2d") ?? null;
      if (!canvas || !context) {
        return () => {
          cancelPendingDragFrame();
          if (typeof window !== "undefined") {
            window.removeEventListener("pointermove", handleWindowPointerMove, true);
            window.removeEventListener("pointerup", handleWindowPointerUp, true);
            window.removeEventListener("pointercancel", handleWindowPointerCancel, true);
          }
        };
      }

      const mq =
        typeof window !== "undefined" && typeof window.matchMedia === "function"
          ? window.matchMedia("(prefers-reduced-motion: reduce)")
          : null;

      let speedWidth = 0;
      let speedHeight = 0;
      let speedPixelW = 0;
      let speedPixelH = 0;
      let lastSpeedCanvas: HTMLCanvasElement | null = null;
      let cachedSpeedCtx: CanvasRenderingContext2D | null = null;
      let snowWidth = 0;
      let snowHeight = 0;
      let snowPixelW = 0;
      let snowPixelH = 0;
      let lastSnowCanvas: HTMLCanvasElement | null = null;
      let cachedSnowCtx: CanvasRenderingContext2D | null = null;
      let frameId = 0;
      let isVisible = true;
      let cachedStaticMode = Boolean(mq?.matches) || isGpuDisabledOnDocument();
      let cachedIsDark = detectReasoningSliderDarkPolarity();
      const clock = createReasoningRadiationClock();
      let lastNow = typeof performance !== "undefined" ? performance.now() : 0;
      let lastPaintedAt = 0;

      const refreshEnvironmentFlags = () => {
        cachedStaticMode = Boolean(mq?.matches) || isGpuDisabledOnDocument();
        cachedIsDark = detectReasoningSliderDarkPolarity();
      };

      const shouldAnimate = () => {
        if (!isVisible) return false;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
        if (cachedStaticMode) return false;
        return typeof window !== "undefined" && typeof window.requestAnimationFrame === "function";
      };

      // Reads unscaled layout dimensions from ResizeObserverEntry.contentRect / clientWidth so
      // ancestor transform: scale(0.95) popover entrance animations never blur the backing canvas.
      const resize = (contentRect?: { readonly width: number; readonly height: number }) => {
        const rawW = contentRect && contentRect.width > 0 ? contentRect.width : canvas.clientWidth;
        const rawH =
          contentRect && contentRect.height > 0 ? contentRect.height : canvas.clientHeight;
        const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 2);
        width = Math.max(1, rawW || 1);
        height = Math.max(1, rawH || 1);
        measuredWidth = rawW > 0 ? rawW : 0;
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        speedPixelW = 0;
        speedPixelH = 0;
        snowPixelW = 0;
        snowPixelH = 0;

        const rootEl = dom.getRoot();
        if (rootEl && measuredWidth > 0) {
          rootEl.style.setProperty("--pmx-re-track-w", `${measuredWidth}px`);
          const nextFillScale = computeReasoningEffortFillScale(
            radiation.progress,
            measuredWidth,
            latest.thumbInsetPx,
            radiation.isMax ?? false,
          );
          rootEl.style.setProperty("--pmx-re-fill-scale", String(nextFillScale));
        }
      };

      const drawFrame = (now: number) => {
        const staticMode = cachedStaticMode;
        const elapsed = staticMode ? 0 : Math.max(0, now - lastNow);
        lastNow = now;
        lastPaintedAt = now;
        stepReasoningRadiationClock(clock, elapsed, radiation.dragging, staticMode);
        visualProgress = stepReasoningVisualProgress(
          visualProgress,
          radiation.progress,
          elapsed,
          staticMode || radiation.dragging,
        );
        const visualIsMax =
          (radiation.isMax ?? false) &&
          (staticMode || radiation.dragging || visualProgress >= 1 - 0.002);
        const isDark = cachedIsDark;
        const currentRunner = latest.activeRunnerId;
        drawReasoningRadiation(
          context,
          width,
          height,
          clock.time,
          {
            ...radiation,
            progress: visualProgress,
            isMax: visualIsMax,
            waveTime: clock.waveTime,
            particleDistance: clock.particleDistance,
            dragAmount: clock.dragAmount,
          },
          latest.activeFamily,
          isDark,
          currentRunner,
        );

        const inset = radiation.thumbInsetPx ?? 0;
        const anchorX = computeReasoningEffortThumbAnchorX(visualProgress, width, inset);
        const fillW = computeReasoningEffortFillWidth(visualProgress, width, inset, visualIsMax);
        const superDpr = 2;

        const speedCanvas = dom.getSpeedCanvas();
        if (currentRunner !== "deepseek-winter" && currentRunner !== null && speedCanvas) {
          if (speedCanvas !== lastSpeedCanvas) {
            lastSpeedCanvas = speedCanvas;
            cachedSpeedCtx = speedCanvas.getContext("2d");
            speedPixelW = 0;
            speedPixelH = 0;
          }
          if (cachedSpeedCtx) {
            const nextPw = Math.max(1, Math.round(width * superDpr));
            const nextPh = Math.max(1, Math.round(height * superDpr));
            if (nextPw !== speedPixelW || nextPh !== speedPixelH) {
              speedWidth = width;
              speedHeight = height;
              speedPixelW = nextPw;
              speedPixelH = nextPh;
              speedCanvas.width = nextPw;
              speedCanvas.height = nextPh;
              cachedSpeedCtx.setTransform(superDpr, 0, 0, superDpr, 0, 0);
            }
            drawRunningSpeedLinesOverlay(
              cachedSpeedCtx,
              speedWidth,
              speedHeight,
              fillW,
              anchorX,
              latest.activeFamily,
              clock.time,
              clock.particleDistance,
              clock.dragAmount,
              isDark,
              latest.runnerVisualScale,
            );
          }
        }

        const snowCanvas = dom.getSnowCanvas();
        if (currentRunner === "deepseek-winter" && snowCanvas) {
          if (snowCanvas !== lastSnowCanvas) {
            lastSnowCanvas = snowCanvas;
            cachedSnowCtx = snowCanvas.getContext("2d");
            snowPixelW = 0;
            snowPixelH = 0;
          }
          if (cachedSnowCtx) {
            const padX = 6;
            const nextSw = width + padX * 2;
            const nextSh = height + 28;
            const nextPw = Math.max(1, Math.round(nextSw * superDpr));
            const nextPh = Math.max(1, Math.round(nextSh * superDpr));
            if (nextPw !== snowPixelW || nextPh !== snowPixelH) {
              snowWidth = nextSw;
              snowHeight = nextSh;
              snowPixelW = nextPw;
              snowPixelH = nextPh;
              snowCanvas.width = nextPw;
              snowCanvas.height = nextPh;
              cachedSnowCtx.setTransform(superDpr, 0, 0, superDpr, 0, 0);
            }
            drawWinterSnowOverlay(
              cachedSnowCtx,
              snowWidth,
              snowHeight,
              fillW + padX,
              anchorX + padX,
              clock.time,
              clock.particleDistance,
              clock.dragAmount,
              isDark,
            );
          }
        }
      };

      const stopLoop = () => {
        if (
          frameId !== 0 &&
          typeof window !== "undefined" &&
          typeof window.cancelAnimationFrame === "function"
        ) {
          window.cancelAnimationFrame(frameId);
        }
        frameId = 0;
      };

      const tick = (now: number) => {
        const isGliding = Math.abs(visualProgress - radiation.progress) > 0.0015;
        const isActive = radiation.dragging || clock.dragAmount > 0.005 || isGliding;
        if (
          isActive ||
          lastPaintedAt === 0 ||
          now - lastPaintedAt >= IDLE_FRAME_INTERVAL_MS - 1.5
        ) {
          drawFrame(now);
        }
        if (shouldAnimate()) {
          frameId = window.requestAnimationFrame(tick);
        } else {
          frameId = 0;
        }
      };

      const syncLoop = () => {
        stopLoop();
        refreshEnvironmentFlags();
        const now = typeof performance !== "undefined" ? performance.now() : 1200;
        lastNow = now;
        drawFrame(now);
        if (shouldAnimate()) {
          frameId = window.requestAnimationFrame(tick);
        }
      };

      let resizeObserver: ResizeObserver | undefined;
      if (typeof ResizeObserver === "function") {
        resizeObserver = new ResizeObserver((entries) => {
          const entry = entries[entries.length - 1];
          resize(entry?.contentRect);
          if (cachedStaticMode || frameId === 0) {
            const now = typeof performance !== "undefined" ? performance.now() : 1200;
            drawFrame(now);
          }
        });
        resizeObserver.observe(canvas);
      }

      let intersectionObserver: IntersectionObserver | undefined;
      if (typeof IntersectionObserver === "function") {
        intersectionObserver = new IntersectionObserver((entries) => {
          const entry = entries[entries.length - 1];
          if (!entry) return;
          const nextVisible = entry.isIntersecting;
          if (nextVisible === isVisible) return;
          isVisible = nextVisible;
          if (isVisible) {
            syncLoop();
          } else {
            stopLoop();
          }
        });
        intersectionObserver.observe(canvas);
      }

      let docObserver: MutationObserver | undefined;
      if (typeof MutationObserver === "function" && typeof document !== "undefined") {
        docObserver = new MutationObserver(() => {
          syncLoop();
        });
        docObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: [
            "class",
            "data-pmx-theme",
            "data-pmx-glass",
            "data-pmx-gpu",
            "data-prismux-gpu",
            "data-pmx-reduced-motion",
          ],
        });
      }

      const handleVisibilityChange = () => syncLoop();
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", handleVisibilityChange);
      }

      const handleMqChange = () => syncLoop();
      if (mq && typeof mq.addEventListener === "function") {
        mq.addEventListener("change", handleMqChange);
      }

      // Only paint synchronously when the rAF loop is inactive (static mode / GPU=0 / unstarted).
      requestStaticRedraw = () => {
        if (cachedStaticMode || frameId === 0) {
          const now = typeof performance !== "undefined" ? performance.now() : 1200;
          drawFrame(now);
        }
      };

      resize();
      syncLoop();

      return () => {
        cancelPendingDragFrame();
        stopLoop();
        resizeObserver?.disconnect();
        intersectionObserver?.disconnect();
        docObserver?.disconnect();
        if (typeof window !== "undefined") {
          window.removeEventListener("pointermove", handleWindowPointerMove, true);
          window.removeEventListener("pointerup", handleWindowPointerUp, true);
          window.removeEventListener("pointercancel", handleWindowPointerCancel, true);
        }
        if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
          document.removeEventListener("visibilitychange", handleVisibilityChange);
        }
        if (mq && typeof mq.removeEventListener === "function") {
          mq.removeEventListener("change", handleMqChange);
        }
        requestStaticRedraw = null;
      };
    },
  };
}
