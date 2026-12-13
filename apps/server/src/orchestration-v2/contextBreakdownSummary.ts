import type {
  OrchestrationV2ContextBreakdownBucketKey,
  OrchestrationV2ContextBreakdownCategorySummary,
  OrchestrationV2ContextBreakdownItem,
  OrchestrationV2ContextBreakdownSummary,
  OrchestrationV2ThreadProjection,
  ProviderThreadId,
  TurnItemId,
} from "@prismux/core-contracts";
import { TurnItemId as TurnItemIdSchema } from "@prismux/core-contracts";
import {
  ATTACHMENT_TOKEN_ALLOWANCE,
  estimateContextTextTokens,
  estimateUnknownPayloadTokens,
  isSyntheticHostToolItem,
} from "@prismux/core-shared/contextTokens";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const MAX_BREAKDOWN_ITEMS = 40;
const MAX_TOOL_OUTPUT_CHARS = 120_000;
const MAX_CONTENT_CHARS = 160_000;

const BUCKET_ORDER: ReadonlyArray<OrchestrationV2ContextBreakdownBucketKey> = [
  "system_prompt",
  "skills",
  "tools",
  "mcp",
  "memory",
  "tool_calls",
  "messages",
];

const CONTEXT_RELEVANT_ITEM_TYPES = [
  "context_injection",
  "user_message",
  "assistant_message",
  "proposed_plan",
  "todo_list",
  "compaction",
  "handoff",
  "reasoning",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
] as const;

export interface RawContextTurnItemRow {
  readonly id: string;
  readonly runId: string | null;
  readonly providerThreadId: string | null;
  readonly ordinal: number;
  readonly type: string;
  readonly status: string;
  readonly payload: Record<string, unknown>;
}

export interface ContextBreakdownRunLike {
  readonly id: string;
  readonly status: string;
  readonly freshContext?: boolean | undefined;
}

interface MutableAggregatedItem {
  readonly id: string;
  readonly bucket: OrchestrationV2ContextBreakdownBucketKey;
  label: string;
  path: string | null;
  badge: string | null;
  count: number;
  estimatedTokens: number;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isMemoryContextInjection(raw: Record<string, unknown>): boolean {
  if (raw.sourceKind === "memory") return true;
  const label = asNonEmptyString(raw.label)?.toLowerCase() ?? "";
  if (label.includes("memory") || label.includes("记忆")) return true;
  const content = typeof raw.content === "string" ? raw.content : "";
  return content.includes("<memories") || content.includes("<memory-delta");
}

const STATIC_CONFIG_BUCKETS = new Set<OrchestrationV2ContextBreakdownBucketKey>([
  "system_prompt",
  "skills",
  "tools",
  "mcp",
  "memory",
]);

function parseMcpToolName(
  toolName: string,
): { readonly server: string; readonly tool: string } | null {
  const trimmed = toolName.trim();
  if (!trimmed) return null;
  // Unwrap display wrappers like "Run mcp_prismux_prismux_chief_check_email"
  const unwrapped = trimmed.replace(/^run\s+/i, "");
  if (unwrapped.startsWith("mcp__")) {
    const rest = unwrapped.slice("mcp__".length);
    const sepIdx = rest.indexOf("__");
    if (sepIdx > 0) {
      return {
        server: rest.slice(0, sepIdx),
        tool: rest.slice(sepIdx + 2) || unwrapped,
      };
    }
    return { server: rest || "mcp", tool: unwrapped };
  }
  // Single-underscore Prismux MCP convention emitted by some ACP/Codex tool wrappers (e.g. `mcp_prismux_...`)
  if (/^mcp_prismux_/i.test(unwrapped)) {
    const tool = unwrapped.slice("mcp_prismux_".length);
    return { server: "prismux", tool: tool || unwrapped };
  }
  // Dot-separated Prismux MCP convention emitted by Antigravity / ACP (e.g. `prismux.prismux_invoke`, `prismux.tool_search`)
  const dotIdx = unwrapped.indexOf(".");
  if (dotIdx > 0 && dotIdx < unwrapped.length - 1 && !unwrapped.includes(" ")) {
    const prefix = unwrapped.slice(0, dotIdx);
    const rest = unwrapped.slice(dotIdx + 1);
    if (
      (prefix.toLowerCase() === "prismux" || prefix.toLowerCase().startsWith("prismux-")) &&
      /^[a-z0-9_.-]+$/i.test(rest)
    ) {
      return { server: prefix.toLowerCase(), tool: rest };
    }
  }
  if (unwrapped.startsWith("prismux_")) {
    return { server: "prismux", tool: unwrapped };
  }
  const colonIdx = unwrapped.indexOf(":");
  if (colonIdx > 0 && colonIdx < unwrapped.length - 1 && !unwrapped.includes(" ")) {
    const prefix = unwrapped.slice(0, colonIdx);
    if (
      /^[a-z0-9._-]+$/i.test(prefix) &&
      !["http", "https", "file"].includes(prefix.toLowerCase())
    ) {
      return { server: prefix, tool: unwrapped.slice(colonIdx + 1) };
    }
  }
  return null;
}

function estimateInferredMcpServerSchemaTokens(
  serverName: string,
  distinctToolCount: number,
): number {
  const lower = serverName.trim().toLowerCase();
  const safeCount = Math.max(1, distinctToolCount);
  // Prismux MCP gateway exposes a calibrated direct core (~1.5k tok; McpToolExposure.ts).
  if (lower === "prismux" || lower.startsWith("prismux-")) {
    return Math.min(3_600, Math.max(1_500, safeCount * 200));
  }
  return Math.min(3_200, Math.max(360, safeCount * 180));
}

function extractSkillNameFromToolCall(toolName: string, input: unknown): string | null {
  const lower = toolName.trim().toLowerCase();
  if (
    lower === "skill" ||
    lower === "load_skill" ||
    lower === "use_skill" ||
    lower === "invoke_skill"
  ) {
    if (input && typeof input === "object") {
      const rec = input as Record<string, unknown>;
      const skillName =
        asNonEmptyString(rec.skill) ??
        asNonEmptyString(rec.name) ??
        asNonEmptyString(rec.skillName);
      if (skillName) return skillName;
    }
    return "skill";
  }
  if (input && typeof input === "object") {
    const rec = input as Record<string, unknown>;
    const candidatePath =
      asNonEmptyString(rec.file_path) ??
      asNonEmptyString(rec.path) ??
      asNonEmptyString(rec.AbsolutePath);
    if (candidatePath && /(?:^|[\\/])skill\.md$/i.test(candidatePath)) {
      const parts = candidatePath.replaceAll("\\", "/").split("/").filter(Boolean);
      return parts.length >= 2 ? parts[parts.length - 2]! : "SKILL.md";
    }
  }
  return null;
}

function extractCommandGroupLabel(commandInput: string): string {
  const firstLine = commandInput.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!firstLine) return "Shell command";
  const cleaned = firstLine.replace(/^(?:cd\s+[^&;]+&&\s*|set\s+\S+\s+&&\s*)/i, "").trim();
  const token = cleaned.split(/\s+/, 2);
  if (
    token.length >= 2 &&
    ["git", "pnpm", "npm", "vp", "cargo", "node", "python", "uv", "go"].includes(
      token[0]!.toLowerCase(),
    )
  ) {
    return `${token[0]} ${token[1]}`;
  }
  const head = token[0] ?? "shell";
  const normalized = head.replace(/^.*[/\\]/, "").replace(/\.exe$/i, "");
  return normalized.length > 0 ? normalized.slice(0, 36) : "Shell command";
}

