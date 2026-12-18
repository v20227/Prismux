/**
 * Standardized Prismux Seasonal & Festival Scene Bridge:
 * Tracks live seasonal snapshots, context buildup compaction drops, and pet-prop interactions.
 */

import {
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  normalizeSeasonalAtmosphereConfig,
  resolveSeasonalInteractionCopy,
  resolveSeasonalSnapshot,
  type CanonicalPetMascotId,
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
  readonly resolvedPetId: CanonicalPetMascotId | null;
  readonly action: string;
  readonly messageZh: string;
  readonly messageEn: string;
  readonly actionLabelZh: string;
  readonly actionLabelEn: string;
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
  /** Currently displayed composer mascot harness/model ID when an active pet is mounted. */
  readonly activePetHarnessId: string | null;
  /** Monotonic sequence incremented to cycle welcome slogans (festival 5-quote pool or regular). */
  readonly greetingCycleSeq: number;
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
const activeMascotEntries = new Map<string, string | null>();
let interactionSeq = 0;
let greetingCycleSeq = 0;
const interactionCursors = new Map<string, number>();
let currentStateCache: ActiveSeasonalBridgeState | null = null;
let liveContextPercent: number | null = null;
let previewContextOverridePercent: number | null = null;
const openExtensionsSidebarListeners = new Set<() => void>();

function resolveActivePetHarnessId(): string | null {
  let latest: string | null = null;
  for (const harnessId of activeMascotEntries.values()) {
    if (harnessId && harnessId.trim().length > 0) {
      latest = harnessId;
    }
  }
  return latest;
}

function buildState(): ActiveSeasonalBridgeState {
  if (currentStateCache) return currentStateCache;
  currentStateCache = {
    config: currentConfig,
    snapshot: currentSnapshot,
    contextBuildup,
    registeredProp,
    lastInteraction,
    hasActivePet: activeMascotEntries.size > 0,
    activePetHarnessId: resolveActivePetHarnessId(),
    greetingCycleSeq,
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
    currentSnapshot.isSolarTermDay === nextSnapshot.isSolarTermDay &&
    currentSnapshot.festival?.id === nextSnapshot.festival?.id &&
    currentSnapshot.localDate.year === nextSnapshot.localDate.year &&
    currentSnapshot.localDate.month === nextSnapshot.localDate.month &&
    currentSnapshot.localDate.day === nextSnapshot.localDate.day &&
    currentSnapshot.localDate.timeZone === nextSnapshot.localDate.timeZone &&
    currentSnapshot.lunarDate?.labelZh === nextSnapshot.lunarDate?.labelZh;
  if (unchanged) return buildState();
  currentConfig = normalized;
  currentSnapshot = nextSnapshot;
  emit();
  return buildState();
}

export function refreshSeasonalClock(now: Date = new Date()): ActiveSeasonalBridgeState {
  return updateSeasonalAtmosphereConfig(currentConfig, now);
}

/** Advance welcome hero greeting / festival 5-quote pool to the next non-repeating entry. */
export function cycleSeasonalGreeting(): number {
  greetingCycleSeq += 1;
  emit();
  return greetingCycleSeq;
}

/** Reset greeting cycle sequence (primarily for deterministic tests). */
export function resetSeasonalGreetingCycle(): void {
  if (greetingCycleSeq === 0) return;
  greetingCycleSeq = 0;
  emit();
}

let activePublishedThreadId: string | null = null;
const seenCompactionKeyByThread = new Map<string, string | null>();
const MAX_TRACKED_COMPACTION_THREADS = 64;

/**
 * Push live thread context usage percentage from ComposerLiveTelemetryStrip (single source of truth).
 * Sharp downward drops (>= 12 percentage points) OR a new `compactionEventKey` on the active thread
 * emit a single deduplicated compaction shake-off reset event immediately.
 */
export function publishActiveContextPercent(
  percent: number | null | undefined,
  options?: {
    readonly forceCompactionPulse?: boolean;
    readonly threadId?: string | null | undefined;
    readonly compactionEventKey?: string | null | undefined;
  },
): void {
  const normalized =
    typeof percent === "number" && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, percent))
      : null;
  liveContextPercent = normalized;

  let forceCompactionPulse = Boolean(options?.forceCompactionPulse);
  let suppressHeuristicPulse = false;
  const threadId = options?.threadId?.trim() || null;
  const compactionEventKey = options?.compactionEventKey?.trim() || null;
  if (threadId !== null) {
    const sameActiveThread = activePublishedThreadId === threadId;
    const hasSeenThread = seenCompactionKeyByThread.has(threadId);
    const prevCompactionKey = seenCompactionKeyByThread.get(threadId) ?? null;
    if (activePublishedThreadId !== null && !sameActiveThread) {
      suppressHeuristicPulse = true;
    }
    if (compactionEventKey !== null) {
      if (sameActiveThread && hasSeenThread && prevCompactionKey !== compactionEventKey) {
        forceCompactionPulse = true;
      }
      seenCompactionKeyByThread.delete(threadId);
      seenCompactionKeyByThread.set(threadId, compactionEventKey);
    } else if (!hasSeenThread) {
      seenCompactionKeyByThread.set(threadId, null);
    }
    if (seenCompactionKeyByThread.size > MAX_TRACKED_COMPACTION_THREADS) {
      const oldestKey = seenCompactionKeyByThread.keys().next().value;
      if (oldestKey !== undefined) seenCompactionKeyByThread.delete(oldestKey);
    }
    activePublishedThreadId = threadId;
  }

  if (previewContextOverridePercent !== null && !forceCompactionPulse) {
    return;
  }
  applyEffectiveContextPercent(normalized, { forceCompactionPulse, suppressHeuristicPulse });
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
  options?: {
    readonly forceCompactionPulse?: boolean;
    readonly suppressHeuristicPulse?: boolean;
  },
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
    Boolean(options?.forceCompactionPulse) ||
    (!options?.suppressHeuristicPulse && prevRatio >= 0.16 && dropDelta >= 0.12);

  contextBuildup = {
    ratio: nextRatio,
    contextPercent: normalized,
    compactionSeq: compacted ? contextBuildup.compactionSeq + 1 : contextBuildup.compactionSeq,
    lastDropDelta: compacted ? Math.max(0.12, dropDelta) : contextBuildup.lastDropDelta,
  };
  emit();
}

