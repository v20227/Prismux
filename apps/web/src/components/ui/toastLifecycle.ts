export type UnifiedToastCategory =
  | "success"
  | "info"
  | "warning"
  | "error"
  | "undo"
  | "update"
  | "star"
  | "loading"
  | "approval";

export const TOAST_DEFAULT_TTL_MS: Readonly<
  Record<Exclude<UnifiedToastCategory, "loading" | "approval">, number>
> = {
  success: 4_000,
  info: 4_000,
  warning: 6_000,
  undo: 6_000,
  error: 8_000,
  update: 10_000,
  star: 10_000,
};

export const TOAST_LOADING_WATCHDOG_MS = 30_000;
export const TOAST_MAX_VISIBLE = 3;
export const TOAST_EXPANDED_AUTO_COLLAPSE_MS = 15_000;
export const TOAST_DEDUPE_WINDOW_MS = 2_000;

export interface ToastTimeoutResolutionInput {
  readonly type?: string | undefined;
  readonly category?: UnifiedToastCategory | undefined;
  readonly timeout?: number | undefined;
  readonly dismissAfterVisibleMs?: number | undefined;
}

export function resolveToastCategory(
  type: string | undefined,
  category: UnifiedToastCategory | undefined,
): UnifiedToastCategory {
  if (category !== undefined) {
    return category;
  }
  switch (type) {
    case "success":
    case "info":
    case "warning":
    case "error":
    case "loading":
      return type;
    default:
      return "info";
  }
}

export function isToastLoadingWatchdog(input: {
  readonly type?: string | undefined;
  readonly category?: UnifiedToastCategory | undefined;
}): boolean {
  return resolveToastCategory(input.type, input.category) === "loading";
}

/**
 * Resolves the effective auto-dismiss TTL (ms); only `approval` may omit a TTL,
 * and accidental `timeout: 0` on regular notifications falls back to its category TTL.
 */
export function resolveEffectiveToastTimeoutMs(input: ToastTimeoutResolutionInput): number | null {
  const category = resolveToastCategory(input.type, input.category);
  if (category === "approval") {
    return typeof input.timeout === "number" && Number.isFinite(input.timeout) && input.timeout > 0
      ? input.timeout
      : null;
  }
  if (category === "loading") {
    return typeof input.timeout === "number" && Number.isFinite(input.timeout) && input.timeout > 0
      ? input.timeout
      : TOAST_LOADING_WATCHDOG_MS;
  }
  if (typeof input.timeout === "number" && Number.isFinite(input.timeout) && input.timeout > 0) {
    return input.timeout;
  }
  if (
    typeof input.dismissAfterVisibleMs === "number" &&
    Number.isFinite(input.dismissAfterVisibleMs) &&
    input.dismissAfterVisibleMs > 0
  ) {
    return input.dismissAfterVisibleMs;
  }
  return TOAST_DEFAULT_TTL_MS[category];
}

export interface ToastPauseSignals {
  readonly hovered: boolean;
  readonly focusedWithin: boolean;
  readonly detailsExpanded: boolean;
}

/**
 * Countdowns pause strictly on user interaction with the toast card itself
 * (hover, keyboard focus-within, or expanded details) — NEVER on `window.blur`
 * or `document.hasFocus()` so Electron webviews and background focus switches
 * cannot freeze notifications indefinitely.
 */
export function shouldPauseToastCountdown(signals: ToastPauseSignals): boolean {
  return signals.hovered || signals.focusedWithin || signals.detailsExpanded;
}

export function buildToastDedupeSignature(input: {
  readonly dedupeKey?: string | undefined;
  readonly type?: string | undefined;
  readonly title?: unknown;
  readonly description?: unknown;
}): string | null {
  const explicitKey = input.dedupeKey?.trim();
  if (explicitKey && explicitKey.length > 0) {
    return `key:${explicitKey}`;
  }
  if (typeof input.title !== "string") {
    return null;
  }
  const normalizedTitle = input.title.trim();
  if (normalizedTitle.length === 0) {
    return null;
  }
  const normalizedDescription =
    typeof input.description === "string" ? input.description.trim() : "";
  return `auto:${input.type ?? "info"}:${normalizedTitle}::${normalizedDescription}`;
}

export interface ToastDedupeRecord {
  readonly id: string;
  readonly atMs: number;
}

export function findRecentDuplicateToastId(
  seen: Map<string, ToastDedupeRecord>,
  signature: string | null,
  nowMs: number,
  windowMs: number = TOAST_DEDUPE_WINDOW_MS,
): string | null {
  if (signature === null) return null;
  const existing = seen.get(signature);
  if (!existing) return null;
  if (nowMs - existing.atMs <= windowMs) {
    return existing.id;
  }
  seen.delete(signature);
  return null;
}

export function recordToastDedupeEntry(
  seen: Map<string, ToastDedupeRecord>,
  signature: string | null,
  id: string,
  nowMs: number,
  windowMs: number = TOAST_DEDUPE_WINDOW_MS,
): void {
  for (const [key, entry] of seen.entries()) {
    if (nowMs - entry.atMs > windowMs * 2) {
      seen.delete(key);
    }
  }
  if (signature !== null) {
    seen.set(signature, { id, atMs: nowMs });
  }
}

export function removeToastDedupeById(seen: Map<string, ToastDedupeRecord>, id: string): void {
  for (const [key, entry] of seen.entries()) {
    if (entry.id === id) {
      seen.delete(key);
    }
  }
}

export function selectVisibleToastsForViewport<T>(
  toasts: readonly T[],
  isVisibleInCurrentScope: (toast: T) => boolean,
  options?: {
    readonly expanded?: boolean;
    readonly maxVisible?: number;
  },
): {
  readonly allScoped: T[];
  readonly visible: T[];
  readonly overflowCount: number;
} {
  const allScoped = toasts.filter(isVisibleInCurrentScope);
  const maxVisible = options?.maxVisible ?? TOAST_MAX_VISIBLE;
  if (options?.expanded) {
    return {
      allScoped,
      visible: allScoped,
      overflowCount: 0,
    };
  }
  const visible = allScoped.slice(0, maxVisible);
  return {
    allScoped,
    visible,
    overflowCount: Math.max(0, allScoped.length - visible.length),
  };
}
