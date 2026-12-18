/**
 * Shared Prismux Plan Mode helpers used across all 6+1 agent adapters so every agent
 * (native Plan engines and Prismux-managed Plan engines alike) cleanly handles `/plan`,
 * enforces read-only planning guidance, and emits a canonical `proposed_plan` artifact
 * that automatically opens Prismux's right-sidebar `PlanReviewPanel` with Proceed execution.
 */

const LEADING_PLAN_COMMAND_PATTERN = /^([ \t]*)\/plan(?:[ \t\r\n]+([\s\S]*))?$/iu;
const PROPOSED_PLAN_TAG_PATTERN = /<proposed_plan\b[^>]*>([\s\S]*?)<\/proposed_plan>/giu;
const CLOSED_PROPOSED_PLAN_BLOCK_PATTERN = /<proposed_plan\b[^>]*>[\s\S]*?<\/proposed_plan>/giu;
const UNCLOSED_PROPOSED_PLAN_TAIL_PATTERN = /<proposed_plan\b[^>]*>[\s\S]*$/iu;
const STRAY_PROPOSED_PLAN_TAG_PATTERN = /<\/?proposed_plan\b[^>]*>/giu;
const WALKTHROUGH_TAG_PATTERN = /<walkthrough\b[^>]*>([\s\S]*?)<\/walkthrough>/giu;
const STRAY_WALKTHROUGH_TAG_PATTERN = /<\/?walkthrough\b[^>]*>/giu;

/**
 * Default planning instruction sent when a user submits `/plan` with no trailing text
 * directly to a turn (though bare `/plan` normally toggles plan mode without starting a turn).
 */
export const DEFAULT_EMPTY_PLAN_PROMPT =
  "Analyze the current workspace and propose a concrete, step-by-step implementation plan.";

/**
 * Structured Plan Mode guidance injected for agents without a native plan-submission tool
 * (DSH, Pi, OpenCode, generic ACP) and appended when Prismux manages Plan Mode.
 */
export const PRISMUX_STRUCTURED_PLAN_INSTRUCTIONS = `## Prismux interaction mode: Plan

Investigate with read-only actions only. Do NOT edit, create, delete, or move files, and do NOT run commands that modify repository or system state. Resolve discoverable facts directly before asking questions.

When the requirements are decision-complete and you are ready to present your implementation plan, wrap the complete Markdown plan inside a single \`<proposed_plan>...</proposed_plan>\` block (starting with a \`# <Plan Title>\` heading and concrete ordered steps) and stop without implementing it:

<proposed_plan>
# Implementation Plan
...
</proposed_plan>

Treat this mode as active until Prismux supplies a different interaction-mode instruction.`;

export interface LeadingPlanCommandParse {
  readonly matched: boolean;
  readonly body: string;
}

/**
 * Detects a leading `/plan` slash command and returns the body text after `/plan`.
 */
export function parseLeadingPlanCommand(text: string): LeadingPlanCommandParse {
  const match = LEADING_PLAN_COMMAND_PATTERN.exec(text);
  if (!match) {
    return { matched: false, body: text };
  }
  return {
    matched: true,
    body: (match[2] ?? "").trim(),
  };
}

/**
 * Strips a leading `/plan` slash command for providers that do NOT natively parse `/plan`
 * slash text (Claude SDK headless, Codex app-server, DSH ACP, OpenCode, Pi, generic ACP).
 * Leaves non-`/plan` messages untouched.
 */
export function stripLeadingPlanCommandForProvider(text: string): string {
  const parsed = parseLeadingPlanCommand(text);
  if (!parsed.matched) return text;
  return parsed.body.length > 0 ? parsed.body : DEFAULT_EMPTY_PLAN_PROMPT;
}

/**
 * Strips `<proposed_plan>` / `</proposed_plan>` wrapper tags from displayed assistant prose
 * while keeping inner markdown readable (including streaming unclosed tags).
 */
export function unwrapProposedPlanTags(text: string): string {
  return text
    .replace(PROPOSED_PLAN_TAG_PATTERN, (_match, inner: string) => inner.trim())
    .replace(STRAY_PROPOSED_PLAN_TAG_PATTERN, "")
    .replace(STRAY_WALKTHROUGH_TAG_PATTERN, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Removes complete (and optional streaming unclosed) `<proposed_plan>...</proposed_plan>` blocks
 * from assistant prose once a dedicated ProposedPlanCard is already displayed, preventing both
 * raw XML tag leakage and duplicate full-plan walls of text.
 */
export function stripProposedPlanBlocks(
  text: string,
  options?: { readonly stripUnclosedTail?: boolean },
): string {
  let cleaned = text.replace(CLOSED_PROPOSED_PLAN_BLOCK_PATTERN, "");
  if (options?.stripUnclosedTail) {
    cleaned = cleaned.replace(UNCLOSED_PROPOSED_PLAN_TAIL_PATTERN, "");
  }
  return cleaned
    .replace(STRAY_PROPOSED_PLAN_TAG_PATTERN, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts a structured walkthrough block wrapped in `<walkthrough>...</walkthrough>`.
 */
export function extractWalkthroughFromAssistantText(text: string): string | null {
  if (!text || text.trim().length === 0) return null;
  let lastBlock: string | null = null;
  WALKTHROUGH_TAG_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WALKTHROUGH_TAG_PATTERN.exec(text)) !== null) {
    const inner = (match[1] ?? "").trim();
    if (inner.length > 0) {
      lastBlock = inner;
    }
  }
  return lastBlock;
}

/**
 * Heuristic detector for structured Markdown implementation plans when an agent in Plan Mode
 * forgets to wrap its response in `<proposed_plan>...</proposed_plan>`.
 * Intentionally avoids triggering on short clarifying questions or error messages.
 */
function looksLikeStructuredMarkdownPlan(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 60) return false;
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 4) return false;

  const hasHeading = lines.some((line) => /^#{1,3}\s+\S/.test(line));
  const stepLines = lines.filter(
    (line) => /^(?:\d+[.)]|[-*+])\s+\S/.test(line) || /^#{2,3}\s+\S/.test(line),
  );
  if (stepLines.length < 3) return false;

  // Avoid misclassifying pure clarification interviews as a finished plan.
  const questionLines = lines.filter((line) => /[?？]\s*$/.test(line));
  if (!hasHeading && questionLines.length >= Math.max(2, Math.floor(stepLines.length / 2))) {
    return false;
  }

  return hasHeading || (trimmed.length >= 160 && stepLines.length >= 4);
}

/**
 * Extracts a canonical Markdown proposed plan from an assistant's final Plan Mode response:
 * 1. Prefers the last non-empty `<proposed_plan>...</proposed_plan>` block.
 * 2. Falls back to structured Markdown plan detection when `allowHeuristicFallback` is true
 *    and no native plan tool was called.
 */
export function extractProposedPlanFromAssistantText(
  text: string,
  options?: { readonly allowHeuristicFallback?: boolean },
): string | null {
  if (!text || text.trim().length === 0) return null;

  let lastTaggedPlan: string | null = null;
  PROPOSED_PLAN_TAG_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROPOSED_PLAN_TAG_PATTERN.exec(text)) !== null) {
    const inner = (match[1] ?? "").trim();
    if (inner.length > 0) {
      lastTaggedPlan = inner;
    }
  }
  if (lastTaggedPlan !== null) {
    return lastTaggedPlan;
  }

  if (options?.allowHeuristicFallback !== false && looksLikeStructuredMarkdownPlan(text)) {
    return text.trim();
  }

  return null;
}
