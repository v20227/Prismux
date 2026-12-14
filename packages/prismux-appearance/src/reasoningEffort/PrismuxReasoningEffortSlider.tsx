/**
 * Model-aware dynamic reasoning-effort slider with phase-continuous pixel-matrix radiation,
 * 5-row aerodynamic drag-trail streaks, WAAPI frame-continuous sprint acceleration, and
 * 10 x 16-frame running chibi characters across 9 model families.
 *
 * Visual design, animation mechanics & 16-frame sprite artwork adapted with MIT attribution from:
 * - HanaAyane/dsh-reasoning-effort v1.0.0 (Copyright (c) 2026 HanaAyane, MIT;
 *   initial multi-model runner sprites contributed by @xihucuyudaichi in PR #9).
 *
 * Strictly adheres to Prismux design mandates:
 * - Zero `@media (prefers-color-scheme)` (syncs via explicit 3-state Light / Dark / 360° Liquid Glass tokens)
 * - DeepSeek dark track remains pure navy-to-sky-blue (zero purple drift)
 * - WCAG >= 4.5:1 contrast across all 9 brand accents
 * - `prefers-reduced-motion: reduce`, `data-pmx-gpu="0"`, `IntersectionObserver`, and `visibilitychange` static/0-FPS degradation
 * - Zero nested `backdrop-filter` and 0-Token host visual layer
 */

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  computeReasoningEffortFillWidth,
  computeReasoningEffortStopProgress,
  computeReasoningEffortThumbAnchorX,
  computeReasoningRunnerVisualScale,
  getReasoningEffortThumbInsetPx,
  normalizeReasoningEffortOptions,
  resolveEffortStopIndex,
  resolveReasoningEffortContinuousIndexFromPointer,
  type NormalizedReasoningEffortOption,
  type ReasoningEffortLocale,
  type ReasoningEffortOption,
} from "./effortLevels.js";
import {
  detectReasoningModelAutoTarget,
  getCachedReasoningRunnerSprite,
  loadReasoningRunnerSprite,
  normalizeDeepSeekDefaultRunner,
  normalizeReasoningRunnerPreference,
  normalizeReasoningRunnerSizePercent,
  REASONING_MODEL_THEME_META,
  REASONING_RUNNER_DRAG_LOOP_MS,
  REASONING_RUNNER_FRAME_COUNT,
  REASONING_RUNNER_LOOP_MS,
  REASONING_RUNNER_SIZE_LIMITS,
  resolveReasoningSliderAppearance,
  type DeepSeekDefaultRunner,
  type ReasoningModelFamily,
  type ReasoningRunnerPreference,
} from "./modelThemeMeta.js";
import {
  createReasoningRadiationClock,
  detectReasoningSliderDarkPolarity,
  drawReasoningRadiation,
  stepReasoningRadiationClock,
  type ReasoningRadiationState,
} from "./radiation.js";
import { drawRunningSpeedLinesOverlay, drawWinterSnowOverlay } from "./runnerTrail.js";

