import type { FestivalId, SeasonId, SeasonalSceneSnapshot } from "@prismux/appearance";

export type MascotFsmState =
  | "idle"
  | "typing"
  | "working"
  | "waiting"
  | "celebrate"
  | "error"
  | "sleep"
  | "pet"
  | "walking"
  | "seasonal_play";

export type MascotAtlasPack = "base" | "seasonal";

export type MascotDisplayMode = "peek-first" | "full";

export type MascotPosture = "peek" | "stand" | "sleep";

export interface MascotFsmInputs {
  readonly isWorking: boolean;
  readonly isWaiting: boolean;
  readonly isTyping: boolean;
  readonly isSleeping: boolean;
  readonly petActive: boolean;
  readonly celebrateActive: boolean;
  readonly errorActive: boolean;
  readonly walkingActive?: boolean;
  readonly seasonalPlayActive?: boolean;
}

export interface MascotRenderSpec {
  readonly state: MascotFsmState;
  readonly atlasPack: MascotAtlasPack;
  readonly row: number;
  readonly frameCount: number;
  readonly fps: number;
  readonly posture: MascotPosture;
  readonly showTypingDots: boolean;
  readonly showSleepZzz: boolean;
}

export interface MascotRenderSpecOptions {
  /** Whether the active mascot's native 17-row seasonal pixel atlas is loaded and ready. */
  readonly hasSeasonalAtlas?: boolean;
  /** Native seasonal activity row (`1..16`), typically from `resolveSeasonalAtlasActivityRow`. */
  readonly seasonalRow?: number | null;
  /** Optional explicit columns per row override (e.g. 4 for legacy 320px sheets, 6 for v2.1 480px sheets). */
  readonly cols?: number;
  /** Alias for `cols` when caller passes resolved frame count directly. */
  readonly frameCount?: number;
}

/**
 * Standard 6-col x 9-row (480x720, 80x80 per frame; backward-compatible with 4-col 320x720) base atlas row layout.
 */
export const MASCOT_ATLAS_ROWS = {
  idleStand: 0,
  typingStand: 1,
  working: 2,
  waiting: 3,
  celebrate: 4,
  error: 5,
  sleep: 6,
  peek: 7,
  pet: 8,
} as const;

/**
 * Standard 6-col x 17-row (480x1360, 80x80 per frame; backward-compatible with 4-col 320x1360) native seasonal atlas row layout.
 * Mirrors `seasonalAtlasSpec.rowsByActivity` in `plugin-composer-mascots` schema v2.1.0.
 */
export const MASCOT_SEASONAL_ATLAS_ROWS = {
  walk: 0,
  "season:spring": 1,
  "season:summer": 2,
  "season:autumn": 3,
  "season:winter": 4,
  "festival:spring-festival": 5,
  "festival:lantern-festival": 6,
  "festival:qingming": 7,
  "festival:dragon-boat": 8,
  "festival:qixi": 9,
  "festival:mid-autumn": 10,
  "festival:double-ninth": 11,
  "festival:new-year": 12,
  "festival:valentines": 13,
  "festival:easter": 14,
  "festival:halloween": 15,
  "festival:christmas": 16,
} as const;

export type MascotSeasonalAtlasActivityKey = keyof typeof MASCOT_SEASONAL_ATLAS_ROWS;
export const MASCOT_SEASONAL_ATLAS_ROW_COUNT = 17;

export const MASCOT_ATLAS_COLUMNS = 6;
export const MASCOT_ATLAS_FRAME_PX = 80;
export const MASCOT_SLEEP_IDLE_MS = 5 * 60 * 1000;
export const MASCOT_TYPING_SETTLE_MS = 2_400;
export const MASCOT_PET_DURATION_MS = 2_200;
export const MASCOT_CELEBRATE_DURATION_MS = 3_200;
export const MASCOT_ERROR_DURATION_MS = 4_500;
export const MASCOT_HARNESS_BADGE_MS = 2_000;
export const MASCOT_SEASONAL_WALK_MS = 680;
export const MASCOT_SEASONAL_PLAY_MS = 2_800;
export const MASCOT_SEASONAL_IDLE_SHOWCASE_MS = 4_200;

