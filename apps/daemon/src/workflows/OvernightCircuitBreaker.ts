import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { isAntigravityProvider } from "@prismux/protocol";
import { writeJsonAtomic } from "../utils/atomicWrite.js";

const CIRCUIT_BREAKER_FILENAME = "overnight-circuit-breaker.json" as const;

export const OVERNIGHT_CIRCUIT_BREAKER_DEFAULTS = {
  /** Single-task hard timeout in minutes (range 1..60, default 15). */
  taskTimeoutMinutes: 15,
  /** Maximum self-heal coding attempts per task (range 1..5, default 3). */
  maxRetries: 3,
  /** Minimum cooldown interval between automated tasks in seconds (range 0..3600, default 120). */
  cooldownSeconds: 120,
  /** Consecutive failed runs before automatically pausing execution (range 1..10, default 3). */
  consecutiveFailureThreshold: 3,
  /** Automatic pause window after consecutive-failure trip in minutes (range 5..240, default 30). */
  tripPauseMinutes: 30,
  /** Maximum tasks allowed per local calendar day (default 10; AGY hard ceiling 20). */
  dailyTaskCap: 10,
} as const;

export const OVERNIGHT_AGY_MAX_DAILY_TASK_CAP = 20 as const;
export const OVERNIGHT_AGY_MIN_COOLDOWN_SECONDS = 30 as const;
export const OVERNIGHT_MAX_RETRIES_HARD_CEILING = 5 as const;
export const OVERNIGHT_MIN_TIMEOUT_MINUTES = 1 as const;
export const OVERNIGHT_MAX_TIMEOUT_MINUTES = 60 as const;

export interface OvernightCircuitBreakerConfig {
  taskTimeoutMinutes: number;
  maxRetries: number;
  cooldownSeconds: number;
  consecutiveFailureThreshold: number;
  tripPauseMinutes: number;
  dailyTaskCap: number;
}

export interface OvernightCircuitBreakerState {
  dayKey: string;
  dailyRuns: number;
  consecutiveFailures: number;
  lastRunStartedAt: number | null;
  lastRunCompletedAt: number | null;
  pausedUntil: number | null;
  lastTripReason: string | null;
}

export interface OvernightCircuitBreakerSnapshot {
  config: OvernightCircuitBreakerConfig;
  state: OvernightCircuitBreakerState;
  tripped: boolean;
  effectiveDailyCapForAgy: number;
  remainingDailyRuns: number;
  cooldownRemainingMs: number;
  pauseRemainingMs: number;
  /** Last persistence failure message, or null when the last write succeeded. */
  persistError: string | null;
  /** Cumulative count of failed persistence attempts this process lifetime. */
  persistFailureCount: number;
}

export interface OvernightCircuitBreakerDecision {
  allowed: boolean;
  code?: "OVERNIGHT_CIRCUIT_BREAKER_TRIPPED";
  reason?: string;
  retryAfterMs?: number;
  snapshot: OvernightCircuitBreakerSnapshot;
}

