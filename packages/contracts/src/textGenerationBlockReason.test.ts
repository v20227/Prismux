import { describe, expect, it } from "vite-plus/test";

import {
  isDeterministicTextGenerationBlockReason,
  parseTextGenerationBlockReason,
  TEXT_GENERATION_BLOCK_CODES,
} from "./textGenerationBlockReason.ts";

describe("textGenerationBlockReason", () => {
  it("parses all 4 structured ERR_TITLE_GEN_* codes deterministically", () => {
    expect(
      parseTextGenerationBlockReason(
        `Blocked (${TEXT_GENERATION_BLOCK_CODES.antigravity_waiver_required})`,
      ),
    ).toBe("antigravity_waiver_required");
    expect(
      parseTextGenerationBlockReason(
        `${TEXT_GENERATION_BLOCK_CODES.antigravity_profile_hooks_or_mcp}: profile has hooks`,
      ),
    ).toBe("antigravity_profile_hooks_or_mcp");
    expect(
      parseTextGenerationBlockReason(
        `ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED (${TEXT_GENERATION_BLOCK_CODES.google_subscription_blocked})`,
      ),
    ).toBe("google_subscription_blocked");
    expect(
      parseTextGenerationBlockReason(
        `${TEXT_GENERATION_BLOCK_CODES.pi_extension_model_unsupported}: extension model`,
      ),
    ).toBe("pi_extension_model_unsupported");
  });

  it("falls back cleanly to legacy diagnostic text and ignores transient errors", () => {
    expect(
      parseTextGenerationBlockReason("Sign waiver at /settings/providers#subscription-risk-waiver"),
    ).toBe("antigravity_waiver_required");
    expect(
      parseTextGenerationBlockReason(
        "Antigravity text generation is unavailable for profiles with global hooks or MCP configuration.",
      ),
    ).toBe("antigravity_profile_hooks_or_mcp");
    expect(
      parseTextGenerationBlockReason("Gemini CLI via personal Google OAuth requires tools"),
    ).toBe("google_subscription_blocked");
    expect(parseTextGenerationBlockReason("Cannot run under --no-extensions")).toBe(
      "pi_extension_model_unsupported",
    );
    expect(parseTextGenerationBlockReason("ECONNRESET transient network error")).toBeNull();
    expect(parseTextGenerationBlockReason(null)).toBeNull();
  });

  it("validates known deterministic reasons", () => {
    expect(isDeterministicTextGenerationBlockReason("antigravity_waiver_required")).toBe(true);
    expect(isDeterministicTextGenerationBlockReason("antigravity_profile_hooks_or_mcp")).toBe(true);
    expect(isDeterministicTextGenerationBlockReason("google_subscription_blocked")).toBe(true);
    expect(isDeterministicTextGenerationBlockReason("pi_extension_model_unsupported")).toBe(true);
    expect(isDeterministicTextGenerationBlockReason("network_timeout")).toBe(false);
  });
});
