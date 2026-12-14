/**
 * Standardized Prismux Seasonal & Festival Scene Bridge:
 * Tracks live seasonal snapshots, context buildup compaction drops, and pet-prop interactions.
 */

import {
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  normalizeSeasonalAtmosphereConfig,
  resolveSeasonalSnapshot,
  type PetAccessoryKind,
  type SeasonalAtmosphereConfig,
  type SeasonalPropKind,
  type SeasonalSceneSnapshot,
} from "@prismux/appearance";

export type SeasonalInteractionActor = "user" | "pet";

export interface SeasonalPropRegistration {
  readonly propId: string;
  readonly propKind: SeasonalPropKind;
  readonly anchorXRatio: number;
  /** Rendered prop hitbox width in CSS px (defaults to 60). */
  readonly propWidthPx?: number;
  /** Measured roof stage width in CSS px when known. */
  readonly stageWidthPx?: number;
  readonly labelZh: string;
  readonly labelEn: string;
}

export interface SeasonalInteractionEvent {
  readonly seq: number;
  readonly timestampMs: number;
  readonly propId: string;
  readonly propKind: SeasonalPropKind;
  readonly actor: SeasonalInteractionActor;
  readonly petHarnessId?: string | null;
  readonly action: string;
  readonly messageZh: string;
}

export interface SeasonalContextBuildupState {
  /** Active thread context fill ratio [0..1] (0 when unknown or empty). */
  readonly ratio: number;
  /** Raw percentage [0..100] or null if unavailable. */
  readonly contextPercent: number | null;
  /** Increments whenever context drops sharply (compaction/reset) to play shake-off animation. */
  readonly compactionSeq: number;
  /** Ratio captured immediately before the last compaction drop, for falling snow/leaf burst. */
  readonly lastDropDelta: number;
}

export interface ActiveSeasonalBridgeState {
  readonly config: SeasonalAtmosphereConfig;
  readonly snapshot: SeasonalSceneSnapshot;
  readonly contextBuildup: SeasonalContextBuildupState;
  readonly registeredProp: SeasonalPropRegistration | null;
  readonly lastInteraction: SeasonalInteractionEvent | null;
  /** True when a composer mascot pet is currently mounted and able to own speech bubbles. */
  readonly hasActivePet: boolean;
}

export interface SeasonalScenePluginApi {
  readonly version: 1;
  readonly getState: () => ActiveSeasonalBridgeState;
  readonly subscribe: (listener: (state: ActiveSeasonalBridgeState) => void) => () => void;
  readonly interactWithProp: (input: {
    readonly propId?: string;
    readonly actor: SeasonalInteractionActor;
    readonly petHarnessId?: string | null;
    readonly action?: string;
  }) => SeasonalInteractionEvent | null;
  readonly getPetAccessory: () => PetAccessoryKind;
}

type StateListener = (state: ActiveSeasonalBridgeState) => void;

const listeners = new Set<StateListener>();
let currentConfig: SeasonalAtmosphereConfig = { ...DEFAULT_SEASONAL_ATMOSPHERE_CONFIG };
let currentSnapshot: SeasonalSceneSnapshot = resolveSeasonalSnapshot({ config: currentConfig });
let contextBuildup: SeasonalContextBuildupState = {
  ratio: 0,
  contextPercent: null,
  compactionSeq: 0,
  lastDropDelta: 0,
};
let registeredProp: SeasonalPropRegistration | null = null;
let lastInteraction: SeasonalInteractionEvent | null = null;
const activeMascotKeys = new Set<string>();
let interactionSeq = 0;
let userMessageCursor = 0;
let petMessageCursor = 0;
let currentStateCache: ActiveSeasonalBridgeState | null = null;
let liveContextPercent: number | null = null;
let previewContextOverridePercent: number | null = null;
const controlPanelToggleListeners = new Set<(action?: "toggle" | "open" | "close") => void>();

function buildState(): ActiveSeasonalBridgeState {
  if (currentStateCache) return currentStateCache;
  currentStateCache = {
    config: currentConfig,
    snapshot: currentSnapshot,
    contextBuildup,
    registeredProp,
    lastInteraction,
    hasActivePet: activeMascotKeys.size > 0,
  };
  return currentStateCache;
}

