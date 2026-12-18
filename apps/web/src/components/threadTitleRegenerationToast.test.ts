import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

const { add, close } = vi.hoisted(() => ({
  add: vi.fn<(options: unknown) => string>(() => "toast-1"),
  close: vi.fn<(id?: string) => void>(),
}));

vi.mock("./ui/toast", async () => {
  const actual = await vi.importActual<typeof import("./ui/toastHelpers")>("./ui/toastHelpers");
  return {
    stackedThreadToast: actual.stackedThreadToast,
    toastManager: { add, close },
  };
});

import {
  maybeShowInitialTitleBlockedToast,
  resetInitialTitleBlockedToastMemory,
  titleRegenerationToast,
} from "./threadTitleRegenerationToast";

describe("threadTitleRegenerationToast", () => {
  it("formats manual regeneration blocked reasons with Configure text generator and optional waiver button", () => {
    const waiverToast = titleRegenerationToast([
      AsyncResult.success({
        status: "failed" as const,
        message: "ERR_TITLE_GEN_AGY_WAIVER_REQUIRED",
        blockedReason: "antigravity_waiver_required" as const,
      }),
    ]);
    expect(waiverToast).not.toBeNull();
    expect(waiverToast?.type).toBe("error");
    expect(waiverToast?.title).toBe("Auto-titling paused for Antigravity");
    expect(waiverToast?.actionProps?.children).toBe("Configure text generator");
    expect(waiverToast?.data?.secondaryActionProps?.children).toBe("View subscription guardrail");

    const hooksToast = titleRegenerationToast([
      AsyncResult.success({
        status: "failed" as const,
        message: "ERR_TITLE_GEN_AGY_PROFILE_HOOKS_OR_MCP",
        blockedReason: "antigravity_profile_hooks_or_mcp" as const,
      }),
    ]);
    expect(hooksToast?.title).toBe("Antigravity cannot auto-title with global hooks or MCP");
    expect(hooksToast?.actionProps?.children).toBe("Configure text generator");
    expect(hooksToast?.data?.secondaryActionProps).toBeUndefined();
  });

  it("shows initial-turn blocked guidance at most once per reason per runtime and respects permanent mute", () => {
    add.mockClear();
    close.mockClear();
    resetInitialTitleBlockedToastMemory();

    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      dispatchEvent: vi.fn(),
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    });

    expect(maybeShowInitialTitleBlockedToast("antigravity_profile_hooks_or_mcp", "req-1")).toBe(
      true,
    );
    expect(add).toHaveBeenCalledTimes(1);
    // Second thread hitting the same reason in the same runtime does not spam.
    expect(maybeShowInitialTitleBlockedToast("antigravity_profile_hooks_or_mcp", "req-2")).toBe(
      false,
    );
    expect(add).toHaveBeenCalledTimes(1);

    // Clicking "Don't remind again" persists permanent mute across restarts.
    const firstCall = add.mock.calls[0]?.[0] as
      | { data?: { secondaryActionProps?: { onClick?: () => void } } }
      | undefined;
    firstCall?.data?.secondaryActionProps?.onClick?.();
    resetInitialTitleBlockedToastMemory();
    expect(maybeShowInitialTitleBlockedToast("antigravity_profile_hooks_or_mcp", "req-3")).toBe(
      false,
    );

    vi.unstubAllGlobals();
  });
});
