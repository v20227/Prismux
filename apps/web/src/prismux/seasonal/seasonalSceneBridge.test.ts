import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { ComposerSeasonalFrameOverlay } from "./ComposerSeasonalFrameOverlay";
import {
  PRISMUX_SEASONAL_BRIDGE_API,
  computeSeasonalBuildupLevel,
  getSeasonalBridgeState,
  publishActiveContextPercent,
  registerSeasonalRoofProp,
  requestToggleSeasonalControlPanel,
  setSeasonalPreviewContextPercent,
  subscribeSeasonalBridge,
  subscribeSeasonalControlPanelToggle,
  triggerSeasonalPropInteraction,
  updateSeasonalAtmosphereConfig,
} from "./seasonalSceneBridge";

describe("seasonalSceneBridge (native seasonal buildup + pet plugin interaction API)", () => {
  it("tracks context growth buildup and triggers compaction shake-off reset on sharp drop", () => {
    updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:winter" });
    publishActiveContextPercent(0);
    const seq0 = getSeasonalBridgeState().contextBuildup.compactionSeq;
    expect(computeSeasonalBuildupLevel(0)).toBeCloseTo(0.14, 2);

    // Growing context increases winter snow buildup monotonically
    publishActiveContextPercent(45);
    const midLevel = computeSeasonalBuildupLevel(getSeasonalBridgeState().contextBuildup.ratio);
    publishActiveContextPercent(88);
    const highLevel = computeSeasonalBuildupLevel(getSeasonalBridgeState().contextBuildup.ratio);
    expect(highLevel).toBeGreaterThan(midLevel);
    expect(getSeasonalBridgeState().contextBuildup.compactionSeq).toBe(seq0);

    // Context compaction drops 88% -> 24% => triggers shake-off & resets snow buildup proportionally
    publishActiveContextPercent(24);
    const afterCompact = getSeasonalBridgeState().contextBuildup;
    expect(afterCompact.compactionSeq).toBe(seq0 + 1);
    expect(afterCompact.contextPercent).toBe(24);
    expect(afterCompact.lastDropDelta).toBeCloseTo(0.64, 2);
    expect(computeSeasonalBuildupLevel(afterCompact.ratio)).toBeLessThan(midLevel);
  });

  it("works standalone without pet plugin and exposes standardized API for pet festival interactions", () => {
    const events: string[] = [];
    const unsubscribe = subscribeSeasonalBridge((state) => {
      if (state.lastInteraction) {
        events.push(`${state.lastInteraction.actor}:${state.lastInteraction.propKind}`);
      }
    });
    try {
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "festival:christmas" });
      registerSeasonalRoofProp({
        propId: "roof:christmas-tree",
        propKind: "christmas-tree",
        anchorXRatio: 0.84,
        labelZh: "星光发光圣诞树",
        labelEn: "Glowing Christmas Tree",
      });

      // Standalone user click works even without pet plugin
      const userEvt = triggerSeasonalPropInteraction({ actor: "user", action: "click" });
      expect(userEvt).not.toBeNull();
      expect(userEvt?.propKind).toBe("christmas-tree");
      expect(userEvt?.actor).toBe("user");
      expect(userEvt?.messageZh.length).toBeGreaterThan(4);

      // Pet plugin calls standardized Seasonal Bridge API to play with Christmas tree
      expect(PRISMUX_SEASONAL_BRIDGE_API.version).toBe(1);
      expect(PRISMUX_SEASONAL_BRIDGE_API.getPetAccessory()).toBe("santa-hat");
      const petEvt = PRISMUX_SEASONAL_BRIDGE_API.interactWithProp({
        propId: "roof:christmas-tree",
        actor: "pet",
        petHarnessId: "claude-code",
        action: "autonomous-play",
      });
      expect(petEvt).not.toBeNull();
      expect(petEvt?.actor).toBe("pet");
      expect(petEvt?.petHarnessId).toBe("claude-code");
      expect(petEvt?.messageZh).toContain("圣诞");
      expect(events.some((e) => e === "user:christmas-tree")).toBe(true);
      expect(events.some((e) => e === "pet:christmas-tree")).toBe(true);
    } finally {
      registerSeasonalRoofProp(null);
      updateSeasonalAtmosphereConfig({ previewOverride: null });
      unsubscribe();
    }
  });

  it("renders AGY-style winter frost lattice and autumn maple overlays on the composer and supports control panel toggle + preview context slider", () => {
    const toggleActions: string[] = [];
    const unsubscribeToggle = subscribeSeasonalControlPanelToggle((action) => {
      toggleActions.push(action ?? "toggle");
    });
    try {
      requestToggleSeasonalControlPanel("open");
      requestToggleSeasonalControlPanel("toggle");
      expect(toggleActions).toEqual(["open", "toggle"]);

      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:winter" });
      setSeasonalPreviewContextPercent(86);
      expect(getSeasonalBridgeState().contextBuildup.contextPercent).toBe(86);

      const winterHtml = renderToStaticMarkup(createElement(ComposerSeasonalFrameOverlay));
      expect(winterHtml).toContain('data-pmx-composer-seasonal-roof="winter-snow"');
      expect(winterHtml).toContain('data-pmx-composer-seasonal-frame="winter-snow"');

      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:autumn" });
      const autumnHtml = renderToStaticMarkup(
        createElement(ComposerSeasonalFrameOverlay, { hideRoofBuildup: true }),
      );
      expect(autumnHtml).not.toContain('data-pmx-composer-seasonal-roof="autumn-leaves"');
      expect(autumnHtml).toContain('data-pmx-composer-seasonal-frame="autumn-leaves"');
    } finally {
      setSeasonalPreviewContextPercent(null);
      updateSeasonalAtmosphereConfig({ previewOverride: null });
      unsubscribeToggle();
    }
  });
});
