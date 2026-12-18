import { formatEffortLabel } from "@prismux/appearance";
import { getTraitsSectionVisibility, type ProviderOptions } from "./traits.logic";
import {
  filterConcreteReasoningChoices,
  formatEffortTickLabel,
  resolveConcreteReasoningValue,
} from "./ProviderModelPicker.logic";
import {
  getTraitSelectChange,
  isReasoningControl,
  replaceDescriptorCurrentValue,
  selectableProviderOptionChoices,
} from "@prismux/client-runtime/model-traits";
import {
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProviderModel,
} from "@prismux/core-contracts";
import { buildProviderOptionSelectionsFromDescriptors } from "@prismux/core-shared/model";
import { useSyncExternalStore } from "react";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ModelEsque } from "./providerIconUtils";

export const CUSTOM_EFFORT_TIERS = ["low", "med", "high", "max", "ultra"] as const;
export type CustomEffortTierId = (typeof CUSTOM_EFFORT_TIERS)[number];

export interface CustomEffortTierMeta {
  readonly id: CustomEffortTierId;
  readonly label: string;
  readonly accentClass: string;
  readonly dotHex: string;
}

export const CUSTOM_EFFORT_TIER_META: Readonly<Record<CustomEffortTierId, CustomEffortTierMeta>> = {
  low: {
    id: "low",
    label: formatEffortTickLabel("low").tickLabel,
    accentClass: "border-sky-500/35 bg-sky-500/12 text-sky-600 dark:text-sky-300",
    dotHex: "#38bdf8",
  },
  med: {
    id: "med",
    label: formatEffortTickLabel("medium").tickLabel,
    accentClass: "border-emerald-500/35 bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
    dotHex: "#34d399",
  },
  high: {
    id: "high",
    label: formatEffortTickLabel("high").tickLabel,
    accentClass: "border-indigo-500/35 bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
    dotHex: "#818cf8",
  },
  max: {
    id: "max",
    label: formatEffortTickLabel("max").tickLabel,
    accentClass: "border-amber-500/35 bg-amber-500/12 text-amber-600 dark:text-amber-300",
    dotHex: "#fbbf24",
  },
  ultra: {
    id: "ultra",
    label: formatEffortTickLabel("ultra").tickLabel,
    accentClass: "border-rose-500/35 bg-rose-500/12 text-rose-600 dark:text-rose-300",
    dotHex: "#fb7185",
  },
};

export interface CustomEffortTierMapping {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  /** Target model's concrete reasoning-effort choice ID (`"off"`/`"on"` for boolean, `null` for default/none). */
  readonly effort: string | null;
}

export interface CustomEffortGroupConfig {
  readonly version: 1;
  /** Persistent default switch: when true, model picker footer opens on the 5-tier preset slider by default. */
  readonly persistentEnabled: boolean;
  readonly activeTier: CustomEffortTierId;
  readonly tiers: Readonly<Record<CustomEffortTierId, CustomEffortTierMapping | null>>;
}

export interface ModelReasoningEffortChoice {
  readonly id: string;
  readonly label: string;
  readonly isDefault?: boolean | undefined;
}

export interface ResolvedModelReasoningChoices {
  readonly kind: "select" | "boolean" | "none";
  readonly descriptorId: string | null;
  readonly choices: ReadonlyArray<ModelReasoningEffortChoice>;
  readonly defaultValue: string | null;
}

const STORAGE_KEY = "prismux.customEffortGroup.v1";

function createEmptyTiers(): Record<CustomEffortTierId, CustomEffortTierMapping | null> {
  return {
    low: null,
    med: null,
    high: null,
    max: null,
    ultra: null,
  };
}

export const DEFAULT_CUSTOM_EFFORT_GROUP_CONFIG: CustomEffortGroupConfig = Object.freeze({
  version: 1,
  persistentEnabled: false,
  activeTier: "high",
  tiers: Object.freeze(createEmptyTiers()),
});

