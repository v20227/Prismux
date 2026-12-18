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
  PROP_INTERACTION_BURST_MS,
  allocateDualTrackCounts,
  resolveAmbientParticleTracks,
} from "./ComposerSeasonalPropStage";
import { PROP_REACTION_SPECS, SeasonalPropArtwork } from "./SeasonalPropArtworks";
import { SeasonalStatusBarBadge, SeasonalStatusBarBuildup } from "./SeasonalStatusBarBuildup";
import {
  ALL_SEASONAL_FRAME_ASSET_IDS,
  ALL_SEASONAL_PROP_KINDS,
  FESTIVAL_FRAME_CORNER_ASSETS,
  SEASONAL_FRAME_ASSETS,
  SEASONAL_PROP_ASSETS,
} from "./seasonalAssetManifest";
import {
  SeasonalHeightfield,
  computeFestivalRoofProfile,
  computeSculptedBotanicalProfile,
  computeSculptedWinterProfile,
  doesRoofLandingMatchTarget,
  renderPhysicsSnowRidge,
  emitRoofParticleLanding,
  renderPhysicsSummerLushPile,
  resolveRoofVisualThemeId,
  subscribeRoofParticleLanding,
} from "./seasonalPhysicsEngine";
import {
  PRISMUX_SEASONAL_BRIDGE_API,
  computeSeasonalBuildupLevel,
  cycleSeasonalGreeting,
  getSeasonalBridgeState,
  publishActiveContextPercent,
  registerActiveComposerMascot,
  registerSeasonalRoofProp,
  requestOpenExtensionsSidebar,
  resetSeasonalGreetingCycle,
  setSeasonalPreviewContextPercent,
  subscribeOpenExtensionsSidebar,
  subscribeSeasonalBridge,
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

  it("syncs snow buildup and pulses shake-off once on explicit compactionEventKey even below heuristic thresholds or reset to null", () => {
    updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:winter" });
    publishActiveContextPercent(12, { threadId: "thread-compact-sync", compactionEventKey: null });
    const seqBefore = getSeasonalBridgeState().contextBuildup.compactionSeq;

    // Compaction at 12% -> null (e.g. Codex/AGY/OpenCode without afterTokenCount):
    // Below heuristic 16%/12% thresholds, yet MUST immediately drop snow to 0 and pulse once.
    publishActiveContextPercent(null, {
      threadId: "thread-compact-sync",
      compactionEventKey: "thread-compact-sync:compact-1",
    });
    const afterFirst = getSeasonalBridgeState().contextBuildup;
    expect(afterFirst.compactionSeq).toBe(seqBefore + 1);
    expect(afterFirst.ratio).toBe(0);
    expect(afterFirst.contextPercent).toBeNull();

    // Dual-mounted telemetry strips publishing the same compactionEventKey must deduplicate.
    publishActiveContextPercent(null, {
      threadId: "thread-compact-sync",
      compactionEventKey: "thread-compact-sync:compact-1",
    });
    expect(getSeasonalBridgeState().contextBuildup.compactionSeq).toBe(seqBefore + 1);

    // Switching to another thread that already has an older compaction must NOT fire a fake shake-off.
    publishActiveContextPercent(40, {
      threadId: "thread-already-compacted",
      compactionEventKey: "thread-already-compacted:old-compact",
    });
    expect(getSeasonalBridgeState().contextBuildup.compactionSeq).toBe(seqBefore + 1);
    expect(getSeasonalBridgeState().contextBuildup.contextPercent).toBe(40);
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
    let openExtensionsCalls = 0;
    const unsubscribeOpen = subscribeOpenExtensionsSidebar(() => {
      openExtensionsCalls += 1;
    });
    try {
      requestOpenExtensionsSidebar();
      requestOpenExtensionsSidebar();
      expect(openExtensionsCalls).toBe(2);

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

      // Guardrail: source code never reintroduces preserveAspectRatio="none" and preserves persistent roof controller across ratio updates
      const overlaySrc = NodeFS.readFileSync(
        NodePath.join(HERE, "ComposerSeasonalFrameOverlay.tsx"),
        "utf8",
      );
      expect(overlaySrc).not.toContain('preserveAspectRatio="none"');
      expect(overlaySrc).toContain("controllerRef");
      expect(overlaySrc).toContain("createRoofCanvasController");

      // PR #569 fix: intensity === "props-only" hides roof buildup & frame overlays (only roof prop + badge remain)
      updateSeasonalAtmosphereConfig({
        enabled: true,
        intensity: "props-only",
        previewOverride: "season:winter",
      });
      const propsOnlyOverlayHtml = renderToStaticMarkup(
        createElement(ComposerSeasonalFrameOverlay),
      );
      expect(propsOnlyOverlayHtml).toBe("");
      updateSeasonalAtmosphereConfig({
        enabled: true,
        intensity: "full",
        previewOverride: "season:winter",
      });

      // PR #569 fix: midnight rollover refreshes localDate & lunarDate even when season/solarTerm/festival stay identical
      const beforeMidnight = updateSeasonalAtmosphereConfig(
        { enabled: true, previewOverride: null },
        new Date("2026-12-10T10:00:00Z"),
      );
      const afterMidnight = updateSeasonalAtmosphereConfig(
        { enabled: true, previewOverride: null },
        new Date("2026-12-11T10:00:00Z"),
      );
      expect(afterMidnight.snapshot.localDate.day).not.toBe(beforeMidnight.snapshot.localDate.day);
      expect(afterMidnight.snapshot.lunarDate?.labelZh).not.toBe(
        beforeMidnight.snapshot.lunarDate?.labelZh,
      );

      // Compact overlap mode (pinned queue / top drawer / todo checklist above composer):
      // Keeps seasonal context buildup strip visible in compact non-overlapping z-10 mode
      // while ChatComposer still hides Pet & Seasonal Mascot via hasTopDrawerOverlap.
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "season:winter" });
      const compactOverlapHtml = renderToStaticMarkup(
        createElement(ComposerSeasonalFrameOverlay, {
          layer: "roof",
          hideRoofBuildup: false,
          compactOverlap: true,
        }),
      );
      expect(compactOverlapHtml).toContain('data-pmx-composer-seasonal-roof="winter-snow"');
      expect(compactOverlapHtml).toContain('data-pmx-composer-seasonal-overlap="compact"');
      expect(compactOverlapHtml).toContain("z-10");
      expect(compactOverlapHtml).toContain("scaleY(0.58)");

      const chatComposerSrc = NodeFS.readFileSync(
        NodePath.join(HERE, "../../components/chat/ChatComposer.tsx"),
        "utf8",
      );
      expect(chatComposerSrc).toContain("compactOverlap={");
      expect(chatComposerSrc).toContain(
        "hideRoofBuildup={isBtwComposer || isComposerCollapsedMobile}",
      );
    } finally {
      setSeasonalPreviewContextPercent(null);
      updateSeasonalAtmosphereConfig({ previewOverride: null });
      unsubscribeOpen();
    }
  });

  it("shapes unified 10% full thin-layer roof buildup curve across snow, botanical/summer, and all 12 festivals", () => {
    // 0% and < 4%: center span stays strictly clear (0), left & right corners hold fluffy pillows
    for (const lowRatio of [0, 0.02, 0.035]) {
      expect(computeWinterSnowEnvelope(0.5, lowRatio)).toBe(0);
      expect(computeWinterSnowEnvelope(0.095, lowRatio)).toBeGreaterThan(2.5);
      expect(computeWinterSnowEnvelope(0.905, lowRatio)).toBeGreaterThan(2.5);
      expect(computeSculptedBotanicalProfile(0.5, lowRatio)).toBe(0);
      expect(computeSculptedBotanicalProfile(0.095, lowRatio)).toBeGreaterThan(2.5);
    }

    // 4% -> 10%: shoulders progressively converge inward toward center
    expect(computeWinterSnowEnvelope(0.3, 0.07)).toBeGreaterThan(0);
    expect(computeWinterSnowEnvelope(0.7, 0.07)).toBeGreaterThan(0);

    // At 10% (ratio = 0.10): complete continuous thin layer spans the ENTIRE roof (including center!)
    for (const xNorm of [0.15, 0.3, 0.5, 0.7, 0.85]) {
      expect(computeWinterSnowEnvelope(xNorm, 0.1)).toBeGreaterThan(0.8);
      expect(computeSculptedBotanicalProfile(xNorm, 0.1)).toBeGreaterThan(0.8);
    }

    // All 12 festivals also reach a full continuous thin layer at 10% and thicken monotonically to 100%
    const festivalIds = Object.keys(FESTIVAL_FRAME_CORNER_ASSETS) as Array<
      keyof typeof FESTIVAL_FRAME_CORNER_ASSETS
    >;
    for (const fid of festivalIds) {
      expect(computeFestivalRoofProfile(fid, 0.5, 0)).toBe(0);
      const h10 = computeFestivalRoofProfile(fid, 0.5, 0.1);
      const h50 = computeFestivalRoofProfile(fid, 0.5, 0.5);
      const h100 = computeFestivalRoofProfile(fid, 0.5, 1.0);
      expect(h10).toBeGreaterThan(0.6);
      expect(h50).toBeGreaterThan(h10);
      expect(h100).toBeGreaterThan(h50);
    }

    // 10% -> 100%: strictly monotonic thickening at center for winter snow and botanical/summer
    const snow10 = computeWinterSnowEnvelope(0.5, 0.1);
    const snow35 = computeWinterSnowEnvelope(0.5, 0.35);
    const snow70 = computeWinterSnowEnvelope(0.5, 0.7);
    const snow100 = computeWinterSnowEnvelope(0.5, 1.0);
    expect(snow35).toBeGreaterThan(snow10);
    expect(snow70).toBeGreaterThan(snow35);
    expect(snow100).toBeGreaterThan(snow70);

    // Summer uses 1D heightfield lush renderer (lotus/mint + ice dew + fireflies) and landing guard is < 0.04
    expect(typeof renderPhysicsSummerLushPile).toBe("function");
    const overlaySrc = NodeFS.readFileSync(
      NodePath.join(HERE, "ComposerSeasonalFrameOverlay.tsx"),
      "utf8",
    );
    expect(overlaySrc).toContain("renderPhysicsSummerLushPile");
    expect(overlaySrc).toContain("targetRatio < 0.04");
    expect(overlaySrc).not.toContain("ratio <= 0.2 && evt.xNorm");
  });

  it("blends dual-track ambient particles on festivals (40% season + 60% festival within <=22 budget) and single-track on base seasons", () => {
    // Non-festival base season -> single track only
    const winterOnly = resolveAmbientParticleTracks("snow", "snow", null);
    expect(winterOnly.isDualTrack).toBe(false);
    expect(winterOnly.primaryKind).toBe("snow");
    expect(winterOnly.secondaryKind).toBeNull();
    expect(allocateDualTrackCounts(18, winterOnly)).toEqual({ primary: 18, secondary: 0 });

    // Distinct festival + season -> dual-track ~60% festival + ~40% season within <= MAX_AMBIENT_PARTICLES
    const midAutumn = resolveAmbientParticleTracks("maple-leaves", "osmanthus", "mid-autumn");
    expect(midAutumn.isDualTrack).toBe(true);
    expect(midAutumn.primaryKind).toBe("osmanthus");
    expect(midAutumn.secondaryKind).toBe("maple-leaves");
    const midCounts = allocateDualTrackCounts(MAX_AMBIENT_PARTICLES, midAutumn);
    expect(midCounts.primary + midCounts.secondary).toBe(MAX_AMBIENT_PARTICLES);
    expect(midCounts.primary).toBeGreaterThan(midCounts.secondary);
    expect(midCounts.secondary).toBeGreaterThanOrEqual(8);

    // Winter + Christmas (same base particle "snow") -> bespoke warm gold/holly sparkles + snow dual-track
    const xmas = resolveAmbientParticleTracks("snow", "snow", "christmas");
    expect(xmas.isDualTrack).toBe(true);
    expect(xmas.primaryKind).toBe("christmas-sparkles");
    expect(xmas.secondaryKind).toBe("snow");

    // Qingming -> solemn celadon willow-rain + qingming-mist (zero pink sakura, zero red)
    const qingming = resolveAmbientParticleTracks("sakura", "willow-rain", "qingming");
    expect(qingming.isDualTrack).toBe(true);
    expect(qingming.primaryKind).toBe("willow-rain");
    expect(qingming.secondaryKind).toBe("qingming-mist");
    expect(qingming.secondaryKind).not.toBe("sakura");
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

  it("registers all 34 frame asset IDs (13 base + 21 festival corners) and 16 prop assets in seasonalAssetManifest", () => {
    expect(ALL_SEASONAL_FRAME_ASSET_IDS).toHaveLength(34);
    for (const id of ALL_SEASONAL_FRAME_ASSET_IDS) {
      expect(SEASONAL_FRAME_ASSETS[id]).toContain(`/assets/frames/${id}.webp`);
    }

    // All 12 festivals map to bespoke TR + BL corner asset pairs
    const festivalIds = Object.keys(FESTIVAL_FRAME_CORNER_ASSETS);
    expect(festivalIds).toHaveLength(12);
    for (const fid of festivalIds) {
      const pair = FESTIVAL_FRAME_CORNER_ASSETS[fid as keyof typeof FESTIVAL_FRAME_CORNER_ASSETS];
      expect(SEASONAL_FRAME_ASSETS[pair.tr]).toContain(`${pair.tr}.webp`);
      expect(SEASONAL_FRAME_ASSETS[pair.bl]).toContain(`${pair.bl}.webp`);
      expect(pair.tr).not.toBe(pair.bl);
    }

    expect(ALL_SEASONAL_PROP_KINDS).toHaveLength(16);
    for (const kind of ALL_SEASONAL_PROP_KINDS) {
      expect(SEASONAL_PROP_ASSETS[kind]).toContain(`/assets/props/${kind}.webp`);
      const filePath = NodePath.join(HERE, "assets", "props", `${kind}.webp`);
      expect(NodeFS.existsSync(filePath)).toBe(true);
      expect(NodeFS.statSync(filePath).size).toBeGreaterThan(1_000);
    }
  });

  it("dispatches festival roof/rim themes and landing deposition by festivalId FIRST (fixing Mid-Autumn & southern hemisphere)", () => {
    expect(resolveRoofVisualThemeId("autumn-leaves", "mid-autumn")).toBe("mid-autumn");
    expect(resolveRoofVisualThemeId("summer-dew", "christmas")).toBe("christmas");
    expect(resolveRoofVisualThemeId("autumn-leaves", null)).toBe("autumn-leaves");

    // Southern-hemisphere Christmas (season=summer -> summer-dew, festival=christmas): festivalId matches!
    expect(
      doesRoofLandingMatchTarget(
        { xNorm: 0.4, weight: 0.2, kind: "summer-dew", festivalId: "christmas" },
        "summer-dew",
        "christmas",
      ),
    ).toBe(true);
    expect(
      doesRoofLandingMatchTarget(
        { xNorm: 0.4, weight: 0.2, kind: "autumn-leaves", festivalId: "mid-autumn" },
        "sakura-petals",
        "mid-autumn",
      ),
    ).toBe(true);
    expect(
      doesRoofLandingMatchTarget(
        { xNorm: 0.4, weight: 0.2, kind: "winter-snow", festivalId: null },
        "winter-snow",
        null,
      ),
    ).toBe(true);
    expect(
      doesRoofLandingMatchTarget(
        { xNorm: 0.4, weight: 0.2, kind: "winter-snow", festivalId: null },
        "winter-snow",
        "christmas",
      ),
    ).toBe(false);

    try {
      // Mid-Autumn must render bespoke osmanthus corners and ZERO autumn maple corners
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "festival:mid-autumn" });
      const midAutumnHtml = renderToStaticMarkup(createElement(ComposerSeasonalFrameOverlay));
      expect(midAutumnHtml).toContain('data-pmx-composer-seasonal-theme="mid-autumn"');
      expect(midAutumnHtml).toContain('data-pmx-frame-asset="festival-midautumn-corner-tr"');
      expect(midAutumnHtml).toContain('data-pmx-frame-asset="festival-midautumn-corner-bl"');
      expect(midAutumnHtml).not.toContain('data-pmx-frame-asset="autumn-maple-corner-tr"');
      expect(midAutumnHtml).not.toContain('data-pmx-frame-asset="autumn-maple-corner-bl"');

      // Dual-layer split: layer="roof" renders only roof; layer="frame" renders only inner frame
      const roofOnly = renderToStaticMarkup(
        createElement(ComposerSeasonalFrameOverlay, { layer: "roof" }),
      );
      expect(roofOnly).toContain("data-pmx-composer-seasonal-roof=");
      expect(roofOnly).not.toContain("data-pmx-composer-seasonal-frame=");

      const frameOnly = renderToStaticMarkup(
        createElement(ComposerSeasonalFrameOverlay, { layer: "frame" }),
      );
      expect(frameOnly).not.toContain("data-pmx-composer-seasonal-roof=");
      expect(frameOnly).toContain("data-pmx-composer-seasonal-frame=");

      // Qingming renders solemn celadon corners with zero red hex
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "festival:qingming" });
      const qingmingFrame = renderToStaticMarkup(
        createElement(ComposerSeasonalFrameOverlay, { layer: "frame" }),
      );
      expect(qingmingFrame).toContain('data-pmx-frame-asset="spring-qingming-willow-tr"');
      expect(qingmingFrame).toContain('data-pmx-frame-asset="festival-qingming-corner-bl"');
      expect(qingmingFrame).not.toContain("#ef4444");
      expect(qingmingFrame).not.toContain("239,68,68");

      // ChatComposer splits layer="roof" on outer shell and layer="frame" inside inner card
      const composerSrc = NodeFS.readFileSync(
        NodePath.join(HERE, "../../components/chat/ChatComposer.tsx"),
        "utf8",
      );
      expect(composerSrc).toContain('layer="roof"');
      expect(composerSrc).toContain('layer="frame"');
    } finally {
      updateSeasonalAtmosphereConfig({ previewOverride: null });
    }
  });

  it("tracks active pet registration, propWidthPx, 2800ms burst sync, and pet-owned speech bubble suppression", () => {
    expect(PROP_INTERACTION_BURST_MS).toBe(2_800);
    try {
      updateSeasonalAtmosphereConfig({
        enabled: true,
        previewOverride: "festival:spring-festival",
      });
      registerSeasonalRoofProp({
        propId: "roof:spring-lantern",
        propKind: "spring-lantern",
        anchorXRatio: 0.84,
        propWidthPx: 60,
        stageWidthPx: 640,
        labelZh: "鎏金福字红灯笼",
        labelEn: "Gilded Red Lantern",
      });
      expect(getSeasonalBridgeState().registeredProp?.propWidthPx).toBe(60);
      expect(getSeasonalBridgeState().registeredProp?.stageWidthPx).toBe(640);

      // Without an active pet, user click renders horizontal prop tooltip bubble
      registerActiveComposerMascot(false);
      expect(getSeasonalBridgeState().hasActivePet).toBe(false);
      triggerSeasonalPropInteraction({ actor: "user", action: "click" });
      const noPetHtml = renderToStaticMarkup(createElement(ComposerSeasonalPropStage));
      expect(noPetHtml).toContain('data-pmx-seasonal-bubble="1"');
      expect(noPetHtml).toContain("w-max");
      expect(noPetHtml).toContain("max-w-[230px]");

      // When a pet is active, prop suppresses its own bubble so the pet owns the speech bubble
      registerActiveComposerMascot(true);
      expect(getSeasonalBridgeState().hasActivePet).toBe(true);
      triggerSeasonalPropInteraction({
        actor: "pet",
        petHarnessId: "claude",
        action: "user-summon",
      });
      const withPetHtml = renderToStaticMarkup(createElement(ComposerSeasonalPropStage));
      expect(withPetHtml).not.toContain('data-pmx-seasonal-bubble="1"');
    } finally {
      registerActiveComposerMascot(false);
      registerSeasonalRoofProp(null);
      updateSeasonalAtmosphereConfig({ previewOverride: null });
    }
  });

  it.each(ALL_SEASONAL_PROP_KINDS)(
    "renders HiDPI WebP sprite, bespoke reaction choreography, and animated burst overlay for roof prop %s",
    (propKind) => {
      expect(PROP_REACTION_SPECS[propKind]).toBeDefined();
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
      expect(burstHtml).toContain(
        `data-pmx-seasonal-prop-reaction="${PROP_REACTION_SPECS[propKind].reactionClass}"`,
      );
      expect(burstHtml).toContain("pmx-sprop-burst-particle");
    },
  );

  it("increments greetingCycleSeq monotonically and confirms legacy SeasonalControlPanelDialog has been permanently deleted", () => {
    resetSeasonalGreetingCycle();
    const seenSeqs: number[] = [];
    const unsubscribe = subscribeSeasonalBridge((state) => {
      seenSeqs.push(state.greetingCycleSeq);
    });
    try {
      expect(getSeasonalBridgeState().greetingCycleSeq).toBe(0);
      expect(cycleSeasonalGreeting()).toBe(1);
      expect(cycleSeasonalGreeting()).toBe(2);
      expect(seenSeqs).toEqual([1, 2]);
    } finally {
      unsubscribe();
      resetSeasonalGreetingCycle();
    }

    expect(NodeFS.existsSync(NodePath.join(HERE, "SeasonalControlPanelDialog.tsx"))).toBe(false);
  });

  it("renders winter roof snow with contoured shoulder contact shadow and zero flat protruding fillRect bar", () => {
    const heightfield = new SeasonalHeightfield(180, 3.2);
    heightfield.setBaseProfile((xNorm) => computeSculptedWinterProfile(xNorm, 0.72));

    let clipDepth = 0;
    const unclippedFillRects: Array<readonly [number, number, number, number]> = [];
    const strokes: number[] = [];
    const fakeGrad = { addColorStop: () => {} };
    const fakeCtx = {
      save: () => {},
      restore: () => {
        if (clipDepth > 0) clipDepth -= 1;
      },
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      clip: () => {
        clipDepth += 1;
      },
      fill: () => {},
      stroke: () => {
        strokes.push(clipDepth);
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        if (clipDepth === 0) {
          unclippedFillRects.push([x, y, w, h]);
        }
      },
      createLinearGradient: () => fakeGrad,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
    } as unknown as CanvasRenderingContext2D;

    renderPhysicsSnowRidge(fakeCtx, 620, 30, heightfield, 0.72, true);

    // Every body/grain fillRect must happen strictly inside the contoured snow clip path;
    // zero flat rectangular contact shadow bar may be drawn outside the clip!
    expect(unclippedFillRects).toEqual([]);
    expect(strokes.length).toBeGreaterThanOrEqual(3);
  });

  it("tracks active pet identity in seasonal bridge, adapts quotes immediately on pet switch, and clears stale pet bubbles", () => {
    try {
      updateSeasonalAtmosphereConfig({ enabled: true, previewOverride: "solar-term:xiaoshu" });

      // Standalone without pet -> neutral user prop click message (no catgirl/species markers)
      registerActiveComposerMascot(false, "mascot-switch-test");
      expect(getSeasonalBridgeState().activePetHarnessId).toBeNull();
      const standaloneEvt = triggerSeasonalPropInteraction({ actor: "user", action: "click" });
      expect(standaloneEvt).not.toBeNull();
      expect(standaloneEvt?.resolvedPetId ?? null).toBeNull();
      expect(standaloneEvt?.messageZh).not.toMatch(/本喵|喵呜|小鱼干/);

      // Mount Claude (crab apron girl) -> both pet and user-triggered interactions adapt to Claude
      registerActiveComposerMascot(true, "mascot-switch-test", "claude");
      expect(getSeasonalBridgeState().activePetHarnessId).toBe("claude");
      const claudeEvt = triggerSeasonalPropInteraction({ actor: "user", action: "panel-test" });
      expect(claudeEvt?.resolvedPetId).toBe("claude");
      expect(claudeEvt?.messageZh).not.toMatch(/本喵|喵呜|小鱼干|尾巴/);
      expect(claudeEvt?.messageEn.length).toBeGreaterThan(5);
      expect(claudeEvt?.actionLabelZh.length).toBeGreaterThan(1);

      // Immediately switch to GLM (fox-girl maid, non-cat with fluffy fox tail) -> activePetHarnessId and quote adapt immediately
      registerActiveComposerMascot(true, "mascot-switch-test", "glm");
      expect(getSeasonalBridgeState().activePetHarnessId).toBe("glm");
      const glmEvt = triggerSeasonalPropInteraction({ actor: "pet", action: "manual-play" });
      expect(glmEvt?.resolvedPetId).toBe("glm");
      expect(glmEvt?.messageZh).not.toMatch(/本喵|喵呜|猫耳|小鱼干/);
      expect(glmEvt?.messageZh).not.toBe(claudeEvt?.messageZh);

      // Switch to DeepSeek (whale maid, no tail / no cat) -> distinct quote, zero cat/tail markers
      registerActiveComposerMascot(true, "mascot-switch-test", "dsh");
      expect(getSeasonalBridgeState().activePetHarnessId).toBe("dsh");
      const dsEvt = triggerSeasonalPropInteraction({ actor: "pet", action: "autonomous-play" });
      expect(dsEvt?.resolvedPetId).toBe("deepseek");
      expect(dsEvt?.messageZh).not.toMatch(/本喵|喵呜|小鱼干|尾巴/);
      expect(dsEvt?.messageZh).not.toBe(glmEvt?.messageZh);

      // Structural guard: ComposerMascotRoofStage clears stale bubbles/timers on pet or scene switch
      const mascotSrc = NodeFS.readFileSync(
        NodePath.join(HERE, "../../components/chat/ComposerMascotRoofStage.tsx"),
        "utf8",
      );
      expect(mascotSrc).toContain(
        "registerActiveComposerMascot(canOwnSeasonalBubble, mascotInstanceKey, activeHarnessId)",
      );
      expect(mascotSrc).not.toContain("BASE_SEASON_ACTION_LABELS_ZH");
      expect(mascotSrc).toContain("activeHarnessIdRef");
    } finally {
      registerActiveComposerMascot(false, "mascot-switch-test");
      updateSeasonalAtmosphereConfig({ previewOverride: null });
    }
  });
});
