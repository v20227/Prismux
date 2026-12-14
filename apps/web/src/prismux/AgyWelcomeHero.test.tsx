import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { FESTIVALS_CATALOG, resolveSeasonalSnapshot } from "@prismux/appearance";

import {
  AgyWelcomeGreeting,
  resolveCurrentUserDisplayName,
  resolveWelcomeGreetingFromRolls,
} from "./AgyWelcomeHero";

describe("AgyWelcomeHero real OS username priority (Section 17)", () => {
  it("prioritizes explicit serverConfig.osUsername over desktopBridge, explicitName, and path heuristics", () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      desktopBridge: {
        osUsername: "BridgeUser",
        getOsUsername: () => "GetterUser",
      },
    };
    try {
      expect(
        resolveCurrentUserDisplayName({
          osUsername: "  Fish  ",
          explicitName: "FallbackName",
          keybindingsConfigPath: "C:\\Users\\OtherUser\\.t3\\keybindings.json",
          cwd: "D:\\workspace\\Prismux",
        }),
      ).toBe("Fish");
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });

  it("falls back to window.desktopBridge.osUsername then getOsUsername() when serverConfig omits osUsername", () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).window = {
        desktopBridge: {
          osUsername: "FishDesktop",
          getOsUsername: () => "ShouldNotUse",
        },
      };
      expect(
        resolveCurrentUserDisplayName({
          osUsername: "   ",
          cwd: "D:\\Fish-code\\AGY\\Prismux",
        }),
      ).toBe("FishDesktop");

      const getOsUsername = vi.fn(() => "FishPreload");
      (globalThis as Record<string, unknown>).window = {
        desktopBridge: {
          osUsername: null,
          getOsUsername,
        },
      };
      expect(
        resolveCurrentUserDisplayName({
          cwd: "D:\\Fish-code\\AGY\\Prismux",
        }),
      ).toBe("FishPreload");
      expect(getOsUsername).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });

  it("falls back cleanly to path extraction and finally null ('User') when osUsername and bridge are unavailable", () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      desktopBridge: {
        osUsername: "",
        getOsUsername: () => {
          throw new Error("bridge unavailable");
        },
      },
    };
    try {
      expect(
        resolveCurrentUserDisplayName({
          keybindingsConfigPath: "C:\\Users\\Alice\\.prismux\\keybindings.json",
          cwd: "D:\\workspace",
        }),
      ).toBe("Alice");
      expect(
        resolveCurrentUserDisplayName({
          cwd: "D:\\workspace",
        }),
      ).toBeNull();
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }

    const html = renderToStaticMarkup(
      <AgyWelcomeGreeting
        userName={resolveCurrentUserDisplayName({ osUsername: "Fish", cwd: "D:\\workspace" })}
        locale="zh"
        initialDate={new Date(2026, 5, 1, 20, 0)}
        rng={() => 0.5}
      />,
    );
    expect(html).toContain("Fish");
  });

  it("displays all-day randomized festival slogans with solemn restraint on Qingming and festive greetings on Spring Festival", () => {
    const springSet = new Set<string>();
    for (const roll of [0.01, 0.25, 0.45, 0.65, 0.95]) {
      const resolved = resolveWelcomeGreetingFromRolls({
        rolls: { hour: 2, easterRoll: 0.01, greetingRoll: roll, promptRoll: 0.5 },
        language: "zh",
        userName: "Fish",
        festival: FESTIVALS_CATALOG["spring-festival"],
      });
      expect(resolved.isEasterEgg).toBe(false);
      expect(resolved.festivalId).toBe("spring-festival");
      expect(resolved.festivalTone).toBe("festive");
      expect(resolved.text).toContain("Fish");
      springSet.add(resolved.text);
    }
    expect(springSet.size).toBe(5);

    const qingmingSnap = resolveSeasonalSnapshot({
      config: { enabled: true, previewOverride: "festival:qingming" },
    });
    const qingmingHtml = renderToStaticMarkup(
      <AgyWelcomeGreeting
        userName="Fish"
        locale="zh"
        rng={() => 0.01}
        seasonalSnapshot={qingmingSnap}
      />,
    );
    expect(qingmingHtml).toContain('data-pmx-welcome-festival="qingming"');
    expect(qingmingHtml).toContain('data-pmx-welcome-festival-tone="solemn"');
    expect(qingmingHtml).toContain('data-pmx-welcome-easter-egg="0"');
    expect(qingmingHtml).not.toContain("快乐");
    expect(qingmingHtml).not.toContain("雑魚");
  });
});