function isCustomEffortTierId(value: unknown): value is CustomEffortTierId {
  return (
    value === "low" || value === "med" || value === "high" || value === "max" || value === "ultra"
  );
}

function normalizeMapping(raw: unknown): CustomEffortTierMapping | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const instanceId = typeof record.instanceId === "string" ? record.instanceId.trim() : "";
  const model = typeof record.model === "string" ? record.model.trim() : "";
  if (!instanceId || !model) return null;
  const effort =
    typeof record.effort === "string" && record.effort.trim().length > 0
      ? record.effort.trim()
      : null;
  return {
    instanceId: instanceId as ProviderInstanceId,
    model,
    effort,
  };
}

export function normalizeCustomEffortGroupConfig(raw: unknown): CustomEffortGroupConfig {
  if (!raw || typeof raw !== "object") {
    return DEFAULT_CUSTOM_EFFORT_GROUP_CONFIG;
  }
  const record = raw as Record<string, unknown>;
  const persistentEnabled = record.persistentEnabled === true;
  const activeTier = isCustomEffortTierId(record.activeTier) ? record.activeTier : "high";
  const rawTiers =
    record.tiers && typeof record.tiers === "object"
      ? (record.tiers as Record<string, unknown>)
      : {};
  const tiers = createEmptyTiers();
  for (const tier of CUSTOM_EFFORT_TIERS) {
    tiers[tier] = normalizeMapping(rawTiers[tier]);
  }
  return {
    version: 1,
    persistentEnabled,
    activeTier,
    tiers,
  };
}

function readStoredConfig(): CustomEffortGroupConfig {
  if (typeof window === "undefined") {
    return DEFAULT_CUSTOM_EFFORT_GROUP_CONFIG;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_CUSTOM_EFFORT_GROUP_CONFIG;
    return normalizeCustomEffortGroupConfig(JSON.parse(raw));
  } catch {
    return DEFAULT_CUSTOM_EFFORT_GROUP_CONFIG;
  }
}

function persistConfig(next: CustomEffortGroupConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Keep in-memory state working even when storage quota or privacy mode rejects writes.
  }
}

let currentConfig: CustomEffortGroupConfig = readStoredConfig();
const listeners = new Set<() => void>();

function commitConfig(next: CustomEffortGroupConfig): CustomEffortGroupConfig {
  currentConfig = next;
  persistConfig(next);
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getCustomEffortGroupConfig(): CustomEffortGroupConfig {
  return currentConfig;
}

export function subscribeCustomEffortGroupConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCustomEffortGroupConfig(): CustomEffortGroupConfig {
  return useSyncExternalStore(
    subscribeCustomEffortGroupConfig,
    getCustomEffortGroupConfig,
    () => DEFAULT_CUSTOM_EFFORT_GROUP_CONFIG,
  );
}

export function setCustomEffortGroupPersistentEnabled(enabled: boolean): CustomEffortGroupConfig {
  if (currentConfig.persistentEnabled === enabled) return currentConfig;
  return commitConfig({
    ...currentConfig,
    persistentEnabled: enabled,
  });
}

export function setCustomEffortGroupActiveTier(tier: CustomEffortTierId): CustomEffortGroupConfig {
  if (currentConfig.activeTier === tier) return currentConfig;
  return commitConfig({
    ...currentConfig,
    activeTier: tier,
  });
}

export function setCustomEffortTierMapping(
  tier: CustomEffortTierId,
  mapping: CustomEffortTierMapping | null,
): CustomEffortGroupConfig {
  return commitConfig({
    ...currentConfig,
    tiers: {
      ...currentConfig.tiers,
      [tier]: mapping,
    },
  });
}

export function replaceCustomEffortGroupTiers(
  tiers: Readonly<Record<CustomEffortTierId, CustomEffortTierMapping | null>>,
): CustomEffortGroupConfig {
  return commitConfig({
    ...currentConfig,
    tiers: {
      low: tiers.low,
      med: tiers.med,
      high: tiers.high,
      max: tiers.max,
      ultra: tiers.ultra,
    },
  });
}

export function clearCustomEffortGroupTiers(): CustomEffortGroupConfig {
  return commitConfig({
    ...currentConfig,
    tiers: createEmptyTiers(),
  });
}

export function resetCustomEffortGroupStoreForTests(): void {
  currentConfig = DEFAULT_CUSTOM_EFFORT_GROUP_CONFIG;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage cleanup errors in restricted test environments.
    }
  }
  for (const listener of listeners) {
    listener();
  }
}

