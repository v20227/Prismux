import { describe, expect, it } from "vite-plus/test";

import {
  buildToastDedupeSignature,
  findRecentDuplicateToastId,
  isToastLoadingWatchdog,
  recordToastDedupeEntry,
  removeToastDedupeById,
  resolveEffectiveToastTimeoutMs,
  selectVisibleToastsForViewport,
  shouldPauseToastCountdown,
  TOAST_DEDUPE_WINDOW_MS,
  TOAST_DEFAULT_TTL_MS,
  TOAST_EXPANDED_AUTO_COLLAPSE_MS,
  TOAST_LOADING_WATCHDOG_MS,
  TOAST_MAX_VISIBLE,
} from "./toastLifecycle";

describe("toastLifecycle", () => {
  it("enforces tiered default TTLs across all categories and blocks accidental timeout: 0", () => {
    expect(TOAST_DEFAULT_TTL_MS).toEqual({
      success: 4_000,
      info: 4_000,
      warning: 6_000,
      undo: 6_000,
      error: 8_000,
      update: 10_000,
      star: 10_000,
    });
    expect(resolveEffectiveToastTimeoutMs({ type: "success" })).toBe(4_000);
    expect(resolveEffectiveToastTimeoutMs({ type: "info", timeout: 0 })).toBe(4_000);
    expect(resolveEffectiveToastTimeoutMs({ type: "warning", timeout: 0 })).toBe(6_000);
    expect(resolveEffectiveToastTimeoutMs({ type: "info", category: "undo", timeout: 0 })).toBe(
      6_000,
    );
    expect(resolveEffectiveToastTimeoutMs({ type: "error", timeout: 0 })).toBe(8_000);
    expect(resolveEffectiveToastTimeoutMs({ type: "info", category: "update", timeout: 0 })).toBe(
      10_000,
    );
    expect(resolveEffectiveToastTimeoutMs({ type: "info", category: "star", timeout: 0 })).toBe(
      10_000,
    );
  });

  it("enforces a 30s loading watchdog and allows server-driven expiry only for approval", () => {
    expect(isToastLoadingWatchdog({ type: "loading" })).toBe(true);
    expect(resolveEffectiveToastTimeoutMs({ type: "loading" })).toBe(TOAST_LOADING_WATCHDOG_MS);
    expect(resolveEffectiveToastTimeoutMs({ type: "loading", timeout: 0 })).toBe(30_000);
    expect(resolveEffectiveToastTimeoutMs({ type: "loading", timeout: 45_000 })).toBe(45_000);

    expect(resolveEffectiveToastTimeoutMs({ type: "info", category: "approval" })).toBeNull();
    expect(
      resolveEffectiveToastTimeoutMs({ type: "info", category: "approval", timeout: 120_000 }),
    ).toBe(120_000);
  });

  it("pauses countdown strictly on card hover, focus-within, or expanded details", () => {
    expect(
      shouldPauseToastCountdown({ hovered: false, focusedWithin: false, detailsExpanded: false }),
    ).toBe(false);
    expect(
      shouldPauseToastCountdown({ hovered: true, focusedWithin: false, detailsExpanded: false }),
    ).toBe(true);
    expect(
      shouldPauseToastCountdown({ hovered: false, focusedWithin: true, detailsExpanded: false }),
    ).toBe(true);
    expect(
      shouldPauseToastCountdown({ hovered: false, focusedWithin: false, detailsExpanded: true }),
    ).toBe(true);
  });

  it("deduplicates identical notifications within the 2s window and clears on close", () => {
    const seen = new Map();
    const sig = buildToastDedupeSignature({
      type: "error",
      title: "Connection failed",
      description: "ECONNREFUSED",
    });
    expect(sig).not.toBeNull();
    recordToastDedupeEntry(seen, sig, "t1", 1_000);

    expect(findRecentDuplicateToastId(seen, sig, 1_500)).toBe("t1");
    expect(findRecentDuplicateToastId(seen, sig, 1_000 + TOAST_DEDUPE_WINDOW_MS)).toBe("t1");
    expect(findRecentDuplicateToastId(seen, sig, 1_000 + TOAST_DEDUPE_WINDOW_MS + 1)).toBeNull();

    const keyedSig = buildToastDedupeSignature({ dedupeKey: "thread-err:abc", title: "x" });
    recordToastDedupeEntry(seen, keyedSig, "t2", 5_000);
    expect(findRecentDuplicateToastId(seen, keyedSig, 5_100)).toBe("t2");
    removeToastDedupeById(seen, "t2");
    expect(findRecentDuplicateToastId(seen, keyedSig, 5_100)).toBeNull();
  });

  it("filters thread-scoped toasts BEFORE applying the visible stack cap", () => {
    const all = [
      { id: "other-1", active: false },
      { id: "other-2", active: false },
      { id: "other-3", active: false },
      { id: "cur-1", active: true },
      { id: "cur-2", active: true },
      { id: "cur-3", active: true },
      { id: "cur-4", active: true },
    ];
    const collapsed = selectVisibleToastsForViewport(all, (item) => item.active, {
      expanded: false,
    });
    expect(TOAST_MAX_VISIBLE).toBe(3);
    expect(TOAST_EXPANDED_AUTO_COLLAPSE_MS).toBe(15_000);
    expect(collapsed.allScoped.map((t) => t.id)).toEqual(["cur-1", "cur-2", "cur-3", "cur-4"]);
    expect(collapsed.visible.map((t) => t.id)).toEqual(["cur-1", "cur-2", "cur-3"]);
    expect(collapsed.overflowCount).toBe(1);

    const expanded = selectVisibleToastsForViewport(all, (item) => item.active, {
      expanded: true,
    });
    expect(expanded.visible.map((t) => t.id)).toEqual(["cur-1", "cur-2", "cur-3", "cur-4"]);
    expect(expanded.overflowCount).toBe(0);
  });
});
