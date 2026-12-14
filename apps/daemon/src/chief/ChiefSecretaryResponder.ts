import {
  DEFAULT_CHIEF_SECRETARY_NAME,
  MEMORY_LIMITS,
  formatQqGroupNamespace,
  isAntigravityProvider,
  parseQqGroupScope,
  type CallerScope,
  type MemoryNamespace,
  type MemoryQueryResponse,
  type PluginChiefReplyRequest,
  type PluginChiefReplyResult,
} from "@prismux/protocol";
import type { SqliteMemoryStore } from "@prismux/memory-core";
import type { DesktopIpcDispatchHub } from "../dispatch/DesktopIpcDispatchHub.js";
import type { AntigravityPolicyGuard } from "../security/AntigravityPolicyGuard.js";
import {
  formatProviderDisplay,
  isSupportedHeadlessChiefProvider,
  resolveCompliantQqGroupProvider,
  resolveHeadlessChiefInvocation,
  runHeadlessAcpSingleTurn,
  runSafeCliCapture,
  type HeadlessChiefInvocation,
  type HeadlessChiefRunOutcome,
} from "./ChiefHeadlessRunner.js";
import type { ChiefSessionManager } from "./ChiefSessionManager.js";
import { detectExplicitMemoryIntent } from "./ChiefMemoryDreamEngine.js";
import type { ChiefThreadManager } from "./ChiefThreadManager.js";
import type { ChiefIngressDispatcher } from "./ChiefIngressDispatcher.js";
import { pairChiefSessionTurns, sliceAnchoredTurnPairs } from "./historyAnchor.js";

const DEFAULT_CHIEF_REPLY_TIMEOUT_MS = 300_000;
const MAX_HISTORY_TURNS_PER_CHANNEL = 12;
const MAX_TRACKED_CHANNELS = 64;
const MAX_AGENTS_MD_CHARS = 4_000;
const MAX_MEMORY_SNIPPET_CHARS = 200;
const MAX_MEMORY_RECALL_TOTAL_CHARS = MEMORY_LIMITS.defaultRecallChars;
const MAX_REPLY_CHARS = 2_400;

interface ChannelHistoryTurn {
  readonly user: string;
  readonly assistant: string;
  readonly timestamp: number;
}

export interface ChiefSecretaryResponderOptions {
  readonly chiefManager: ChiefThreadManager;
  readonly sessionManager?: ChiefSessionManager;
  readonly memoryStore?: SqliteMemoryStore;
  readonly dispatchHub?: DesktopIpcDispatchHub;
  readonly policyGuard?: AntigravityPolicyGuard;
  readonly timeoutMs?: number;
  readonly resolveInvocation?: (input: {
    provider: ReturnType<ChiefThreadManager["getSlot"]>["activeProvider"];
    prompt: string;
    model?: string;
    cwd: string;
  }) => Promise<HeadlessChiefInvocation | { readonly unsupportedReason: string }>;
  readonly runCli?: (
    invocation: HeadlessChiefInvocation,
    signal: AbortSignal,
  ) => Promise<HeadlessChiefRunOutcome>;
  readonly runAcp?: (
    invocation: HeadlessChiefInvocation,
    signal: AbortSignal,
  ) => Promise<HeadlessChiefRunOutcome>;
}

function isValidCallerScope(scope: string): scope is CallerScope {
  if (scope === "owner_chief") return true;
  return parseQqGroupScope(scope) !== null;
}

function sanitizeReplyText(raw: string): string {
  const cleaned = raw.trim();
  if (cleaned.length <= MAX_REPLY_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_REPLY_CHARS - 1)}…`;
}

/**
 * Headless Chief Secretary conversational responder used by QQ private/group bridges and
 * `POST /v1/chief/reply`.
 *
 * Security & Isolation Guarantees:
 * - Preserves the configured Chief Secretary identity (`secretaryName` + `~/.prismux/chief/AGENTS.md`)
 *   across provider hot-switches (DSH, Claude Code, Codex, Antigravity, Gemini, OpenCode, Pi).
 * - Enforces physical 3-domain memory isolation: `qq_group:<gid>` callers ONLY ever query
 *   `social/qq-group-<gid>` and NEVER receive `private/chief`, `workspace/*`, or dispatch status.
 */