export const MASCOT_MIN_POSITION_RATIO = 0.04;
export const MASCOT_MAX_POSITION_RATIO = 0.84;
export const MASCOT_DEFAULT_POSITION_RATIO = 0.14;

export function clampMascotPositionRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return MASCOT_DEFAULT_POSITION_RATIO;
  return Math.min(MASCOT_MAX_POSITION_RATIO, Math.max(MASCOT_MIN_POSITION_RATIO, ratio));
}

export interface MascotPropVisitBoundsInput {
  readonly propAnchorXRatio: number;
  readonly propWidthPx?: number | undefined;
  readonly stageWidthPx?: number | undefined;
  readonly mascotSizePx: number;
  readonly gapPx?: number | undefined;
}

/**
 * Computes the mascot's left-anchored X ratio so its right edge meets the prop's exact
 * left edge (derived from real stage width & prop width) with zero overlap or clipping.
 */
export function computeMascotPropVisitRatio(input: MascotPropVisitBoundsInput): number {
  const stageW =
    typeof input.stageWidthPx === "number" &&
    Number.isFinite(input.stageWidthPx) &&
    input.stageWidthPx > 0
      ? Math.max(240, input.stageWidthPx)
      : 640;
  const propW =
    typeof input.propWidthPx === "number" &&
    Number.isFinite(input.propWidthPx) &&
    input.propWidthPx > 0
      ? Math.max(24, input.propWidthPx)
      : 60;
  const mascotW = Math.max(32, input.mascotSizePx);
  const gap =
    typeof input.gapPx === "number" && Number.isFinite(input.gapPx) ? Math.max(0, input.gapPx) : 2;

  const propCenterPx = input.propAnchorXRatio * stageW;
  const propLeftPx = propCenterPx - propW / 2;
  const propRightPx = propCenterPx + propW / 2;
  const minLeftPx = MASCOT_MIN_POSITION_RATIO * stageW;
  const maxLeftPx = Math.min(
    MASCOT_MAX_POSITION_RATIO * stageW,
    Math.max(minLeftPx, stageW - mascotW - 4),
  );

  const leftSidePetLeftPx = propLeftPx - mascotW - gap;
  if (leftSidePetLeftPx >= minLeftPx) {
    return clampMascotPositionRatio(leftSidePetLeftPx / stageW);
  }
  const rightSidePetLeftPx = Math.min(maxLeftPx, propRightPx + gap);
  return clampMascotPositionRatio(rightSidePetLeftPx / stageW);
}

export interface SeasonalAtlasSnapshotInput {
  readonly active?: boolean;
  readonly festival?: { readonly id: FestivalId } | null;
  readonly season?: { readonly id: SeasonId } | null;
}

/**
 * Resolves the native 17-row seasonal atlas row (`1..16`) for the active festival or season.
 * Active festivals take precedence over base seasons; returns `null` when seasonal mode is inactive.
 */
export function resolveSeasonalAtlasActivityRow(
  snapshot:
    | SeasonalAtlasSnapshotInput
    | Pick<SeasonalSceneSnapshot, "active" | "festival" | "season">
    | null
    | undefined,
): number | null {
  if (!snapshot || snapshot.active === false) {
    return null;
  }
  if (snapshot.festival?.id) {
    const festivalKey = `festival:${snapshot.festival.id}` as const;
    if (Object.prototype.hasOwnProperty.call(MASCOT_SEASONAL_ATLAS_ROWS, festivalKey)) {
      return MASCOT_SEASONAL_ATLAS_ROWS[festivalKey];
    }
  }
  if (snapshot.season?.id) {
    const seasonKey = `season:${snapshot.season.id}` as const;
    if (Object.prototype.hasOwnProperty.call(MASCOT_SEASONAL_ATLAS_ROWS, seasonKey)) {
      return MASCOT_SEASONAL_ATLAS_ROWS[seasonKey];
    }
  }
  return null;
}

