/**
 * Model-aware dynamic reasoning-effort slider with GPU-composited runner strip,
 * phase-continuous pixel-matrix radiation, and zero-rerender rAF drag tracking.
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
  computeReasoningEffortFillScale,
  computeReasoningEffortScaleTickRatio,
  computeReasoningEffortStopProgress,
  computeReasoningRunnerVisualScale,
  getReasoningEffortThumbInsetPx,
  normalizeReasoningEffortOptions,
  resolveEffortStopIndex,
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
import { createReasoningSliderController, isGpuDisabledOnDocument } from "./sliderController.js";

export interface PrismuxReasoningEffortSliderProps {
  /** Model identifier (e.g. "claude-opus-4-6", "gpt-5.4-codex", "gemini-2.5-pro", "grok-4"). */
  readonly modelId?: string | null | undefined;
  /** Optional model display name (evaluated alongside modelId before provider fallback). */
  readonly modelName?: string | null | undefined;
  /** Optional provider identifier (e.g. "claudeAgent", "codex", "antigravity", "opencode", "grok"). */
  readonly provider?: string | null | undefined;
  /** Explicit theme family override; defaults to auto-detection via detectReasoningModelFamily(). */
  readonly themeFamily?: ReasoningModelFamily | undefined;
  /** Runner preference (`'auto'`, `'off'`, or a runner ID); overrides `showRunner` when set. */
  readonly runnerPreference?: ReasoningRunnerPreference | undefined;
  /** Runner visual size percentage (50–125, step 5, default 100). */
  readonly runnerSizePercent?: number | undefined;
  /** Default DeepSeek runner outfit when `runnerPreference === 'auto'` matches DeepSeek. */
  readonly deepseekDefaultRunner?: DeepSeekDefaultRunner | undefined;
  /** Available discrete effort levels (string ids or option descriptors). */
  readonly options?: readonly (string | ReasoningEffortOption)[] | undefined;
  /** Currently selected effort value. */
  readonly value?: string | null | undefined;
  /** Invoked when the user selects or commits an effort stop via click, drag, or keyboard. */
  readonly onChange?: ((nextValue: string) => void) | undefined;
  /** Optional live preview callback while dragging before pointer release (null when drag ends). */
  readonly onPreviewChange?: ((previewValue: string | null) => void) | undefined;
  /** Disable all pointer & keyboard interactions. */
  readonly disabled?: boolean | undefined;
  /** Locale for built-in default labels ('zh' | 'en', default 'zh'). */
  readonly locale?: ReasoningEffortLocale | undefined;
  /** Header row title (defaults to "推理强度" / "Reasoning effort"); pass null to hide. */
  readonly label?: string | null | undefined;
  /** Render clickable discrete stop buttons below the animated track (default true). */
  readonly showStops?: boolean | undefined;
  /** Render non-interactive equidistant Monolith notch + text scale below the track (default false). */
  readonly showScaleTicks?: boolean | undefined;
  /** Show the animated chibi runner sprite (default true; renders glowing orb when false). */
  readonly showRunner?: boolean | undefined;
  /** Compact height variant for tight popovers (default false). */
  readonly compact?: boolean | undefined;
  /** Accessible aria-label for the range input. */
  readonly ariaLabel?: string | undefined;
  /** Optional extra CSS class name on the root container. */
  readonly className?: string | undefined;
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
  showScaleTicks = false,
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
  // Retain the previously painted sprite during an async role handoff so switching tiers never flashes blank.
  const runnerSpriteUrl =
    cachedSpriteUrl ??
    (loadedSprite?.runnerId === activeRunnerId ? loadedSprite.url : (loadedSprite?.url ?? null));

  const previousRunnerRef = useRef<string | null>(activeRunnerId);
  const [runnerTransitionKey, setRunnerTransitionKey] = useState<number>(0);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- triggers a lightweight CSS morph keyframe only when the active character changes after mount
  useEffect(() => {
    if (previousRunnerRef.current === activeRunnerId) return;
    const hadPrevious = previousRunnerRef.current !== null;
    previousRunnerRef.current = activeRunnerId;
    if (hadPrevious && activeRunnerId !== null && !isGpuDisabledOnDocument()) {
      setRunnerTransitionKey((seq) => seq + 1);
    }
  }, [activeRunnerId]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- dynamically loads the selected 16-frame WebP sprite chunk outside React render
  useEffect(() => {
    if (!activeRunnerId) {
      return;
    }
    if (cachedSpriteUrl) {
      setLoadedSprite((prev) =>
        prev?.runnerId === activeRunnerId && prev.url === cachedSpriteUrl
          ? prev
          : { runnerId: activeRunnerId, url: cachedSpriteUrl },
      );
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
  const [dragging, setDragging] = useState<boolean>(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLDivElement>(null);
  const currentLabelRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const speedCanvasRef = useRef<HTMLCanvasElement>(null);
  const snowCanvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const runnerStripRef = useRef<HTMLSpanElement>(null);

  const thumbInsetPx = getReasoningEffortThumbInsetPx({
    showRunner: effectiveShowRunner,
    compact,
    runnerSizePercent: normalizedSizePercent,
  });

  const stopCount = stops.length;
  const activeStop = stops[committedIndex] ?? stops[0];
  const progressRatio = computeReasoningEffortStopProgress(committedIndex, stopCount);
  const progressPercent = progressRatio * 100;
  const isMin = stopCount >= 1 && committedIndex === 0 && progressRatio <= 1e-4;
  const isTop = stopCount >= 2 && committedIndex === stopCount - 1;
  const interactive = !disabled && stopCount >= 2;
  const initialFillScale = computeReasoningEffortFillScale(progressRatio, 0, thumbInsetPx, isTop);

  const [controller] = useState(() =>
    createReasoningSliderController({
      activeFamily,
      activeRunnerId,
      runnerVisualScale,
      effectiveShowRunner,
      stops,
      committedIndex,
      thumbInsetPx,
      interactive,
      onChange,
      onPreviewChange,
      onDraggingChange: setDragging,
    }),
  );

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- attaches DOM refs and pushes latest props into the imperative canvas/drag controller
  useLayoutEffect(() => {
    controller.attachDom({
      getRoot: () => rootRef.current,
      getSlider: () => sliderRef.current,
      getCurrentLabel: () => currentLabelRef.current,
      getCanvas: () => canvasRef.current,
      getSpeedCanvas: () => speedCanvasRef.current,
      getSnowCanvas: () => snowCanvasRef.current,
      getInput: () => inputRef.current,
    });
    controller.syncProps({
      activeFamily,
      activeRunnerId,
      runnerVisualScale,
      effectiveShowRunner,
      stops,
      committedIndex,
      thumbInsetPx,
      interactive,
      onChange,
      onPreviewChange,
      onDraggingChange: setDragging,
    });
  }, [
    activeFamily,
    activeRunnerId,
    committedIndex,
    controller,
    effectiveShowRunner,
    interactive,
    onChange,
    onPreviewChange,
    runnerVisualScale,
    stops,
    thumbInsetPx,
  ]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- mounts canvas rAF loop, Resize/Intersection/Mutation observers, and window pointer listeners
  useEffect(() => controller.mount(), [controller]);

  // Web Animations API frame-continuous speed-up on the compositor runner strip (720ms -> 420ms).
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- adjusts running CSS animation playbackRate via Web Animations API
  useLayoutEffect(() => {
    const strip = runnerStripRef.current;
    if (!strip || !effectiveShowRunner || typeof strip.getAnimations !== "function") return;

    const mq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    const updatePlaybackRate = () => {
      if (mq?.matches || isGpuDisabledOnDocument()) return;
      const animations = strip.getAnimations();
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
  }, [dragging, effectiveShowRunner, runnerTransitionKey]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLInputElement>) => {
    if (!interactive) return;
    event.preventDefault();
    const input = event.currentTarget;
    input.focus();
    controller.startDrag(input, event.pointerId, event.clientX);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!interactive) return;
    let target: number | undefined;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown" || event.key === "PageDown") {
      target = Math.max(0, committedIndex - 1);
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "PageUp") {
      target = Math.min(stopCount - 1, committedIndex + 1);
    } else if (event.key === "Home") {
      target = 0;
    } else if (event.key === "End") {
      target = stopCount - 1;
    }
    if (target === undefined) return;
    event.stopPropagation();
    event.preventDefault();
    controller.commitStop(target);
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

  const scaleInsetPx = Math.max(thumbInsetPx, 14);
  const rootStyle = {
    "--pmx-progress": String(progressRatio),
    "--pmx-thumb-inset": `${thumbInsetPx}px`,
    "--pmx-scale-inset": `${scaleInsetPx}px`,
    "--pmx-re-progress": `${progressPercent}%`,
    "--pmx-re-fill": isTop ? "100%" : "var(--pmx-re-anchor)",
    "--pmx-re-fill-scale": String(initialFillScale),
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
      ref={rootRef}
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
          <span ref={currentLabelRef} className="pmx-re-current" data-testid="pmx-re-current-label">
            {activeStop?.value === "persistent" && activeStop.label === "∞"
              ? "Persistent ∞"
              : (activeStop?.label ?? "")}
          </span>
        </div>
      ) : null}

      <div className="pmx-re-stage">
        <div ref={sliderRef} className="pmx-re-slider" data-top={isTop ? "true" : undefined}>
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
            value={committedIndex}
            disabled={!interactive}
            aria-label={resolvedAriaLabel}
            aria-labelledby={resolvedHeaderLabel !== null ? labelId : undefined}
            aria-valuetext={activeStop?.label ?? ""}
            onChange={(event) => {
              controller.handleInputChange(Number(event.currentTarget.value));
            }}
            onPointerDown={handlePointerDown}
            onBlur={() => {
              controller.handleBlur();
            }}
            onKeyDown={handleKeyDown}
          />
          <span className="pmx-re-knob" aria-hidden="true">
            {effectiveShowRunner ? (
              <span
                key={runnerTransitionKey}
                className={
                  runnerTransitionKey > 0
                    ? "pmx-re-runner-morph pmx-re-runner-viewport"
                    : "pmx-re-runner-viewport"
                }
                data-pmx-re-role-transition={runnerTransitionKey > 0 ? "1" : undefined}
                aria-hidden="true"
              >
                <span ref={runnerStripRef} className="pmx-re-runner-strip" aria-hidden="true" />
              </span>
            ) : null}
          </span>
        </div>
      </div>

      {showScaleTicks && !showStops && stopCount > 0 ? (
        <div
          className="pmx-re-scale"
          data-pmx-re-scale="1"
          data-pmx-re-scale-dense={stopCount >= 7 ? "1" : undefined}
          aria-hidden="true"
        >
          {stops.map((stop, idx) => {
            const selected = idx === committedIndex;
            const ratio = computeReasoningEffortScaleTickRatio(idx, stopCount);
            const denseInfiniteGlyph =
              compact && stopCount >= 6 && stop.value === "persistent" && stop.label !== "∞";
            const tickText = denseInfiniteGlyph ? "∞" : stop.label;
            const tickStyle = {
              "--pmx-tick-ratio": String(ratio),
              ...(stop.accentColorDark ? { "--pmx-tick-accent-dark": stop.accentColorDark } : {}),
              ...(stop.accentColorLight
                ? { "--pmx-tick-accent-light": stop.accentColorLight }
                : {}),
            } as CSSProperties;
            return (
              <span
                key={stop.value}
                className={`pmx-re-scale-tick${selected ? " is-active" : ""}`}
                data-pmx-re-scale-tick={stop.value}
                data-pmx-re-scale-ratio={ratio.toFixed(6)}
                style={tickStyle}
              >
                <span className="pmx-re-scale-label">{tickText}</span>
              </span>
            );
          })}
        </div>
      ) : null}

      {showStops && stopCount > 0 ? (
        <div
          className="pmx-re-stops"
          role="group"
          aria-label={locale === "en" ? "Effort presets" : "思考强度档位"}
        >
          {stops.map((stop, idx) => {
            const selected = idx === committedIndex;
            const denseInfiniteGlyph =
              compact && stopCount >= 8 && stop.value === "persistent" && stop.label !== "∞";
            return (
              <button
                key={stop.value}
                type="button"
                className={`pmx-re-stop${selected ? " is-active" : ""}`}
                data-pmx-re-stop={stop.value}
                aria-label={denseInfiniteGlyph || stop.label === "∞" ? "Persistent" : stop.label}
                aria-pressed={selected}
                aria-description={stop.description}
                disabled={disabled}
                onClick={(event) => {
                  event.stopPropagation();
                  controller.commitStop(idx);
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