export interface PrismuxReasoningEffortSliderProps {
  /** Model identifier (e.g. "claude-opus-4-6", "gpt-5.4-codex", "gemini-2.5-pro", "grok-4"). */
  readonly modelId?: string | null | undefined;
  /** Optional model display name (evaluated alongside modelId before provider fallback). */
  readonly modelName?: string | null | undefined;
  /** Optional provider identifier (e.g. "claudeAgent", "codex", "antigravity", "opencode", "grok"). */
  readonly provider?: string | null | undefined;
  /** Explicit theme family override; defaults to auto-detection via detectReasoningModelFamily(). */
  readonly themeFamily?: ReasoningModelFamily | undefined;
  /**
   * Runner appearance preference: `'auto'` (follow model family), `'off'` (plain glowing orb),
   * or any of the 10 runner IDs (e.g. `'deepseek-winter'`, `'grok'`).
   * Overrides `showRunner` when explicitly provided.
   */
  readonly runnerPreference?: ReasoningRunnerPreference | undefined;
  /** Runner visual size percentage (50–125, step 5, default 100). */
  readonly runnerSizePercent?: number | undefined;
  /** Default DeepSeek runner outfit when `runnerPreference === 'auto'` matches DeepSeek ('deepseek' | 'deepseek-winter'). */
  readonly deepseekDefaultRunner?: DeepSeekDefaultRunner | undefined;
  /** Available discrete effort levels (string ids or option descriptors). Defaults to family preset. */
  readonly options?: readonly (string | ReasoningEffortOption)[] | undefined;
  /** Currently selected effort value. */
  readonly value?: string | null | undefined;
  /** Invoked when the user selects or commits an effort stop via click, drag, stop pill, or keyboard. */
  readonly onChange?: ((nextValue: string) => void) | undefined;
  /** Optional live preview callback while dragging before pointer release (null when drag ends). */
  readonly onPreviewChange?: ((previewValue: string | null) => void) | undefined;
  /** Disable all pointer & keyboard interactions. */
  readonly disabled?: boolean | undefined;
  /** Locale for built-in default labels ('zh' | 'en', default 'zh'). */
  readonly locale?: ReasoningEffortLocale | undefined;
  /** Header row title (defaults to "推理强度" / "Reasoning effort"); pass null to hide the header row. */
  readonly label?: string | null | undefined;
  /** Render clickable discrete stop buttons below the animated track (default true). */
  readonly showStops?: boolean | undefined;
  /** Show the animated chibi runner sprite (default true; renders glowing orb when false). */
  readonly showRunner?: boolean | undefined;
  /** Compact height variant for tight popovers (default false). */
  readonly compact?: boolean | undefined;
  /** Accessible aria-label for the range input. */
  readonly ariaLabel?: string | undefined;
  /** Optional extra CSS class name on the root container. */
  readonly className?: string | undefined;
}

function clampStopIndex(raw: number, count: number): number {
  if (count <= 1) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(raw)));
}

function clampContinuousIndex(raw: number, count: number): number {
  if (count <= 1 || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(count - 1, raw));
}

function isGpuDisabledOnDocument(doc?: Document | null): boolean {
  const target = doc ?? (typeof document !== "undefined" ? document : null);
  if (!target) return false;
  const root = target.documentElement;
  return (
    root.getAttribute("data-pmx-gpu") === "0" ||
    root.getAttribute("data-prismux-gpu") === "0" ||
    root.getAttribute("data-pmx-reduced-motion") === "1"
  );
}

