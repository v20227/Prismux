import * as Schema from "effect/Schema";

export const TEXT_GENERATION_BLOCK_CODES = {
  antigravity_waiver_required: "ERR_TITLE_GEN_AGY_WAIVER_REQUIRED",
  antigravity_profile_hooks_or_mcp: "ERR_TITLE_GEN_AGY_PROFILE_HOOKS_OR_MCP",
  google_subscription_blocked: "ERR_TITLE_GEN_GOOGLE_SUBSCRIPTION_BLOCKED",
  pi_extension_model_unsupported: "ERR_TITLE_GEN_PI_EXTENSION_MODEL_UNSUPPORTED",
} as const;

export const TextGenerationBlockReason = Schema.Literals([
  "antigravity_waiver_required",
  "antigravity_profile_hooks_or_mcp",
  "google_subscription_blocked",
  "pi_extension_model_unsupported",
]);
export type TextGenerationBlockReason = typeof TextGenerationBlockReason.Type;

const VALID_REASONS = new Set<string>([
  "antigravity_waiver_required",
  "antigravity_profile_hooks_or_mcp",
  "google_subscription_blocked",
  "pi_extension_model_unsupported",
]);

export function isDeterministicTextGenerationBlockReason(
  value: unknown,
): value is TextGenerationBlockReason {
  return typeof value === "string" && VALID_REASONS.has(value);
}

/**
 * Parses a structured block reason from a TextGenerationError detail or message.
 * Matches explicit ERR_TITLE_GEN_* codes first and falls back to legacy diagnostic strings.
 */
export function parseTextGenerationBlockReason(
  detail: string | null | undefined,
): TextGenerationBlockReason | null {
  if (typeof detail !== "string") return null;
  const text = detail.trim();
  if (text.length === 0) return null;

  if (text.includes(TEXT_GENERATION_BLOCK_CODES.antigravity_waiver_required)) {
    return "antigravity_waiver_required";
  }
  if (text.includes(TEXT_GENERATION_BLOCK_CODES.antigravity_profile_hooks_or_mcp)) {
    return "antigravity_profile_hooks_or_mcp";
  }
  if (text.includes(TEXT_GENERATION_BLOCK_CODES.google_subscription_blocked)) {
    return "google_subscription_blocked";
  }
  if (text.includes(TEXT_GENERATION_BLOCK_CODES.pi_extension_model_unsupported)) {
    return "pi_extension_model_unsupported";
  }

  const lower = text.toLowerCase();
  if (
    lower.includes("subscription-risk-waiver") ||
    (lower.includes("antigravity") && lower.includes("waiver"))
  ) {
    return "antigravity_waiver_required";
  }
  if (lower.includes("global hooks") && lower.includes("mcp")) {
    return "antigravity_profile_hooks_or_mcp";
  }
  if (
    lower.includes("personal google") ||
    lower.includes("google ai ultra") ||
    lower.includes("gemini cli via personal google oauth")
  ) {
    return "google_subscription_blocked";
  }
  if (lower.includes("--no-extensions") || lower.includes("extension model")) {
    return "pi_extension_model_unsupported";
  }
  return null;
}