function estimateContextInjectionTokens(raw: Record<string, unknown>): number {
  if (
    typeof raw.estimatedTokens === "number" &&
    Number.isFinite(raw.estimatedTokens) &&
    raw.estimatedTokens > 0
  ) {
    return Math.round(raw.estimatedTokens);
  }
  let est = 0;
  if (typeof raw.content === "string" && raw.content.length > 0) {
    est += estimateContextTextTokens(
      raw.content.length > MAX_CONTENT_CHARS
        ? raw.content.slice(0, MAX_CONTENT_CHARS)
        : raw.content,
    );
  }
  if (est === 0) {
    if (Array.isArray(raw.sections) && raw.sections.length > 0) {
      est += estimateUnknownPayloadTokens(raw.sections, 32_000);
    }
    if (Array.isArray(raw.entries) && raw.entries.length > 0) {
      est += estimateUnknownPayloadTokens(raw.entries, 32_000);
    }
    if (Array.isArray(raw.files) && raw.files.length > 0) {
      est += estimateUnknownPayloadTokens(raw.files, 16_000);
    }
  }
  if (raw.contentOmitted === true && est < 240) {
    est = 240;
  }
  return est;
}

function isItemInActiveProviderThread(
  item: RawContextTurnItemRow,
  activeProviderThreadId: ProviderThreadId | null,
): boolean {
  if (activeProviderThreadId === null) return true;
  if (item.type === "handoff") {
    const targetId = asNonEmptyString(item.payload.toProviderThreadId);
    return targetId === activeProviderThreadId || item.providerThreadId === activeProviderThreadId;
  }
  return item.providerThreadId === null || item.providerThreadId === activeProviderThreadId;
}

/**
 * Pure full-history context breakdown aggregator.
 * Computes exact post-boundary totals across all unstripped turn items (never truncated by
 * `THREAD_HISTORY_PAGE_POLICY` or `WireProjection` slimming) and emits a compact Top-40 summary.
 */