export function requestOpenExtensionsSidebar(): void {
  for (const listener of openExtensionsSidebarListeners) {
    try {
      listener();
    } catch {
      // Isolate listener faults
    }
  }
}

export function subscribeOpenExtensionsSidebar(listener: () => void): () => void {
  openExtensionsSidebarListeners.add(listener);
  return () => {
    openExtensionsSidebarListeners.delete(listener);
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
 * Registers or unregisters an active composer mascot instance (along with its currently displayed
 * pet/model ID) so `ComposerSeasonalPropStage` transfers speech bubble ownership to the pet and
 * every interaction path adapts quotes immediately to the active pet.
 */
export function registerActiveComposerMascot(
  active: boolean,
  instanceKey = "default",
  petHarnessId?: string | null,
): void {
  const prevHasActive = activeMascotEntries.size > 0;
  const prevActivePetId = resolveActivePetHarnessId();
  if (active) {
    const normalizedPetId =
      typeof petHarnessId === "string" && petHarnessId.trim().length > 0
        ? petHarnessId.trim()
        : null;
    activeMascotEntries.set(instanceKey, normalizedPetId);
  } else {
    activeMascotEntries.delete(instanceKey);
  }
  const nextHasActive = activeMascotEntries.size > 0;
  const nextActivePetId = resolveActivePetHarnessId();
  if (prevHasActive !== nextHasActive || prevActivePetId !== nextActivePetId) {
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
  const effectivePetHarnessId =
    input.petHarnessId !== undefined ? input.petHarnessId : resolveActivePetHarnessId();
  const sceneKey = currentSnapshot.festival
    ? `festival:${currentSnapshot.festival.id}`
    : `solar-term:${currentSnapshot.solarTerm.id}`;
  const cursorKey = `${input.actor}:${effectivePetHarnessId ?? "standalone"}:${sceneKey}`;
  const cursor = interactionCursors.get(cursorKey) ?? 0;
  interactionCursors.set(cursorKey, cursor + 1);

  const copy = resolveSeasonalInteractionCopy({
    snapshot: currentSnapshot,
    actor: input.actor,
    petHarnessId: effectivePetHarnessId,
    cursor,
  });

  interactionSeq += 1;
  const evt: SeasonalInteractionEvent = {
    seq: interactionSeq,
    timestampMs: Date.now(),
    propId: targetPropId,
    propKind: targetPropKind,
    actor: input.actor,
    ...(effectivePetHarnessId !== null ? { petHarnessId: effectivePetHarnessId } : {}),
    resolvedPetId: copy.resolvedPetId,
    action: input.action ?? (input.actor === "pet" ? "play" : "tap"),
    messageZh: copy.messageZh,
    messageEn: copy.messageEn,
    actionLabelZh: copy.actionLabelZh,
    actionLabelEn: copy.actionLabelEn,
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