export function countConfiguredCustomEffortTiers(config: CustomEffortGroupConfig): number {
  let count = 0;
  for (const tier of CUSTOM_EFFORT_TIERS) {
    if (config.tiers[tier] !== null) {
      count += 1;
    }
  }
  return count;
}

/**
 * Dynamically extracts the concrete reasoning-effort choices actually declared by a specific
 * provider + model (zero hardcoded model effort tables).
 */
export function resolveModelReasoningChoicesForPicker(input: {
  readonly driverKind: ProviderDriverKind;
  readonly modelSlug: string;
  readonly models: ReadonlyArray<ServerProviderModel>;
}): ResolvedModelReasoningChoices {
  const visibility = getTraitsSectionVisibility({
    provider: input.driverKind,
    model: input.modelSlug,
    models: input.models,
    allowPromptInjectedEffort: false,
  });

  const selectEffort =
    visibility.selectDescriptors.find((descriptor) => isReasoningControl(descriptor)) ?? null;
  if (selectEffort) {
    const rawChoices = selectableProviderOptionChoices(selectEffort);
    const concrete = filterConcreteReasoningChoices(rawChoices);
    if (concrete.length > 0) {
      const defaultValue = resolveConcreteReasoningValue(
        concrete,
        selectEffort.currentValue,
        concrete.length !== rawChoices.length,
      );
      return {
        kind: "select",
        descriptorId: selectEffort.id,
        choices: concrete.map((choice) => ({
          id: choice.id,
          label: choice.label,
          ...(choice.isDefault ? { isDefault: true } : {}),
        })),
        defaultValue: defaultValue ?? concrete[0]?.id ?? null,
      };
    }
  }

  const booleanEffort =
    visibility.booleanDescriptors.find((descriptor) => isReasoningControl(descriptor)) ?? null;
  if (booleanEffort) {
    return {
      kind: "boolean",
      descriptorId: booleanEffort.id,
      choices: [
        { id: "off", label: formatEffortLabel("off") },
        { id: "on", label: formatEffortLabel("on") },
      ],
      defaultValue: booleanEffort.currentValue === true ? "on" : "off",
    };
  }

  return {
    kind: "none",
    descriptorId: null,
    choices: [],
    defaultValue: null,
  };
}

/**
 * Computes the `ProviderOptions` payload needed to apply a target model's designated effort
 * cleanly via `useComposerDraftStore.setProviderModelOptions`.
 */
export function buildProviderOptionsForEffortChoice(input: {
  readonly driverKind: ProviderDriverKind;
  readonly modelSlug: string;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly currentModelOptions?: ProviderOptions | undefined;
  readonly targetEffort: string | null;
}): ProviderOptions | undefined {
  if (!input.targetEffort) return input.currentModelOptions;
  const visibility = getTraitsSectionVisibility({
    provider: input.driverKind,
    model: input.modelSlug,
    models: input.models,
    allowPromptInjectedEffort: false,
    modelOptions: input.currentModelOptions,
  });

  const selectEffort =
    visibility.selectDescriptors.find((descriptor) => isReasoningControl(descriptor)) ?? null;
  if (selectEffort) {
    const rawChoices = selectableProviderOptionChoices(selectEffort);
    const concrete = filterConcreteReasoningChoices(rawChoices);
    const matched =
      concrete.find((c) => c.id === input.targetEffort) ??
      concrete.find((c) => c.id.toLowerCase() === input.targetEffort?.toLowerCase());
    if (matched) {
      const change = getTraitSelectChange(visibility, selectEffort, "", matched.id);
      if (change) return change.modelOptions;
    }
  }

  const booleanEffort =
    visibility.booleanDescriptors.find((descriptor) => isReasoningControl(descriptor)) ?? null;
  if (booleanEffort) {
    const boolVal = input.targetEffort === "on" || input.targetEffort === "true";
    return buildProviderOptionSelectionsFromDescriptors(
      replaceDescriptorCurrentValue(visibility.descriptors, booleanEffort.id, boolVal),
    );
  }

  return input.currentModelOptions;
}