/**
 * Pure priority state machine for the Composer pixel mascot.
 *
 * Priority: pet > error > waiting > working > celebrate > walking > seasonal_play > typing > sleep > idle.
 */
export function deriveMascotFsmState(inputs: MascotFsmInputs): MascotFsmState {
  if (inputs.petActive) return "pet";
  if (inputs.errorActive) return "error";
  if (inputs.isWaiting) return "waiting";
  if (inputs.isWorking) return "working";
  if (inputs.celebrateActive) return "celebrate";
  if (inputs.walkingActive) return "walking";
  if (inputs.seasonalPlayActive) return "seasonal_play";
  if (inputs.isTyping) return "typing";
  if (inputs.isSleeping) return "sleep";
  return "idle";
}

/**
 * Derives valid column count per row from an atlas image's natural width so both
 * 6-frame v2.1 sheets (480px) and legacy 4-frame sheets (320px) play without out-of-bounds blits.
 */
export function resolveMascotAtlasColumns(
  imageNaturalWidth: number | null | undefined,
  fallbackCols: number = MASCOT_ATLAS_COLUMNS,
): number {
  if (
    typeof imageNaturalWidth === "number" &&
    Number.isFinite(imageNaturalWidth) &&
    imageNaturalWidth >= MASCOT_ATLAS_FRAME_PX
  ) {
    return Math.max(1, Math.floor(imageNaturalWidth / MASCOT_ATLAS_FRAME_PX));
  }
  const safeFallback =
    typeof fallbackCols === "number" && Number.isFinite(fallbackCols) && fallbackCols >= 1
      ? Math.floor(fallbackCols)
      : MASCOT_ATLAS_COLUMNS;
  return Math.max(1, safeFallback);
}

/**
 * Maps FSM state and display mode into atlas pack, atlas row, discrete FPS, and roof posture.
 * `sleep` and `reducedMotion` strictly return `fps: 0` so no animation timers run.
 * When `walking` or `seasonal_play` is active before the native seasonal atlas finishes loading,
 * smoothly falls back to the base atlas `celebrate` row so rendering never blanks or crashes.
 */