export class ChiefSecretaryResponder {
  private readonly chiefManager: ChiefThreadManager;
  private readonly sessionManager?: ChiefSessionManager;
  private readonly memoryStore?: SqliteMemoryStore;
  private readonly dispatchHub?: DesktopIpcDispatchHub;
  private readonly policyGuard?: AntigravityPolicyGuard;
  private readonly timeoutMs: number;
  private readonly resolveInvocation: NonNullable<
    ChiefSecretaryResponderOptions["resolveInvocation"]
  >;
  private readonly runCli: NonNullable<ChiefSecretaryResponderOptions["runCli"]>;
  private readonly runAcp: NonNullable<ChiefSecretaryResponderOptions["runAcp"]>;
  private readonly historyByChannel = new Map<string, ChannelHistoryTurn[]>();
  private readonly lastProgressSummaryByChannel = new Map<string, string>();
  private readonly queueByChannel = new Map<string, Promise<unknown>>();
  private ingressDispatcher: ChiefIngressDispatcher | undefined;

  constructor(options: ChiefSecretaryResponderOptions) {
    this.chiefManager = options.chiefManager;
    this.sessionManager = options.sessionManager;
    this.memoryStore = options.memoryStore;
    this.dispatchHub = options.dispatchHub;
    this.policyGuard = options.policyGuard;
    this.timeoutMs = Math.max(5_000, options.timeoutMs ?? DEFAULT_CHIEF_REPLY_TIMEOUT_MS);
    this.resolveInvocation =
      options.resolveInvocation ?? ((input) => resolveHeadlessChiefInvocation(input));
    this.runCli = options.runCli ?? runSafeCliCapture;
    this.runAcp = options.runAcp ?? runHeadlessAcpSingleTurn;
  }

  setIngressDispatcher(dispatcher: ChiefIngressDispatcher | undefined): void {
    this.ingressDispatcher = dispatcher;
  }

  async reply(request: PluginChiefReplyRequest): Promise<PluginChiefReplyResult> {
    if (this.ingressDispatcher) {
      return this.ingressDispatcher.dispatchPluginReply(request);
    }
    return this.replyDirectFallback(request);
  }

  async replyDirectFallback(request: PluginChiefReplyRequest): Promise<PluginChiefReplyResult> {
    if (!this.chiefManager.isEnabled()) {
      return {
        ok: false,
        reply: "",
        error: "CHIEF_DISABLED: 主秘书功能已关闭。",
      };
    }
    const rawScope = typeof request.callerScope === "string" ? request.callerScope.trim() : "";
    if (!isValidCallerScope(rawScope)) {
      return {
        ok: false,
        reply: "",
        error: `Invalid callerScope "${rawScope}".`,
      };
    }

    const message = typeof request.message === "string" ? request.message.trim() : "";
    if (message.length === 0) {
      return {
        ok: false,
        reply: "",
        error: "Inbound message is empty.",
      };
    }

    const channelKey =
      rawScope === "owner_chief" ? `owner:${request.channel}` : `${rawScope}:${request.channel}`;

    // Serialize turns per channel so multi-turn QQ replies stay strictly ordered.
    const previous = this.queueByChannel.get(channelKey) ?? Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(() => this.executeReply(rawScope, channelKey, message, request));
    this.queueByChannel.set(channelKey, task);
    try {
      return await task;
    } finally {
      if (this.queueByChannel.get(channelKey) === task) {
        this.queueByChannel.delete(channelKey);
      }
    }
  }

  clearHistory(channelKey?: string): void {
    if (channelKey) {
      this.historyByChannel.delete(channelKey);
      this.lastProgressSummaryByChannel.delete(channelKey);
    } else {
      this.historyByChannel.clear();
      this.lastProgressSummaryByChannel.clear();
    }
  }

