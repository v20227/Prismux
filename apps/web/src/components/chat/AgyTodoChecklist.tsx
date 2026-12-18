import {
  ChevronRightIcon,
  MinusCircleIcon,
  PauseCircleIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import type { OrchestrationV2PlanArtifact } from "@prismux/core-contracts";
import { cn } from "~/lib/utils";
import type { WorkLogEntry } from "../../session-logic";
import {
  AGY_TODO_AUTO_COLLAPSE_IDLE_MS,
  AGY_TODO_AUTO_DISMISS_COMPLETED_MS,
  AGY_TODO_COPY_ZH,
  AGY_TODO_DISMISS_ANIMATION_MS,
  buildTodoDisclosureScopeKey,
  computeTodoStatusSignature,
  extractActiveTodoChecklist,
  extractTodoChecklistFromTurnItem,
  extractTodoChecklistFromWorkEntry,
  isTodoChecklistDismissed,
  readTodoDisclosureRecord,
  resolveTodoExpandedState,
  writeTodoDisclosureRecord,
  type AgyTodoChecklistSnapshot,
  type AgyTodoDisclosureRecord,
  type AgyTodoRunLike,
  type AgyTodoStep,
  type AgyTodoTurnItemLike,
} from "./AgyTodoChecklist.logic";
import "./agyTodoChecklist.css";

const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const AGY_CARD_SURFACE_CLASS = cn(
  "rounded-xl border border-border/55 bg-card/88 text-foreground shadow-xs",
  "[[data-pmx-glass='1']_&]:border-foreground/15 [[data-pmx-glass='1']_&]:bg-card/74",
  "[[data-pmx-glass='1']_&]:shadow-sm [[data-pmx-glass='1']_&]:ring-1 [[data-pmx-glass='1']_&]:ring-inset [[data-pmx-glass='1']_&]:ring-foreground/10",
);

/**
 * 14px circular progress ring `◔` matching AGY header toggle aesthetics across Light, Dark, and Liquid Glass.
 */
export function AgyProgressRing({
  progressRatio,
  allCompleted,
  hasFailed = false,
  isStale = false,
}: {
  readonly progressRatio: number;
  readonly allCompleted: boolean;
  readonly hasFailed?: boolean | undefined;
  readonly isStale?: boolean | undefined;
}) {
  const clamped = Math.max(0, Math.min(1, progressRatio));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={cn(
        "size-3.5 shrink-0",
        allCompleted
          ? "text-success-foreground"
          : isStale
            ? "text-warning-foreground/75"
            : hasFailed
              ? "text-destructive"
              : "text-primary",
      )}
      data-agy-progress-ring={allCompleted ? "completed" : isStale ? "stale" : "active"}
    >
      <circle
        cx="8"
        cy="8"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        className="opacity-22"
      />
      {clamped > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 8 8)"
          className="transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none"
        />
      ) : null}
      {allCompleted ? (
        <path
          d="M5.4 8.2L7.1 9.9L10.7 6.3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  );
}

/**
 * Pure GPU-composited RGB flowing rotating circular ring indicator for in-progress steps.
 * Uses a single vector SVG ring rotating strictly on the compositor thread (`transform: rotate`)
 * with zero `filter: blur(...)` or animated CSS `mask` RenderPasses to prevent Chromium/DWM flicker.
 */
export function AgyRgbSpinRing() {
  const gradId = useId();
  return (
    <span
      aria-hidden="true"
      data-agy-step-indicator="in_progress"
      data-agy-rgb-ring="1"
      className="pmx-todo-rgb-ring"
    >
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="pmx-todo-rgb-ring-svg">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#ff4d8d" />
            <stop offset="28%" stopColor="#ffb830" />
            <stop offset="56%" stopColor="#34e89e" />
            <stop offset="80%" stopColor="#38bdf8" />
            <stop offset="100%" stopColor="#a855f7" />
          </linearGradient>
        </defs>
        <circle
          cx="8"
          cy="8"
          r="6"
          stroke={`url(#${gradId})`}
          strokeWidth="1.9"
          strokeOpacity="0.28"
        />
        <circle
          cx="8"
          cy="8"
          r="6"
          stroke={`url(#${gradId})`}
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeDasharray="24 14"
        />
      </svg>
    </span>
  );
}

/**
 * Backwards-compatible alias kept exported for any callers referencing the previous indicator symbol.
 */
export const AgyFourDotActivityIcon = AgyRgbSpinRing;

/**
 * RGB luminous rounded-square badge with crisp animated checkmark for completed steps.
 */
export function AgyRgbCheckBadge() {
  return (
    <span
      aria-hidden="true"
      data-agy-step-indicator="completed"
      data-agy-rgb-check="1"
      className="pmx-todo-rgb-check"
    >
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="pmx-todo-rgb-check-svg">
        <path
          d="M4.2 8.2L6.8 10.7L11.8 5.4"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="pmx-todo-rgb-check-path"
        />
      </svg>
    </span>
  );
}

function AgyStepRow({
  step,
  isStale = false,
}: {
  readonly step: AgyTodoStep;
  readonly isStale?: boolean | undefined;
}) {
  return (
    <li
      data-agy-todo-step={step.status}
      className={cn(
        "flex items-start gap-2.5 rounded-lg px-2 py-1.5 text-xs leading-snug transition-colors duration-150 motion-reduce:transition-none",
        step.status === "in_progress" && !isStale && "pmx-todo-step-active",
        "hover:bg-muted/35 [[data-pmx-glass='1']_&]:hover:bg-foreground/6",
      )}
    >
      {step.status === "completed" ? (
        <AgyRgbCheckBadge />
      ) : step.status === "in_progress" ? (
        isStale ? (
          <PauseCircleIcon
            aria-hidden="true"
            data-agy-step-indicator="stale_in_progress"
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70"
          />
        ) : (
          <AgyRgbSpinRing />
        )
      ) : step.status === "failed" ? (
        <XCircleIcon
          aria-hidden="true"
          data-agy-step-indicator="failed"
          className="mt-0.5 size-3.5 shrink-0 text-destructive"
        />
      ) : step.status === "skipped" ? (
        <MinusCircleIcon
          aria-hidden="true"
          data-agy-step-indicator="skipped"
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/65"
        />
      ) : (
        <span
          aria-hidden="true"
          data-agy-step-indicator="pending"
          className="mt-0.5 inline-block size-3.5 shrink-0 rounded-full border border-muted-foreground/55"
        />
      )}
      <span
        className={cn(
          "min-w-0 flex-1 break-words transition-colors duration-150",
          step.status === "in_progress" &&
            (isStale ? "text-foreground/75" : "font-semibold text-foreground"),
          step.status === "completed" && "text-muted-foreground/90",
          step.status === "pending" && "text-foreground/80",
          step.status === "failed" && "font-medium text-destructive",
          step.status === "skipped" && "text-muted-foreground/75 line-through",
        )}
      >
        {step.title}
      </span>
    </li>
  );
}

export interface AgyTodoChecklistProps {
  readonly variant?: "dock" | "inline" | undefined;
  readonly snapshot?: AgyTodoChecklistSnapshot | null | undefined;
  readonly plans?: ReadonlyArray<OrchestrationV2PlanArtifact> | null | undefined;
  readonly turnItems?: ReadonlyArray<AgyTodoTurnItemLike> | null | undefined;
  readonly workEntries?: ReadonlyArray<WorkLogEntry> | null | undefined;
  readonly runs?: ReadonlyArray<AgyTodoRunLike> | null | undefined;
  readonly latestRunId?: string | null | undefined;
  readonly turnItem?: AgyTodoTurnItemLike | null | undefined;
  readonly workEntry?: WorkLogEntry | null | undefined;
  readonly turnStartedAtMs?: number | null | undefined;
  readonly isTurnWorking?: boolean | undefined;
  readonly threadKey?: string | null | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly className?: string | undefined;
}

export const AgyTodoChecklist = memo(function AgyTodoChecklist({
  variant = "dock",
  snapshot: explicitSnapshot,
  plans,
  turnItems,
  workEntries,
  runs,
  latestRunId,
  turnItem,
  workEntry,
  turnStartedAtMs,
  isTurnWorking,
  threadKey,
  defaultOpen,
  className,
}: AgyTodoChecklistProps) {
  const listId = useId();
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [disclosureRev, setDisclosureRev] = useState(0);
  const [isPointerHovering, setIsPointerHovering] = useState(false);
  const [autoCollapseState, setAutoCollapseState] = useState<{
    readonly scopeKey: string;
    readonly signature: string;
    readonly durationMs: number;
    readonly mode: "collapse" | "dismiss";
    readonly holdExpanded: boolean;
  } | null>(null);
  const [exitingScope, setExitingScope] = useState<{
    readonly scopeKey: string;
    readonly signature: string;
  } | null>(null);

  const timing = {
    runs,
    turnStartedAtMs,
    nowMs,
    isTurnWorking,
  };
  const snapshot =
    explicitSnapshot !== undefined
      ? explicitSnapshot
      : turnItem
        ? extractTodoChecklistFromTurnItem(turnItem, timing)
        : workEntry
          ? extractTodoChecklistFromWorkEntry(workEntry, timing)
          : extractActiveTodoChecklist({
              plans,
              turnItems,
              workEntries,
              latestRunId,
              ...timing,
            });

  const shouldTick =
    variant === "dock" &&
    snapshot !== null &&
    !snapshot.isStale &&
    snapshot.hasActiveWork &&
    typeof turnStartedAtMs === "number" &&
    Number.isFinite(turnStartedAtMs);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- drives live elapsed-time interval timer while an active turn is running
  useEffect(() => {
    if (!shouldTick || turnStartedAtMs == null) return;
    const elapsed = Math.max(0, Date.now() - turnStartedAtMs);
    const intervalMs = elapsed < 60_000 ? 1_000 : 15_000;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [shouldTick, turnStartedAtMs]);

  const scopeKey = buildTodoDisclosureScopeKey(variant, threadKey, snapshot?.planId);
  const statusSignature = snapshot ? computeTodoStatusSignature(snapshot) : "";
  // Read persisted disclosure state (keyed by thread + plan, survives navigation to Tasks/Settings/Board).
  void disclosureRev;
  const persistedRecord: AgyTodoDisclosureRecord | null = snapshot
    ? readTodoDisclosureRecord(scopeKey)
    : null;

  // Detect live transition from active work -> completed/idle while mounted so we can gently auto-collapse
  // instead of snapping shut abruptly or staying open forever.
  const prevSnapshotRef = useRef<{
    readonly scopeKey: string;
    readonly statusSignature: string;
    readonly hasActiveWork: boolean;
    readonly allCompleted: boolean;
    readonly isStale: boolean;
    readonly wasExpanded: boolean;
  } | null>(null);

  const isDismissed = snapshot
    ? isTodoChecklistDismissed({
        variant,
        snapshot,
        persisted: persistedRecord,
      })
    : false;

  const baseExpanded = snapshot
    ? resolveTodoExpandedState({
        variant,
        defaultOpen,
        snapshot,
        persisted: persistedRecord,
      })
    : false;

  const autoCollapseActive =
    autoCollapseState !== null &&
    autoCollapseState.scopeKey === scopeKey &&
    autoCollapseState.signature === statusSignature;

  const isExiting =
    exitingScope !== null &&
    exitingScope.scopeKey === scopeKey &&
    exitingScope.signature === statusSignature;

  const userPinnedCurrentOpen =
    persistedRecord !== null &&
    persistedRecord.reason === "user" &&
    persistedRecord.open === true &&
    persistedRecord.statusSignature === statusSignature;

  // Hold the panel open during collapse countdown, or keep its natural state during dismiss countdown.
  const expanded = autoCollapseActive && autoCollapseState.holdExpanded ? true : baseExpanded;

  // Track live transitions AND catch completed/stale dock panels reliably (even across planId changes,
  // intermediate non-working frames, or tab switches) so completed checklists always auto-close cleanly.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- schedules graceful auto-dismiss/auto-collapse without abrupt snapping
  useEffect(() => {
    if (!snapshot || variant !== "dock" || isDismissed) {
      prevSnapshotRef.current = null;
      return;
    }
    const prev = prevSnapshotRef.current;
    prevSnapshotRef.current = {
      scopeKey,
      statusSignature,
      hasActiveWork: snapshot.hasActiveWork,
      allCompleted: snapshot.allCompleted,
      isStale: snapshot.isStale,
      wasExpanded: expanded,
    };

    // Active work resumed -> cancel any pending auto-collapse / auto-dismiss / exit animation.
    if (snapshot.hasActiveWork && !snapshot.allCompleted && !snapshot.isStale) {
      setAutoCollapseState(null);
      setExitingScope(null);
      return;
    }

    // Completed & settled dock checklist -> always schedule automatic dismissal unless user explicitly pinned it open.
    if (snapshot.allCompleted && !snapshot.hasActiveWork && isTurnWorking !== true) {
      if (userPinnedCurrentOpen) {
        return;
      }
      setAutoCollapseState((current) => {
        if (
          current !== null &&
          current.scopeKey === scopeKey &&
          current.signature === statusSignature &&
          current.mode === "dismiss"
        ) {
          return current;
        }
        return {
          scopeKey,
          signature: statusSignature,
          durationMs: AGY_TODO_AUTO_DISMISS_COMPLETED_MS,
          mode: "dismiss",
          holdExpanded: prev?.wasExpanded === true,
        };
      });
      return;
    }

    // Ended/stale checklist that was open -> gracefully auto-collapse so it stops blocking the composer.
    const transitionedToInactive =
      prev !== null &&
      prev.scopeKey === scopeKey &&
      prev.statusSignature !== statusSignature &&
      prev.hasActiveWork &&
      !snapshot.hasActiveWork &&
      !snapshot.allCompleted &&
      prev.wasExpanded;

    if (transitionedToInactive && !userPinnedCurrentOpen) {
      setAutoCollapseState({
        scopeKey,
        signature: statusSignature,
        durationMs: AGY_TODO_AUTO_COLLAPSE_IDLE_MS,
        mode: "collapse",
        holdExpanded: true,
      });
    }
  }, [
    expanded,
    isDismissed,
    isTurnWorking,
    scopeKey,
    snapshot,
    statusSignature,
    userPinnedCurrentOpen,
    variant,
  ]);

  // Execute auto-collapse or auto-dismiss timer (paused cleanly whenever pointer hovers over the card).
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- schedules auto-collapse/auto-dismiss timer with hover pause
  useEffect(() => {
    if (!autoCollapseActive || !autoCollapseState || isPointerHovering || isExiting) return;
    const timer = window.setTimeout(() => {
      if (autoCollapseState.mode === "dismiss") {
        setExitingScope({
          scopeKey: autoCollapseState.scopeKey,
          signature: autoCollapseState.signature,
        });
        setAutoCollapseState(null);
        return;
      }
      writeTodoDisclosureRecord(autoCollapseState.scopeKey, {
        open: false,
        reason: "auto-collapse",
        statusSignature: autoCollapseState.signature,
      });
      setAutoCollapseState(null);
      setDisclosureRev((n) => n + 1);
    }, autoCollapseState.durationMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [autoCollapseActive, autoCollapseState, isExiting, isPointerHovering]);

  // Commit dismissal after the smooth fade/collapse exit animation completes.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- finalizes dismissal after continuous exit transition
  useEffect(() => {
    if (!isExiting || !exitingScope) return;
    const timer = window.setTimeout(() => {
      writeTodoDisclosureRecord(exitingScope.scopeKey, {
        open: false,
        dismissed: true,
        reason: "auto-dismiss",
        statusSignature: exitingScope.signature,
      });
      setExitingScope(null);
      setDisclosureRev((n) => n + 1);
    }, AGY_TODO_DISMISS_ANIMATION_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [exitingScope, isExiting]);

  if (!snapshot || snapshot.steps.length === 0 || isDismissed) {
    return null;
  }

  const activePreviewStep = snapshot.isStale
    ? undefined
    : snapshot.steps.find((step) => step.status === "in_progress");

  const handleToggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const nextOpen = !expanded;
    setAutoCollapseState(null);
    setExitingScope(null);
    writeTodoDisclosureRecord(scopeKey, {
      open: nextOpen,
      reason: "user",
      statusSignature,
    });
    setDisclosureRev((n) => n + 1);
  };

  const handleDismiss = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    setAutoCollapseState(null);
    setExitingScope(null);
    writeTodoDisclosureRecord(scopeKey, {
      open: false,
      dismissed: true,
      reason: "user",
      statusSignature,
    });
    setDisclosureRev((n) => n + 1);
  };

  const autoDismissActive = autoCollapseActive && autoCollapseState?.mode === "dismiss";

  return (
    <section
      aria-label={AGY_TODO_COPY_ZH.regionName}
      data-agy-todo-checklist={variant}
      data-agy-todo-state={
        snapshot.allCompleted
          ? "completed"
          : snapshot.isStale
            ? "stale"
            : snapshot.hasActiveWork
              ? "active"
              : "idle"
      }
      data-agy-todo-autocollapsing={autoCollapseActive ? "true" : "false"}
      data-agy-todo-autodismissing={autoDismissActive ? "true" : "false"}
      data-dock-exiting={isExiting ? "true" : "false"}
      onMouseEnter={() => setIsPointerHovering(true)}
      onMouseLeave={() => setIsPointerHovering(false)}
      className={cn(
        "pmx-todo-dock-shell",
        variant === "dock" ? undefined : "mt-1 mb-1 ml-1",
        className,
      )}
    >
      {/* AGY Header Toggle Pill: 已进行 2m > ◔ 4/7 步 */}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          data-agy-todo-toggle="true"
          onClick={handleToggle}
          className={cn(
            "group/agy-pill inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-left transition-colors duration-150 motion-reduce:transition-none",
            "hover:bg-muted/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
            "[[data-pmx-glass='1']_&]:hover:bg-card/55",
          )}
        >
          <span
            data-agy-todo-elapsed="true"
            className={cn(
              "shrink-0 text-xs font-medium",
              snapshot.hasActiveWork
                ? "text-primary"
                : snapshot.allCompleted
                  ? "text-success-foreground"
                  : snapshot.isStale
                    ? "text-warning-foreground/85"
                    : "text-muted-foreground",
            )}
          >
            {snapshot.elapsedLabelZh}
          </span>
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              snapshot.hasActiveWork ? "text-primary" : "text-muted-foreground/75",
              expanded && "rotate-90",
            )}
          />
          <AgyProgressRing
            progressRatio={snapshot.progressRatio}
            allCompleted={snapshot.allCompleted}
            hasFailed={snapshot.failedCount > 0}
            isStale={snapshot.isStale}
          />
          <span
            data-agy-todo-counter="true"
            className={cn(
              "shrink-0 text-xs font-medium tabular-nums",
              snapshot.isStale ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {snapshot.stepCountLabelZh}
          </span>
          {activePreviewStep ? (
            <span
              aria-hidden={expanded}
              data-agy-todo-preview="true"
              data-visible={!expanded ? "true" : "false"}
              className="pmx-todo-preview-snippet min-w-0 truncate text-2xs text-muted-foreground/85"
            >
              · {activePreviewStep.title}
            </span>
          ) : null}
        </button>
        {variant === "dock" && !snapshot.hasActiveWork ? (
          <button
            type="button"
            aria-label={AGY_TODO_COPY_ZH.dismissLabel}
            data-agy-todo-dismiss="true"
            onClick={handleDismiss}
            className={cn(
              "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground/75 transition-colors duration-150 motion-reduce:transition-none",
              "hover:bg-muted/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
              "[[data-pmx-glass='1']_&]:hover:bg-card/60",
            )}
          >
            <XIcon aria-hidden="true" className="size-3.5" />
          </button>
        ) : null}
      </div>

      {autoDismissActive && !expanded && autoCollapseState ? (
        <div aria-hidden="true" className="pmx-todo-autocollapse-track mt-1.5 rounded-full">
          <div
            key={`pill-${autoCollapseState.signature}`}
            data-paused={isPointerHovering ? "true" : "false"}
            className="pmx-todo-autocollapse-fill"
            style={{ animationDuration: `${autoCollapseState.durationMs}ms` }}
          />
        </div>
      ) : null}

      {/* Collapsible Frosted Glass Checklist Card with synchronized smooth disclosure motion */}
      <div
        id={listId}
        data-disclosure-panel={expanded ? "open" : "closed"}
        aria-hidden={!expanded}
        className="pmx-todo-disclosure"
      >
        <div className="pmx-todo-disclosure-inner">
          <div className="pt-1.5">
            <div
              data-agy-todo-card="true"
              className={cn(AGY_CARD_SURFACE_CLASS, "overflow-hidden")}
            >
              {snapshot.isStale ? (
                <div
                  data-agy-todo-stale-notice="true"
                  className="border-b border-border/45 bg-muted/35 px-3.5 py-1.5 text-2xs text-muted-foreground [[data-pmx-glass='1']_&]:border-foreground/12 [[data-pmx-glass='1']_&]:bg-foreground/[0.04]"
                >
                  {AGY_TODO_COPY_ZH.staleNotice}
                </div>
              ) : null}
              {snapshot.explanation ? (
                <div className="border-b border-border/45 bg-muted/30 px-3.5 py-1.5 text-2xs text-muted-foreground [[data-pmx-glass='1']_&]:border-foreground/12 [[data-pmx-glass='1']_&]:bg-foreground/[0.04]">
                  {snapshot.explanation}
                </div>
              ) : null}
              <ul role="list" className="max-h-52 space-y-0.5 overflow-y-auto px-2.5 py-2">
                {snapshot.steps.map((step) => (
                  <AgyStepRow
                    key={`${step.id}:${step.title}`}
                    step={step}
                    isStale={snapshot.isStale}
                  />
                ))}
              </ul>
              {autoCollapseActive && autoCollapseState ? (
                <div aria-hidden="true" className="pmx-todo-autocollapse-track">
                  <div
                    key={autoCollapseState.signature}
                    data-paused={isPointerHovering ? "true" : "false"}
                    className="pmx-todo-autocollapse-fill"
                    style={{ animationDuration: `${autoCollapseState.durationMs}ms` }}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