function emit(): void {
  currentStateCache = null;
  const next = buildState();
  for (const listener of listeners) {
    try {
      listener(next);
    } catch {
      // Isolate subscriber faults
    }
  }
}

export function getSeasonalBridgeState(): ActiveSeasonalBridgeState {
  return buildState();
}

export function subscribeSeasonalBridge(listener: StateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function updateSeasonalAtmosphereConfig(
  nextConfig: Partial<SeasonalAtmosphereConfig> | null | undefined,
  now?: Date,
): ActiveSeasonalBridgeState {
  const normalized = normalizeSeasonalAtmosphereConfig(
    nextConfig,
    DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  );
  const nextSnapshot = resolveSeasonalSnapshot({
    ...(now ? { now } : {}),
    config: normalized,
  });
  const unchanged =
    currentConfig.enabled === normalized.enabled &&
    currentConfig.intensity === normalized.intensity &&
    currentConfig.festivalScope === normalized.festivalScope &&
    currentConfig.hemisphere === normalized.hemisphere &&
    currentConfig.previewOverride === normalized.previewOverride &&
    currentSnapshot.season.id === nextSnapshot.season.id &&
    currentSnapshot.solarTerm.id === nextSnapshot.solarTerm.id &&
    currentSnapshot.festival?.id === nextSnapshot.festival?.id;
  if (unchanged) return buildState();
  currentConfig = normalized;
  currentSnapshot = nextSnapshot;
  emit();
  return buildState();
}

export function refreshSeasonalClock(now: Date = new Date()): ActiveSeasonalBridgeState {
  return updateSeasonalAtmosphereConfig(currentConfig, now);
}

/**
 * Push live thread context usage percentage from ComposerLiveTelemetryStrip (single source of truth).
 * Sharp downward drops (>= 12 percentage points) emit a compaction shake-off reset event.
 */
export function publishActiveContextPercent(
  percent: number | null | undefined,
  options?: { readonly forceCompactionPulse?: boolean },
): void {
  const normalized =
    typeof percent === "number" && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, percent))
      : null;
  liveContextPercent = normalized;
  if (previewContextOverridePercent !== null && !options?.forceCompactionPulse) {
    return;
  }
  applyEffectiveContextPercent(normalized, options);
}

/**
 * Temporary preview slider override used by the live Seasonal & Festival Control Panel so the
 * user can immediately preview 0%..100% snow/maple/sakura buildup & compaction shake-off without
 * altering the real thread's context ratio. Pass `null` to restore live thread telemetry.
 */
export function setSeasonalPreviewContextPercent(
  percent: number | null,
  options?: { readonly forceCompactionPulse?: boolean },
): void {
  const normalized =
    typeof percent === "number" && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, percent))
      : null;
  previewContextOverridePercent = normalized;
  applyEffectiveContextPercent(normalized ?? liveContextPercent, options);
}

export function getSeasonalPreviewContextPercent(): number | null {
  return previewContextOverridePercent;
}

function applyEffectiveContextPercent(
  normalized: number | null,
  options?: { readonly forceCompactionPulse?: boolean },
): void {
  const nextRatio = normalized === null ? 0 : Math.min(1, normalized / 100);
  const prevRatio = contextBuildup.ratio;

  if (
    !options?.forceCompactionPulse &&
    contextBuildup.contextPercent === normalized &&
    Math.abs(nextRatio - prevRatio) < 0.004
  ) {
    return;
  }

  const dropDelta = prevRatio - nextRatio;
  const compacted =
    Boolean(options?.forceCompactionPulse) || (prevRatio >= 0.16 && dropDelta >= 0.12);

  contextBuildup = {
    ratio: nextRatio,
    contextPercent: normalized,
    compactionSeq: compacted ? contextBuildup.compactionSeq + 1 : contextBuildup.compactionSeq,
    lastDropDelta: compacted ? Math.max(0.12, dropDelta) : contextBuildup.lastDropDelta,
  };
  emit();
}

export function requestToggleSeasonalControlPanel(
  action: "toggle" | "open" | "close" = "toggle",
): void {
  for (const listener of controlPanelToggleListeners) {
    try {
      listener(action);
    } catch {
      // Isolate listener faults
    }
  }
}