  private async executeReply(
    callerScope: CallerScope,
    channelKey: string,
    message: string,
    request: PluginChiefReplyRequest,
  ): Promise<PluginChiefReplyResult> {
    const slot = this.chiefManager.getSlot();
    const secretaryName = slot.secretaryName?.trim() || DEFAULT_CHIEF_SECRETARY_NAME;
    const groupId = parseQqGroupScope(callerScope) ?? undefined;
    const isGroupScope = groupId !== undefined;
    const lockedNamespace: MemoryNamespace | undefined = groupId
      ? formatQqGroupNamespace(groupId)
      : undefined;

    // Section 6(c) + Google Ultra multi-user hard-lock:
    // personal Antigravity & Google subscription OAuth MUST NEVER serve multi-user QQ group chats.
    const resolvedProvider = isGroupScope
      ? resolveCompliantQqGroupProvider({
          groupId: groupId!,
          activeProvider: slot.activeProvider,
          activeModel: slot.model,
          fallbackProvider: slot.qqGroupFallbackProvider,
          fallbackModel: slot.qqGroupFallbackModel,
          requireHeadlessFallback: true,
          policyGuard: this.policyGuard,
        })
      : { ok: true as const, provider: slot.activeProvider, model: slot.model };
    if (!resolvedProvider.ok) {
      return {
        ok: false,
        reply: "",
        secretaryName,
        provider: slot.activeProvider,
        model: slot.model,
        error: resolvedProvider.error,
      };
    }
    const effectiveProvider = resolvedProvider.provider;
    const effectiveModel = resolvedProvider.model;

    const providerLabel = formatProviderDisplay(effectiveProvider);

    if (!isSupportedHeadlessChiefProvider(effectiveProvider)) {
      return {
        ok: false,
        reply: "",
        secretaryName,
        provider: effectiveProvider,
        model: effectiveModel,
        error: `当前主秘书引擎 ${providerLabel} 暂不支持无头自动回复，请在 Prismux 设置中切换主秘书引擎。`,
      };
    }

    // 2026-12 Section 6 + Google Ultra compliance guard:
    // - Owner-only QQ private DM (`owner_chief` + `qq_private`) and owner direct calls are allowed
    //   directly via unmodified official `agy acp` (Gemini models) without signing a waiver (Chief v5+).
    // - Bundled third-party models inside AGY (e.g. Claude) remain locked unless waiver + switch active.
    let policyApproved = false;
    if (isAntigravityProvider(effectiveProvider)) {
      if (request.channel === "qq_private") {
        const decision = this.policyGuard?.evaluateDispatch({
          callerKind: "secretary_qq",
          targetProvider: effectiveProvider,
          ...(effectiveModel ? { targetModelId: effectiveModel } : {}),
          callerScope,
          ownerVerified: callerScope === "owner_chief",
        });
        if (decision === undefined) {
          return {
            ok: false,
            reply: "",
            secretaryName,
            provider: effectiveProvider,
            model: effectiveModel,
            error:
              "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED: 调用个人版 Antigravity（AGY）必须通过策略守卫校验。",
          };
        }
        if (!decision.allowed) {
          return {
            ok: false,
            reply: "",
            secretaryName,
            provider: effectiveProvider,
            model: effectiveModel,
            error: `${decision.reasonCode ?? decision.code ?? "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED"}: ${decision.reason}`,
          };
        }
        policyApproved = true;
      } else {
        if (!this.policyGuard) {
          return {
            ok: false,
            reply: "",
            secretaryName,
            provider: effectiveProvider,
            model: effectiveModel,
            error:
              "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED: 无头调用个人版 Antigravity（AGY）必须通过策略守卫校验。",
          };
        }
        const decision = this.policyGuard.evaluateDispatch({
          callerKind: "internal_script",
          targetProvider: effectiveProvider,
          ...(effectiveModel ? { targetModelId: effectiveModel } : {}),
          callerScope,
          ownerVerified: callerScope === "owner_chief",
        });
        if (!decision.allowed || decision.mode !== "send") {
          return {
            ok: false,
            reply: "",
            secretaryName,
            provider: effectiveProvider,
            model: effectiveModel,
            error: `${decision.reasonCode ?? decision.code ?? "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED"}: ${decision.reason}`,
          };
        }
        policyApproved = true;
      }
    }

    // 1. Physically scoped, small-and-precise memory recall
    let memoryHitsText = "";
    if (this.memoryStore) {
      try {
        const memRes: MemoryQueryResponse = await this.memoryStore.query(
          {
            callerScope,
            query: message,
            ...(lockedNamespace ? { namespaces: [lockedNamespace] } : {}),
            limit: MEMORY_LIMITS.defaultRecallLimit,
          },
          callerScope,
        );
        const filteredHits = lockedNamespace
          ? memRes.hits.filter((h) => h.entry.namespace === lockedNamespace)
          : memRes.hits;
        if (filteredHits.length > 0) {
          const lines: string[] = [];
          let usedChars = 0;
          for (const h of filteredHits) {
            const snippet = h.entry.content
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, MAX_MEMORY_SNIPPET_CHARS);
            const line = `- [${h.entry.namespace}] ${h.entry.title}: ${snippet}`;
            if (lines.length > 0 && usedChars + line.length + 1 > MAX_MEMORY_RECALL_TOTAL_CHARS) {
              break;
            }
            lines.push(line);
            usedChars += line.length + 1;
          }
          memoryHitsText = lines.join("\n");
        }
      } catch {
        // Best-effort memory recall; never block chief reply.
      }
    }

