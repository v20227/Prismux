// @effect-diagnostics-next-line nodeBuiltinImport:off -- unit test asserts overlay deletion & source invariants
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- unit test resolves sibling source paths
import * as NodePath from "node:path";
import { GTProvider, initializeGT } from "gt-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  getMascotRenderSpec,
  MASCOT_ATLAS_FRAME_PX,
  MASCOT_ATLAS_ROWS,
  MASCOT_SEASONAL_ATLAS_ROWS,
} from "./composerMascotFsm";
import type { MascotCatalogEntry } from "./composerMascotHarness";
import {
  buildMascotAtlasRequestPath,
  ComposerMascotQuickMenu,
  drawMascotCanvasFrame,
  resolveMascotCanvasDrawPlan,
  resolveWalkFacingDirection,
  shouldLazyLoadSeasonalAtlas,
  type MascotCanvasContextLike,
} from "./ComposerMascotRoofStage";

const ALL_12_CATALOG_ENTRIES: ReadonlyArray<MascotCatalogEntry> = [
  {
    harnessId: "claude",
    displayName: "Claude",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#D97757",
  },
  {
    harnessId: "gemini",
    displayName: "Gemini",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#5B8CFF",
  },
  {
    harnessId: "gpt",
    displayName: "GPT",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#10A37F",
  },
  {
    harnessId: "deepseek",
    displayName: "DeepSeek",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#3B82F6",
  },
  {
    harnessId: "glm",
    displayName: "GLM",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#06B6D4",
  },
  {
    harnessId: "qwen",
    displayName: "Qwen",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#22C55E",
  },
  {
    harnessId: "grok",
    displayName: "Grok",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#F97316",
  },
  {
    harnessId: "minimax",
    displayName: "MiniMax",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#F43F5E",
  },
  {
    harnessId: "kimi",
    displayName: "Kimi",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#6366F1",
  },
  {
    harnessId: "hunyuan",
    displayName: "Hunyuan",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#0EA5E9",
  },
  {
    harnessId: "muse",
    displayName: "Muse",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#3B82F6",
  },
  {
    harnessId: "mimo",
    displayName: "MiMo",
    status: "ready",
    hasAtlas: true,
    hasSeasonalAtlas: true,
    accentColor: "#FF6900",
  },
];