export function getMascotRenderSpec(
  state: MascotFsmState,
  mode: MascotDisplayMode,
  reducedMotion: boolean,
  options?: MascotRenderSpecOptions,
): MascotRenderSpec {
  const peekFirst = mode === "peek-first";
  const seasonalReady = options?.hasSeasonalAtlas === true;
  const colsCandidate = options?.frameCount ?? options?.cols;
  const frameCount =
    typeof colsCandidate === "number" && Number.isFinite(colsCandidate) && colsCandidate >= 1
      ? Math.floor(colsCandidate)
      : MASCOT_ATLAS_COLUMNS;

  switch (state) {
    case "idle":
      return {
        state,
        atlasPack: "base",
        row: peekFirst ? MASCOT_ATLAS_ROWS.peek : MASCOT_ATLAS_ROWS.idleStand,
        frameCount,
        fps: reducedMotion ? 0 : 3.4,
        posture: peekFirst ? "peek" : "stand",
        showTypingDots: false,
        showSleepZzz: false,
      };
    case "typing":
      return {
        state,
        atlasPack: "base",
        row: peekFirst ? MASCOT_ATLAS_ROWS.peek : MASCOT_ATLAS_ROWS.typingStand,
        frameCount,
        fps: reducedMotion ? 0 : 4.5,
        posture: peekFirst ? "peek" : "stand",
        showTypingDots: true,
        showSleepZzz: false,
      };
    case "working":
      return {
        state,
        atlasPack: "base",
        row: MASCOT_ATLAS_ROWS.working,
        frameCount,
        fps: reducedMotion ? 0 : 7.2,
        posture: "stand",
        showTypingDots: false,
        showSleepZzz: false,
      };
    case "waiting":
      return {
        state,
        atlasPack: "base",
        row: MASCOT_ATLAS_ROWS.waiting,
        frameCount,
        fps: reducedMotion ? 0 : 4.2,
        posture: "stand",
        showTypingDots: false,
        showSleepZzz: false,
      };
    case "celebrate":
      return {
        state,
        atlasPack: "base",
        row: MASCOT_ATLAS_ROWS.celebrate,
        frameCount,
        fps: reducedMotion ? 0 : 7.2,
        posture: "stand",
        showTypingDots: false,
        showSleepZzz: false,
      };
    case "error":
      return {
        state,
        atlasPack: "base",
        row: MASCOT_ATLAS_ROWS.error,
        frameCount,
        fps: reducedMotion ? 0 : 5.5,
        posture: "stand",
        showTypingDots: false,
        showSleepZzz: false,
      };
    case "sleep":
      return {
        state,
        atlasPack: "base",
        row: MASCOT_ATLAS_ROWS.sleep,
        frameCount,
        fps: 0,
        posture: "sleep",
        showTypingDots: false,
        showSleepZzz: true,
      };
    case "pet":
      return {
        state,
        atlasPack: "base",
        row: MASCOT_ATLAS_ROWS.pet,
        frameCount,
        fps: reducedMotion ? 0 : 6.5,
        posture: "stand",
        showTypingDots: false,
        showSleepZzz: false,
      };
    case "walking":
      if (seasonalReady) {
        return {
          state,
          atlasPack: "seasonal",
          row: MASCOT_SEASONAL_ATLAS_ROWS.walk,
          frameCount,
          fps: reducedMotion ? 0 : 8.5,
          posture: "stand",
          showTypingDots: false,
          showSleepZzz: false,
        };
      }
      return {
        state,
        atlasPack: "base",
        row: MASCOT_ATLAS_ROWS.celebrate,
        frameCount,
        fps: reducedMotion ? 0 : 7.2,
        posture: "stand",
        showTypingDots: false,
        showSleepZzz: false,
      };
    case "seasonal_play": {
      const candidateRow = options?.seasonalRow;
      if (
        seasonalReady &&
        typeof candidateRow === "number" &&
        Number.isInteger(candidateRow) &&
        candidateRow >= 1 &&
        candidateRow < MASCOT_SEASONAL_ATLAS_ROW_COUNT
      ) {
        return {
          state,
          atlasPack: "seasonal",
          row: candidateRow,
          frameCount,
          fps: reducedMotion ? 0 : 6.2,
          posture: "stand",
          showTypingDots: false,
          showSleepZzz: false,
        };
      }
      return {
        state,
        atlasPack: "base",
        row: MASCOT_ATLAS_ROWS.celebrate,
        frameCount,
        fps: reducedMotion ? 0 : 7.2,
        posture: "stand",
        showTypingDots: false,
        showSleepZzz: false,
      };
    }
  }
}

export function shouldSuspendMascotAnimation(input: {
  readonly documentHidden: boolean;
  readonly windowFocused: boolean;
  readonly reducedMotion: boolean;
  readonly hasTopDrawerOverlap: boolean;
  readonly fps: number;
}): boolean {
  return (
    input.documentHidden ||
    !input.windowFocused ||
    input.reducedMotion ||
    input.hasTopDrawerOverlap ||
    input.fps <= 0
  );
}

/**
 * Unfocused visible split panes set `backgroundThread=true` only to scope keyboard shortcuts;
 * keep their roof mascots visible while still hiding off-screen or non-split background surfaces.
 */
export function shouldHideComposerMascot(input: {
  readonly hiddenThread: boolean;
  readonly backgroundThread: boolean;
  readonly isComposerCollapsedMobile: boolean;
  readonly inVisibleSplitPane: boolean;
}): boolean {
  if (input.hiddenThread || input.isComposerCollapsedMobile) {
    return true;
  }
  return input.backgroundThread && !input.inVisibleSplitPane;
}