export interface OvernightCircuitBreakerOptions {
  dataDir?: string;
  filePath?: string;
  config?: Partial<OvernightCircuitBreakerConfig>;
  now?: () => number;
  /** Called when persisting state fails (in-memory state still advances). */
  onPersistError?: (error: Error) => void;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim().length > 0
        ? Number(raw)
        : Number.NaN;
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function normalizeOvernightCircuitBreakerConfig(
  raw: unknown,
  fallback: OvernightCircuitBreakerConfig = { ...OVERNIGHT_CIRCUIT_BREAKER_DEFAULTS },
): OvernightCircuitBreakerConfig {
  const rec =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return {
    taskTimeoutMinutes: clampInt(
      rec["taskTimeoutMinutes"],
      fallback.taskTimeoutMinutes,
      OVERNIGHT_MIN_TIMEOUT_MINUTES,
      OVERNIGHT_MAX_TIMEOUT_MINUTES,
    ),
    maxRetries: clampInt(
      rec["maxRetries"],
      fallback.maxRetries,
      1,
      OVERNIGHT_MAX_RETRIES_HARD_CEILING,
    ),
    cooldownSeconds: clampInt(rec["cooldownSeconds"], fallback.cooldownSeconds, 0, 3600),
    consecutiveFailureThreshold: clampInt(
      rec["consecutiveFailureThreshold"],
      fallback.consecutiveFailureThreshold,
      1,
      10,
    ),
    tripPauseMinutes: clampInt(rec["tripPauseMinutes"], fallback.tripPauseMinutes, 5, 240),
    dailyTaskCap: clampInt(rec["dailyTaskCap"], fallback.dailyTaskCap, 1, 100),
  };
}

function formatLocalDayKey(timestampMs: number): string {
  const dt = new Date(timestampMs);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function createFreshState(nowMs: number): OvernightCircuitBreakerState {
  return {
    dayKey: formatLocalDayKey(nowMs),
    dailyRuns: 0,
    consecutiveFailures: 0,
    lastRunStartedAt: null,
    lastRunCompletedAt: null,
    pausedUntil: null,
    lastTripReason: null,
  };
}

/**
 * Four-layer anti-loop & rate-limit circuit breaker for Overnight Factory:
 * 1. Per-task hard timeout (`taskTimeoutMinutes`, default 15 min, ceiling 60 min)
 * 2. Per-task max self-heal retries (`maxRetries`, default 3, hard ceiling 5)
 * 3. Inter-task cooldown (`cooldownSeconds`, default 120 s) + consecutive failure pause (`3 -> 30 min`)
 * 4. Daily task cap (`dailyTaskCap`, default 10/day; personal AGY safety ceiling 20/day)
 */
export class OvernightCircuitBreaker {
  private readonly filePath: string | undefined;
  private readonly now: () => number;
  private config: OvernightCircuitBreakerConfig;
  private state: OvernightCircuitBreakerState;
  private readonly onPersistError: ((error: Error) => void) | undefined;
  private persistError: string | null = null;
  private persistFailureCount = 0;

  constructor(options: OvernightCircuitBreakerOptions = {}) {
    this.onPersistError = options.onPersistError;
    this.filePath =
      options.filePath ??
      (options.dataDir ? join(options.dataDir, "data", CIRCUIT_BREAKER_FILENAME) : undefined);
    this.now = options.now ?? (() => Date.now());
    this.config = normalizeOvernightCircuitBreakerConfig(options.config);
    this.state = this.loadStateFromDisk();
  }

  getConfig(): OvernightCircuitBreakerConfig {
    return { ...this.config };
  }

  updateConfig(patch: Partial<OvernightCircuitBreakerConfig>): OvernightCircuitBreakerConfig {
    this.config = normalizeOvernightCircuitBreakerConfig(patch, this.config);
    return this.getConfig();
  }

  getTaskTimeoutMs(): number {
    return this.config.taskTimeoutMinutes * 60_000;
  }

  getMaxRetries(): number {
    return Math.min(OVERNIGHT_MAX_RETRIES_HARD_CEILING, Math.max(1, this.config.maxRetries));
  }

  getSnapshot(nowMs: number = this.now()): OvernightCircuitBreakerSnapshot {
    this.rolloverDayIfNeeded(nowMs);
    const effectiveDailyCapForAgy = Math.min(
      this.config.dailyTaskCap,
      OVERNIGHT_AGY_MAX_DAILY_TASK_CAP,
    );
    const pauseRemainingMs =
      this.state.pausedUntil !== null && this.state.pausedUntil > nowMs
        ? this.state.pausedUntil - nowMs
        : 0;
    const cooldownMs = this.config.cooldownSeconds * 1000;
    const lastAnchor = this.state.lastRunCompletedAt ?? this.state.lastRunStartedAt;
    const cooldownRemainingMs =
      lastAnchor !== null && cooldownMs > 0 && lastAnchor + cooldownMs > nowMs
        ? lastAnchor + cooldownMs - nowMs
        : 0;
    const remainingDailyRuns = Math.max(0, this.config.dailyTaskCap - this.state.dailyRuns);
    const tripped = pauseRemainingMs > 0 || remainingDailyRuns <= 0;
    return {
      config: { ...this.config },
      state: { ...this.state },
      tripped,
      effectiveDailyCapForAgy,
      remainingDailyRuns,
      cooldownRemainingMs,
      pauseRemainingMs,
      persistError: this.persistError,
      persistFailureCount: this.persistFailureCount,
    };
  }

  evaluate(input: {
    readonly provider: string;
    readonly source: "email" | "manual" | "scheduled";
    readonly nowMs?: number;
  }): OvernightCircuitBreakerDecision {
    const nowMs = input.nowMs ?? this.now();
    this.rolloverDayIfNeeded(nowMs);
    const isAgy = isAntigravityProvider(input.provider);

    // Layer 3b: Consecutive-failure pause window
    if (this.state.pausedUntil !== null && this.state.pausedUntil > nowMs) {
      const retryAfterMs = this.state.pausedUntil - nowMs;
      const mins = Math.max(1, Math.ceil(retryAfterMs / 60_000));
      return {
        allowed: false,
        code: "OVERNIGHT_CIRCUIT_BREAKER_TRIPPED",
        reason: `夜间工场防死循环熔断已触发（连续失败 ${this.state.consecutiveFailures} 次），当前处于自动暂停保护期（剩余约 ${mins} 分钟），请排查原因或手动复位熔断器后再试。`,
        retryAfterMs,
        snapshot: this.getSnapshot(nowMs),
      };
    }

    // Layer 4: Daily task cap (stricter safety ceiling for personal AGY)
    const effectiveCap = isAgy
      ? Math.min(this.config.dailyTaskCap, OVERNIGHT_AGY_MAX_DAILY_TASK_CAP)
      : this.config.dailyTaskCap;
    if (this.state.dailyRuns >= effectiveCap) {
      this.state.lastTripReason = `已达到单日任务上限（${this.state.dailyRuns}/${effectiveCap} 次）`;
      this.persistState();
      return {
        allowed: false,
        code: "OVERNIGHT_CIRCUIT_BREAKER_TRIPPED",
        reason: `夜间工场今日已执行 ${this.state.dailyRuns} 次任务，达到单日安全上限（${effectiveCap} 次/日），已自动熔断以防止异常循环与平台限流。`,
        snapshot: this.getSnapshot(nowMs),
      };
    }

    // Layer 3a: Inter-task cooldown for automated triggers (email / scheduled)
    if (input.source !== "manual") {
      const minCooldownSec = isAgy
        ? Math.max(this.config.cooldownSeconds, OVERNIGHT_AGY_MIN_COOLDOWN_SECONDS)
        : this.config.cooldownSeconds;
      const cooldownMs = minCooldownSec * 1000;
      const lastAnchor = this.state.lastRunCompletedAt ?? this.state.lastRunStartedAt;
      if (lastAnchor !== null && cooldownMs > 0 && nowMs - lastAnchor < cooldownMs) {
        const retryAfterMs = cooldownMs - (nowMs - lastAnchor);
        const secs = Math.max(1, Math.ceil(retryAfterMs / 1000));
        return {
          allowed: false,
          code: "OVERNIGHT_CIRCUIT_BREAKER_TRIPPED",
          reason: `夜间工场冷却保护生效中：距离上次自动任务间隔不足 ${minCooldownSec} 秒（剩余 ${secs} 秒），已跳过本次触发以防止循环轰炸。`,
          retryAfterMs,
          snapshot: this.getSnapshot(nowMs),
        };
      }
    }

    return {
      allowed: true,
      snapshot: this.getSnapshot(nowMs),
    };
  }

  recordRunStarted(nowMs: number = this.now()): OvernightCircuitBreakerSnapshot {
    this.rolloverDayIfNeeded(nowMs);
    this.state.dailyRuns += 1;
    this.state.lastRunStartedAt = nowMs;
    this.persistState();
    return this.getSnapshot(nowMs);
  }

  recordRunFinished(input: {
    readonly succeeded: boolean;
    readonly cancelled?: boolean;
    readonly nowMs?: number;
  }): OvernightCircuitBreakerSnapshot {
    const nowMs = input.nowMs ?? this.now();
    this.rolloverDayIfNeeded(nowMs);
    this.state.lastRunCompletedAt = nowMs;
    if (input.cancelled === true) {
      this.persistState();
      return this.getSnapshot(nowMs);
    }
    if (input.succeeded) {
      this.state.consecutiveFailures = 0;
      this.state.pausedUntil = null;
      this.state.lastTripReason = null;
    } else {
      this.state.consecutiveFailures += 1;
      if (this.state.consecutiveFailures >= this.config.consecutiveFailureThreshold) {
        this.state.pausedUntil = nowMs + this.config.tripPauseMinutes * 60_000;
        this.state.lastTripReason = `连续失败 ${this.state.consecutiveFailures} 次，自动暂停 ${this.config.tripPauseMinutes} 分钟`;
      }
    }
    this.persistState();
    return this.getSnapshot(nowMs);
  }

  reset(nowMs: number = this.now()): OvernightCircuitBreakerSnapshot {
    this.state = createFreshState(nowMs);
    this.persistState();
    return this.getSnapshot(nowMs);
  }

  private rolloverDayIfNeeded(nowMs: number): void {
    const today = formatLocalDayKey(nowMs);
    if (this.state.dayKey !== today) {
      this.state.dayKey = today;
      this.state.dailyRuns = 0;
      if (this.state.pausedUntil !== null && this.state.pausedUntil <= nowMs) {
        this.state.pausedUntil = null;
        this.state.consecutiveFailures = 0;
        this.state.lastTripReason = null;
      }
      this.persistState();
    } else if (this.state.pausedUntil !== null && this.state.pausedUntil <= nowMs) {
      this.state.pausedUntil = null;
      this.state.consecutiveFailures = 0;
      this.state.lastTripReason = null;
      this.persistState();
    }
  }

  private loadStateFromDisk(): OvernightCircuitBreakerState {
    const nowMs = this.now();
    const fallback = createFreshState(nowMs);
    if (!this.filePath || !existsSync(this.filePath)) {
      return fallback;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return fallback;
      }
      const rec = parsed as Record<string, unknown>;
      const dayKey =
        typeof rec["dayKey"] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rec["dayKey"])
          ? rec["dayKey"]
          : fallback.dayKey;
      const today = formatLocalDayKey(nowMs);
      const isSameDay = dayKey === today;
      const pausedUntil =
        typeof rec["pausedUntil"] === "number" &&
        Number.isFinite(rec["pausedUntil"]) &&
        rec["pausedUntil"] > nowMs
          ? rec["pausedUntil"]
          : null;
      return {
        dayKey: today,
        dailyRuns:
          isSameDay && typeof rec["dailyRuns"] === "number" && Number.isFinite(rec["dailyRuns"])
            ? Math.max(0, Math.trunc(rec["dailyRuns"]))
            : 0,
        consecutiveFailures:
          typeof rec["consecutiveFailures"] === "number" &&
          Number.isFinite(rec["consecutiveFailures"])
            ? Math.max(0, Math.trunc(rec["consecutiveFailures"]))
            : 0,
        lastRunStartedAt:
          typeof rec["lastRunStartedAt"] === "number" && Number.isFinite(rec["lastRunStartedAt"])
            ? rec["lastRunStartedAt"]
            : null,
        lastRunCompletedAt:
          typeof rec["lastRunCompletedAt"] === "number" &&
          Number.isFinite(rec["lastRunCompletedAt"])
            ? rec["lastRunCompletedAt"]
            : null,
        pausedUntil,
        lastTripReason:
          pausedUntil !== null && typeof rec["lastTripReason"] === "string"
            ? rec["lastTripReason"]
            : null,
      };
    } catch {
      return fallback;
    }
  }

  private persistState(): void {
    if (!this.filePath) return;
    try {
      writeJsonAtomic(this.filePath, this.state);
      this.persistError = null;
    } catch (error) {
      // Non-fatal for in-memory operation, but no longer silent: the failure is
      // counted, exposed on the snapshot, and reported to the host callback.
      const failure = error instanceof Error ? error : new Error(String(error));
      this.persistError = failure.message;
      this.persistFailureCount += 1;
      try {
        this.onPersistError?.(failure);
      } catch {
        // A throwing host callback must not break circuit-breaker bookkeeping.
      }
    }
  }
}
