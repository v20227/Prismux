import {
  type ModelCapabilities,
  type ProviderOptionChoice,
  type ProviderOptionDescriptor,
} from "@prismux/core-contracts";
import { createModelCapabilities } from "@prismux/core-shared/model";
import * as Predicate from "effect/Predicate";

// Core Pi protocol levels; models with reasoning: true support off..high unless explicitly
// nulled in thinkingLevelMap, while extended levels (xhigh/max/ultra/persistent/custom) are
// dynamically surfaced whenever declared non-null in thinkingLevelMap.
const PI_BASE_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high"] as const;
const PI_KNOWN_THINKING_LEVEL_ORDER = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
] as const;

const PI_KNOWN_THINKING_LEVEL_SET = new Set<string>(PI_KNOWN_THINKING_LEVEL_ORDER);

export type PiThinkingLevel = string;

export function isPiThinkingLevel(value: string): value is PiThinkingLevel {
  return PI_KNOWN_THINKING_LEVEL_SET.has(value);
}

const PI_THINKING_LEVEL_LABELS: Readonly<Record<string, string>> = {
  off: "Off",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
};

function formatPiThinkingLevelLabel(level: string): string {
  const trimmed = level.trim();
  const known = PI_THINKING_LEVEL_LABELS[trimmed.toLowerCase()];
  if (known) return known;
  return trimmed.length > 0 ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : level;
}

export const EMPTY_PI_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

/** Selecting Standard sends no `service_tier`, leaving the endpoint's default. */
export const PI_STANDARD_SERVICE_TIER = "default";

export function piModelCapabilities(
  model: unknown,
  defaultThinkingLevel: unknown,
): ModelCapabilities {
  const optionDescriptors = [
    thinkingDescriptor(model, defaultThinkingLevel),
    serviceTierDescriptor(model),
  ].filter(Predicate.isNotUndefined);
  return optionDescriptors.length === 0
    ? EMPTY_PI_MODEL_CAPABILITIES
    : createModelCapabilities({ optionDescriptors });
}

function thinkingDescriptor(
  model: unknown,
  defaultThinkingLevel: unknown,
): ProviderOptionDescriptor | undefined {
  const levels = supportedPiThinkingLevelsFromModel(model);
  if (levels.length === 0) return undefined;
  const defaultLevel = clampPiThinkingLevel(defaultThinkingLevel, levels);
  return {
    id: "thinking",
    label: "Thinking",
    type: "select",
    options: levels.map((level): ProviderOptionChoice => ({
      id: level,
      label: formatPiThinkingLevelLabel(level),
      ...(level === defaultLevel ? { isDefault: true } : {}),
    })),
  };
}

// Pi has no service tier concept; provider extensions advertise `serviceTiers` on a model,
// and T3's injected extension sends the chosen id as the request's `service_tier`.
function serviceTierDescriptor(model: unknown): ProviderOptionDescriptor | undefined {
  const tiers = recordField(model, "serviceTiers");
  if (!Array.isArray(tiers)) return undefined;
  const seen = new Set<string>([PI_STANDARD_SERVICE_TIER]);
  const options: Array<ProviderOptionChoice> = [];
  for (const tier of tiers) {
    const id = recordField(tier, "id");
    if (typeof id !== "string" || id.trim() === "" || seen.has(id)) continue;
    seen.add(id);
    const name = recordField(tier, "name");
    const description = recordField(tier, "description");
    options.push({
      id,
      label: typeof name === "string" && name.trim() !== "" ? name : id,
      ...(typeof description === "string" && description.trim() !== "" ? { description } : {}),
    });
  }
  if (options.length === 0) return undefined;
  return {
    id: "serviceTier",
    label: "Service Tier",
    type: "select",
    options: [{ id: PI_STANDARD_SERVICE_TIER, label: "Standard", isDefault: true }, ...options],
    currentValue: PI_STANDARD_SERVICE_TIER,
  };
}

function clampPiThinkingLevel(
  input: unknown,
  availableLevels: ReadonlyArray<PiThinkingLevel>,
): PiThinkingLevel | undefined {
  if (typeof input !== "string" || input.trim().length === 0) return undefined;
  const exact = availableLevels.find((level) => level === input);
  if (exact !== undefined) return exact;
  const order: ReadonlyArray<string> = PI_KNOWN_THINKING_LEVEL_ORDER;
  const requestedIndex = order.indexOf(input);
  if (requestedIndex === -1) return availableLevels[0];
  for (let index = requestedIndex + 1; index < order.length; index += 1) {
    const higher = availableLevels.find((level) => level === order[index]);
    if (higher !== undefined) return higher;
  }
  for (let index = requestedIndex - 1; index >= 0; index -= 1) {
    const lower = availableLevels.find((level) => level === order[index]);
    if (lower !== undefined) return lower;
  }
  return availableLevels[0];
}

export function supportedPiThinkingLevelsFromModel(model: unknown): ReadonlyArray<PiThinkingLevel> {
  if (recordField(model, "reasoning") !== true) return [];
  const thinkingLevelMap = thinkingLevelMapFromModel(model);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (level: string) => {
    const trimmed = level.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  for (const level of PI_BASE_THINKING_LEVELS) {
    if (thinkingLevelMap?.[level] === null) continue;
    add(level);
  }
  if (thinkingLevelMap) {
    // Emit known extended levels in canonical ascending order first, then any novel upstream keys.
    for (const level of PI_KNOWN_THINKING_LEVEL_ORDER) {
      if (seen.has(level)) continue;
      if (thinkingLevelMap[level] !== undefined && thinkingLevelMap[level] !== null) {
        add(level);
      }
    }
    for (const [key, mapped] of Object.entries(thinkingLevelMap)) {
      if (mapped === undefined || mapped === null) continue;
      add(key);
    }
  }
  return out;
}

function thinkingLevelMapFromModel(model: unknown): Record<string, unknown> | undefined {
  const value = recordField(model, "thinkingLevelMap");
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function recordField(input: unknown, key: string): unknown {
  return Predicate.isObject(input) ? input[key] : undefined;
}