/** Picks the best effort option ID from a model's real choices corresponding to a target tier rank [0..1]. */
export function pickEffortIdForTierRank(
  resolved: ResolvedModelReasoningChoices,
  rankRatio: number,
): string | null {
  if (resolved.choices.length === 0) return null;
  const clamped = Math.max(0, Math.min(1, rankRatio));
  const index = Math.round(clamped * (resolved.choices.length - 1));
  return resolved.choices[index]?.id ?? resolved.defaultValue;
}

/**
 * Generates sensible starter mappings for all 5 tiers using the currently active or available
 * provider models and their real declared reasoning-effort levels.
 */
export function buildSmartDefaultCustomEffortTiers(input: {
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
}): Record<CustomEffortTierId, CustomEffortTierMapping | null> {
  const candidates: Array<{
    readonly entry: ProviderInstanceEntry;
    readonly model: ModelEsque;
    readonly reasoning: ResolvedModelReasoningChoices;
  }> = [];

  for (const entry of input.instanceEntries) {
    if (!entry.enabled || !entry.isAvailable) continue;
    const options = input.modelOptionsByInstance.get(entry.instanceId) ?? [];
    for (const model of options) {
      if (model.isUnavailable || model.isLegacy) continue;
      const reasoning = resolveModelReasoningChoicesForPicker({
        driverKind: entry.driverKind,
        modelSlug: model.slug,
        models: entry.models,
      });
      candidates.push({ entry, model, reasoning });
    }
  }

  const activeCandidate =
    candidates.find(
      (c) => c.entry.instanceId === input.activeInstanceId && c.model.slug === input.activeModel,
    ) ?? candidates[0];

  const tiers = createEmptyTiers();
  if (!activeCandidate) return tiers;

  const ranks: Readonly<Record<CustomEffortTierId, number>> = {
    low: 0,
    med: 0.35,
    high: 0.65,
    max: 0.85,
    ultra: 1,
  };

  for (const tier of CUSTOM_EFFORT_TIERS) {
    tiers[tier] = {
      instanceId: activeCandidate.entry.instanceId,
      model: activeCandidate.model.slug,
      effort: pickEffortIdForTierRank(activeCandidate.reasoning, ranks[tier]),
    };
  }
  return tiers;
}

/** Finds a configured tier matching the currently active model and concrete effort (if any). */
export function findMatchingCustomEffortTier(input: {
  readonly tiers: Readonly<Record<CustomEffortTierId, CustomEffortTierMapping | null>>;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
  readonly currentEffort: string | null;
  readonly preferredTier?: CustomEffortTierId | undefined;
}): CustomEffortTierId | null {
  const matchesSlot = (slot: CustomEffortTierMapping | null): boolean => {
    if (!slot) return false;
    if (slot.instanceId !== input.activeInstanceId || slot.model !== input.activeModel) {
      return false;
    }
    if (!slot.effort) return true;
    if (!input.currentEffort) return false;
    return slot.effort.toLowerCase() === input.currentEffort.toLowerCase();
  };

  if (input.preferredTier && matchesSlot(input.tiers[input.preferredTier])) {
    return input.preferredTier;
  }
  for (const tier of CUSTOM_EFFORT_TIERS) {
    if (matchesSlot(input.tiers[tier])) {
      return tier;
    }
  }
  return null;
}