export function buildContextBreakdownSummaryFromItems(input: {
  readonly activeProviderThreadId: ProviderThreadId | null;
  readonly runs: ReadonlyArray<ContextBreakdownRunLike>;
  readonly items: ReadonlyArray<RawContextTurnItemRow>;
  readonly messageTextById?: ReadonlyMap<string, string> | undefined;
}): OrchestrationV2ContextBreakdownSummary {
  const { activeProviderThreadId, runs, items, messageTextById } = input;
  const rolledBackRunIds = new Set<string>(
    runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  let lastFreshContextRunId: string | null = null;
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i]!;
    if (run.status !== "rolled_back" && run.freshContext === true) {
      lastFreshContextRunId = run.id;
      break;
    }
  }

  let fullHistoryTurnCount = 0;
  let compactionCount = 0;
  let lastCompletedCompactionOrdinal = -1;
  let lastHandoffToActiveOrdinal = -1;
  let firstItemOrdinalOfLastFreshContextRun = -1;

  for (const item of items) {
    if (item.runId !== null && rolledBackRunIds.has(item.runId)) continue;
    if (item.type === "user_message") {
      fullHistoryTurnCount += 1;
    }
    if (!isItemInActiveProviderThread(item, activeProviderThreadId)) continue;
    if (item.type === "compaction" && item.status === "completed") {
      compactionCount += 1;
      lastCompletedCompactionOrdinal = Math.max(lastCompletedCompactionOrdinal, item.ordinal);
    }
    if (item.type === "handoff") {
      const targetId = asNonEmptyString(item.payload.toProviderThreadId);
      if (activeProviderThreadId === null || targetId === activeProviderThreadId) {
        lastHandoffToActiveOrdinal = Math.max(lastHandoffToActiveOrdinal, item.ordinal);
      }
    }
    if (
      lastFreshContextRunId !== null &&
      firstItemOrdinalOfLastFreshContextRun < 0 &&
      item.runId === lastFreshContextRunId
    ) {
      firstItemOrdinalOfLastFreshContextRun = item.ordinal;
    }
  }

  const activeBoundaryOrdinal = Math.max(
    0,
    lastCompletedCompactionOrdinal,
    lastHandoffToActiveOrdinal,
    firstItemOrdinalOfLastFreshContextRun,
  );

  const aggregatedById = new Map<string, MutableAggregatedItem>();
  const deleteItemsByPrefix = (prefix: string): void => {
    for (const key of [...aggregatedById.keys()]) {
      if (key.startsWith(prefix)) {
        aggregatedById.delete(key);
      }
    }
  };
  const upsertItem = (entry: {
    readonly id: string;
    readonly bucket: OrchestrationV2ContextBreakdownBucketKey;
    readonly label: string;
    readonly path?: string | null | undefined;
    readonly badge?: string | null | undefined;
    readonly tokens: number;
    readonly replace?: boolean | undefined;
    readonly incrementCount?: number | undefined;
  }): void => {
    if (entry.tokens <= 0) return;
    const existing = aggregatedById.get(entry.id);
    if (existing && entry.replace !== true) {
      existing.estimatedTokens += entry.tokens;
      existing.count += entry.incrementCount ?? 1;
      if (entry.path && !existing.path) existing.path = entry.path;
      if (entry.badge && !existing.badge) existing.badge = entry.badge;
      return;
    }
    aggregatedById.set(entry.id, {
      id: entry.id,
      bucket: entry.bucket,
      label: entry.label,
      path: entry.path ?? null,
      badge: entry.badge ?? null,
      count: entry.incrementCount ?? 1,
      estimatedTokens: entry.tokens,
    });
  };

  let activeWindowTurnCount = 0;
  let lastIncludedOrdinal = activeBoundaryOrdinal;
  let lastIncludedItemId: TurnItemId | null = null;
  let encounteredStreamingItem = false;

  for (const item of items) {
    if (item.ordinal < activeBoundaryOrdinal) continue;
    if (item.runId !== null && rolledBackRunIds.has(item.runId)) continue;
    if (!isItemInActiveProviderThread(item, activeProviderThreadId)) continue;

    // Stop advancing the immutable completed baseline once any in-progress / streaming item
    // is reached so the frontend live incremental scan re-reads final streaming text & outputs.
    if (item.status === "in_progress" || item.status === "running" || item.status === "pending") {
      encounteredStreamingItem = true;
      continue;
    }
    if (encounteredStreamingItem) {
      continue;
    }

    if (item.ordinal >= lastIncludedOrdinal) {
      lastIncludedOrdinal = item.ordinal;
      lastIncludedItemId = TurnItemIdSchema.make(item.id);
    }

    const raw = item.payload;
    switch (item.type) {
      case "user_message": {
        activeWindowTurnCount += 1;
        // Prior-turn reasoning chains are not retained in the active prompt window for subsequent turns
        // (aligned with DSH Magpie retained-surface context breakdown).
        aggregatedById.delete("messages:reasoning");
        const messageId = asNonEmptyString(raw.messageId);
        const inlineText = typeof raw.text === "string" && raw.text.length > 0 ? raw.text : "";
        const resolvedText =
          inlineText || (messageId ? (messageTextById?.get(messageId) ?? "") : "");
        let tokens = estimateContextTextTokens(resolvedText);
        if (Array.isArray(raw.attachments) && raw.attachments.length > 0) {
          tokens += raw.attachments.length * ATTACHMENT_TOKEN_ALLOWANCE;
        }
        upsertItem({
          id: "messages:user",
          bucket: "messages",
          label: "User messages",
          badge: "user",
          tokens,
        });
        break;
      }
      case "assistant_message": {
        const messageId = asNonEmptyString(raw.messageId);
        const inlineText = typeof raw.text === "string" && raw.text.length > 0 ? raw.text : "";
        const resolvedText =
          inlineText || (messageId ? (messageTextById?.get(messageId) ?? "") : "");
        upsertItem({
          id: "messages:assistant",
          bucket: "messages",
          label: "Assistant replies",
          badge: "assistant",
          tokens: estimateContextTextTokens(resolvedText),
        });
        break;
      }
      case "reasoning": {
        const text = typeof raw.text === "string" ? raw.text : "";
        upsertItem({
          id: "messages:reasoning",
          bucket: "messages",
          label: "Reasoning",
          badge: "thinking",
          tokens: estimateContextTextTokens(text),
        });
        break;
      }
      case "proposed_plan": {
        const md = typeof raw.markdown === "string" ? raw.markdown : "";
        upsertItem({
          id: "messages:plans",
          bucket: "messages",
          label: "Plans & checklists",
          badge: "plan",
          tokens: estimateContextTextTokens(md),
        });
        break;
      }
      case "todo_list": {
        let tokens =
          typeof raw.explanation === "string" ? estimateContextTextTokens(raw.explanation) : 0;
        if (Array.isArray(raw.steps)) tokens += estimateUnknownPayloadTokens(raw.steps, 8_000);
        upsertItem({
          id: "messages:plans",
          bucket: "messages",
          label: "Plans & checklists",
          badge: "plan",
          tokens,
        });
        break;
      }
      case "compaction":
      case "handoff": {
        const summary = typeof raw.summary === "string" ? raw.summary : "";
        upsertItem({
          id: "messages:compaction-summary",
          bucket: "messages",
          label: item.type === "compaction" ? "Compaction summary" : "Handoff summary",
          badge: item.type,
          tokens: estimateContextTextTokens(summary),
        });
        break;
      }
      case "context_injection": {
        const totalEst = estimateContextInjectionTokens(raw);
        if (totalEst <= 0) break;
        const sourceKind = asNonEmptyString(raw.sourceKind) ?? "other";
        const label = asNonEmptyString(raw.label) ?? sourceKind;
        // Static harness/configuration injections (system prompt, tool/MCP schemas, skill catalog,
        // instruction rules, and recalled memory entries) always reflect the latest live retained
        // surface rather than accumulating across 10+ turns (DSH Magpie parity).
        const replace = true;

        if (isMemoryContextInjection(raw)) {
          const entries = Array.isArray(raw.entries) ? raw.entries : [];
          if (entries.length > 0) {
            const perEntry = Math.max(1, Math.round(totalEst / entries.length));
            for (const entry of entries.slice(0, 12)) {
              const rec = entry as Record<string, unknown>;
              const name = asNonEmptyString(rec.name) ?? label;
              const desc = typeof rec.description === "string" ? rec.description : "";
              const entryTokens = Math.max(
                1,
                desc ? estimateContextTextTokens(`${name}: ${desc}`) : perEntry,
              );
              upsertItem({
                id: `memory:entry:${name.toLowerCase()}`,
                bucket: "memory",
                label: name,
                badge: "sqlite-memory",
                tokens: entryTokens,
                replace,
              });
            }
          } else {
            upsertItem({
              id: `memory:${label.toLowerCase()}`,
              bucket: "memory",
              label,
              badge: "sqlite-memory",
              tokens: totalEst,
              replace,
            });
          }
          break;
        }

        if (sourceKind === "mcp") {
          deleteItemsByPrefix("mcp:server:");
          deleteItemsByPrefix("mcp:catalog:");
          const entries = Array.isArray(raw.entries) ? raw.entries : [];
          const validServers: Array<{
            readonly name: string;
            readonly weight: number;
          }> = [];
          for (const entry of entries) {
            const rec = entry as Record<string, unknown>;
            const serverName = asNonEmptyString(rec.name);
            if (!serverName) continue;
            const explicitEst =
              typeof rec.estimatedTokens === "number" &&
              Number.isFinite(rec.estimatedTokens) &&
              rec.estimatedTokens > 0
                ? Math.round(rec.estimatedTokens)
                : 0;
            const desc = typeof rec.description === "string" ? rec.description : "";
            const toolCountMatch = /(\d+)\s+tools?\b/i.exec(desc);
            const weight =
              explicitEst > 0
                ? explicitEst
                : toolCountMatch
                  ? Math.max(1, Number.parseInt(toolCountMatch[1]!, 10))
                  : Math.max(
                      1,
                      estimateContextTextTokens(desc ? `${serverName}: ${desc}` : serverName),
                    );
            validServers.push({ name: serverName, weight });
          }
          if (validServers.length > 0) {
            const totalWeight = validServers.reduce((sum, entry) => sum + entry.weight, 0);
            let distributed = 0;
            for (let idx = 0; idx < validServers.length; idx += 1) {
              const server = validServers[idx]!;
              const share =
                idx === validServers.length - 1
                  ? Math.max(1, totalEst - distributed)
                  : Math.max(1, Math.round((totalEst * server.weight) / Math.max(1, totalWeight)));
              distributed += share;
              upsertItem({
                id: `mcp:server:${server.name.toLowerCase()}`,
                bucket: "mcp",
                label: server.name,
                badge: "mcp",
                tokens: share,
                replace,
              });
            }
          } else {
            upsertItem({
              id: `mcp:catalog:${label.toLowerCase()}`,
              bucket: "mcp",
              label,
              badge: "mcp",
              tokens: totalEst,
              replace,
            });
          }
          break;
        }

        if (sourceKind === "tool-definitions") {
          const entries = Array.isArray(raw.entries) ? raw.entries : [];
          upsertItem({
            id: "tools:definitions",
            bucket: "tools",
            label: entries.length > 0 ? `Tool definitions (${entries.length})` : label,
            badge: "schema",
            tokens: totalEst,
            replace,
            incrementCount: Math.max(1, entries.length),
          });
          break;
        }

        if (sourceKind === "skill-catalog") {
          const entries = Array.isArray(raw.entries) ? raw.entries : [];
          upsertItem({
            id: "skills:catalog",
            bucket: "skills",
            label: entries.length > 0 ? `Skill catalog (${entries.length})` : "Skill catalog",
            badge: "skills",
            tokens: totalEst,
            replace,
            incrementCount: Math.max(1, entries.length),
          });
          break;
        }

        // Project & global agent instruction files (AGENTS.md / CLAUDE.md / GEMINI.md / rules)
        // belong to the `memory` bucket (matching Magpie & Claude Code `/context` classification).
        if (sourceKind === "agent-instructions") {
          const files = Array.isArray(raw.files)
            ? (raw.files as ReadonlyArray<Record<string, unknown>>).filter(
                (f) =>
                  f.action !== "remove" && typeof f.path === "string" && f.path.trim().length > 0,
              )
            : [];
          if (files.length > 0) {
            const perFile = Math.max(1, Math.round(totalEst / files.length));
            for (const file of files) {
              const filePath = String(file.path).trim();
              const scope = asNonEmptyString(file.scope) ?? "rules";
              const baseName = filePath.replaceAll("\\", "/").split("/").at(-1) ?? filePath;
              upsertItem({
                id: `memory:file:${filePath.toLowerCase()}`,
                bucket: "memory",
                label: baseName,
                path: filePath,
                badge: scope,
                tokens: perFile,
                replace,
              });
            }
          } else {
            upsertItem({
              id: `memory:instructions:${label.toLowerCase()}`,
              bucket: "memory",
              label,
              path: asNonEmptyString(raw.sourcePath),
              badge: "rules",
              tokens: totalEst,
              replace,
            });
          }
          break;
        }

        // System prompt / Prismux wrapper instructions / runtime-context / time-context:
        // keep only the latest surviving snapshot per sourceKind (DSH `systems.findLast` semantics).
        deleteItemsByPrefix(`system_prompt:${sourceKind}:`);
        if (sourceKind === "runtime-context" && Array.isArray(raw.sections)) {
          const sections = raw.sections as ReadonlyArray<Record<string, unknown>>;
          const prismuxSec = sections.find(
            (s) =>
              s.name === "prismux-instructions" &&
              typeof s.text === "string" &&
              s.text.trim().length > 0,
          );
          if (prismuxSec) {
            const prismuxEst = Math.min(
              totalEst,
              estimateContextTextTokens(String(prismuxSec.text)),
            );
            const nativeEst = Math.max(0, totalEst - prismuxEst);
            if (prismuxEst > 0) {
              upsertItem({
                id: "system_prompt:prismux-instructions:runtime",
                bucket: "system_prompt",
                label: "prismux-instructions",
                badge: "prismux",
                tokens: prismuxEst,
                replace,
              });
            }
            if (nativeEst > 0) {
              upsertItem({
                id: `system_prompt:${sourceKind}:${label.toLowerCase()}`,
                bucket: "system_prompt",
                label,
                path: asNonEmptyString(raw.sourcePath),
                badge: "runtime",
                tokens: nativeEst,
                replace,
              });
            }
            break;
          }
        }
        {
          const badge =
            sourceKind === "prismux-instructions"
              ? "prismux"
              : sourceKind === "runtime-context"
                ? "runtime"
                : sourceKind === "time-context"
                  ? "time"
                  : "system";
          upsertItem({
            id: `system_prompt:${sourceKind}:${label.toLowerCase()}`,
            bucket: "system_prompt",
            label,
            path: asNonEmptyString(raw.sourcePath),
            badge,
            tokens: totalEst,
            replace,
          });
        }
        break;
      }
      case "command_execution": {
        if (
          isSyntheticHostToolItem({
            id: item.id,
            type: item.type,
            input: raw.input,
            title: raw.title,
          })
        ) {
          break;
        }
        const cmdInput = typeof raw.input === "string" ? raw.input : "";
        const cmdOutput = typeof raw.output === "string" ? raw.output : "";
        const tokens =
          estimateContextTextTokens(cmdInput) +
          estimateContextTextTokens(
            cmdOutput.length > MAX_TOOL_OUTPUT_CHARS
              ? cmdOutput.slice(0, MAX_TOOL_OUTPUT_CHARS)
              : cmdOutput,
          );
        const cmdLabel = extractCommandGroupLabel(cmdInput);
        upsertItem({
          id: `tool_calls:cmd:${cmdLabel.toLowerCase()}`,
          bucket: "tool_calls",
          label: cmdLabel,
          badge: "command",
          tokens,
        });
        break;
      }
      case "file_change": {
        const fileName = asNonEmptyString(raw.fileName) ?? "file_change";
        let tokens = estimateContextTextTokens(fileName);
        if (typeof raw.diffStr === "string" && raw.diffStr.length > 0) {
          tokens += estimateContextTextTokens(
            raw.diffStr.length > MAX_TOOL_OUTPUT_CHARS
              ? raw.diffStr.slice(0, MAX_TOOL_OUTPUT_CHARS)
              : raw.diffStr,
          );
        } else if (typeof raw.oldStr === "string" || typeof raw.newStr === "string") {
          if (typeof raw.oldStr === "string") tokens += estimateContextTextTokens(raw.oldStr);
          if (typeof raw.newStr === "string") tokens += estimateContextTextTokens(raw.newStr);
        } else if (Array.isArray(raw.changes) && raw.changes.length > 0) {
          tokens += estimateUnknownPayloadTokens(raw.changes, 48_000);
        }
        const baseName = fileName.replaceAll("\\", "/").split("/").at(-1) ?? fileName;
        upsertItem({
          id: `tool_calls:edit:${fileName.toLowerCase()}`,
          bucket: "tool_calls",
          label: baseName,
          path: fileName,
          badge: "edit",
          tokens,
        });
        break;
      }
      case "file_search": {
        let tokens = typeof raw.pattern === "string" ? estimateContextTextTokens(raw.pattern) : 0;
        if (raw.results !== undefined) tokens += estimateUnknownPayloadTokens(raw.results, 48_000);
        upsertItem({
          id: "tool_calls:file_search",
          bucket: "tool_calls",
          label: "File search",
          badge: "search",
          tokens,
        });
        break;
      }
      case "web_search": {
        let tokens = 0;
        if (raw.patterns !== undefined) tokens += estimateUnknownPayloadTokens(raw.patterns, 8_000);
        if (raw.results !== undefined) tokens += estimateUnknownPayloadTokens(raw.results, 48_000);
        upsertItem({
          id: "tool_calls:web_search",
          bucket: "tool_calls",
          label: "Web search",
          badge: "web",
          tokens,
        });
        break;
      }
      case "dynamic_tool": {
        const toolName = asNonEmptyString(raw.toolName) ?? "tool";
        let tokens = estimateContextTextTokens(toolName);
        if (raw.input !== undefined) tokens += estimateUnknownPayloadTokens(raw.input, 32_000);
        if (raw.output !== undefined && raw.output !== null && raw.output !== "") {
          tokens += estimateUnknownPayloadTokens(raw.output, MAX_TOOL_OUTPUT_CHARS);
        }
        const skillName = extractSkillNameFromToolCall(toolName, raw.input);
        if (skillName !== null) {
          upsertItem({
            id: `tool_calls:skill:${skillName.toLowerCase()}`,
            bucket: "tool_calls",
            label: skillName,
            badge: "skills",
            tokens,
          });
          break;
        }
        const mcpInfo = parseMcpToolName(toolName);
        if (mcpInfo !== null) {
          upsertItem({
            id: `tool_calls:mcp:${mcpInfo.server.toLowerCase()}:${mcpInfo.tool.toLowerCase()}`,
            bucket: "tool_calls",
            label: `${mcpInfo.server} · ${mcpInfo.tool}`,
            badge: "mcp",
            tokens,
          });
          break;
        }
        upsertItem({
          id: `tool_calls:dynamic:${toolName.toLowerCase()}`,
          bucket: "tool_calls",
          label: toolName,
          badge: "tool",
          tokens,
        });
        break;
      }
      case "subagent": {
        const title =
          asNonEmptyString(raw.title) ??
          asNonEmptyString(raw.role) ??
          asNonEmptyString(raw.agentType) ??
          "Subagent";
        let tokens = 0;
        if (typeof raw.prompt === "string" && raw.prompt.length > 0) {
          tokens += estimateContextTextTokens(raw.prompt);
        }
        if (typeof raw.result === "string" && raw.result.length > 0) {
          tokens += estimateContextTextTokens(
            raw.result.length > MAX_TOOL_OUTPUT_CHARS
              ? raw.result.slice(0, MAX_TOOL_OUTPUT_CHARS)
              : raw.result,
          );
        }
        upsertItem({
          id: `tool_calls:subagent:${title.toLowerCase()}`,
          bucket: "tool_calls",
          label: title,
          badge: "subagent",
          tokens,
        });
        break;
      }
      default:
        break;
    }
  }

  // Synthesize one bounded static schema entry per observed MCP server when active MCP calls exist
  // without an explicit `context_injection(sourceKind: "mcp")` frame, keeping `MCP 工具`/`系统` visible.
  const hasExplicitMcpCatalog = [...aggregatedById.values()].some(
    (entry) => entry.bucket === "mcp" && entry.estimatedTokens > 0,
  );
  if (!hasExplicitMcpCatalog) {
    const observedToolsByServer = new Map<string, Set<string>>();
    for (const entry of aggregatedById.values()) {
      if (entry.bucket !== "tool_calls" || !entry.id.startsWith("tool_calls:mcp:")) continue;
      const rest = entry.id.slice("tool_calls:mcp:".length);
      const sepIdx = rest.indexOf(":");
      const serverName = (sepIdx > 0 ? rest.slice(0, sepIdx) : rest).trim();
      const toolName = (sepIdx > 0 ? rest.slice(sepIdx + 1) : entry.label).trim();
      if (!serverName) continue;
      let tools = observedToolsByServer.get(serverName);
      if (!tools) {
        tools = new Set();
        observedToolsByServer.set(serverName, tools);
      }
      tools.add(toolName || "tool");
    }
    for (const [serverName, tools] of observedToolsByServer.entries()) {
      upsertItem({
        id: `mcp:server:${serverName.toLowerCase()}`,
        bucket: "mcp",
        label: serverName,
        badge: "mcp",
        tokens: estimateInferredMcpServerSchemaTokens(serverName, tools.size),
        replace: true,
        incrementCount: tools.size,
      });
    }
  }

  const totalsByBucket = new Map<
    OrchestrationV2ContextBreakdownBucketKey,
    { estimatedTokens: number; itemCount: number }
  >();
  for (const bucket of BUCKET_ORDER) {
    totalsByBucket.set(bucket, { estimatedTokens: 0, itemCount: 0 });
  }
  for (const item of aggregatedById.values()) {
    const agg = totalsByBucket.get(item.bucket);
    if (agg) {
      agg.estimatedTokens += item.estimatedTokens;
      agg.itemCount += item.count;
    }
  }

  const categories: Array<OrchestrationV2ContextBreakdownCategorySummary> = [];
  for (const bucket of BUCKET_ORDER) {
    const agg = totalsByBucket.get(bucket)!;
    if (agg.estimatedTokens > 0) {
      categories.push({
        bucket,
        estimatedTokens: agg.estimatedTokens,
        itemCount: agg.itemCount,
      });
    }
  }

  // Always retain static configuration items (`system_prompt` / `skills` / `tools` / `mcp` / `memory`)
  // ahead of high-cardinality `tool_calls` entries so Prismux-origin attribution items
  // (`prismux-instructions`, `mcp:server:prismux`, `sqlite-memory`) are never evicted by MAX_BREAKDOWN_ITEMS.
  const nonEmptyEntries = [...aggregatedById.values()].filter((entry) => entry.estimatedTokens > 0);
  const byTokensDesc = (left: MutableAggregatedItem, right: MutableAggregatedItem) =>
    right.estimatedTokens - left.estimatedTokens || left.id.localeCompare(right.id);
  const staticEntries = nonEmptyEntries
    .filter((entry) => STATIC_CONFIG_BUCKETS.has(entry.bucket))
    .toSorted(byTokensDesc);
  const dynamicEntries = nonEmptyEntries
    .filter((entry) => !STATIC_CONFIG_BUCKETS.has(entry.bucket))
    .toSorted(byTokensDesc);
  const retainedStatic = staticEntries.slice(0, MAX_BREAKDOWN_ITEMS);
  const retainedDynamic = dynamicEntries.slice(
    0,
    Math.max(0, MAX_BREAKDOWN_ITEMS - retainedStatic.length),
  );
  const sortedItems: Array<OrchestrationV2ContextBreakdownItem> = [
    ...retainedStatic,
    ...retainedDynamic,
  ]
    .toSorted(byTokensDesc)
    .map((entry) => ({
      id: entry.id,
      bucket: entry.bucket,
      label: entry.label,
      ...(entry.path !== null ? { path: entry.path } : {}),
      ...(entry.badge !== null ? { badge: entry.badge } : {}),
      ...(entry.count > 1 ? { count: entry.count } : {}),
      estimatedTokens: entry.estimatedTokens,
    }));

  return {
    activeProviderThreadId,
    activeBoundaryOrdinal,
    lastIncludedOrdinal,
    lastIncludedItemId,
    activeWindowTurnCount,
    fullHistoryTurnCount,
    compactionCount,
    categories,
    items: sortedItems,
  };
}

