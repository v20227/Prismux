import {
  stripDisplayedPlanMarkdown,
  proposedPlanTitle,
} from "@prismux/core-shared/proposedPlanText";
import { msg } from "gt-react";

import { m, type MessageResolver } from "./i18n/messages";

export function buildCollapsedProposedPlanPreviewMarkdown(
  planMarkdown: string,
  options?: {
    maxLines?: number;
  },
  resolve: MessageResolver = m,
): string {
  const maxLines = options?.maxLines ?? 8;
  const lines = stripDisplayedPlanMarkdown(planMarkdown)
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => line.trimEnd());
  const previewLines: string[] = [];
  let visibleLineCount = 0;
  let hasMoreContent = false;

  for (const line of lines) {
    const isVisibleLine = line.trim().length > 0;
    if (isVisibleLine && visibleLineCount >= maxLines) {
      hasMoreContent = true;
      break;
    }
    previewLines.push(line);
    if (isVisibleLine) {
      visibleLineCount += 1;
    }
  }

  while (previewLines.length > 0 && previewLines.at(-1)?.trim().length === 0) {
    previewLines.pop();
  }

  if (previewLines.length === 0) {
    return proposedPlanTitle(planMarkdown) ?? resolve(msg("Plan preview unavailable."));
  }

  if (hasMoreContent) {
    previewLines.push("", "...");
  }

  return previewLines.join("\n");
}

function sanitizePlanFileSegment(input: string): string {
  const sanitized = input
    .toLowerCase()
    .replace(/[`'".,!?()[\]{}]+/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized.length > 0 ? sanitized : "plan";
}

export const PLAN_IMPLEMENTATION_PROMPT_PREFIX = "PLEASE IMPLEMENT THIS PLAN:\n";

const CLOSED_PROPOSED_PLAN_BLOCK_RE = /<proposed_plan\b[^>]*>[\s\S]*?<\/proposed_plan>/giu;
const UNCLOSED_PROPOSED_PLAN_TAIL_RE = /<proposed_plan\b[^>]*>[\s\S]*$/iu;
const STRAY_PROPOSED_PLAN_TAG_RE = /<\/?proposed_plan\b[^>]*>/giu;
const CLOSED_WALKTHROUGH_BLOCK_RE = /<walkthrough\b[^>]*>([\s\S]*?)<\/walkthrough>/giu;
const STRAY_WALKTHROUGH_TAG_RE = /<\/?walkthrough\b[^>]*>/giu;

/**
 * Cleans assistant message text for bubble display so `<proposed_plan>` / `</proposed_plan>`
 * and `<walkthrough>` / `</walkthrough>` tags NEVER leak into chat prose, and omits the
 * duplicated plan body once a ProposedPlanCard is rendered for the turn.
 */
export function sanitizeAssistantMessageForProposedPlanDisplay(
  text: string,
  options: { readonly hasProposedPlanCard: boolean; readonly streaming: boolean },
): string {
  if (!text) return text;
  if (!/<\/?(?:proposed_plan|walkthrough)\b/iu.test(text)) {
    return text;
  }
  let cleaned = text;
  if (options.hasProposedPlanCard) {
    cleaned = cleaned.replace(CLOSED_PROPOSED_PLAN_BLOCK_RE, "");
    if (options.streaming) {
      cleaned = cleaned.replace(UNCLOSED_PROPOSED_PLAN_TAIL_RE, "");
    }
  } else {
    cleaned = cleaned.replace(
      /<proposed_plan\b[^>]*>([\s\S]*?)<\/proposed_plan>/giu,
      (_match, inner: string) => inner.trim(),
    );
  }
  return cleaned
    .replace(STRAY_PROPOSED_PLAN_TAG_RE, "")
    .replace(STRAY_WALKTHROUGH_TAG_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts `<walkthrough>...</walkthrough>` body from assistant prose when present.
 */
export function extractWalkthroughMarkdownFromText(text: string): string | null {
  if (!text) return null;
  let last: string | null = null;
  CLOSED_WALKTHROUGH_BLOCK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CLOSED_WALKTHROUGH_BLOCK_RE.exec(text)) !== null) {
    const inner = (match[1] ?? "").trim();
    if (inner.length > 0) last = inner;
  }
  return last;
}

/**
 * Extracts a concise plain-text 1-3 line summary from plan/walkthrough Markdown for
 * 1:1 AGY Desktop artifact cards (never dumping full Markdown bodies inline).
 */
export function extractArtifactCardSummary(
  markdown: string,
  fallback = "",
  maxChars = 240,
): string {
  const cleanedSource = markdown
    .replace(STRAY_PROPOSED_PLAN_TAG_RE, "")
    .replace(STRAY_WALKTHROUGH_TAG_RE, "")
    .replace(/\r\n/g, "\n");
  const lines = cleanedSource.split("\n");
  let customHeading: string | null = null;
  let inCodeFence = false;
  const snippets: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !line) continue;
    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1?.[1] && customHeading === null) {
      const candidate = h1[1].trim().replace(/[*_`~]/g, "");
      if (
        candidate.length > 0 &&
        !/^(?:implementation\s+plan|proposed\s+plan|walkthrough|实施计划|变更回顾)$/iu.test(
          candidate,
        )
      ) {
        customHeading = candidate;
      }
      continue;
    }
    if (/^#{2,6}\s+/.test(line) || /^[-*_]{3,}$/.test(line) || line.startsWith("|")) {
      continue;
    }
    const plain = line
      .replace(/^>\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`~]/g, "")
      .trim();
    if (plain.length > 0) {
      snippets.push(plain);
      if (snippets.join(" ").length >= maxChars) break;
    }
  }

  const body = snippets.join(" ").trim();
  const combined =
    customHeading && body && !body.startsWith(customHeading)
      ? `${customHeading}：${body}`
      : body || customHeading || fallback;
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars - 1).trimEnd()}…`;
}

export function isPlanExecutionPromptText(text: string): boolean {
  return text.trimStart().startsWith(PLAN_IMPLEMENTATION_PROMPT_PREFIX);
}

export function buildProposedPlanMarkdownFilename(planMarkdown: string): string {
  const title = proposedPlanTitle(planMarkdown);
  return `${sanitizePlanFileSegment(title ?? "plan")}.md`;
}

export function normalizePlanMarkdownForExport(planMarkdown: string): string {
  return `${planMarkdown.trimEnd()}\n`;
}

export function downloadPlanAsTextFile(filename: string, contents: string): void {
  const blob = new Blob([contents], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
