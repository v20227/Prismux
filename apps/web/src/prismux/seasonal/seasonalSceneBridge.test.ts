// @effect-diagnostics nodeBuiltinImport:off - reads local source file for structural regression assertions.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import {
  ComposerSeasonalFrameOverlay,
  ROOF_CANVAS_HEIGHT_PX,
  computeWinterSnowEnvelope,
} from "./ComposerSeasonalFrameOverlay";
import {
  AMBIENT_CANVAS_HEIGHT_PX,
  AMBIENT_DEPTH_LAYERS,
  ComposerSeasonalPropStage,
  MAX_AMBIENT_PARTICLES,
} from "./ComposerSeasonalPropStage";
import { SeasonalPropArtwork } from "./SeasonalPropArtworks";
import { SeasonalStatusBarBadge, SeasonalStatusBarBuildup } from "./SeasonalStatusBarBuildup";
import {
  ALL_SEASONAL_FRAME_ASSET_IDS,
  ALL_SEASONAL_PROP_KINDS,
  SEASONAL_FRAME_ASSETS,
  SEASONAL_PROP_ASSETS,
} from "./seasonalAssetManifest";
import {
  SeasonalHeightfield,
  emitRoofParticleLanding,
  subscribeRoofParticleLanding,
} from "./seasonalPhysicsEngine";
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

