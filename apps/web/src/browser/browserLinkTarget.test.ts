import { DEFAULT_BROWSER_LINK_TARGET, type BrowserLinkTarget } from "@prismux/core-contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { resolveLinkTarget } from "./browserLinkTarget";

const settings = vi.hoisted(() => ({ browserLinkTarget: "app" as BrowserLinkTarget }));

vi.mock("~/hooks/useSettings", () => ({
  ensureClientSettingsHydrated: vi.fn(async () => undefined),
  getClientSettings: () => settings,
}));

const click = { metaKey: false, ctrlKey: false };

describe("resolveLinkTarget", () => {
  it("defaults browserLinkTarget to Prismux built-in browser (app)", () => {
    expect(DEFAULT_BROWSER_LINK_TARGET).toBe("app");
  });

  it("opens directly in the built-in browser when preference is app, and inverts to system on Ctrl/Cmd+click", () => {
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: click,
        preference: "app",
        canOpenInApp: true,
      }),
    ).toBe("app");
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: { metaKey: true, ctrlKey: false },
        preference: "app",
        canOpenInApp: true,
      }),
    ).toBe("system");
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: { metaKey: false, ctrlKey: true },
        preference: "app",
        canOpenInApp: true,
      }),
    ).toBe("system");
  });

  it("opens in the system default browser when preference is system, and inverts to built-in browser on Ctrl/Cmd+click", () => {
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: click,
        preference: "system",
        canOpenInApp: true,
      }),
    ).toBe("system");
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: { metaKey: true, ctrlKey: false },
        preference: "system",
        canOpenInApp: true,
      }),
    ).toBe("app");
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: { metaKey: false, ctrlKey: true },
        preference: "system",
        canOpenInApp: true,
      }),
    ).toBe("app");
    // Respects capability guard even when inverted
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: { metaKey: false, ctrlKey: true },
        preference: "system",
        canOpenInApp: false,
      }),
    ).toBe("system");
  });

  it("always opens middle-clicks in the system default browser", () => {
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: { metaKey: false, ctrlKey: false, button: 1 },
        preference: "app",
        canOpenInApp: true,
      }),
    ).toBe("system");
    expect(
      resolveLinkTarget({
        url: "https://example.com",
        event: { metaKey: false, ctrlKey: true, button: 1 },
        preference: "system",
        canOpenInApp: true,
      }),
    ).toBe("system");
  });

  it("leaves non-web schemes to the shell", () => {
    for (const url of ["mailto:someone@example.com", "vscode://file/x", "not a url"]) {
      expect(resolveLinkTarget({ url, event: click, preference: "app", canOpenInApp: true })).toBe(
        "system",
      );
    }
  });
});
