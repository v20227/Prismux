import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProviderModel,
} from "@prismux/core-contracts";
import { createModelCapabilities } from "@prismux/core-shared/model";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  CUSTOM_EFFORT_TIERS,
  buildProviderOptionsForEffortChoice,
  buildSmartDefaultCustomEffortTiers,
  clearCustomEffortGroupTiers,
  countConfiguredCustomEffortTiers,
  findMatchingCustomEffortTier,
  getCustomEffortGroupConfig,
  normalizeCustomEffortGroupConfig,
  resetCustomEffortGroupStoreForTests,
  resolveModelReasoningChoicesForPicker,
  setCustomEffortGroupPersistentEnabled,
  setCustomEffortTierMapping,
  type CustomEffortTierMapping,
} from "./customEffortGroupStore";

function makeModel(
  slug: string,
  name: string,
  effortIds: readonly string[],
  optionId = "reasoning_effort",
): ServerProviderModel {
  return {
    slug,
    name,
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors:
        effortIds.length > 0
          ? [
              {
                id: optionId,
                label: "Reasoning effort",
                type: "select",
                role: "reasoning",
                currentValue: effortIds[0] ?? "",
                options: effortIds.map((id) => ({
                  id,
                  label: id.charAt(0).toUpperCase() + id.slice(1),
                })),
              },
            ]
          : [],
    }),
  };
}

function makeInstanceEntry(
  id: string,
  driver: string,
  displayName: string,
  models: ReadonlyArray<ServerProviderModel>,
): ProviderInstanceEntry {
  const instanceId = ProviderInstanceId.make(id);
  const driverKind = ProviderDriverKind.make(driver);
  return {
    instanceId,
    driverKind,
    displayName,
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: true,
    isAvailable: true,
    models,
    snapshot: {
      instanceId,
      driver: driverKind,
      displayName,
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-14T00:00:00.000Z",
      models,
      slashCommands: [],
      skills: [],
    } as unknown as ProviderInstanceEntry["snapshot"],
  };
}

describe("customEffortGroupStore (5-tier custom model+effort mapping & persistent mode)", () => {
  it("defines 5 canonical tiers (low, med, high, max, ultra), persists mutations & persistent switch, and recovers from corrupted payloads", () => {
    expect([...CUSTOM_EFFORT_TIERS]).toEqual(["low", "med", "high", "max", "ultra"]);
    resetCustomEffortGroupStoreForTests();

    const codexId = ProviderInstanceId.make("codex");
    const claudeId = ProviderInstanceId.make("claudeAgent");

    const lowTier: CustomEffortTierMapping = {
      instanceId: codexId,
      model: "gpt-5.4-mini",
      effort: "low",
    };
    const ultraTier: CustomEffortTierMapping = {
      instanceId: claudeId,
      model: "claude-opus-4-6",
      effort: "max",
    };

    setCustomEffortTierMapping("low", lowTier);
    setCustomEffortTierMapping("ultra", ultraTier);
    setCustomEffortGroupPersistentEnabled(true);

    const state = getCustomEffortGroupConfig();
    expect(state.persistentEnabled).toBe(true);
    expect(state.tiers.low).toEqual(lowTier);
    expect(state.tiers.ultra).toEqual(ultraTier);
    expect(state.tiers.med).toBeNull();
    expect(countConfiguredCustomEffortTiers(state)).toBe(2);

    // Corrupted / partial persisted JSON recovers gracefully
    const recovered = normalizeCustomEffortGroupConfig({
      persistentEnabled: "yes",
      activeTier: "invalid-tier",
      tiers: {
        low: { instanceId: "codex", model: "gpt-5.4", effort: "low" },
        med: { instanceId: "", model: "broken" },
      },
    });
    expect(recovered.persistentEnabled).toBe(false);
    expect(recovered.activeTier).toBe("high");
    expect(recovered.tiers.low).toEqual({
      instanceId: codexId,
      model: "gpt-5.4",
      effort: "low",
    });
    expect(recovered.tiers.med).toBeNull();

    clearCustomEffortGroupTiers();
    expect(countConfiguredCustomEffortTiers(getCustomEffortGroupConfig())).toBe(0);
    resetCustomEffortGroupStoreForTests();
  });

  it("extracts real dynamic model reasoning choices without fabricating nonexistent levels and builds atomic provider options", () => {
    const codexModel = makeModel("gpt-5.4", "GPT-5.4", ["low", "medium", "high", "xhigh"]);
    const claudeModel = makeModel("claude-opus-4-6", "Claude Opus 4.6", [
      "low",
      "medium",
      "high",
      "max",
    ]);
    const plainModel = makeModel("plain-fast", "Plain Fast", []);

    const codexChoices = resolveModelReasoningChoicesForPicker({
      driverKind: ProviderDriverKind.make("codex"),
      modelSlug: codexModel.slug,
      models: [codexModel],
    });
    expect(codexChoices.kind).toBe("select");
    expect(codexChoices.choices.map((c) => c.id)).toEqual(["low", "medium", "high", "xhigh"]);

    const claudeChoices = resolveModelReasoningChoicesForPicker({
      driverKind: ProviderDriverKind.make("claudeAgent"),
      modelSlug: claudeModel.slug,
      models: [claudeModel],
    });
    expect(claudeChoices.kind).toBe("select");
    expect(claudeChoices.choices.map((c) => c.id)).toEqual(["low", "medium", "high", "max"]);

    const plainChoices = resolveModelReasoningChoicesForPicker({
      driverKind: ProviderDriverKind.make("codex"),
      modelSlug: plainModel.slug,
      models: [plainModel],
    });
    expect(plainChoices.kind).toBe("none");
    expect(plainChoices.choices).toEqual([]);

    const opts = buildProviderOptionsForEffortChoice({
      driverKind: ProviderDriverKind.make("codex"),
      modelSlug: codexModel.slug,
      models: [codexModel],
      targetEffort: "xhigh",
    });
    expect(opts).toBeDefined();
    expect(JSON.stringify(opts)).toContain("xhigh");
  });

  it("builds smart default 5-tier mappings across harnesses and resolves matching active tier cleanly", () => {
    const codexModel = makeModel("gpt-5.4", "GPT-5.4", ["low", "medium", "high", "xhigh"]);
    const claudeModel = makeModel("claude-opus-4-6", "Claude Opus 4.6", [
      "low",
      "medium",
      "high",
      "max",
    ]);
    const codexEntry = makeInstanceEntry("codex", "codex", "Codex", [codexModel]);
    const claudeEntry = makeInstanceEntry("claudeAgent", "claudeAgent", "Claude", [claudeModel]);

    const tiers = buildSmartDefaultCustomEffortTiers({
      instanceEntries: [codexEntry, claudeEntry],
      modelOptionsByInstance: new Map([
        [codexEntry.instanceId, [{ slug: codexModel.slug, name: codexModel.name }]],
        [claudeEntry.instanceId, [{ slug: claudeModel.slug, name: claudeModel.name }]],
      ]),
      activeInstanceId: codexEntry.instanceId,
      activeModel: codexModel.slug,
    });

    expect(Object.keys(tiers)).toEqual(["low", "med", "high", "max", "ultra"]);
    expect(tiers.low?.effort).toBe("low");
    expect(tiers.ultra?.effort).toBe("xhigh");

    const matchedLow = findMatchingCustomEffortTier({
      tiers,
      activeInstanceId: tiers.low!.instanceId,
      activeModel: tiers.low!.model,
      currentEffort: tiers.low!.effort,
    });
    expect(matchedLow).toBe("low");
  });
});
