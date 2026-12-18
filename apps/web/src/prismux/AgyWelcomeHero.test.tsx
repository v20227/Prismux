// @effect-diagnostics nodeBuiltinImport:off - checks obsolete circular wreath asset cleanup on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  FESTIVALS_CATALOG,
  SOLAR_TERMS,
  resolveSeasonalSnapshot,
  type FestivalId,
} from "@prismux/appearance";

import {
  ALL_WELCOME_TOPPER_BRAND_KEYS,
  AgyWelcomeGreeting,
  WELCOME_EASTER_EGG_TEXT,
  WELCOME_FESTIVAL_TOPPER_URLS,
  getWelcomeFestivalTheme,
  getWelcomeFestivalTopperUrl,
  recordWatermarkTap,
  resolveCurrentUserDisplayName,
  resolveWelcomeGreetingFromRolls,
  resolveWelcomeTopperAnchor,
  resolveWelcomeTopperBrandKey,
} from "./AgyWelcomeHero";
import { cycleSeasonalGreeting, resetSeasonalGreetingCycle } from "./seasonal/seasonalSceneBridge";

const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));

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

  it("replaces circular wreaths with 12x7 bespoke top-of-logo toppers and measured vendor anchor geometry", () => {
    expect(ALL_WELCOME_TOPPER_BRAND_KEYS).toEqual([
      "antigravity",
      "codex",
      "claude-code",
      "dsh",
      "opencode",
      "pi",
      "universal",
    ]);

    // Brand key resolution: 6 dedicated vendors + universal fallback for prismux/acp/gemini/cursor/etc.
    expect(resolveWelcomeTopperBrandKey("antigravity")).toBe("antigravity");
    expect(resolveWelcomeTopperBrandKey("codex")).toBe("codex");
    expect(resolveWelcomeTopperBrandKey("claude-code")).toBe("claude-code");
    expect(resolveWelcomeTopperBrandKey("dsh")).toBe("dsh");
    expect(resolveWelcomeTopperBrandKey("opencode")).toBe("opencode");
    expect(resolveWelcomeTopperBrandKey("pi")).toBe("pi");
    expect(resolveWelcomeTopperBrandKey("prismux")).toBe("universal");
    expect(resolveWelcomeTopperBrandKey("acp")).toBe("universal");
    expect(resolveWelcomeTopperBrandKey("gemini")).toBe("universal");
    expect(resolveWelcomeTopperBrandKey("cursor")).toBe("universal");

    // Exact measured 68x68 SVG top-contour geometry anchor table
    expect(resolveWelcomeTopperAnchor("antigravity")).toMatchObject({
      brandKey: "antigravity",
      offsetY: 6,
    });
    expect(resolveWelcomeTopperAnchor("codex")).toMatchObject({
      brandKey: "codex",
      offsetY: -1,
    });
    expect(resolveWelcomeTopperAnchor("claude-code")).toMatchObject({
      brandKey: "claude-code",
      offsetY: 2,
    });
    expect(resolveWelcomeTopperAnchor("dsh")).toMatchObject({
      brandKey: "dsh",
      offsetY: 8,
    });
    expect(resolveWelcomeTopperAnchor("opencode")).toMatchObject({
      brandKey: "opencode",
      offsetY: -2,
    });
    expect(resolveWelcomeTopperAnchor("pi")).toMatchObject({
      brandKey: "pi",
      offsetX: -7,
      offsetY: -2,
    });
    expect(resolveWelcomeTopperAnchor("prismux")).toMatchObject({
      brandKey: "universal",
      offsetY: 5,
    });
    expect(resolveWelcomeTopperAnchor("acp")).toMatchObject({
      brandKey: "universal",
      offsetY: 4,
    });
    expect(resolveWelcomeTopperAnchor("gemini")).toMatchObject({
      brandKey: "universal",
      offsetY: 0,
    });

    // Verify all 12 festivals x 7 brand keys = 84 static topper URLs
    expect(Object.keys(WELCOME_FESTIVAL_TOPPER_URLS)).toHaveLength(12);
    for (const festivalId of ALL_TWELVE_FESTIVAL_IDS) {
      for (const brandKey of ALL_WELCOME_TOPPER_BRAND_KEYS) {
        const url = getWelcomeFestivalTopperUrl(festivalId, brandKey);
        expect(url).toContain(`/assets/welcome-toppers/${festivalId}/${brandKey}.webp`);
      }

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

      // 彻底移除旧版红框胶囊与 124×124 圆形花环
      expect(html).not.toContain("data-pmx-welcome-festival-pill");
      expect(html).not.toContain("data-pmx-welcome-festival-wreath");
      expect(html).not.toContain('width="124"');

      // 保留既有契约属性并挂载专属顶饰贴图
      expect(html).toContain('data-pmx-welcome-hero="1"');
      expect(html).toContain(`data-pmx-welcome-festival="${festivalId}"`);
      expect(html).toContain(`data-pmx-welcome-festival-tone="${descriptor.tone}"`);
      expect(html).toContain('data-pmx-welcome-headline="1"');
      expect(html).toContain(`data-pmx-welcome-festival-emblem="${festivalId}"`);
      expect(html).toContain(`data-pmx-welcome-festival-topper="${festivalId}"`);
      expect(html).toContain('data-pmx-welcome-topper-brand="claude-code"');
      expect(html).toContain(`data-pmx-welcome-festival-topper-img="${festivalId}/claude-code"`);
      expect(html).toContain(`/welcome-toppers/${festivalId}/claude-code.webp`);
      expect(html).toContain(`data-pmx-welcome-festival-eyebrow="${festivalId}"`);
      expect(html).toContain(`data-pmx-welcome-festival-ornament="${festivalId}"`);
      expect(html).toContain(`${descriptor.nameZh} · ${descriptor.badgeZh}`);

      // 保留主品牌图标与 5 连点彩蛋触发器契约
      expect(html).toContain('data-pmx-welcome-watermark="1"');
      expect(html).toContain('data-pmx-welcome-watermark-brand="claude-code"');
      expect(html).toContain('data-pmx-welcome-watermark-trigger="1"');
    }

    // 确认所有旧版 circular wreath 文件（seasonal/assets/welcome/*.webp）均已清理
    const legacyWelcomeDir = NodePath.join(HERE, "seasonal", "assets", "welcome");
    const legacyWebps = NodeFS.existsSync(legacyWelcomeDir)
      ? NodeFS.readdirSync(legacyWelcomeDir).filter((name) => name.endsWith(".webp"))
      : [];
    expect(legacyWebps).toEqual([]);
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
    expect(html).toContain('data-pmx-welcome-festival-topper="qingming"');
    expect(html).toContain('data-pmx-welcome-topper-brand="universal"');
    expect(html).toContain('data-pmx-welcome-festival-tone="solemn"');
    expect(html).toContain("/welcome-toppers/qingming/universal.webp");
    // 清明严禁喜庆亮红与跳动/漂浮/呼吸动效属性
    expect(html).not.toContain("#ef4444");
    expect(html).not.toContain("#e85d56");
    expect(html).not.toContain("data-pmx-welcome-aura-motion=");
    expect(html).not.toContain("data-pmx-welcome-topper-motion=");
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
    expect(springHtml).toContain('data-pmx-welcome-topper-motion="luminous"');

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
    expect(halloweenHtml).toContain('data-pmx-welcome-topper-motion="playful"');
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

    // 节日态下触发杂鱼彩蛋时保留节日限定外观适配（顶饰、光晕与节日限定彩蛋眉标），完整显示彩蛋文案且保留触发器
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
    expect(easterOnFestivalHtml).toContain('data-pmx-welcome-easter-festival="spring-festival"');
    expect(easterOnFestivalHtml).toContain(WELCOME_EASTER_EGG_TEXT);
    expect(easterOnFestivalHtml).toContain('data-pmx-welcome-watermark-trigger="1"');
    expect(easterOnFestivalHtml).toContain('data-pmx-welcome-festival-emblem="spring-festival"');
    expect(easterOnFestivalHtml).toContain('data-pmx-welcome-festival-eyebrow="spring-festival"');
    expect(easterOnFestivalHtml).toContain("春节限定 · 彩蛋");
    expect(easterOnFestivalHtml).not.toContain("data-pmx-welcome-festival-pill");

    const easterOnFestivalEnHtml = renderToStaticMarkup(
      <AgyWelcomeGreeting
        userName="Fish"
        locale="en"
        rng={() => 0.5}
        seasonalSnapshot={springSnap}
        forceEasterEgg
      />,
    );
    expect(easterOnFestivalEnHtml).toContain("Spring Festival · Secret");
    expect(easterOnFestivalEnHtml).toContain(WELCOME_EASTER_EGG_TEXT);

    // 全部 12 个节日均支持中英文 5 句专属语录无重复轮换
    for (const festivalId of ALL_TWELVE_FESTIVAL_IDS) {
      const descriptor = FESTIVALS_CATALOG[festivalId];
      const zhSeen = new Set<string>();
      const enSeen = new Set<string>();
      for (let seq = 0; seq < 5; seq += 1) {
        zhSeen.add(
          resolveWelcomeGreetingFromRolls({
            rolls: { hour: 10, easterRoll: 0.5, greetingRoll: 0.1, promptRoll: 0.2 },
            language: "zh",
            userName: "Fish",
            festival: descriptor,
            greetingCycleSeq: seq,
          }).text,
        );
        enSeen.add(
          resolveWelcomeGreetingFromRolls({
            rolls: { hour: 10, easterRoll: 0.5, greetingRoll: 0.1, promptRoll: 0.2 },
            language: "en",
            userName: "Fish",
            festival: descriptor,
            greetingCycleSeq: seq,
          }).text,
        );
      }
      expect(zhSeen.size, `zh 5-quote pool for ${festivalId}`).toBe(5);
      expect(enSeen.size, `en 5-quote pool for ${festivalId}`).toBe(5);
    }

    // 桥接层的 cycleSeasonalGreeting() 驱动 AgyWelcomeGreeting 实时步进下一句语录
    resetSeasonalGreetingCycle();
    try {
      const cny0 = renderToStaticMarkup(
        <AgyWelcomeGreeting
          userName="Fish"
          locale="zh"
          rng={() => 0.1}
          seasonalSnapshot={springSnap}
        />,
      );
      cycleSeasonalGreeting();
      const cny1 = renderToStaticMarkup(
        <AgyWelcomeGreeting
          userName="Fish"
          locale="zh"
          rng={() => 0.1}
          seasonalSnapshot={springSnap}
        />,
      );
      expect(cny0).toContain('data-pmx-welcome-slogan-index="0"');
      expect(cny1).toContain('data-pmx-welcome-slogan-index="1"');
      expect(cny1).not.toBe(cny0);
    } finally {
      resetSeasonalGreetingCycle();
    }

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

  it("supports 5 curated bilingual welcome slogans for all 24 solar terms with zero festival logo decoration", () => {
    for (const term of SOLAR_TERMS) {
      const zhSeen = new Set<string>();
      const enSeen = new Set<string>();
      for (let seq = 0; seq < 5; seq += 1) {
        const zh = resolveWelcomeGreetingFromRolls({
          rolls: { hour: 10, easterRoll: 0.5, greetingRoll: 0.1, promptRoll: 0.2 },
          language: "zh",
          userName: "Fish",
          solarTerm: term,
          greetingCycleSeq: seq,
        });
        expect(zh.festivalId).toBeNull();
        expect(zh.festivalBadge).toBeNull();
        expect(zh.solarTermId).toBe(term.id);
        expect(zh.text).toContain("Fish");
        zhSeen.add(zh.text);

        const en = resolveWelcomeGreetingFromRolls({
          rolls: { hour: 10, easterRoll: 0.5, greetingRoll: 0.1, promptRoll: 0.2 },
          language: "en",
          userName: "Fish",
          solarTerm: term,
          greetingCycleSeq: seq,
        });
        expect(en.festivalId).toBeNull();
        expect(en.solarTermId).toBe(term.id);
        expect(en.text).toContain("Fish");
        enSeen.add(en.text);
      }
      expect(zhSeen.size, `zh 5-quote pool for solar term ${term.id}`).toBe(5);
      expect(enSeen.size, `en 5-quote pool for solar term ${term.id}`).toBe(5);
    }

    // Previewing a solar term (e.g. 立夏) swaps ONLY the slogan (zero festival topper/decor) and supports refresh cycling
    const lixiaSnap = resolveSeasonalSnapshot({
      timeZone: "Asia/Shanghai",
      config: { enabled: true, previewOverride: "solar-term:lixia" },
    });
    expect(lixiaSnap.isSolarTermDay).toBe(true);
    expect(lixiaSnap.festival).toBeNull();
    resetSeasonalGreetingCycle();
    try {
      const lixia0 = renderToStaticMarkup(
        <AgyWelcomeGreeting
          userName="Fish"
          locale="zh"
          rng={() => 0.1}
          seasonalSnapshot={lixiaSnap}
        />,
      );
      expect(lixia0).toContain("立夏");
      expect(lixia0).toContain('data-pmx-welcome-festival=""');
      expect(lixia0).not.toContain("data-pmx-welcome-festival-emblem");
      expect(lixia0).not.toContain("data-pmx-welcome-festival-pill");
      cycleSeasonalGreeting();
      const lixia1 = renderToStaticMarkup(
        <AgyWelcomeGreeting
          userName="Fish"
          locale="zh"
          rng={() => 0.1}
          seasonalSnapshot={lixiaSnap}
        />,
      );
      expect(lixia1).not.toBe(lixia0);
    } finally {
      resetSeasonalGreetingCycle();
    }

    // Festival takes priority over solar term when both are passed
    const cnyOverTerm = resolveWelcomeGreetingFromRolls({
      rolls: { hour: 10, easterRoll: 0.5, greetingRoll: 0.1, promptRoll: 0.2 },
      language: "zh",
      userName: "Fish",
      festival: FESTIVALS_CATALOG["spring-festival"],
      solarTerm: SOLAR_TERMS.find((t) => t.id === "lichun"),
      greetingCycleSeq: 0,
    });
    expect(cnyOverTerm.festivalId).toBe("spring-festival");
    expect(cnyOverTerm.solarTermId).toBeNull();
  });
});
