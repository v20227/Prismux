import { ProviderDriverKind } from "@prismux/core-contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatPickerBadgeModelCodeName,
  measureTelemetryVisualUnits,
  resolveEffortSemanticColors,
  resolveTelemetryLabelSizeClass,
  retainedModelWhileProviderLocked,
} from "./ProviderModelPicker.logic";

const claude = ProviderDriverKind.make("claudeAgent");
const opus = { slug: "claude-opus-5-5", name: "Claude Opus 5.5", shortName: "Opus 5.5" };
const sonnet = { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", shortName: "Sonnet 5.5" };
const retained = (enabled: boolean, isAvailable: boolean, models = [sonnet, opus]) =>
  retainedModelWhileProviderLocked({ driverKind: claude, enabled, isAvailable, models }, opus.slug);

describe("retainedModelWhileProviderLocked", () => {
  it("shows a hidden saved model while its provider cannot run", () => {
    expect(retained(false, true)).toBe(opus);
    expect(retained(true, false)).toBe(opus);
    expect(retained(false, true, [sonnet])).toEqual({ slug: opus.slug, name: opus.slug });
    expect(retained(true, true)).toBeUndefined();
    expect(retainedModelWhileProviderLocked(null, opus.slug)).toBeUndefined();
  });
});

describe("Monolith Console badge helpers", () => {
  it("extracts crisp model codenames for the 60px bottom-left telemetry tile", () => {
    expect(formatPickerBadgeModelCodeName("GPT 6.3 Astra", "gpt-6.3-astra")).toBe("Astra");
    expect(formatPickerBadgeModelCodeName("Gemini 4 Neon", "gemini-4-neon")).toBe("Neon");
    expect(formatPickerBadgeModelCodeName("Claude Opus 5.5", "claude-opus-5-5")).toBe("Opus");
    expect(formatPickerBadgeModelCodeName("DeepSeek-V4.1-Flash", "deepseek-v4.1-flash")).toBe(
      "V4.1",
    );
    expect(formatPickerBadgeModelCodeName("Minimax-M4", "minimax-m4")).toBe("M4");
    expect(formatPickerBadgeModelCodeName("Orchestrator (Neon)", "orchestrator-neon")).toBe("Orch");
  });

  it("maps effort levels to distinct Dark and WCAG-darkened Light semantic colors", () => {
    const low = resolveEffortSemanticColors("low");
    const med = resolveEffortSemanticColors("medium");
    const high = resolveEffortSemanticColors("high");
    const max = resolveEffortSemanticColors("max");
    const ultra = resolveEffortSemanticColors("ultra");
    expect(new Set([low.dark, med.dark, high.dark, max.dark, ultra.dark]).size).toBe(5);
    expect(new Set([low.light, med.light, high.light, max.light, ultra.light]).size).toBe(5);
    expect(max.dark).not.toBe(max.light);
  });

  it("adaptively shrinks telemetry badge typography only when label width approaches 60px limit", () => {
    expect(measureTelemetryVisualUnits("Astra")).toBeLessThanOrEqual(6.2);
    expect(resolveTelemetryLabelSizeClass("Astra")).toBe("text-[11px]");
    expect(resolveTelemetryLabelSizeClass("Max")).toBe("text-[11px]");
    expect(resolveTelemetryLabelSizeClass("Sonnet")).toBe("text-[11px]");
    expect(resolveTelemetryLabelSizeClass("Hydrogen")).toBe("text-[10px]");
    expect(resolveTelemetryLabelSizeClass("Ultracode")).toBe("text-[9px]");
    expect(resolveTelemetryLabelSizeClass("SuperLongCodename")).toBe("text-[8.5px]");
  });
});