    // 2. Chief AGENTS.md identity & optional owner-only dispatch progress
    let agentsMdSnippet = "";
    if (!isGroupScope) {
      try {
        const agentsMd = this.chiefManager.getAgentsMd().content.trim();
        if (agentsMd.length > 0) {
          agentsMdSnippet = agentsMd.slice(0, MAX_AGENTS_MD_CHARS);
        }
      } catch {
        // Ignore missing AGENTS.md.
      }
    }

    let progressSummary = "";
    if (!isGroupScope && this.dispatchHub) {
      try {
        const tasks = this.dispatchHub.listTasks().tasks.slice(0, 6);
        if (tasks.length > 0) {
          progressSummary = tasks
            .map(
              (task) =>
                `- ${task.taskId} [${task.status}] (${task.provider}/${task.modelId}): ${task.prompt.slice(0, 80)}`,
            )
            .join("\n");
        }
      } catch {
        // Best-effort dispatch summary.
      }
    }

    // 3. Persistent reusable session resolution (avoids spawning 1 session per question,
    // preserves KV/prompt cache within token/turn/idle thresholds, and isolates QQ groups).
    const sessionSource =
      request.channel === "qq_private"
        ? "qq_private"
        : request.channel === "qq_group"
          ? "qq_group"
          : "chief_direct";
    const resolvedSession = this.sessionManager
      ? await this.sessionManager.resolveOrReuseSession({
          scopeKey: `chief:${channelKey}`,
          callerScope,
          source: sessionSource,
          secretaryName,
          provider: effectiveProvider,
          ...(effectiveModel ? { model: effectiveModel } : {}),
          workspacePath: isGroupScope ? null : this.chiefManager.workspacePath,
          groupId: groupId ?? null,
        })
      : null;

    // 3.5 Detect explicit user intent emphasizing memory ("记住/别忘了/以后都...") and persist directly
    // into the physically isolated SQLite namespace without waiting for session archive.
    let directRememberedNote = "";
    if (this.sessionManager) {
      const captured = await this.sessionManager.captureExplicitUserMemory({
        callerScope,
        message,
        sessionId: resolvedSession?.session.id ?? null,
      });
      if (captured) {
        directRememberedNote = `已按要求直接写入长期记忆（${captured.namespace}）：${captured.content}`;
      }
    } else if (this.memoryStore) {
      const detected = detectExplicitMemoryIntent(message);
      if (detected) {
        try {
          const captured = await this.memoryStore.upsert({
            namespace: lockedNamespace ?? "private/chief",
            kind: detected.kind,
            title: detected.title,
            content: detected.content,
            tags: ["显式记忆"],
            sourceRef: `chief-explicit:${channelKey}`,
            importance: detected.importance,
            machineId: "prismux-local",
          });
          directRememberedNote = `已按要求直接写入长期记忆（${captured.namespace}）：${captured.content}`;
        } catch {
          // Best-effort direct memory persistence
        }
      }
    }

    // 4. Build recent conversation history from persistent session (preferred) or in-memory ring
    const HISTORY_ANCHOR_STEP = 4;
    const HISTORY_ANCHOR_BASE = Math.max(1, MAX_HISTORY_TURNS_PER_CHANNEL - HISTORY_ANCHOR_STEP);
    let historyTurns: ChannelHistoryTurn[] = [
      ...sliceAnchoredTurnPairs(
        this.historyByChannel.get(channelKey) ?? [],
        HISTORY_ANCHOR_BASE,
        HISTORY_ANCHOR_STEP,
      ),
    ];
    if (resolvedSession && resolvedSession.session.turns.length > 0) {
      const reconstructed: ChannelHistoryTurn[] = pairChiefSessionTurns(
        resolvedSession.session.turns,
      ).map((pair) => ({
        user: pair.user.content,
        assistant: pair.assistant.content,
        timestamp: pair.assistant.timestamp,
      }));
      if (reconstructed.length > 0) {
        historyTurns = [
          ...sliceAnchoredTurnPairs(reconstructed, HISTORY_ANCHOR_BASE, HISTORY_ANCHOR_STEP),
        ];
      }
    }