describe("ComposerMascotRoofStage native seasonal pixel engine", () => {
  it("permanently deletes PetSeasonalAccessoryOverlay and contains zero DOM overlay references", () => {
    const overlayPath = NodePath.resolve(
      import.meta.dirname,
      "..",
      "..",
      "prismux",
      "seasonal",
      "PetSeasonalAccessoryOverlay.tsx",
    );
    expect(NodeFS.existsSync(overlayPath)).toBe(false);

    const stageSource = NodeFS.readFileSync(
      NodePath.resolve(import.meta.dirname, "ComposerMascotRoofStage.tsx"),
      "utf8",
    );
    expect(stageSource).not.toContain("PetSeasonalAccessoryOverlay");
    expect(stageSource).not.toContain("data-pmx-pet-accessory");
  });

  it("lazy-loads pack=seasonal atlas strictly when stage, seasonal toggle, snapshot, and hasSeasonalAtlas are all true", () => {
    const entryWithSeasonal = ALL_12_CATALOG_ENTRIES[8]!; // kimi
    const entryWithoutSeasonal: MascotCatalogEntry = {
      ...entryWithSeasonal,
      hasSeasonalAtlas: false,
    };

    expect(
      shouldLazyLoadSeasonalAtlas({
        stageEnabled: true,
        seasonalInteractionEnabled: true,
        seasonalActive: true,
        entry: entryWithSeasonal,
      }),
    ).toBe(true);

    expect(
      shouldLazyLoadSeasonalAtlas({
        stageEnabled: false,
        seasonalInteractionEnabled: true,
        seasonalActive: true,
        entry: entryWithSeasonal,
      }),
    ).toBe(false);

    expect(
      shouldLazyLoadSeasonalAtlas({
        stageEnabled: true,
        seasonalInteractionEnabled: false,
        seasonalActive: true,
        entry: entryWithSeasonal,
      }),
    ).toBe(false);

    expect(
      shouldLazyLoadSeasonalAtlas({
        stageEnabled: true,
        seasonalInteractionEnabled: true,
        seasonalActive: false,
        entry: entryWithSeasonal,
      }),
    ).toBe(false);

    expect(
      shouldLazyLoadSeasonalAtlas({
        stageEnabled: true,
        seasonalInteractionEnabled: true,
        seasonalActive: true,
        entry: entryWithoutSeasonal,
      }),
    ).toBe(false);

    expect(buildMascotAtlasRequestPath("kimi")).toBe(
      "/v1/plugins/runtime/composer-mascots/atlas?harnessId=kimi",
    );
    expect(buildMascotAtlasRequestPath("kimi", "seasonal")).toBe(
      "/v1/plugins/runtime/composer-mascots/atlas?harnessId=kimi&pack=seasonal",
    );
  });

  it("mirrors walking/seasonal_play frames horizontally with ctx.scale(-1, 1) when moving left and falls back to base celebrate row while seasonal atlas is loading", () => {
    expect(resolveWalkFacingDirection(0.14, 0.75)).toBe("right");
    expect(resolveWalkFacingDirection(0.75, 0.14)).toBe("left");

    const baseImage = {
      tag: "base",
      naturalWidth: 480,
      naturalHeight: 720,
    } as unknown as HTMLImageElement;
    const seasonalImage = {
      tag: "seasonal",
      naturalWidth: 480,
      naturalHeight: 1360,
    } as unknown as HTMLImageElement;
    const legacy4ColImage = {
      tag: "legacy-base",
      naturalWidth: 320,
      naturalHeight: 720,
    } as unknown as HTMLImageElement;

    const createSpyCtx = () => {
      const calls: Array<readonly [string, ...unknown[]]> = [];
      const ctx: MascotCanvasContextLike = {
        imageSmoothingEnabled: true,
        save: () => calls.push(["save"]),
        restore: () => calls.push(["restore"]),
        setTransform: (...args) => calls.push(["setTransform", ...args]),
        clearRect: (...args) => calls.push(["clearRect", ...args]),
        translate: (...args) => calls.push(["translate", ...args]),
        scale: (...args) => calls.push(["scale", ...args]),
        drawImage: (...args) => calls.push(["drawImage", ...args]),
      };
      return { ctx, calls };
    };

    // 1. Walking left uses Row 0 of seasonal atlas and flips horizontally via ctx.scale(-1, 1).
    const walkSpec = getMascotRenderSpec("walking", "peek-first", false, {
      hasSeasonalAtlas: true,
      seasonalRow: MASCOT_SEASONAL_ATLAS_ROWS["festival:christmas"],
    });
    const walkLeftPlan = resolveMascotCanvasDrawPlan({
      baseImage,
      seasonalImage,
      renderSpec: walkSpec,
      fsmState: "walking",
      facingDirection: "left",
    });
    expect(walkLeftPlan.image).toBe(seasonalImage);
    expect(walkLeftPlan.row).toBe(0);
    expect(walkLeftPlan.frameCount).toBe(6);
    expect(walkLeftPlan.flipHorizontal).toBe(true);
    expect(walkLeftPlan.usedFallback).toBe(false);

    const leftSpy = createSpyCtx();
    drawMascotCanvasFrame(leftSpy.ctx, walkLeftPlan, 2);
    expect(leftSpy.calls).toContainEqual(["translate", MASCOT_ATLAS_FRAME_PX, 0]);
    expect(leftSpy.calls).toContainEqual(["scale", -1, 1]);
    expect(leftSpy.calls).toContainEqual([
      "drawImage",
      seasonalImage,
      2 * MASCOT_ATLAS_FRAME_PX,
      0,
      MASCOT_ATLAS_FRAME_PX,
      MASCOT_ATLAS_FRAME_PX,
      0,
      0,
      MASCOT_ATLAS_FRAME_PX,
      MASCOT_ATLAS_FRAME_PX,
    ]);

    // 2. Walking right draws Row 0 without horizontal flip.
    const walkRightPlan = resolveMascotCanvasDrawPlan({
      baseImage,
      seasonalImage,
      renderSpec: walkSpec,
      fsmState: "walking",
      facingDirection: "right",
    });
    const rightSpy = createSpyCtx();
    drawMascotCanvasFrame(rightSpy.ctx, walkRightPlan, 1);
    expect(rightSpy.calls.some(([name]) => name === "scale")).toBe(false);

    // 3. Seasonal play for Christmas draws Row 16 of seasonal atlas.
    const christmasSpec = getMascotRenderSpec("seasonal_play", "peek-first", false, {
      hasSeasonalAtlas: true,
      seasonalRow: MASCOT_SEASONAL_ATLAS_ROWS["festival:christmas"],
    });
    const playPlan = resolveMascotCanvasDrawPlan({
      baseImage,
      seasonalImage,
      renderSpec: christmasSpec,
      fsmState: "seasonal_play",
      facingDirection: "right",
    });
    expect(playPlan.image).toBe(seasonalImage);
    expect(playPlan.row).toBe(16);
    expect(playPlan.usedFallback).toBe(false);

    const playSpy = createSpyCtx();
    drawMascotCanvasFrame(playSpy.ctx, playPlan, 3);
    expect(playSpy.calls).toContainEqual([
      "drawImage",
      seasonalImage,
      3 * MASCOT_ATLAS_FRAME_PX,
      16 * MASCOT_ATLAS_FRAME_PX,
      MASCOT_ATLAS_FRAME_PX,
      MASCOT_ATLAS_FRAME_PX,
      0,
      0,
      MASCOT_ATLAS_FRAME_PX,
      MASCOT_ATLAS_FRAME_PX,
    ]);

    // 4. Fallback when seasonal atlas hasn't loaded yet: smoothly draws base celebrate Row 4.
    const fallbackPlan = resolveMascotCanvasDrawPlan({
      baseImage,
      seasonalImage: null,
      renderSpec: christmasSpec,
      fsmState: "seasonal_play",
      facingDirection: "right",
    });
    expect(fallbackPlan.image).toBe(baseImage);
    expect(fallbackPlan.row).toBe(MASCOT_ATLAS_ROWS.celebrate);
    expect(fallbackPlan.frameCount).toBe(6);
    expect(fallbackPlan.usedFallback).toBe(true);

    // 5. Legacy 4-frame (320px wide) atlas compatibility: derives frameCount=4 and wraps col safely.
    const idleSpec = getMascotRenderSpec("idle", "full", false);
    const legacyPlan = resolveMascotCanvasDrawPlan({
      baseImage: legacy4ColImage,
      seasonalImage: null,
      renderSpec: idleSpec,
      fsmState: "idle",
      facingDirection: "right",
    });
    expect(legacyPlan.frameCount).toBe(4);
    const legacySpy = createSpyCtx();
    drawMascotCanvasFrame(legacySpy.ctx, legacyPlan, 5);
    expect(legacySpy.calls).toContainEqual([
      "drawImage",
      legacy4ColImage,
      1 * MASCOT_ATLAS_FRAME_PX,
      0,
      MASCOT_ATLAS_FRAME_PX,
      MASCOT_ATLAS_FRAME_PX,
      0,
      0,
      MASCOT_ATLAS_FRAME_PX,
      MASCOT_ATLAS_FRAME_PX,
    ]);
  });

  it("renders all 12 AI model companions cleanly in the compact scrollable 3-column quick menu (no Pi)", () => {
    initializeGT({ defaultLocale: "zh", locales: ["en", "zh"] });
    const html = renderToStaticMarkup(
      createElement(
        GTProvider,
        { locale: "zh", translations: {} },
        createElement(ComposerMascotQuickMenu, {
          isZh: true,
          menuAlignClass: "left-0",
          activeHarnessId: "kimi",
          activeHarnessLabel: "Kimi",
          detectedHarnessLabel: "Kimi",
          isMascotOverridden: false,
          targetAccentColor: "#6366F1",
          catalog: ALL_12_CATALOG_ENTRIES,
          config: {
            enabled: true,
            mode: "peek-first",
            sizePx: 64,
            positionXRatio: 0.14,
            overrideHarnessId: null,
            seasonalInteractionEnabled: true,
          },
          seasonalActive: true,
          seasonalBadgeZh: "圣诞夜",
          seasonalBadgeEn: "Christmas",
          seasonalPropNameZh: "星光发光圣诞树",
          seasonalPropNameEn: "Glowing Christmas Tree",
          registeredProp: {
            propId: "roof:christmas-tree",
            propKind: "christmas-tree",
            anchorXRatio: 0.84,
            labelZh: "星光发光圣诞树",
            labelEn: "Glowing Christmas Tree",
          },
          onSelectAuto: vi.fn(),
          onSelectMascot: vi.fn(),
          onSelectMode: vi.fn(),
          onSelectSize: vi.fn(),
          onToggleSeasonal: vi.fn(),
          onPlayWithSeasonalProp: vi.fn(),
          onResetSpot: vi.fn(),
          onRest: vi.fn(),
        }),
      ),
    );

    expect(html).toContain("12 款模型");
    expect(html).toContain('data-composer-mascot-picker-grid="true"');
    expect(html).toContain("grid-cols-3");
    expect(html).toContain("max-h-[164px]");
    expect(html).toContain("overflow-y-auto");
    expect(html).toContain("w-[300px]");
    for (const entry of ALL_12_CATALOG_ENTRIES) {
      expect(html).toContain(`aria-label="${entry.displayName}"`);
    }
    expect(html).not.toContain('aria-label="Pi"');
    expect(html).toContain("派去玩「星光发光圣诞树」");
  });
});