const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));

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

  it("removes bottom status-bar buildup while preserving the clickable seasonal badge", () => {
    try {
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:winter" });
      setSeasonalPreviewContextPercent(92);

      const buildupHtml = renderToStaticMarkup(
        createElement(SeasonalStatusBarBuildup, { contextRatioOverride: 0.92 }),
      );
      expect(buildupHtml).toBe("");

      const badgeHtml = renderToStaticMarkup(createElement(SeasonalStatusBarBadge));
      expect(badgeHtml).toContain('data-testid="status-bar-seasonal-badge"');
      expect(badgeHtml).toContain('data-pmx-seasonal-badge="1"');

      const statusBarSrc = NodeFS.readFileSync(
        NodePath.join(HERE, "../PrismuxStatusBar.tsx"),
        "utf8",
      );
      expect(statusBarSrc).not.toContain("<SeasonalStatusBarBuildup");
      expect(statusBarSrc).toContain("<SeasonalStatusBarBadge");
    } finally {
      setSeasonalPreviewContextPercent(null);
      updateSeasonalAtmosphereConfig({ previewOverride: null });
    }
  });

  it("renders HiDPI composer seasonal frame overlays without preserveAspectRatio distortion and supports compaction shake-off", () => {
    const toggleActions: string[] = [];
    const unsubscribeToggle = subscribeSeasonalControlPanelToggle((action) => {
      toggleActions.push(action ?? "toggle");
    });
    try {
      requestToggleSeasonalControlPanel("open");
      requestToggleSeasonalControlPanel("toggle");
      expect(toggleActions).toEqual(["open", "toggle"]);

      // Winter overlay: HiDPI Canvas2D roof + frost WebP corners + zero preserveAspectRatio="none"
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:winter" });
      setSeasonalPreviewContextPercent(86);
      expect(getSeasonalBridgeState().contextBuildup.contextPercent).toBe(86);

      const winterHtml = renderToStaticMarkup(
        createElement(ComposerSeasonalFrameOverlay, { compactionPulseOverride: true }),
      );
      expect(winterHtml).toContain('data-pmx-composer-seasonal-roof="winter-snow"');
      expect(winterHtml).toContain('data-pmx-composer-roof-hidpi="1"');
      expect(winterHtml).toContain('data-pmx-composer-seasonal-compacting="1"');
      expect(winterHtml).toContain('data-pmx-composer-seasonal-frame="winter-snow"');
      expect(winterHtml).toContain('data-pmx-composer-rim-glass="1"');
      expect(winterHtml).toContain('data-pmx-frame-asset="winter-frost-tr"');
      expect(winterHtml).toContain('data-pmx-frame-asset="winter-frost-bl"');
      expect(winterHtml).not.toContain('preserveAspectRatio="none"');
      expect(ROOF_CANVAS_HEIGHT_PX).toBeGreaterThanOrEqual(40);

      // Autumn overlay: bespoke TR + BL maple/ginkgo corner WebPs + roof hide behavior
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:autumn" });
      const autumnHtml = renderToStaticMarkup(
        createElement(ComposerSeasonalFrameOverlay, { hideRoofBuildup: true }),
      );
      expect(autumnHtml).not.toContain('data-pmx-composer-seasonal-roof="autumn-leaves"');
      expect(autumnHtml).toContain('data-pmx-composer-seasonal-frame="autumn-leaves"');
      expect(autumnHtml).toContain('data-pmx-frame-asset="autumn-maple-corner-tr"');
      expect(autumnHtml).toContain('data-pmx-frame-asset="autumn-maple-corner-bl"');

      // Spring regular vs Qingming willow corner WebP
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:spring" });
      const springHtml = renderToStaticMarkup(createElement(ComposerSeasonalFrameOverlay));
      expect(springHtml).toContain('data-pmx-frame-asset="spring-sakura-corner-tr"');

      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "festival:qingming" });
      const qingmingHtml = renderToStaticMarkup(createElement(ComposerSeasonalFrameOverlay));
      expect(qingmingHtml).toContain('data-pmx-frame-asset="spring-qingming-willow-tr"');

      // Summer dew corner WebP
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:summer" });
      const summerHtml = renderToStaticMarkup(createElement(ComposerSeasonalFrameOverlay));
      expect(summerHtml).toContain('data-pmx-frame-asset="summer-dew-corner-tr"');

      // Spring Festival & Halloween corner WebP overlays
      updateSeasonalAtmosphereConfig({
        enabled: true,
        previewOverride: "festival:spring-festival",
      });
      const cnyHtml = renderToStaticMarkup(createElement(ComposerSeasonalFrameOverlay));
      expect(cnyHtml).toContain('data-pmx-frame-asset="festival-cny-corner-tr"');

      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "festival:halloween" });
      const halloweenHtml = renderToStaticMarkup(createElement(ComposerSeasonalFrameOverlay));
      expect(halloweenHtml).toContain('data-pmx-frame-asset="festival-halloween-corner-tr"');

      // Guardrail: source code never reintroduces preserveAspectRatio="none"
      const overlaySrc = NodeFS.readFileSync(
        NodePath.join(HERE, "ComposerSeasonalFrameOverlay.tsx"),
        "utf8",
      );
      expect(overlaySrc).not.toContain('preserveAspectRatio="none"');
    } finally {
      setSeasonalPreviewContextPercent(null);
      updateSeasonalAtmosphereConfig({ previewOverride: null });
      unsubscribeToggle();
    }
  });

  it("shapes winter roof snow as corner pillows only at 0%-20% and lush 3D drifts across 20%-100%", () => {
    // 0%..20%: center span stays completely clear (no flat white strip), corners hold fluffy snow pillows
    for (const lowRatio of [0, 0.1, 0.2]) {
      expect(computeWinterSnowEnvelope(0.5, lowRatio)).toBe(0);
      expect(computeWinterSnowEnvelope(0.095, lowRatio)).toBeGreaterThan(2.5);
      expect(computeWinterSnowEnvelope(0.905, lowRatio)).toBeGreaterThan(2.5);
    }

    // 20%..100%: drifts bridge organically across the center and grow monotonically
    const centerMid = computeWinterSnowEnvelope(0.5, 0.55);
    const centerFull = computeWinterSnowEnvelope(0.5, 1.0);
    expect(centerMid).toBeGreaterThan(0);
    expect(centerFull).toBeGreaterThan(centerMid);
  });

  it("simulates 1D cellular particle deposition, angle-of-repose relaxation, and zero-rerender roof landings", () => {
    const hf = new SeasonalHeightfield(100, 4.0);
    hf.setBaseProfile(() => 2.0);
    expect(hf.sampleAt(0.5)).toBeCloseTo(2.0, 2);

    // Repeated landings at center build a natural conical mound and spill to neighbors
    for (let i = 0; i < 6; i += 1) {
      hf.deposit(0.5, 0.45, 2);
    }
    expect(hf.sampleAt(0.5)).toBeGreaterThan(3.0);
    expect(hf.sampleAt(0.47)).toBeGreaterThan(2.0);
    expect(hf.sampleAt(0.53)).toBeGreaterThan(2.0);

    hf.clearDeposits();
    expect(hf.sampleAt(0.5)).toBeCloseTo(2.0, 2);

    const landed: number[] = [];
    const unsub = subscribeRoofParticleLanding((evt) => {
      landed.push(evt.xNorm);
    });
    try {
      emitRoofParticleLanding({ xNorm: 0.42, weight: 0.2, kind: "winter-snow" });
      expect(landed).toEqual([0.42]);
    } finally {
      unsub();
    }
  });

  it("rebuilds ambient particle engine at 112px / 3 depth layers / <= 22 particles and removes duplicate roof white bar", () => {
    expect(AMBIENT_CANVAS_HEIGHT_PX).toBe(112);
    expect(AMBIENT_DEPTH_LAYERS).toBe(3);
    expect(MAX_AMBIENT_PARTICLES).toBeLessThanOrEqual(22);

    try {
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:winter" });
      const stageHtml = renderToStaticMarkup(createElement(ComposerSeasonalPropStage));
      expect(stageHtml).toContain('data-pmx-seasonal-roof-stage="1"');
      expect(stageHtml).not.toContain("h-[6px] rounded-t-full");
      expect(stageHtml).toContain('data-pmx-seasonal-prop-img="winter-snowman"');
    } finally {
      updateSeasonalAtmosphereConfig({ previewOverride: null });
    }
  });

  it("registers all 13 frame WebP assets and all 16 prop WebP assets on disk in seasonalAssetManifest", () => {
    expect(ALL_SEASONAL_FRAME_ASSET_IDS).toHaveLength(13);
    for (const id of ALL_SEASONAL_FRAME_ASSET_IDS) {
      expect(SEASONAL_FRAME_ASSETS[id]).toContain(`/assets/frames/${id}.webp`);
      const filePath = NodePath.join(HERE, "assets", "frames", `${id}.webp`);
      expect(NodeFS.existsSync(filePath)).toBe(true);
      expect(NodeFS.statSync(filePath).size).toBeGreaterThan(1_000);
    }

    expect(ALL_SEASONAL_PROP_KINDS).toHaveLength(16);
    for (const kind of ALL_SEASONAL_PROP_KINDS) {
      expect(SEASONAL_PROP_ASSETS[kind]).toContain(`/assets/props/${kind}.webp`);
      const filePath = NodePath.join(HERE, "assets", "props", `${kind}.webp`);
      expect(NodeFS.existsSync(filePath)).toBe(true);
      expect(NodeFS.statSync(filePath).size).toBeGreaterThan(1_000);
    }
  });

  it.each(ALL_SEASONAL_PROP_KINDS)(
    "renders HiDPI WebP sprite and click burst overlay for roof prop %s",
    (propKind) => {
      const idleHtml = renderToStaticMarkup(
        createElement(SeasonalPropArtwork, { kind: propKind, bursting: false, sizePx: 60 }),
      );
      expect(idleHtml).toContain(`data-pmx-seasonal-prop-artwork="${propKind}"`);
      expect(idleHtml).toContain(`data-pmx-seasonal-prop-img="${propKind}"`);
      expect(idleHtml).toContain(`${propKind}.webp`);
      expect(idleHtml).not.toContain('data-pmx-seasonal-prop-burst="1"');

      const burstHtml = renderToStaticMarkup(
        createElement(SeasonalPropArtwork, { kind: propKind, bursting: true, sizePx: 60 }),
      );
      expect(burstHtml).toContain('data-pmx-seasonal-prop-bursting="1"');
      expect(burstHtml).toContain('data-pmx-seasonal-prop-burst="1"');
    },
  );
});