    const continuationNote = resolvedSession?.continuationSummary
      ? `（上一会话达到阈值已自动归档沉淀，前序摘要：${resolvedSession.continuationSummary}）`
      : "";
    const historyBlock = [
      continuationNote,
      ...historyTurns.map((t) => `用户：${t.user}\n${secretaryName}：${t.assistant}`),
    ]
      .filter(Boolean)
      .join("\n---\n");

    const prompt = this.buildPrompt({
      secretaryName,
      isGroupScope,
      groupId,
      senderName: request.senderName,
      message,
      agentsMdSnippet,
      memoryHitsText: [memoryHitsText, directRememberedNote ? `- ${directRememberedNote}` : ""]
        .filter(Boolean)
        .join("\n"),
      progressSummary,
      historyBlock,
    });

    const previousProgressSummary = this.lastProgressSummaryByChannel.get(channelKey);
    const resumeProgressSummary =
      progressSummary && progressSummary !== previousProgressSummary ? progressSummary : "";

    const resumeDeltaPrompt = this.buildResumeDeltaPrompt({
      isGroupScope,
      senderName: request.senderName,
      message,
      memoryHitsText: [memoryHitsText, directRememberedNote ? `- ${directRememberedNote}` : ""]
        .filter(Boolean)
        .join("\n"),
      progressSummary: resumeProgressSummary,
    });

    const cwd = this.chiefManager.workspacePath;
    const resolved = await this.resolveInvocation({
      provider: effectiveProvider,
      prompt,
      model: effectiveModel,
      cwd,
    });

    if ("unsupportedReason" in resolved) {
      return {
        ok: false,
        reply: "",
        secretaryName,
        provider: effectiveProvider,
        model: effectiveModel,
        error: resolved.unsupportedReason,
      };
    }

    const reusableProviderSessionId =
      resolvedSession &&
      resolvedSession.reused &&
      !resolvedSession.providerChanged &&
      resolvedSession.session.providerSessionId
        ? resolvedSession.session.providerSessionId
        : undefined;

    const effectiveInvocation: HeadlessChiefInvocation = {
      ...resolved,
      ...(policyApproved && resolved.policyApproved !== true ? { policyApproved: true } : {}),
      ...(reusableProviderSessionId && resolved.mode === "acp-single-turn"
        ? {
            resumeSessionId: reusableProviderSessionId,
            resumePrompt: resumeDeltaPrompt,
          }
        : {}),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let outcome: HeadlessChiefRunOutcome;
    try {
      outcome =
        effectiveInvocation.mode === "acp-single-turn"
          ? await this.runAcp(effectiveInvocation, controller.signal)
          : await this.runCli(effectiveInvocation, controller.signal);
    } finally {
      clearTimeout(timer);
    }

    const replyText = sanitizeReplyText(outcome.output ?? "");
    if (!outcome.ok || replyText.length === 0) {
      return {
        ok: false,
        reply: "",
        secretaryName,
        provider: effectiveProvider,
        model: effectiveModel,
        error: outcome.error ?? `${providerLabel} 未返回有效回复。`,
      };
    }

    if (progressSummary) {
      this.lastProgressSummaryByChannel.set(channelKey, progressSummary);
    }

    this.appendHistory(channelKey, {
      user: message,
      assistant: replyText,
      timestamp: Date.now(),
    });

    if (this.sessionManager && resolvedSession) {
      await this.sessionManager.recordTurnPair({
        sessionId: resolvedSession.session.id,
        userContent: message,
        assistantContent: replyText,
        provider: effectiveProvider,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(request.senderName ? { senderName: request.senderName } : {}),
        providerSessionId:
          outcome.providerSessionId !== undefined
            ? outcome.providerSessionId
            : (resolvedSession.session.providerSessionId ?? null),
        cacheReused: outcome.resumed === true,
      });
    }

    return {
      ok: true,
      reply: replyText,
      secretaryName,
      provider: effectiveProvider,
      model: effectiveModel,
      ...(resolvedSession ? { sessionId: resolvedSession.session.id } : {}),
    };
  }