/**
 * Computes full-history context breakdown summary inside the caller's existing SQLite
 * read transaction without loading full timeline payloads over the wire.
 */
export const computeThreadContextBreakdownSummarySql = Effect.fn(
  "ProjectionStoreV2.computeThreadContextBreakdownSummarySql",
)(function* (
  sql: SqlClient.SqlClient,
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
) {
  const threadId = projection.thread.id;
  const activeProviderThreadId = projection.thread.activeProviderThreadId;
  const rolledBackRunIds = new Set<string>(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  let lastFreshContextRunId: string | null = null;
  for (let i = projection.runs.length - 1; i >= 0; i -= 1) {
    const run = projection.runs[i]!;
    if (run.status !== "rolled_back" && run.freshContext === true) {
      lastFreshContextRunId = run.id;
      break;
    }
  }

  // Pass 1: Lightweight metadata scan to determine full-history turn count, compaction count,
  // and active context window boundary without deserializing pre-compaction payloads.
  const metaRows = yield* sql<{
    readonly run_id: string | null;
    readonly provider_thread_id: string | null;
    readonly ordinal: number;
    readonly type: string;
    readonly status: string;
    readonly to_provider_thread_id: string | null;
  }>`
    SELECT
      run_id,
      provider_thread_id,
      ordinal,
      type,
      status,
      CASE WHEN type = 'handoff' THEN json_extract(payload_json, '$.toProviderThreadId') ELSE NULL END AS to_provider_thread_id
    FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ${threadId}
      AND (
        type IN ('user_message', 'compaction', 'handoff')
        ${lastFreshContextRunId === null ? sql`` : sql`OR run_id = ${lastFreshContextRunId}`}
      )
    ORDER BY ordinal ASC, turn_item_id ASC
  `;

  let fullHistoryTurnCount = 0;
  let compactionCount = 0;
  let lastCompletedCompactionOrdinal = -1;
  let lastHandoffToActiveOrdinal = -1;
  let firstItemOrdinalOfLastFreshContextRun = -1;

  for (const meta of metaRows) {
    if (meta.run_id !== null && rolledBackRunIds.has(meta.run_id)) continue;
    if (meta.type === "user_message") {
      fullHistoryTurnCount += 1;
    }
    const inActiveProviderThread =
      activeProviderThreadId === null ||
      (meta.type === "handoff"
        ? meta.to_provider_thread_id === activeProviderThreadId ||
          meta.provider_thread_id === activeProviderThreadId
        : meta.provider_thread_id === null || meta.provider_thread_id === activeProviderThreadId);
    if (!inActiveProviderThread) continue;
    if (meta.type === "compaction" && meta.status === "completed") {
      compactionCount += 1;
      lastCompletedCompactionOrdinal = Math.max(lastCompletedCompactionOrdinal, meta.ordinal);
    }
    if (meta.type === "handoff") {
      if (
        activeProviderThreadId === null ||
        meta.to_provider_thread_id === activeProviderThreadId
      ) {
        lastHandoffToActiveOrdinal = Math.max(lastHandoffToActiveOrdinal, meta.ordinal);
      }
    }
    if (
      lastFreshContextRunId !== null &&
      firstItemOrdinalOfLastFreshContextRun < 0 &&
      meta.run_id === lastFreshContextRunId
    ) {
      firstItemOrdinalOfLastFreshContextRun = meta.ordinal;
    }
  }

  const activeBoundaryOrdinal = Math.max(
    0,
    lastCompletedCompactionOrdinal,
    lastHandoffToActiveOrdinal,
    firstItemOrdinalOfLastFreshContextRun,
  );

  // Pass 2: Read full unstripped payloads ONLY for active window items (ordinal >= activeBoundaryOrdinal).
  const rows = yield* sql<{
    readonly turn_item_id: string;
    readonly run_id: string | null;
    readonly provider_thread_id: string | null;
    readonly ordinal: number;
    readonly type: string;
    readonly status: string;
    readonly payload_json: string;
  }>`
    SELECT
      turn_item_id,
      run_id,
      provider_thread_id,
      ordinal,
      type,
      status,
      payload_json
    FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ${threadId}
      AND ordinal >= ${activeBoundaryOrdinal}
      AND type IN ${sql.in(CONTEXT_RELEVANT_ITEM_TYPES)}
    ORDER BY ordinal ASC, turn_item_id ASC
  `;

  const parsedItems: Array<RawContextTurnItemRow> = [];
  const missingMessageIds = new Set<string>();
  for (const row of rows) {
    const parsedOpt = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
      row.payload_json,
    ).pipe(Effect.option);
    if (parsedOpt._tag === "None") continue;
    const parsed = parsedOpt.value;
    if (!parsed || typeof parsed !== "object") continue;
    const payload = parsed as Record<string, unknown>;
    if (
      (row.type === "user_message" || row.type === "assistant_message") &&
      (typeof payload.text !== "string" || payload.text.length === 0)
    ) {
      const messageId = asNonEmptyString(payload.messageId);
      if (messageId) missingMessageIds.add(messageId);
    }
    parsedItems.push({
      id: row.turn_item_id,
      runId: row.run_id,
      providerThreadId: row.provider_thread_id,
      ordinal: row.ordinal,
      type: row.type,
      status: row.status,
      payload,
    });
  }

  let messageTextById: Map<string, string> | undefined;
  if (missingMessageIds.size > 0) {
    const messageRows = yield* sql<{
      readonly message_id: string;
      readonly text: string | null;
    }>`
      SELECT
        message_id,
        json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId}
        AND message_id IN ${sql.in([...missingMessageIds])}
    `;
    messageTextById = new Map();
    for (const msg of messageRows) {
      if (typeof msg.text === "string" && msg.text.length > 0) {
        messageTextById.set(msg.message_id, msg.text);
      }
    }
  }

  const activeSummary = buildContextBreakdownSummaryFromItems({
    activeProviderThreadId,
    runs: projection.runs,
    items: parsedItems,
    messageTextById,
  });

  return {
    ...activeSummary,
    activeBoundaryOrdinal,
    fullHistoryTurnCount,
    compactionCount,
  };
});
