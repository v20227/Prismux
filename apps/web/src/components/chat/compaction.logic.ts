import { resolveProviderSlashCommandsForCwd } from "@prismux/client-runtime/providerSkills";
import type { ProviderDriverKind, ProviderInstanceId } from "@prismux/core-contracts";
import { msg } from "gt-react";

import { getActiveLocale, m, type MessageResolver } from "../../i18n/messages";
import {
  resolveSelectableProviderInstanceEntry,
  type ProviderInstanceEntry,
} from "../../providerInstances";

export type CompactExecutionStrategy =
  | "native-with-instructions"
  | "native-bare"
  | "prismux-fresh-context"
  | "unavailable";

export interface ParsedCompactSlashCommand {
  readonly instructions: string;
}

/** Parses `/compact` (case-insensitive) with optional trailing preservation instructions. */
export function parseCompactSlashCommand(text: string): ParsedCompactSlashCommand | null {
  const match = /^\/compact(?:\s+([\s\S]*))?$/iu.exec(text.trim());
  if (!match) return null;
  return { instructions: (match[1] ?? "").trim() };
}

/**
 * Resolves how Prismux executes built-in `/compact` across all 6 drivers:
 * - Always prefers the active Agent's native compaction engine when advertised/supported
 *   (Codex `thread/compact/start`, Claude Agent SDK `/compact`, OpenCode `session.compact`,
 *   Pi RPC `compact`, Antigravity / DSH / Copilot ACP native `/compact`).
 * - Falls back to Prismux built-in fresh-context compaction digest ONLY when a third-party
 *   ACP driver does not expose native compaction.
 */
export function resolveCompactExecutionStrategy(input: {
  readonly driverKind: ProviderDriverKind;
  readonly nativeCompactionAvailable: boolean;
  readonly freshContextAvailable: boolean;
}): CompactExecutionStrategy {
  if (input.nativeCompactionAvailable) {
    if (input.driverKind === "codex" || input.driverKind === "opencode") {
      return "native-bare";
    }
    return "native-with-instructions";
  }
  return input.freshContextAvailable ? "prismux-fresh-context" : "unavailable";
}

function truncateCompactSnippet(text: string, maxLength: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export interface CompactableTurnItemLike {
  readonly type: string;
  readonly text?: string | undefined;
}

/**
 * Builds a bounded deterministic Prismux compaction digest for providers without a native
 * `/compact` protocol command, paired with `freshContext: true` to reclaim the context window.
 */
export function buildPrismuxFreshCompactionPrompt(input: {
  readonly items: ReadonlyArray<CompactableTurnItemLike>;
  readonly instructions?: string | undefined;
  readonly maxChars?: number | undefined;
}): string {
  const maxChars = Math.max(1_200, input.maxChars ?? 6_000);
  const turns: Array<{ readonly role: "用户" | "助手"; readonly text: string }> = [];
  for (const item of input.items) {
    if (item.type === "user_message") {
      const cleaned = (item.text ?? "").trim();
      if (!cleaned || /^\/compact(?:\s|$)/iu.test(cleaned)) continue;
      turns.push({ role: "用户", text: cleaned });
    } else if (item.type === "assistant_message") {
      const cleaned = (item.text ?? "").trim();
      if (!cleaned) continue;
      turns.push({ role: "助手", text: cleaned });
    }
  }

  const lines: string[] = [];
  let usedChars = 0;
  // Preserve earliest goal if history is long, then pack latest turns in chronological order.
  const selectedIndices = new Set<number>();
  if (turns.length > 0) {
    const firstUserIdx = turns.findIndex((t) => t.role === "用户");
    if (firstUserIdx >= 0) {
      const snippet = `- [初始目标·用户] ${truncateCompactSnippet(turns[firstUserIdx]!.text, 480)}`;
      selectedIndices.add(firstUserIdx);
      lines.push(snippet);
      usedChars += snippet.length + 1;
    }
  }
  const tailLines: string[] = [];
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (selectedIndices.has(index)) continue;
    const entry = turns[index]!;
    const snippet = `- [${entry.role}] ${truncateCompactSnippet(entry.text, 520)}`;
    if (usedChars + snippet.length + 1 > maxChars && tailLines.length >= 2) {
      break;
    }
    tailLines.push(snippet);
    usedChars += snippet.length + 1;
  }
  tailLines.reverse();
  const digestBody = [...lines, ...tailLines].join("\n");
  const focus = input.instructions?.trim();

  return [
    "[Prismux 上下文压缩 · 新上下文接续摘要]",
    "已开启全新上下文窗口并压缩历史对话。以下为当前会话的核心上下文摘要：",
    digestBody || "（当前会话尚无可供提炼的文本记录）",
    ...(focus ? ["", `用户指定的压缩保留重点：${focus}`] : []),
    "",
    "请基于以上压缩摘要确认已接续当前任务状态，用 2-3 条简明要点列出当前进展与下一步待办即可，无需重复展开历史细节。",
  ].join("\n");
}

function providerSupportsManualCompaction(
  provider: ProviderInstanceEntry | null | undefined,
  cwd?: string | null,
): boolean {
  if (!provider) return false;
  return resolveProviderSlashCommandsForCwd(provider.snapshot, cwd ?? null).some(
    (command) => command.name.trim().toLowerCase() === "compact",
  );
}

export function hasAvailableCompactionProvider(input: {
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly driverKind: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId | null;
  readonly lockedInstanceId: ProviderInstanceId | null;
  readonly cwd?: string | null | undefined;
}): boolean {
  const driverProviders = input.providers.filter(
    (provider) => provider.driverKind === input.driverKind,
  );
  const lockedContinuationGroupKey = input.lockedInstanceId
    ? driverProviders.find((provider) => provider.instanceId === input.lockedInstanceId)
        ?.continuationGroupKey
    : undefined;
  const compatibleProviders = lockedContinuationGroupKey
    ? driverProviders.filter(
        (provider) => provider.continuationGroupKey === lockedContinuationGroupKey,
      )
    : driverProviders;

  return providerSupportsManualCompaction(
    resolveSelectableProviderInstanceEntry(compatibleProviders, input.instanceId ?? undefined),
    input.cwd,
  );
}

export function formatContextWindowCompactionMessage(
  autoCompactThreshold?: number | null,
  resolve: MessageResolver = m,
  locale: string = getActiveLocale(),
): string {
  if (typeof autoCompactThreshold === "number" && autoCompactThreshold > 0) {
    return resolve(
      msg("Compacts automatically at about {tokens} tokens.", {
        tokens: autoCompactThreshold.toLocaleString(locale),
      }),
    );
  }
  return resolve(msg("Context compacts automatically when needed."));
}