export function PrismuxReasoningEffortSlider({
  modelId,
  modelName,
  provider,
  themeFamily,
  runnerPreference,
  runnerSizePercent = REASONING_RUNNER_SIZE_LIMITS.defaultPercent,
  deepseekDefaultRunner,
  options,
  value,
  onChange,
  onPreviewChange,
  disabled = false,
  locale = "zh",
  label,
  showStops = true,
  showRunner = true,
  compact = false,
  ariaLabel,
  className,
}: PrismuxReasoningEffortSliderProps) {
  const labelId = useId();
  const autoTarget = useMemo(
    () =>
      themeFamily !== undefined
        ? { family: themeFamily, runner: themeFamily, matched: true }
        : detectReasoningModelAutoTarget(modelId, modelName, provider),
    [modelId, modelName, provider, themeFamily],
  );
  const detectedFamily = autoTarget.family;

  const effectivePreference = useMemo<ReasoningRunnerPreference>(() => {
    if (runnerPreference !== undefined) {
      return normalizeReasoningRunnerPreference(runnerPreference);
    }
    return showRunner ? "auto" : "off";
  }, [runnerPreference, showRunner]);

  const normalizedDeepSeekDefault = useMemo<DeepSeekDefaultRunner>(
    () => normalizeDeepSeekDefaultRunner(deepseekDefaultRunner),
    [deepseekDefaultRunner],
  );

  const resolvedAppearance = useMemo(
    () =>
      resolveReasoningSliderAppearance(
        effectivePreference,
        detectedFamily,
        autoTarget.runner,
        normalizedDeepSeekDefault,
      ),
    [autoTarget.runner, detectedFamily, effectivePreference, normalizedDeepSeekDefault],
  );

  const activeFamily = resolvedAppearance.family;
  const activeRunnerId = resolvedAppearance.runner;
  const effectiveShowRunner = activeRunnerId !== null;
  const theme = REASONING_MODEL_THEME_META[activeFamily];
  const normalizedSizePercent = normalizeReasoningRunnerSizePercent(runnerSizePercent);
  const runnerVisualScale = computeReasoningRunnerVisualScale(normalizedSizePercent, compact);

  const cachedSpriteUrl = activeRunnerId ? getCachedReasoningRunnerSprite(activeRunnerId) : null;
  const [loadedSprite, setLoadedSprite] = useState<{
    readonly runnerId: string;
    readonly url: string;
  } | null>(null);
  const runnerSpriteUrl =
    cachedSpriteUrl ?? (loadedSprite?.runnerId === activeRunnerId ? loadedSprite.url : null);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- dynamically loads the selected 16-frame WebP sprite chunk outside React render
  useEffect(() => {
    if (!activeRunnerId || cachedSpriteUrl) {
      return;
    }
    let cancelled = false;
    void loadReasoningRunnerSprite(activeRunnerId)
      .then((url) => {
        if (!cancelled) {
          setLoadedSprite({ runnerId: activeRunnerId, url });
        }
      })
      .catch(() => {
        // Keep CSS fallback orb if dynamic sprite chunk fails to load.
      });
    return () => {
      cancelled = true;
    };
  }, [activeRunnerId, cachedSpriteUrl]);

  const stops: readonly NormalizedReasoningEffortOption[] = useMemo(
    () => normalizeReasoningEffortOptions(options, detectedFamily, locale),
    [detectedFamily, locale, options],
  );

  const committedIndex = useMemo(() => resolveEffortStopIndex(stops, value), [stops, value]);

  // Continuous float in [0, stopCount - 1] during pointer drag; exact integer stop at rest.
  const [previewValue, setPreviewValue] = useState<number>(committedIndex);
  const [dragging, setDragging] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const speedCanvasRef = useRef<HTMLCanvasElement>(null);
  const snowCanvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const knobRef = useRef<HTMLSpanElement>(null);

  const thumbInsetPx = getReasoningEffortThumbInsetPx({
    showRunner: effectiveShowRunner,
    compact,
    runnerSizePercent: normalizedSizePercent,
  });

  const latestRef = useRef({
    activeFamily,
    activeRunnerId,
    runnerVisualScale,
    stops,
    committedIndex,
    thumbInsetPx,
    onChange,
    onPreviewChange,
  });

  const previewValueRef = useRef(committedIndex);
  const lastSnappedPreviewIdxRef = useRef(committedIndex);
  const draggingRef = useRef(false);
  const pointerActiveRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);

  const radiationRef = useRef<ReasoningRadiationState>({
    progress: computeReasoningEffortStopProgress(committedIndex, stops.length),
    dragging: false,
    thumbInsetPx,
    isMax: stops.length >= 2 && committedIndex === stops.length - 1,
    showRunner: effectiveShowRunner,
    runner: activeRunnerId,
  });
  const redrawRef = useRef<(() => void) | null>(null);
  const windowPointerHandlersRef = useRef<{
    onMove: (event: PointerEvent) => void;
    onUp: (event: PointerEvent) => void;
    onCancel: (event: PointerEvent) => void;
  }>({
    onMove: () => {},
    onUp: () => {},
    onCancel: () => {},
  });

  const stopCount = stops.length;
  const effectiveValue = dragging ? previewValue : committedIndex;
  const effectiveIndex = clampStopIndex(effectiveValue, stopCount);
  const activeStop = stops[effectiveIndex] ?? stops[0];
  const progressRatio = computeReasoningEffortStopProgress(effectiveValue, stopCount);
  const progressPercent = progressRatio * 100;
  const isMin = stopCount >= 1 && effectiveIndex === 0 && progressRatio <= 1e-4;
  const isTop =
    stopCount >= 2 && (dragging ? progressRatio >= 1 - 1e-4 : effectiveIndex === stopCount - 1);
  const interactive = !disabled && stopCount >= 2;

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- pushes slider progress and theme changes into imperative 2D canvas state
  useEffect(() => {
    latestRef.current.activeFamily = activeFamily;
    latestRef.current.activeRunnerId = activeRunnerId;
    latestRef.current.runnerVisualScale = runnerVisualScale;
    radiationRef.current.progress = progressRatio;
    radiationRef.current.dragging = dragging;
    radiationRef.current.thumbInsetPx = thumbInsetPx;
    radiationRef.current.isMax = isTop;
    radiationRef.current.showRunner = effectiveShowRunner;
    radiationRef.current.runner = activeRunnerId;
    redrawRef.current?.();
  }, [
    activeFamily,
    activeRunnerId,
    dragging,
    effectiveShowRunner,
    isTop,
    progressRatio,
    runnerVisualScale,
    thumbInsetPx,
  ]);

  // Web Animations API frame-continuous speed-up: accelerates 720ms -> 420ms on drag without frame jump.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- adjusts running CSS animation playbackRate via Web Animations API
  useLayoutEffect(() => {
    const knob = knobRef.current;
    if (!knob || !effectiveShowRunner || typeof knob.getAnimations !== "function") return;

    const mq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    const updatePlaybackRate = () => {
      if (mq?.matches || isGpuDisabledOnDocument()) return;
      const animations = knob.getAnimations();
      const runnerAnim = animations.find(
        (candidate) =>
          "animationName" in candidate && candidate.animationName === "pmx-re-runner-run",
      );
      if (runnerAnim && typeof runnerAnim.updatePlaybackRate === "function") {
        runnerAnim.updatePlaybackRate(
          dragging ? REASONING_RUNNER_LOOP_MS / REASONING_RUNNER_DRAG_LOOP_MS : 1,
        );
      }
    };

    updatePlaybackRate();
    if (mq && typeof mq.addEventListener === "function") {
      mq.addEventListener("change", updatePlaybackRate);
      return () => mq.removeEventListener("change", updatePlaybackRate);
    }
    return undefined;
  }, [dragging, effectiveShowRunner]);

  // Phase-continuous pixel-matrix radiation & 5-row drag-trail canvas lifecycle
  // with strict reduced-motion, no-GPU, offscreen IntersectionObserver, and tab-hidden 0-FPS degradation.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- manages 2D canvas animation loop and Resize/Intersection/Mutation observers until unmount
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const mq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    const IDLE_FRAME_INTERVAL_MS = 1000 / 30;
    const ACTIVE_FRAME_INTERVAL_MS = 1000 / 60;

    let width = 1;
    let height = 1;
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

    const refreshEnvironmentFlags = (): void => {
      cachedStaticMode = Boolean(mq?.matches) || isGpuDisabledOnDocument();
      cachedIsDark = detectReasoningSliderDarkPolarity();
    };

    const shouldAnimate = (): boolean => {
      if (!isVisible) return false;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
      if (cachedStaticMode) return false;
      return typeof window !== "undefined" && typeof window.requestAnimationFrame === "function";
    };

    const resize = (): void => {
      const bounds = canvas.getBoundingClientRect();
      const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 2);
      width = Math.max(1, bounds.width);
      height = Math.max(1, bounds.height);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      speedPixelW = 0;
      speedPixelH = 0;
      snowPixelW = 0;
      snowPixelH = 0;
    };

    const drawFrame = (now: number): void => {
      const staticMode = cachedStaticMode;
      const elapsed = staticMode ? 0 : Math.max(0, now - lastNow);
      lastNow = now;
      lastPaintedAt = now;
      stepReasoningRadiationClock(clock, elapsed, radiationRef.current.dragging, staticMode);
      const isDark = cachedIsDark;
      const currentRunner = latestRef.current.activeRunnerId;
      drawReasoningRadiation(
        context,
        width,
        height,
        clock.time,
        {
          ...radiationRef.current,
          waveTime: clock.waveTime,
          particleDistance: clock.particleDistance,
          dragAmount: clock.dragAmount,
        },
        latestRef.current.activeFamily,
        isDark,
        currentRunner,
      );

      const inset = radiationRef.current.thumbInsetPx ?? 0;
      const anchorX = computeReasoningEffortThumbAnchorX(
        radiationRef.current.progress,
        width,
        inset,
      );
      const fillW = computeReasoningEffortFillWidth(
        radiationRef.current.progress,
        width,
        inset,
        radiationRef.current.isMax ?? false,
      );

      // Cap supersampling at 2x (Retina-sharp without 3x pixel fill bloat on HiDPI screens).
      const superDpr = 2;

      // Paint crisp normal-blend aerodynamic white-core speed beams for all non-winter runners.
      // Reuses ResizeObserver-cached main canvas size (inset: 0) to eliminate per-frame layout reflows
      // (ported from HanaAyane/dsh-reasoning-effort commit 21ff4840).
      const speedCanvas = speedCanvasRef.current;
      if (currentRunner !== "deepseek-winter" && currentRunner !== null && speedCanvas) {
        if (speedCanvas !== lastSpeedCanvas) {
          lastSpeedCanvas = speedCanvas;
          cachedSpeedCtx = speedCanvas.getContext("2d");
          speedPixelW = 0;
          speedPixelH = 0;
        }
        if (cachedSpeedCtx) {
          const nextSw = width;
          const nextSh = height;
          const nextPw = Math.max(1, Math.round(nextSw * superDpr));
          const nextPh = Math.max(1, Math.round(nextSh * superDpr));
          if (nextPw !== speedPixelW || nextPh !== speedPixelH) {
            speedWidth = nextSw;
            speedHeight = nextSh;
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
            latestRef.current.activeFamily,
            clock.time,
            clock.particleDistance,
            clock.dragAmount,
            isDark,
            latestRef.current.runnerVisualScale,
          );
        }
      }

      // Paint crisp supersampled normal-blend 6-fold hexagonal snow crystals exclusively for `deepseek-winter`.
      // Matches `.pmx-re-snow-canvas` (`inset: -14px -6px`) without per-frame getBoundingClientRect() reflows.
      const snowCanvas = snowCanvasRef.current;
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

    const stopLoop = (): void => {
      if (
        frameId !== 0 &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(frameId);
      }
      frameId = 0;
    };

    const tick = (now: number): void => {
      const targetInterval =
        radiationRef.current.dragging || clock.dragAmount > 0.005
          ? ACTIVE_FRAME_INTERVAL_MS
          : IDLE_FRAME_INTERVAL_MS;
      if (lastPaintedAt === 0 || now - lastPaintedAt >= targetInterval - 1.5) {
        drawFrame(now);
      }
      if (shouldAnimate()) {
        frameId = window.requestAnimationFrame(tick);
      } else {
        frameId = 0;
      }
    };

    const syncLoop = (): void => {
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
      resizeObserver = new ResizeObserver(() => {
        resize();
        const now = typeof performance !== "undefined" ? performance.now() : 1200;
        drawFrame(now);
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

    redrawRef.current = () => {
      // Force immediate paint on prop/drag changes even while idle-paced
      const now = typeof performance !== "undefined" ? performance.now() : 1200;
      if (cachedStaticMode || frameId === 0 || radiationRef.current.dragging) {
        drawFrame(now);
      }
    };

    resize();
    syncLoop();

    return () => {
      stopLoop();
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      docObserver?.disconnect();
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (mq && typeof mq.removeEventListener === "function") {
        mq.removeEventListener("change", handleMqChange);
      }
      redrawRef.current = null;
    };
  }, []);

  const commitIndex = (rawIndex: number) => {
    const {
      stops: list,
      onChange: handleOnChange,
      onPreviewChange: handleOnPreviewChange,
    } = latestRef.current;
    if (list.length === 0) return;
    const nextIdx = clampStopIndex(rawIndex, list.length);
    const nextStop = list[nextIdx];
    previewValueRef.current = nextIdx;
    lastSnappedPreviewIdxRef.current = nextIdx;
    setPreviewValue(nextIdx);
    handleOnPreviewChange?.(null);
    if (nextStop) {
      handleOnChange?.(nextStop.value);
    }
  };

  const continuousIndexFromClientX = (input: HTMLInputElement, clientX: number): number => {
    const {
      stops: list,
      committedIndex: currentCommitted,
      thumbInsetPx: insetPx,
    } = latestRef.current;
    const bounds = input.getBoundingClientRect();
    if (bounds.width <= 0 || list.length < 2) {
      return draggingRef.current ? previewValueRef.current : currentCommitted;
    }
    return resolveReasoningEffortContinuousIndexFromPointer(clientX, bounds, list.length, insetPx);
  };

  const updateContinuousPreview = (rawValue: number) => {
    const { stops: list, onPreviewChange: handleOnPreviewChange } = latestRef.current;
    const clamped = clampContinuousIndex(rawValue, list.length);
    previewValueRef.current = clamped;
    setPreviewValue(clamped);
    const snapped = clampStopIndex(clamped, list.length);
    if (lastSnappedPreviewIdxRef.current !== snapped) {
      lastSnappedPreviewIdxRef.current = snapped;
      const stop = list[snapped];
      if (stop) {
        handleOnPreviewChange?.(stop.value);
      }
    }
  };

  const finishDragging = (input: HTMLInputElement, pointerId?: number, clientX?: number) => {
    if (!pointerActiveRef.current) return;
    if (pointerId !== undefined && activePointerIdRef.current !== pointerId) return;
    const raw =
      clientX === undefined ? previewValueRef.current : continuousIndexFromClientX(input, clientX);
    pointerActiveRef.current = false;
    activePointerIdRef.current = null;
    draggingRef.current = false;
    setDragging(false);
    if (pointerId !== undefined && typeof input.hasPointerCapture === "function") {
      try {
        if (input.hasPointerCapture(pointerId)) {
          input.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release failures when element unmounts mid-gesture.
      }
    }
    commitIndex(raw);
  };

  const cancelDragging = () => {
    if (!pointerActiveRef.current) return;
    const { committedIndex: currentCommitted, onPreviewChange: handleOnPreviewChange } =
      latestRef.current;
    pointerActiveRef.current = false;
    activePointerIdRef.current = null;
    draggingRef.current = false;
    setDragging(false);
    previewValueRef.current = currentCommitted;
    lastSnappedPreviewIdxRef.current = currentCommitted;
    setPreviewValue(currentCommitted);
    handleOnPreviewChange?.(null);
  };

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- keeps imperative window pointer listeners aligned with latest props and callbacks
  useLayoutEffect(() => {
    latestRef.current = {
      activeFamily,
      activeRunnerId,
      runnerVisualScale,
      stops,
      committedIndex,
      thumbInsetPx,
      onChange,
      onPreviewChange,
    };
    windowPointerHandlersRef.current = {
      onMove: (event: PointerEvent) => {
        if (!pointerActiveRef.current || activePointerIdRef.current !== event.pointerId) return;
        const input = inputRef.current;
        if (!input) return;
        updateContinuousPreview(continuousIndexFromClientX(input, event.clientX));
      },
      onUp: (event: PointerEvent) => {
        const input = inputRef.current;
        if (!input) return;
        finishDragging(input, event.pointerId, event.clientX);
      },
      onCancel: (event: PointerEvent) => {
        if (activePointerIdRef.current !== event.pointerId) return;
        cancelDragging();
      },
    };
  });

  // Window-level capture fallback ensures drags complete cleanly even outside the popover bounds
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- attaches window-level pointer capture listeners until unmount
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePointerMove = (event: PointerEvent) =>
      windowPointerHandlersRef.current.onMove(event);
    const handlePointerUp = (event: PointerEvent) => windowPointerHandlersRef.current.onUp(event);
    const handlePointerCancel = (event: PointerEvent) =>
      windowPointerHandlersRef.current.onCancel(event);
    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("pointercancel", handlePointerCancel, true);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("pointercancel", handlePointerCancel, true);
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLInputElement>) => {
    if (!interactive) return;
    event.preventDefault();
    const input = event.currentTarget;
    input.focus();
    pointerActiveRef.current = true;
    activePointerIdRef.current = event.pointerId;
    draggingRef.current = true;
    lastSnappedPreviewIdxRef.current = committedIndex;
    previewValueRef.current = committedIndex;
    setDragging(true);
    updateContinuousPreview(continuousIndexFromClientX(input, event.clientX));
    if (typeof input.setPointerCapture === "function") {
      try {
        if (!input.hasPointerCapture(event.pointerId)) {
          input.setPointerCapture(event.pointerId);
        }
      } catch {
        // Window capture fallback covers environments without pointer capture.
      }
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!interactive) return;
    const current = clampStopIndex(effectiveValue, stopCount);
    let target: number | undefined;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown" || event.key === "PageDown") {
      target = Math.max(0, current - 1);
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "PageUp") {
      target = Math.min(stopCount - 1, current + 1);
    } else if (event.key === "Home") {
      target = 0;
    } else if (event.key === "End") {
      target = stopCount - 1;
    }
    if (target === undefined) return;
    event.stopPropagation();
    event.preventDefault();
    commitIndex(target);
  };

  const resolvedHeaderLabel =
    label === undefined ? (locale === "en" ? "Reasoning effort" : "推理强度") : label;
  const resolvedAriaLabel =
    ariaLabel ??
    (resolvedHeaderLabel
      ? `${resolvedHeaderLabel} (${theme.displayName})`
      : locale === "en"
        ? `Reasoning effort (${theme.displayName})`
        : `推理强度 (${theme.displayName})`);

  const rootStyle = {
    "--pmx-progress": String(progressRatio),
    "--pmx-thumb-inset": `${thumbInsetPx}px`,
    "--pmx-re-progress": `${progressPercent}%`,
    "--pmx-re-fill": isTop ? "100%" : "var(--pmx-re-anchor)",
    "--pmx-re-count": String(Math.max(1, stopCount)),
    "--pmx-re-sprite": runnerSpriteUrl ? `url("${runnerSpriteUrl}")` : "none",
    "--pmx-re-runner-frames": String(REASONING_RUNNER_FRAME_COUNT),
    "--pmx-re-runner-scale": String(runnerVisualScale),
    "--pmx-re-accent-light": theme.accentLight,
    "--pmx-re-accent-dark": theme.accentDark,
  } as CSSProperties;

  const rootClassName = [
    "pmx-re-root",
    effectiveShowRunner ? "is-runner" : "is-orb",
    compact ? "is-compact" : "",
    dragging ? "is-dragging" : "",
    disabled ? "is-disabled" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  if (stopCount === 0) {
    return null;
  }

  return (
    <div
      className={rootClassName}
      data-pmx-reasoning-slider="1"
      data-pmx-re-theme={theme.id}
      data-pmx-re-runner-id={activeRunnerId ?? "off"}
      data-pmx-re-runner-size={String(normalizedSizePercent)}
      data-pmx-re-value={activeStop?.value ?? ""}
      data-pmx-re-stop-count={String(stopCount)}
      data-pmx-re-dense={stopCount >= 8 ? "1" : undefined}
      data-pmx-re-min={isMin ? "1" : undefined}
      data-pmx-re-top={isTop ? "1" : undefined}
      data-pmx-re-runner={effectiveShowRunner ? "1" : "0"}
      data-pmx-re-compact={compact ? "1" : undefined}
      data-pmx-re-dragging={dragging ? "1" : undefined}
      style={rootStyle}
    >
      {resolvedHeaderLabel !== null ? (
        <div className="pmx-re-header">
          <span id={labelId} className="pmx-re-title">
            {resolvedHeaderLabel}
          </span>
          <span className="pmx-re-current" data-testid="pmx-re-current-label">
            {activeStop?.value === "persistent" && activeStop.label === "∞"
              ? "Persistent ∞"
              : (activeStop?.label ?? "")}
          </span>
        </div>
      ) : null}

      <div className="pmx-re-stage">
        <div className="pmx-re-slider" data-top={isTop ? "true" : undefined}>
          <div className="pmx-re-track" aria-hidden="true" />
          <div className="pmx-re-fx" aria-hidden="true">
            <canvas ref={canvasRef} className="pmx-re-canvas" />
            {activeRunnerId !== null && activeRunnerId !== "deepseek-winter" ? (
              <canvas
                ref={speedCanvasRef}
                className="pmx-re-speed-canvas"
                data-pmx-re-speed="1"
                aria-hidden="true"
              />
            ) : null}
            <span className="pmx-re-flare" />
          </div>
          {activeRunnerId === "deepseek-winter" ? (
            <canvas
              ref={snowCanvasRef}
              className="pmx-re-snow-canvas"
              data-pmx-re-snow="1"
              aria-hidden="true"
            />
          ) : null}
          <input
            ref={inputRef}
            type="range"
            className="pmx-re-input"
            min={0}
            max={Math.max(0, stopCount - 1)}
            step={0.01}
            value={effectiveValue}
            disabled={!interactive}
            aria-label={resolvedAriaLabel}
            aria-labelledby={resolvedHeaderLabel !== null ? labelId : undefined}
            aria-valuetext={activeStop?.label ?? ""}
            onChange={(event) => {
              if (!interactive) return;
              const raw = Number(event.currentTarget.value);
              if (draggingRef.current) {
                updateContinuousPreview(raw);
              } else {
                commitIndex(raw);
              }
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={(event) => {
              if (!pointerActiveRef.current || activePointerIdRef.current !== event.pointerId) {
                return;
              }
              updateContinuousPreview(
                continuousIndexFromClientX(event.currentTarget, event.clientX),
              );
            }}
            onPointerUp={(event) => {
              finishDragging(event.currentTarget, event.pointerId, event.clientX);
            }}
            onPointerCancel={(event) => {
              if (
                typeof event.currentTarget.hasPointerCapture === "function" &&
                event.currentTarget.hasPointerCapture(event.pointerId)
              ) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
              cancelDragging();
            }}
            onBlur={(event) => {
              finishDragging(event.currentTarget);
            }}
            onKeyDown={handleKeyDown}
          />
          <span ref={knobRef} className="pmx-re-knob" aria-hidden="true" />
        </div>
      </div>

      {showStops && stopCount > 0 ? (
        <div
          className="pmx-re-stops"
          role="group"
          aria-label={locale === "en" ? "Effort presets" : "思考强度档位"}
        >
          {stops.map((stop, idx) => {
            const selected = idx === effectiveIndex;
            const denseInfiniteGlyph =
              compact && stopCount >= 8 && stop.value === "persistent" && stop.label !== "∞";
            return (
              <button
                key={stop.value}
                type="button"
                className={`pmx-re-stop${selected ? " is-active" : ""}`}
                data-pmx-re-stop={stop.value}
                aria-label={stop.label}
                aria-pressed={selected}
                aria-description={stop.description}
                title={denseInfiniteGlyph || stop.label === "∞" ? "Persistent" : undefined}
                disabled={disabled}
                onClick={(event) => {
                  event.stopPropagation();
                  commitIndex(idx);
                }}
              >
                {denseInfiniteGlyph ? "∞" : stop.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
