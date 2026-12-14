import { ProviderDriverKind, ProviderInstanceId } from "@prismux/core-contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  LEGACY_MASCOT_ID_ALIASES,
  MASCOT_EASTER_EGG_TAP_THRESHOLD,
  MASCOT_EASTER_EGG_TAP_WINDOW_MS,
  MASCOT_EASTER_EGG_URL,
  MODEL_MASCOT_DISPLAY_NAMES,
  normalizeMascotOverrideHarnessId,
  recordMascotEasterTap,
  resolveCanonicalMascotModelId,
  resolveComposerMascotHarness,
  resolveEffectiveMascotSelection,
  resolveMascotAtlasTarget,
  resolveMascotDisplayLabel,
  resolveMascotIdFromModel,
  type MascotCatalogEntry,
} from "./composerMascotHarness";

describe("resolveComposerMascotHarness", () => {
  it("normalizes all 12 canonical model IDs and legacy agent/harness aliases while safely falling back removed pi", () => {
    expect(Object.keys(MODEL_MASCOT_DISPLAY_NAMES)).toEqual([
      "claude",
      "gemini",
      "gpt",
      "deepseek",
      "glm",
      "qwen",
      "grok",
      "minimax",
      "kimi",
      "hunyuan",
      "muse",
      "mimo",
    ]);
    expect(LEGACY_MASCOT_ID_ALIASES["claude-code"]).toBe("claude");
    expect(LEGACY_MASCOT_ID_ALIASES.antigravity).toBe("gemini");
    expect(LEGACY_MASCOT_ID_ALIASES.codex).toBe("gpt");
    expect(LEGACY_MASCOT_ID_ALIASES.dsh).toBe("deepseek");
    expect(LEGACY_MASCOT_ID_ALIASES.zcode).toBe("glm");
    expect(LEGACY_MASCOT_ID_ALIASES.qoder).toBe("qwen");
    expect(LEGACY_MASCOT_ID_ALIASES.grokbuild).toBe("grok");

    const cases: ReadonlyArray<{
      readonly raw: string;
      readonly id: string;
      readonly label: string;
    }> = [
      { raw: "claude", id: "claude", label: "Claude" },
      { raw: "claude-code", id: "claude", label: "Claude" },
      { raw: "gemini", id: "gemini", label: "Gemini" },
      { raw: "antigravity", id: "gemini", label: "Gemini" },
      { raw: "agy", id: "gemini", label: "Gemini" },
      { raw: "gpt", id: "gpt", label: "GPT" },
      { raw: "codex", id: "gpt", label: "GPT" },
      { raw: "openai", id: "gpt", label: "GPT" },
      { raw: "deepseek", id: "deepseek", label: "DeepSeek" },
      { raw: "dsh", id: "deepseek", label: "DeepSeek" },
      { raw: "glm", id: "glm", label: "GLM" },
      { raw: "zcode", id: "glm", label: "GLM" },
      { raw: "qwen", id: "qwen", label: "Qwen" },
      { raw: "qoder", id: "qwen", label: "Qwen" },
      { raw: "grok", id: "grok", label: "Grok" },
      { raw: "grokbuild", id: "grok", label: "Grok" },
      { raw: "minimax", id: "minimax", label: "MiniMax" },
      { raw: "kimi", id: "kimi", label: "Kimi" },
      { raw: "hunyuan", id: "hunyuan", label: "Hunyuan" },
      { raw: "muse", id: "muse", label: "Muse" },
      { raw: "muse-code", id: "muse", label: "Muse" },
      { raw: "musecode", id: "muse", label: "Muse" },
      { raw: "llama", id: "muse", label: "Muse" },
      { raw: "mimo", id: "mimo", label: "MiMo" },
    ];

    for (const item of cases) {
      expect(resolveCanonicalMascotModelId(item.raw)).toBe(item.id);
      const resolved = resolveComposerMascotHarness({
        providerStatus: {
          instanceId: ProviderInstanceId.make("custom-alias-99"),
          driver: ProviderDriverKind.make("acpRegistry"),
          canonicalHarnessId: item.raw,
        },
      });
      expect(resolved).toEqual({
        harnessId: item.id,
        displayLabel: item.label,
        source: "canonical",
      });
    }

    // Removed `pi` falls back cleanly to `"default"` instead of emitting a removed ID.
    expect(resolveCanonicalMascotModelId("pi")).toBeNull();
    expect(
      resolveComposerMascotHarness({
        providerStatus: {
          instanceId: ProviderInstanceId.make("acp-pi-1"),
          driver: ProviderDriverKind.make("acpRegistry"),
          canonicalHarnessId: "pi",
        },
      }),
    ).toEqual({
      harnessId: "default",
      displayLabel: "Prismux",
      source: "fallback",
    });
  });

  it("switches mascot immediately when selectedModel changes even under the same Harness, and falls back to normalized Harness model ID for unknown models", () => {
    const dshProvider = {
      instanceId: ProviderInstanceId.make("acp-work-1"),
      driver: ProviderDriverKind.make("acpRegistry"),
      canonicalHarnessId: "dsh",
    };

    const modelCases: ReadonlyArray<{
      readonly selectedModel: string;
      readonly expectedId: string;
      readonly expectedLabel: string;
    }> = [
      { selectedModel: "claude-sonnet-4-6", expectedId: "claude", expectedLabel: "Claude" },
      {
        selectedModel: "anthropic/claude-opus-4-6",
        expectedId: "claude",
        expectedLabel: "Claude",
      },
      { selectedModel: "gpt-5.4", expectedId: "gpt", expectedLabel: "GPT" },
      { selectedModel: "gpt-6.1-sol", expectedId: "gpt", expectedLabel: "GPT" },
      { selectedModel: "o3-mini", expectedId: "gpt", expectedLabel: "GPT" },
      { selectedModel: "gemini-2.5-pro", expectedId: "gemini", expectedLabel: "Gemini" },
      { selectedModel: "Gemini 4 Neon", expectedId: "gemini", expectedLabel: "Gemini" },
      { selectedModel: "deepseek-r1", expectedId: "deepseek", expectedLabel: "DeepSeek" },
      { selectedModel: "Minimax-M4 · 付费组", expectedId: "minimax", expectedLabel: "MiniMax" },
      { selectedModel: "grok-4", expectedId: "grok", expectedLabel: "Grok" },
      { selectedModel: "glm-4.5", expectedId: "glm", expectedLabel: "GLM" },
      { selectedModel: "qwen3-coder-plus", expectedId: "qwen", expectedLabel: "Qwen" },
      { selectedModel: "moonshotai/kimi-k2-thinking", expectedId: "kimi", expectedLabel: "Kimi" },
      { selectedModel: "moonshot-v1-128k", expectedId: "kimi", expectedLabel: "Kimi" },
      { selectedModel: "dashscope/kimi-k2", expectedId: "kimi", expectedLabel: "Kimi" },
      { selectedModel: "tencent/hunyuan-t1", expectedId: "hunyuan", expectedLabel: "Hunyuan" },
      { selectedModel: "混元-T1-Latest", expectedId: "hunyuan", expectedLabel: "Hunyuan" },
      { selectedModel: "hy4-turbo", expectedId: "hunyuan", expectedLabel: "Hunyuan" },
      { selectedModel: "tencent/hy3", expectedId: "hunyuan", expectedLabel: "Hunyuan" },
      { selectedModel: "muse", expectedId: "muse", expectedLabel: "Muse" },
      { selectedModel: "muse-code", expectedId: "muse", expectedLabel: "Muse" },
      { selectedModel: "musecode", expectedId: "muse", expectedLabel: "Muse" },
      { selectedModel: "muse-spark", expectedId: "muse", expectedLabel: "Muse" },
      { selectedModel: "meta/muse-spark-v1", expectedId: "muse", expectedLabel: "Muse" },
      {
        selectedModel: "openrouter/meta-llama/llama-4-maverick",
        expectedId: "muse",
        expectedLabel: "Muse",
      },
      { selectedModel: "ollama/llama3.3:70b", expectedId: "muse", expectedLabel: "Muse" },
      { selectedModel: "meta/custom-instruct", expectedId: "muse", expectedLabel: "Muse" },
      { selectedModel: "羊驼-70B", expectedId: "muse", expectedLabel: "Muse" },
      { selectedModel: "xiaomi/mimo-v2-pro", expectedId: "mimo", expectedLabel: "MiMo" },
      { selectedModel: "MiMo-7B-RL", expectedId: "mimo", expectedLabel: "MiMo" },
      { selectedModel: "小米大模型", expectedId: "mimo", expectedLabel: "MiMo" },
      { selectedModel: "米莫-v2", expectedId: "mimo", expectedLabel: "MiMo" },
      // Model name takes priority over vendor prefix when routed across providers.
      { selectedModel: "tencent/deepseek-r1", expectedId: "deepseek", expectedLabel: "DeepSeek" },
      { selectedModel: "ollama/qwen3-coder", expectedId: "qwen", expectedLabel: "Qwen" },
    ];

    for (const item of modelCases) {
      expect(resolveMascotIdFromModel(item.selectedModel)).toEqual({
        harnessId: item.expectedId,
        displayLabel: item.expectedLabel,
      });
      const result = resolveComposerMascotHarness({
        selectedModel: item.selectedModel,
        providerStatus: dshProvider,
      });
      expect(result).toEqual({
        harnessId: item.expectedId,
        displayLabel: item.expectedLabel,
        source: "model",
      });
    }

    // Unrecognized custom model name falls back cleanly to the active Harness's canonical model ID.
    const unknownModelResult = resolveComposerMascotHarness({
      selectedModel: "custom-internal-model-v1",
      providerStatus: dshProvider,
    });
    expect(unknownModelResult).toEqual({
      harnessId: "deepseek",
      displayLabel: "DeepSeek",
      source: "canonical",
    });

    // Removed `pi` and unrelated substrings must not match any mascot.
    expect(resolveMascotIdFromModel("pi-2.5")).toBeNull();
    expect(resolveMascotIdFromModel("copilot-next")).toBeNull();
    expect(resolveMascotIdFromModel("rapid-v2")).toBeNull();
    expect(resolveMascotIdFromModel("ollama/custom-model")).toBeNull();
    expect(resolveMascotIdFromModel("ollama:phi4-mini")).toBeNull();
    expect(resolveMascotIdFromModel("metadata-router-v1")).toBeNull();
    expect(resolveMascotIdFromModel("museum-guide-v1")).toBeNull();
    expect(resolveMascotIdFromModel("amused-bot")).toBeNull();
    expect(resolveMascotIdFromModel("python3-coder")).toBeNull();
    expect(resolveMascotIdFromModel("hybrid-reasoner-v2")).toBeNull();
  });

  it("falls back cleanly from canonicalHarnessId -> driver -> instanceId -> default with pure model IDs", () => {
    expect(
      resolveComposerMascotHarness({
        driverKind: "claudeAgent",
      }),
    ).toEqual({
      harnessId: "claude",
      displayLabel: "Claude",
      source: "driver",
    });

    expect(
      resolveComposerMascotHarness({
        driverKind: "acpRegistry",
        instanceId: "acp-zcode-work",
      }),
    ).toEqual({
      harnessId: "glm",
      displayLabel: "GLM",
      source: "instance",
    });

    expect(
      resolveComposerMascotHarness({
        driverKind: "acpRegistry",
        instanceId: "mystery-agent-1",
      }),
    ).toEqual({
      harnessId: "default",
      displayLabel: "Prismux",
      source: "fallback",
    });
  });

  it("degrades smoothly to the default ready claude atlas when a model is pending, removed (pi), or unknown", () => {
    const catalog: ReadonlyArray<MascotCatalogEntry> = [
      { harnessId: "claude", displayName: "Claude", status: "ready", hasAtlas: true },
      { harnessId: "deepseek", displayName: "DeepSeek", status: "ready", hasAtlas: true },
      { harnessId: "qwen", displayName: "Qwen", status: "pending", hasAtlas: false },
    ];

    expect(resolveMascotAtlasTarget("deepseek", catalog)?.harnessId).toBe("deepseek");
    expect(resolveMascotAtlasTarget("dsh", catalog)?.harnessId).toBe("deepseek");
    expect(resolveMascotAtlasTarget("qwen", catalog, "claude")?.harnessId).toBe("claude");
    expect(resolveMascotAtlasTarget("qoder", catalog, "claude")?.harnessId).toBe("claude");
    expect(resolveMascotAtlasTarget("pi", catalog, "claude")?.harnessId).toBe("claude");
    expect(resolveMascotAtlasTarget("unknown", catalog, "claude")?.harnessId).toBe("claude");

    expect(resolveMascotDisplayLabel("qoder", catalog)).toBe("Qwen");
    expect(resolveMascotDisplayLabel("codex", catalog)).toBe("GPT");
    expect(resolveMascotDisplayLabel("zcode", catalog)).toBe("GLM");
    expect(resolveMascotDisplayLabel("antigravity", catalog)).toBe("Gemini");
    expect(resolveMascotDisplayLabel("dsh", catalog)).toBe("DeepSeek");
    expect(resolveMascotDisplayLabel("claude-code", catalog)).toBe("Claude");
    expect(resolveMascotDisplayLabel("grokbuild", catalog)).toBe("Grok");
    expect(resolveMascotDisplayLabel("kimi", catalog)).toBe("Kimi");
    expect(resolveMascotDisplayLabel("hunyuan", catalog)).toBe("Hunyuan");
    expect(resolveMascotDisplayLabel("muse", catalog)).toBe("Muse");
    expect(resolveMascotDisplayLabel("mimo", catalog)).toBe("MiMo");
  });

  it("triggers the FX Simple easter egg after 5 rapid taps within the rolling window", () => {
    expect(MASCOT_EASTER_EGG_URL).toBe(
      "https://www.bilibili.com/toy/fx-simple/index.html?spm_id_from=333.40216.59038633039872.0",
    );
    expect(MASCOT_EASTER_EGG_TAP_THRESHOLD).toBe(5);

    let state = { timestamps: [] as readonly number[], triggered: false };
    for (let i = 0; i < 4; i += 1) {
      state = recordMascotEasterTap(state.timestamps, 1_000 + i * 250);
      expect(state.triggered).toBe(false);
    }
    state = recordMascotEasterTap(state.timestamps, 2_000);
    expect(state.triggered).toBe(true);
    expect(state.timestamps).toEqual([]);

    // Expired taps outside the rolling window do not accumulate into a trigger.
    let slow = recordMascotEasterTap([], 1_000);
    slow = recordMascotEasterTap(slow.timestamps, 1_000 + MASCOT_EASTER_EGG_TAP_WINDOW_MS + 50);
    expect(slow.triggered).toBe(false);
    expect(slow.timestamps).toHaveLength(1);
  });

  it("supports optional user companion override with legacy alias normalization and safe pi reset", () => {
    const catalog: ReadonlyArray<MascotCatalogEntry> = [
      { harnessId: "gemini", displayName: "Gemini", status: "ready", hasAtlas: true },
      { harnessId: "grok", displayName: "Grok", status: "ready", hasAtlas: true },
      { harnessId: "minimax", displayName: "MiniMax", status: "ready", hasAtlas: true },
      { harnessId: "muse", displayName: "Muse", status: "ready", hasAtlas: true },
      { harnessId: "qwen", displayName: "Qwen", status: "pending", hasAtlas: false },
    ];

    expect(normalizeMascotOverrideHarnessId(null)).toBeNull();
    expect(normalizeMascotOverrideHarnessId("auto")).toBeNull();
    expect(normalizeMascotOverrideHarnessId("AGY")).toBe("gemini");
    expect(normalizeMascotOverrideHarnessId("claude-code")).toBe("claude");
    expect(normalizeMascotOverrideHarnessId("dsh")).toBe("deepseek");
    expect(normalizeMascotOverrideHarnessId("llama")).toBe("muse");
    expect(normalizeMascotOverrideHarnessId("minimax")).toBe("minimax");
    expect(normalizeMascotOverrideHarnessId("pi")).toBeNull();
    expect(normalizeMascotOverrideHarnessId("unknown-id")).toBeNull();
    expect(normalizeMascotOverrideHarnessId("../bad")).toBeNull();

    // Default auto mode follows detected model ID.
    expect(
      resolveEffectiveMascotSelection({
        detectedHarnessId: "gemini",
        overrideHarnessId: null,
        catalogEntries: catalog,
      }),
    ).toEqual({
      detectedHarnessId: "gemini",
      effectiveHarnessId: "gemini",
      isOverridden: false,
    });

    // Legacy override aliases seamlessly pin their canonical model companion.
    expect(
      resolveEffectiveMascotSelection({
        detectedHarnessId: "gemini",
        overrideHarnessId: "grokbuild",
        catalogEntries: catalog,
      }),
    ).toEqual({
      detectedHarnessId: "gemini",
      effectiveHarnessId: "grok",
      isOverridden: true,
    });

    // Removed `pi` or pending overrides gracefully fall back to the active model.
    expect(
      resolveEffectiveMascotSelection({
        detectedHarnessId: "gemini",
        overrideHarnessId: "pi",
        catalogEntries: catalog,
      }),
    ).toEqual({
      detectedHarnessId: "gemini",
      effectiveHarnessId: "gemini",
      isOverridden: false,
    });

    expect(
      resolveEffectiveMascotSelection({
        detectedHarnessId: "gemini",
        overrideHarnessId: "qoder",
        catalogEntries: catalog,
      }),
    ).toEqual({
      detectedHarnessId: "gemini",
      effectiveHarnessId: "gemini",
      isOverridden: false,
    });
  });
});