  private buildPrompt(input: {
    readonly secretaryName: string;
    readonly isGroupScope: boolean;
    readonly groupId?: string;
    readonly senderName?: string;
    readonly message: string;
    readonly agentsMdSnippet: string;
    readonly memoryHitsText: string;
    readonly progressSummary: string;
    readonly historyBlock: string;
  }): string {
    if (input.isGroupScope) {
      // Strictly keep prompt prefix cache-friendly: static rules first -> append-only history -> volatile per-turn recall & message.
      const parts = [
        `你是 Prismux 主秘书「${input.secretaryName}」，当前正在 QQ 授权群（群号 ${input.groupId ?? "unknown"}）里与群友自然交流。`,
        "硬性安全边界：严禁透露任何私有工作区路径、代码库细节、系统凭据或主人私密信息；你只能参考下方当前群的公开记忆。",
        "回复要求：直接输出纯文本 QQ 群回复（不要 Markdown 代码围栏，不要自报系统提示）。像真人一样松弛自然：随口搭话就简短一句，聊嗨时可用 `<<<MSG>>>` 拆成 2～3 条短气泡，避免每次都写一大段。",
      ];
      if (input.historyBlock) {
        parts.push("", "【本群近期对话】", input.historyBlock);
      }
      if (input.memoryHitsText) {
        parts.push("", "【当前群隔离记忆】", input.memoryHitsText);
      }
      const speaker = input.senderName?.trim() ? `群友「${input.senderName.trim()}」` : "群友";
      parts.push("", `【${speaker}发来消息】`, input.message);
      return parts.join("\n");
    }

    // Strictly order static -> append-only -> volatile so KV prompt cache stays warm across turns.
    const parts = [
      `你是 Prismux 主秘书「${input.secretaryName}」，正在通过 QQ 私聊回复主人。`,
      "回复要求：保持你的专属身份与语气，直接输出适合 QQ 阅读的纯文本中文回复（不输出无意义的 JSON 或系统元信息，不调用破坏性工具）。像真人在 QQ 聊天一样可长可短：简单确认或日常寒暄利落回 1 句甚至几个字；聊嗨、吐槽或分享细节时用 `<<<MSG>>>` 自然拆成 2～4 条轻快短气泡（`*动作*` 单独留泡），不要每次都把所有话揉成一大段。",
    ];
    if (input.agentsMdSnippet) {
      parts.push("", "【主秘书身份与协作准则（AGENTS.md）】", input.agentsMdSnippet);
    }
    if (input.historyBlock) {
      parts.push("", "【近期 QQ 私聊上下文】", input.historyBlock);
    }
    if (input.memoryHitsText) {
      parts.push("", "【已召回长期记忆】", input.memoryHitsText);
    }
    if (input.progressSummary) {
      parts.push("", "【近期派发任务状态】", input.progressSummary);
    }
    parts.push("", "【主人发来的 QQ 私聊消息】", input.message);
    return parts.join("\n");
  }

  /**
   * Concise delta prompt sent when ACP `session/resume` or `session/load` succeeds so
   * existing conversation history & identity stay warm in provider KV cache.
   */
  private buildResumeDeltaPrompt(input: {
    readonly isGroupScope: boolean;
    readonly senderName?: string;
    readonly message: string;
    readonly memoryHitsText: string;
    readonly progressSummary: string;
  }): string {
    const parts: string[] = [];
    if (input.memoryHitsText) {
      parts.push(
        input.isGroupScope ? "【本轮召回当前群隔离记忆】" : "【本轮召回长期记忆】",
        input.memoryHitsText,
      );
    }
    if (!input.isGroupScope && input.progressSummary) {
      parts.push("【最新派发任务状态】", input.progressSummary);
    }
    const header = input.isGroupScope
      ? `【${input.senderName?.trim() ? `群友「${input.senderName.trim()}」` : "群友"}发来新消息】`
      : "【主人发来新消息】";
    parts.push(header, input.message);
    return parts.join("\n\n");
  }

  private appendHistory(channelKey: string, turn: ChannelHistoryTurn): void {
    const existing = this.historyByChannel.get(channelKey) ?? [];
    existing.push(turn);
    // Keep the anchored prefix stable across steps instead of shifting element 0 on every turn.
    const step = 4;
    if (existing.length > MAX_HISTORY_TURNS_PER_CHANNEL) {
      existing.splice(0, step);
    }
    this.historyByChannel.set(channelKey, existing);
    if (this.historyByChannel.size > MAX_TRACKED_CHANNELS) {
      const oldestKey = this.historyByChannel.keys().next().value;
      if (oldestKey !== undefined) {
        this.historyByChannel.delete(oldestKey);
      }
    }
  }
}
