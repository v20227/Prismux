import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveSeasonalSnapshot } from "@prismux/appearance";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- unit test reads local component source to guard Rules-of-Hooks ordering
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- unit test resolves sibling component source path
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  clampMascotPositionRatio,
  computeMascotPropVisitRatio,
  deriveMascotFsmState,
  getMascotRenderSpec,
  MASCOT_ATLAS_COLUMNS,
  MASCOT_ATLAS_ROWS,
  MASCOT_MAX_POSITION_RATIO,
  MASCOT_MIN_POSITION_RATIO,
  MASCOT_SEASONAL_ATLAS_ROWS,
  resolveMascotAtlasColumns,
  resolveSeasonalAtlasActivityRow,
  shouldHideComposerMascot,
  shouldSuspendMascotAnimation,
} from "./composerMascotFsm";
import { ComposerMascotSpeechBubble } from "./ComposerMascotRoofStage";

const BASE_INPUTS = {
  isWorking: false,
  isWaiting: false,
  isTyping: false,
  isSleeping: false,
  petActive: false,
  celebrateActive: false,
  errorActive: false,
} as const;

describe("composerMascotFsm", () => {
  it("prioritizes pet > error > waiting > working > celebrate > walking > seasonal_play > typing > sleep > idle", () => {
    expect(deriveMascotFsmState(BASE_INPUTS)).toBe("idle");
    expect(deriveMascotFsmState({ ...BASE_INPUTS, isSleeping: true })).toBe("sleep");
    expect(deriveMascotFsmState({ ...BASE_INPUTS, isSleeping: true, isTyping: true })).toBe(
      "typing",
    );
    expect(deriveMascotFsmState({ ...BASE_INPUTS, isTyping: true, seasonalPlayActive: true })).toBe(
      "seasonal_play",
    );
    expect(
      deriveMascotFsmState({
        ...BASE_INPUTS,
        seasonalPlayActive: true,
        walkingActive: true,
      }),
    ).toBe("walking");
    expect(
      deriveMascotFsmState({
        ...BASE_INPUTS,
        walkingActive: true,
        celebrateActive: true,
      }),
    ).toBe("celebrate");
    expect(deriveMascotFsmState({ ...BASE_INPUTS, isTyping: true, celebrateActive: true })).toBe(
      "celebrate",
    );
    expect(deriveMascotFsmState({ ...BASE_INPUTS, celebrateActive: true, isWorking: true })).toBe(
      "working",
    );
    expect(deriveMascotFsmState({ ...BASE_INPUTS, isWorking: true, isWaiting: true })).toBe(
      "waiting",
    );
    expect(deriveMascotFsmState({ ...BASE_INPUTS, isWaiting: true, errorActive: true })).toBe(
      "error",
    );
    expect(deriveMascotFsmState({ ...BASE_INPUTS, errorActive: true, petActive: true })).toBe(
      "pet",
    );
  });

  it("maps all 4 seasons and 12 festivals to native 17-row seasonal atlas rows (1..16) with festival precedence", () => {
    expect(MASCOT_SEASONAL_ATLAS_ROWS.walk).toBe(0);
    expect(resolveSeasonalAtlasActivityRow(null)).toBeNull();
    expect(
      resolveSeasonalAtlasActivityRow({
        active: false,
        season: { id: "winter" },
        festival: { id: "christmas" },
      }),
    ).toBeNull();

    const seasonCases: ReadonlyArray<readonly [string, number]> = [
      ["season:spring", 1],
      ["season:summer", 2],
      ["season:autumn", 3],
      ["season:winter", 4],
    ];
    for (const [preset, expectedRow] of seasonCases) {
      const snap = resolveSeasonalSnapshot({
        config: {
          enabled: true,
          previewOverride: preset as `season:${"spring" | "summer" | "autumn" | "winter"}`,
        },
      });
      expect(resolveSeasonalAtlasActivityRow(snap)).toBe(expectedRow);
    }

    const festivalCases: ReadonlyArray<readonly [string, number]> = [
      ["festival:spring-festival", 5],
      ["festival:lantern-festival", 6],
      ["festival:qingming", 7],
      ["festival:dragon-boat", 8],
      ["festival:qixi", 9],
      ["festival:mid-autumn", 10],
      ["festival:double-ninth", 11],
      ["festival:new-year", 12],
      ["festival:valentines", 13],
      ["festival:easter", 14],
      ["festival:halloween", 15],
      ["festival:christmas", 16],
    ];
    for (const [preset, expectedRow] of festivalCases) {
      const snap = resolveSeasonalSnapshot({
        config: {
          enabled: true,
          previewOverride: preset as
            | "festival:spring-festival"
            | "festival:lantern-festival"
            | "festival:qingming"
            | "festival:dragon-boat"
            | "festival:qixi"
            | "festival:mid-autumn"
            | "festival:double-ninth"
            | "festival:new-year"
            | "festival:valentines"
            | "festival:easter"
            | "festival:halloween"
            | "festival:christmas",
        },
      });
      expect(resolveSeasonalAtlasActivityRow(snap)).toBe(expectedRow);
    }
  });

  it("uses seasonal atlas pack for walking and seasonal_play when loaded, and falls back smoothly to base celebrate row otherwise", () => {
    const walkReady = getMascotRenderSpec("walking", "peek-first", false, {
      hasSeasonalAtlas: true,
      seasonalRow: 16,
    });
    expect(walkReady.atlasPack).toBe("seasonal");
    expect(walkReady.row).toBe(MASCOT_SEASONAL_ATLAS_ROWS.walk);
    expect(walkReady.posture).toBe("stand");
    expect(walkReady.fps).toBeGreaterThan(0);

    const playReady = getMascotRenderSpec("seasonal_play", "peek-first", false, {
      hasSeasonalAtlas: true,
      seasonalRow: 16,
    });
    expect(playReady.atlasPack).toBe("seasonal");
    expect(playReady.row).toBe(16);
    expect(playReady.posture).toBe("stand");
    expect(playReady.fps).toBeGreaterThan(0);

    // Fallback before seasonal atlas finishes loading: zero blanking, uses base celebrate row.
    const walkFallback = getMascotRenderSpec("walking", "peek-first", false, {
      hasSeasonalAtlas: false,
      seasonalRow: 16,
    });
    expect(walkFallback.atlasPack).toBe("base");
    expect(walkFallback.row).toBe(MASCOT_ATLAS_ROWS.celebrate);

    const playFallback = getMascotRenderSpec("seasonal_play", "peek-first", false, {
      hasSeasonalAtlas: false,
      seasonalRow: 16,
    });
    expect(playFallback.atlasPack).toBe("base");
    expect(playFallback.row).toBe(MASCOT_ATLAS_ROWS.celebrate);

    const playMissingRowFallback = getMascotRenderSpec("seasonal_play", "peek-first", false, {
      hasSeasonalAtlas: true,
      seasonalRow: null,
    });
    expect(playMissingRowFallback.atlasPack).toBe("base");
    expect(playMissingRowFallback.row).toBe(MASCOT_ATLAS_ROWS.celebrate);

    // Reduced motion strictly forces 0 FPS for both new seasonal states.
    expect(getMascotRenderSpec("walking", "peek-first", true, { hasSeasonalAtlas: true }).fps).toBe(
      0,
    );
    expect(
      getMascotRenderSpec("seasonal_play", "peek-first", true, {
        hasSeasonalAtlas: true,
        seasonalRow: 3,
      }).fps,
    ).toBe(0);
  });

  it("defaults to 6 frames/row with fluid v2.1 FPS rates and derives column count dynamically for 4-frame/6-frame compatibility", () => {
    expect(MASCOT_ATLAS_COLUMNS).toBe(6);
    expect(resolveMascotAtlasColumns(480)).toBe(6);
    expect(resolveMascotAtlasColumns(320)).toBe(4);
    expect(resolveMascotAtlasColumns(0)).toBe(6);
    expect(resolveMascotAtlasColumns(undefined, 4)).toBe(4);

    expect(getMascotRenderSpec("idle", "full", false).frameCount).toBe(6);
    expect(getMascotRenderSpec("idle", "full", false).fps).toBe(3.4);
    expect(getMascotRenderSpec("typing", "full", false).fps).toBe(4.5);
    expect(getMascotRenderSpec("working", "full", false).fps).toBe(7.2);
    expect(getMascotRenderSpec("waiting", "full", false).fps).toBe(4.2);
    expect(getMascotRenderSpec("celebrate", "full", false).fps).toBe(7.2);
    expect(getMascotRenderSpec("error", "full", false).fps).toBe(5.5);
    expect(getMascotRenderSpec("pet", "full", false).fps).toBe(6.5);
    expect(getMascotRenderSpec("walking", "full", false, { hasSeasonalAtlas: true }).fps).toBe(8.5);
    expect(
      getMascotRenderSpec("seasonal_play", "full", false, {
        hasSeasonalAtlas: true,
        seasonalRow: 16,
      }).fps,
    ).toBe(6.2);
    expect(getMascotRenderSpec("sleep", "full", false).fps).toBe(0);

    // Explicit legacy 4-col override works seamlessly.
    expect(getMascotRenderSpec("working", "full", false, { cols: 4 }).frameCount).toBe(4);
    expect(getMascotRenderSpec("working", "full", false, { frameCount: 4 }).frameCount).toBe(4);
  });

  it("uses Row 7 peek posture for idle and typing in peek-first mode and pops up for active states", () => {
    const idleSpec = getMascotRenderSpec("idle", "peek-first", false);
    expect(idleSpec.atlasPack).toBe("base");
    expect(idleSpec.row).toBe(MASCOT_ATLAS_ROWS.peek);
    expect(idleSpec.posture).toBe("peek");
    expect(idleSpec.showTypingDots).toBe(false);
    expect(idleSpec.fps).toBeGreaterThan(0);

    const typingSpec = getMascotRenderSpec("typing", "peek-first", false);
    expect(typingSpec.row).toBe(MASCOT_ATLAS_ROWS.peek);
    expect(typingSpec.posture).toBe("peek");
    expect(typingSpec.showTypingDots).toBe(true);

    const workingSpec = getMascotRenderSpec("working", "peek-first", false);
    expect(workingSpec.row).toBe(MASCOT_ATLAS_ROWS.working);
    expect(workingSpec.posture).toBe("stand");

    const petSpec = getMascotRenderSpec("pet", "peek-first", false);
    expect(petSpec.row).toBe(MASCOT_ATLAS_ROWS.pet);
    expect(petSpec.posture).toBe("stand");
  });

  it("supports full standing mode and strictly suspends at 0 FPS when sleeping, hidden, blurred, or reduced-motion", () => {
    const fullIdle = getMascotRenderSpec("idle", "full", false);
    expect(fullIdle.row).toBe(MASCOT_ATLAS_ROWS.idleStand);
    expect(fullIdle.posture).toBe("stand");

    const sleepSpec = getMascotRenderSpec("sleep", "peek-first", false);
    expect(sleepSpec.row).toBe(MASCOT_ATLAS_ROWS.sleep);
    expect(sleepSpec.fps).toBe(0);
    expect(sleepSpec.showSleepZzz).toBe(true);

    const reducedWorking = getMascotRenderSpec("working", "peek-first", true);
    expect(reducedWorking.fps).toBe(0);

    expect(
      shouldSuspendMascotAnimation({
        documentHidden: true,
        windowFocused: true,
        reducedMotion: false,
        hasTopDrawerOverlap: false,
        fps: 5,
      }),
    ).toBe(true);

    expect(
      shouldSuspendMascotAnimation({
        documentHidden: false,
        windowFocused: false,
        reducedMotion: false,
        hasTopDrawerOverlap: false,
        fps: 5,
      }),
    ).toBe(true);

    expect(
      shouldSuspendMascotAnimation({
        documentHidden: false,
        windowFocused: true,
        reducedMotion: false,
        hasTopDrawerOverlap: true,
        fps: 5,
      }),
    ).toBe(true);

    expect(
      shouldSuspendMascotAnimation({
        documentHidden: false,
        windowFocused: true,
        reducedMotion: false,
        hasTopDrawerOverlap: false,
        fps: 5,
      }),
    ).toBe(false);
  });

  it("clamps horizontal position ratio away from the right-side vial/stash safe zone", () => {
    expect(clampMascotPositionRatio(-0.5)).toBe(MASCOT_MIN_POSITION_RATIO);
    expect(clampMascotPositionRatio(0.99)).toBe(MASCOT_MAX_POSITION_RATIO);
    expect(clampMascotPositionRatio(0.42)).toBe(0.42);
  });

  it("keeps roof mascots visible across unfocused visible split panes while hiding off-screen or non-split background surfaces", () => {
    // Visible unfocused split pane (e.g. right column in 2x2 arena): must render immediately without clicking
    expect(
      shouldHideComposerMascot({
        hiddenThread: false,
        backgroundThread: true,
        isComposerCollapsedMobile: false,
        inVisibleSplitPane: true,
      }),
    ).toBe(false);

    // Focused single-pane or split pane
    expect(
      shouldHideComposerMascot({
        hiddenThread: false,
        backgroundThread: false,
        isComposerCollapsedMobile: false,
        inVisibleSplitPane: false,
      }),
    ).toBe(false);

    // Off-screen keep-alive thread or hidden split outlet
    expect(
      shouldHideComposerMascot({
        hiddenThread: true,
        backgroundThread: true,
        isComposerCollapsedMobile: false,
        inVisibleSplitPane: true,
      }),
    ).toBe(true);

    // Non-split background composer (e.g. inline side-thread drawer / hidden outlet without paneId)
    expect(
      shouldHideComposerMascot({
        hiddenThread: false,
        backgroundThread: true,
        isComposerCollapsedMobile: false,
        inVisibleSplitPane: false,
      }),
    ).toBe(true);

    // Collapsed mobile composer
    expect(
      shouldHideComposerMascot({
        hiddenThread: false,
        backgroundThread: false,
        isComposerCollapsedMobile: true,
        inVisibleSplitPane: true,
      }),
    ).toBe(true);
  });

  it("never calls React hooks after the early null return in ComposerMascotRoofStage (prevents React #310 on plugin install)", () => {
    const src = NodeFS.readFileSync(
      NodePath.resolve(import.meta.dirname, "ComposerMascotRoofStage.tsx"),
      "utf8",
    );
    const earlyReturnMarker = "if (!stageEnabled || !loadedAtlas) {\n    return null;\n  }";
    const earlyReturnIdx = src.replace(/\r\n/g, "\n").indexOf(earlyReturnMarker);
    expect(earlyReturnIdx).toBeGreaterThan(0);
    const afterEarlyReturn = src.replace(/\r\n/g, "\n").slice(earlyReturnIdx);
    expect(afterEarlyReturn).not.toMatch(
      /\buse(?:Effect|State|Ref|Memo|Callback|SyncExternalStore|LayoutEffect)\s*\(/,
    );
  });

  it("computes exact non-overlapping left-edge prop visit ratio across container widths and mascot sizes", () => {
    for (const stageWidthPx of [360, 560, 640, 920]) {
      for (const mascotSizePx of [48, 64, 80]) {
        const propWidthPx = 60;
        const propAnchorXRatio = 0.84;
        const visitRatio = computeMascotPropVisitRatio({
          propAnchorXRatio,
          propWidthPx,
          stageWidthPx,
          mascotSizePx,
        });
        const propLeftPx = propAnchorXRatio * stageWidthPx - propWidthPx / 2;
        const petRightPx = visitRatio * stageWidthPx + mascotSizePx;
        expect(visitRatio).toBeGreaterThanOrEqual(MASCOT_MIN_POSITION_RATIO);
        expect(visitRatio).toBeLessThanOrEqual(MASCOT_MAX_POSITION_RATIO);
        expect(petRightPx).toBeLessThanOrEqual(propLeftPx);
      }
    }
  });

  it("destroys the unstable renderSpec effect dependency bug and registers bidirectional prop summoning", () => {
    const src = NodeFS.readFileSync(
      NodePath.resolve(import.meta.dirname, "ComposerMascotRoofStage.tsx"),
      "utf8",
    );
    // Canvas loop effect must destructure primitives instead of depending on unstable renderSpec object
    expect(src).not.toMatch(/mountMascotCanvasLoop[\s\S]*?\[[^\]]*\brenderSpec\b[^\]]*\]/);
    expect(src).toContain("renderAtlasPack");
    expect(src).toContain("renderRow");
    expect(src).toContain("renderFrameCount");
    expect(src).toContain("renderFps");
    expect(src).toContain("registerActiveComposerMascot");
    expect(src).toContain("data-composer-mascot-play-mode=");
  });

  it("renders cute pet-owned horizontal speech bubble with pointer triangle, action label, and pop animation", () => {
    const html = renderToStaticMarkup(
      createElement(ComposerMascotSpeechBubble, {
        message: "🧨 戴好福字帽啦！本喵帮主人点亮红灯笼放烟花～",
        actionLabel: "摇灯笼放烟花",
        accentColor: "#D97757",
        positionRatio: 0.69,
      }),
    );
    expect(html).toContain('data-pmx-pet-speech-bubble="1"');
    expect(html).toContain("w-max");
    expect(html).toContain("max-w-[230px]");
    expect(html).toContain("whitespace-normal");
    expect(html).toContain("rounded-2xl");
    expect(html).toContain("pmx-pet-bubble-pop");
    expect(html).toContain('data-pmx-pet-bubble-pointer="1"');
    expect(html).toContain("摇灯笼放烟花");
    expect(html).toContain("本喵帮主人点亮红灯笼放烟花");
  });
});