export function subscribeSeasonalControlPanelToggle(
  listener: (action?: "toggle" | "open" | "close") => void,
): () => void {
  controlPanelToggleListeners.add(listener);
  return () => {
    controlPanelToggleListeners.delete(listener);
  };
}

export function registerSeasonalRoofProp(prop: SeasonalPropRegistration | null): void {
  if (
    registeredProp?.propId === prop?.propId &&
    registeredProp?.propKind === prop?.propKind &&
    registeredProp?.anchorXRatio === prop?.anchorXRatio &&
    registeredProp?.propWidthPx === prop?.propWidthPx &&
    registeredProp?.stageWidthPx === prop?.stageWidthPx
  ) {
    return;
  }
  registeredProp = prop;
  emit();
}

/**
 * Registers or unregisters an active composer mascot instance so `ComposerSeasonalPropStage`
 * transfers speech bubble ownership to the pet when mounted.
 */
export function registerActiveComposerMascot(active: boolean, instanceKey = "default"): void {
  const prevHasActive = activeMascotKeys.size > 0;
  if (active) {
    activeMascotKeys.add(instanceKey);
  } else {
    activeMascotKeys.delete(instanceKey);
  }
  const nextHasActive = activeMascotKeys.size > 0;
  if (prevHasActive !== nextHasActive) {
    emit();
  }
}

export function triggerSeasonalPropInteraction(input: {
  readonly propId?: string;
  readonly actor: SeasonalInteractionActor;
  readonly petHarnessId?: string | null;
  readonly action?: string;
}): SeasonalInteractionEvent | null {
  if (!currentSnapshot.active) return null;
  const targetPropKind = registeredProp?.propKind ?? currentSnapshot.propKind;
  const targetPropId = input.propId ?? registeredProp?.propId ?? `roof:${targetPropKind}`;
  const pool =
    input.actor === "pet" && currentSnapshot.petMessagesZh.length > 0
      ? currentSnapshot.petMessagesZh
      : currentSnapshot.clickMessagesZh;
  const messageZh =
    input.actor === "pet"
      ? (pool[petMessageCursor++ % Math.max(1, pool.length)] ?? currentSnapshot.greetingZh)
      : (pool[userMessageCursor++ % Math.max(1, pool.length)] ?? currentSnapshot.greetingZh);

  interactionSeq += 1;
  const evt: SeasonalInteractionEvent = {
    seq: interactionSeq,
    timestampMs: Date.now(),
    propId: targetPropId,
    propKind: targetPropKind,
    actor: input.actor,
    ...(input.petHarnessId !== undefined ? { petHarnessId: input.petHarnessId } : {}),
    action: input.action ?? (input.actor === "pet" ? "play" : "tap"),
    messageZh,
  };
  lastInteraction = evt;
  emit();
  return evt;
}

export const PRISMUX_SEASONAL_BRIDGE_API: SeasonalScenePluginApi = {
  version: 1,
  getState: getSeasonalBridgeState,
  subscribe: subscribeSeasonalBridge,
  interactWithProp: triggerSeasonalPropInteraction,
  getPetAccessory: () => (currentSnapshot.active ? currentSnapshot.petAccessory : "none"),
};

/**
 * Expose read-only seasonal scene bridge on `window` so installed plugins (like `composer-mascots`
 * or third-party companion plugins) can interact with Prismux's native seasonal/festival props.
 */
export function installGlobalSeasonalBridge(): void {
  if (typeof window === "undefined") return;
  const hostWindow = window as unknown as {
    __prismuxSeasonalSceneBridge?: SeasonalScenePluginApi;
  };
  hostWindow.__prismuxSeasonalSceneBridge = PRISMUX_SEASONAL_BRIDGE_API;
}

/**
 * Compute visual buildup depth [0..1] from context ratio + season baseline so even a fresh
 * thread has a delicate seasonal touch, while growing context builds lush snow/leaves/petals
 * and compaction resets cleanly to the new ratio.
 */
export function computeSeasonalBuildupLevel(contextRatio: number): number {
  const clamped = Number.isFinite(contextRatio) ? Math.max(0, Math.min(1, contextRatio)) : 0;
  // Smooth non-linear curve: 0% -> 0.14 subtle frost/petals, 50% -> 0.62, 95%+ -> 1.0 full drift
  return Math.min(1, 0.14 + Math.pow(clamped, 0.82) * 0.86);
}
