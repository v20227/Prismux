import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { FESTIVALS_CATALOG, resolveSeasonalSnapshot, type FestivalId } from "@prismux/appearance";

import {
  AgyWelcomeGreeting,
  WELCOME_EASTER_EGG_TEXT,
  WELCOME_FESTIVAL_EMBLEM_URLS,
  getWelcomeFestivalTheme,
  recordWatermarkTap,
  resolveCurrentUserDisplayName,
  resolveWelcomeGreetingFromRolls,
} from "./AgyWelcomeHero";

const ALL_TWELVE_FESTIVAL_IDS: readonly FestivalId[] = [
  "spring-festival",
  "lantern-festival",
  "qingming",
  "dragon-boat",
  "qixi",
  "mid-autumn",
  "double-ninth",
  "new-year",
  "valentines",
  "easter",
  "halloween",
  "christmas",
];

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

  it("removes legacy festival pill and mounts fused emblem artwork & borderless ornaments for all 12 festivals", () => {
    expect(Object.keys(WELCOME_FESTIVAL_EMBLEM_URLS)).toHaveLength(12);

    for (const festivalId of ALL_TWELVE_FESTIVAL_IDS) {
      const descriptor = FESTIVALS_CATALOG[festivalId];
      const snap = resolveSeasonalSnapshot({
        config: { enabled: true, previewOverride: `festival:${festivalId}` },
      });

      const html = renderToStaticMarkup(
        <AgyWelcomeGreeting
          userName="Fish"
          provider="claudeAgent"
          locale="zh"
          rng={() => 0.42}
          seasonalSnapshot={snap}
        />,
      );

      // 彻底移除旧版简陋红框胶囊
      expect(html).not.toContain("data-pmx-welcome-festival-pill");

      // 保留既有契约属性并挂载正居中 124×124 中空节日花环与 256×256 透明贴图
      expect(html).toContain('data-pmx-welcome-hero="1"');
      expect(html).toContain(`data-pmx-welcome-festival="${festivalId}"`);
      expect(html).toContain(`data-pmx-welcome-festival-tone="${descriptor.tone}"`);
      expect(html).toContain('data-pmx-welcome-headline="1"');
      expect(html).toContain(`data-pmx-welcome-festival-emblem="${festivalId}"`);
      expect(html).toContain(`data-pmx-welcome-festival-wreath="${festivalId}"`);
      expect(html).toContain(`data-pmx-welcome-festival-emblem-img="${festivalId}"`);
      expect(html).toContain('width="124"');
      expect(html).toContain('height="124"');
      expect(html).toContain(`${festivalId}.webp`);
      expect(html).toContain(`data-pmx-welcome-festival-eyebrow="${festivalId}"`);
      expect(html).toContain(`data-pmx-welcome-festival-ornament="${festivalId}"`);
      expect(html).toContain(`${descriptor.nameZh} · ${descriptor.badgeZh}`);

      // 保留主品牌图标与 5 连点彩蛋触发器契约
      expect(html).toContain('data-pmx-welcome-watermark="1"');
      expect(html).toContain('data-pmx-welcome-watermark-brand="claude-code"');
      expect(html).toContain('data-pmx-welcome-watermark-trigger="1"');
    }
  });

  it("enforces solemn celadon stillness on Qingming with zero celebratory red or bouncy animation", () => {
    const theme = getWelcomeFestivalTheme("qingming");
    expect(theme.motif).toBe("willow");
    expect(theme.motion).toBe("still");

    const qingmingSnap = resolveSeasonalSnapshot({
      config: { enabled: true, previewOverride: "festival:qingming" },
    });
    const html = renderToStaticMarkup(
      <AgyWelcomeGreeting
        userName="Fish"
        locale="zh"
        rng={() => 0.25}
        seasonalSnapshot={qingmingSnap}
      />,
    );

    expect(html).not.toContain("data-pmx-welcome-festival-pill");
    expect(html).toContain('data-pmx-welcome-festival-emblem="qingming"');
    expect(html).toContain('data-pmx-welcome-festival-tone="solemn"');
    expect(html).toContain("qingming.webp");
    // 清明严禁喜庆亮红与跳动/漂浮/呼吸动效属性
    expect(html).not.toContain("#ef4444");
    expect(html).not.toContain("#e85d56");
    expect(html).not.toContain("data-pmx-welcome-aura-motion=");
    expect(html).not.toContain("data-pmx-welcome-wreath-motion=");
    expect(html).not.toContain("快乐");

    // 对比校验：春节与万圣节按情感基调挂载各自柔和动效，清明则严格静止
    const springHtml = renderToStaticMarkup(
      <AgyWelcomeGreeting
        userName="Fish"
        locale="zh"
        rng={() => 0.25}
        seasonalSnapshot={resolveSeasonalSnapshot({
          config: { enabled: true, previewOverride: "festival:spring-festival" },
        })}
      />,
    );
    expect(springHtml).toContain('data-pmx-welcome-aura-motion="luminous"');
    expect(springHtml).toContain('data-pmx-welcome-wreath-motion="luminous"');

    const halloweenHtml = renderToStaticMarkup(
      <AgyWelcomeGreeting
        userName="Fish"
        locale="zh"
        rng={() => 0.25}
        seasonalSnapshot={resolveSeasonalSnapshot({
          config: { enabled: true, previewOverride: "festival:halloween" },
        })}
      />,
    );
    expect(halloweenHtml).toContain('data-pmx-welcome-aura-motion="playful"');
    expect(halloweenHtml).toContain('data-pmx-welcome-wreath-motion="playful"');
  });

  it("keeps 5-tap easter egg override and regular non-festival greetings regression-free", () => {
    // 5 连点时间窗口触发器完全保留
    let taps: readonly number[] = [];
    for (let i = 0; i < 4; i++) {
      const next = recordWatermarkTap(taps, 2000 + i * 200);
      expect(next.triggered).toBe(false);
      taps = next.timestamps;
    }
    const triggered = recordWatermarkTap(taps, 2900);
    expect(triggered.triggered).toBe(true);
    expect(triggered.timestamps).toHaveLength(0);

    // 节日态下触发杂鱼彩蛋时隐藏节日徽章贴图与眉标，完整显示彩蛋文案且保留触发器
    const springSnap = resolveSeasonalSnapshot({
      config: { enabled: true, previewOverride: "festival:spring-festival" },
    });
    const easterOnFestivalHtml = renderToStaticMarkup(
      <AgyWelcomeGreeting
        userName="Fish"
        locale="zh"
        rng={() => 0.5}
        seasonalSnapshot={springSnap}
        forceEasterEgg
      />,
    );
    expect(easterOnFestivalHtml).toContain('data-pmx-welcome-easter-egg="1"');
    expect(easterOnFestivalHtml).toContain(WELCOME_EASTER_EGG_TEXT);
    expect(easterOnFestivalHtml).toContain('data-pmx-welcome-watermark-trigger="1"');
    expect(easterOnFestivalHtml).not.toContain("data-pmx-welcome-festival-emblem=");
    expect(easterOnFestivalHtml).not.toContain("data-pmx-welcome-festival-eyebrow=");
    expect(easterOnFestivalHtml).not.toContain("data-pmx-welcome-festival-pill");

    // 普通非节日日期不挂载任何节日徽章、贴图或眉标
    const regularHtml = renderToStaticMarkup(
      <AgyWelcomeGreeting
        userName="Fish"
        provider="codex"
        locale="en"
        initialDate={new Date(2026, 5, 1, 10, 0)}
        rng={() => 0.5}
      />,
    );
    expect(regularHtml).toContain('data-pmx-welcome-hero="1"');
    expect(regularHtml).toContain('data-pmx-welcome-festival=""');
    expect(regularHtml).toContain('data-pmx-welcome-festival-tone=""');
    expect(regularHtml).toContain('data-pmx-welcome-watermark-brand="codex"');
    expect(regularHtml).toContain("Fish");
    expect(regularHtml).not.toContain("data-pmx-welcome-festival-emblem");
    expect(regularHtml).not.toContain("data-pmx-welcome-festival-eyebrow");
    expect(regularHtml).not.toContain("data-pmx-welcome-festival-pill");
  });
});
