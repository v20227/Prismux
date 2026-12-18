import {
  assessExtremeHighRiskOperation,
  type ChiefExtremeRiskCategory,
} from "./chiefExtremeRiskGuard.ts";
import {
  classifyToolOperationCapability,
  parseStructuredToolApprovalPayload,
} from "./permissionPolicy.ts";

export type ApprovalGuideLevel = "info" | "caution" | "danger";

export type ApprovalGuideScope =
  | "extreme-high-risk"
  | "sandbox-escalation"
  | "command"
  | "file-change"
  | "file-read"
  | "mcp"
  | "permission";

export interface ApprovalGuideFact {
  readonly label: string;
  readonly value: string;
}

export interface ApprovalOperationGuide {
  readonly level: ApprovalGuideLevel;
  readonly levelLabelZh: string;
  readonly scope: ApprovalGuideScope;
  readonly titleZh: string;
  readonly whatZh: string;
  readonly impactZh: string;
  readonly adviceZh: string;
  readonly facts: ReadonlyArray<ApprovalGuideFact>;
  readonly isExtremeHighRisk: boolean;
  readonly extremeRiskCategory?: ChiefExtremeRiskCategory;
  readonly sandboxTargetMode?: string;
}

export interface ExplainApprovalInput {
  readonly requestKind?: string | null | undefined;
  readonly detail?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly appName?: string | null | undefined;
  readonly toolName?: string | null | undefined;
  readonly sandboxPermissions?: string | null | undefined;
  readonly isChiefWorkspace?: boolean | undefined;
}

const SANDBOX_MODE_LABELS: Readonly<Record<string, string>> = {
  "read-only": "只读（read-only）",
  "workspace-write": "工作区可写（workspace-write）",
  "danger-full-access": "完全放开（danger-full-access）",
};

const SANDBOX_REASON_RE = /^escalate sandbox to\s+([A-Za-z0-9._-]+)\s*:\s*([\s\S]*)$/i;
const DEFAULT_ADVICE_ZH =
  "拿不准就先点「拒绝」：拒绝不会中断对话，代理可以改用只读、或只修改工作区内的更保守方式继续。";
const EXTREME_ADVICE_ZH =
  "该操作命中极度高危规则（可能不可逆删除数据、强推历史或触及敏感凭据）。请逐字核对下方原始命令与路径后再决定是否批准。";

function parseSandboxEscalation(
  reason: string | null | undefined,
  explicitMode: string | null | undefined,
): { readonly mode: string; readonly justification?: string } | undefined {
  const trimmedReason = typeof reason === "string" ? reason.trim() : "";
  const matched = trimmedReason ? SANDBOX_REASON_RE.exec(trimmedReason) : null;
  const mode =
    (typeof explicitMode === "string" && explicitMode.trim().length > 0
      ? explicitMode.trim()
      : undefined) ?? matched?.[1]?.trim();
  if (!mode) return undefined;
  const justification = matched?.[2]?.trim();
  return {
    mode,
    ...(justification ? { justification } : {}),
  };
}

interface CommandExplanation {
  readonly whatZh: string;
  readonly impactZh: string;
  readonly level: ApprovalGuideLevel;
  readonly categoryLabel: string;
}

function classifyCommandSemantics(command: string): CommandExplanation {
  const trimmed = command.trim();
  const lower = trimmed.toLowerCase();

  if (
    /\b(?:pnpm|npm|yarn|bun|pip|pip3|uv|cargo|go|composer)\s+(?:install|add|i|update|upgrade|uninstall|remove)\b/i.test(
      lower,
    )
  ) {
    return {
      level: "caution",
      categoryLabel: "依赖包变更",
      whatZh: "在终端安装、更新或卸载项目依赖包。",
      impactZh:
        "将联网拉取依赖并写入本地依赖目录（如 node_modules）与锁文件，部分包可能运行安装脚本；仅对本次调用生效。",
    };
  }
  if (
    /\b(?:pnpm|npm|yarn|bun|vitest|jest|pytest|cargo|go|mvn|gradle|dotnet)\s+(?:test|build|check|typecheck|lint|fmt|run\s+(?:test|build|lint|typecheck|check|dev))\b/i.test(
      lower,
    )
  ) {
    return {
      level: "info",
      categoryLabel: "构建 / 测试 / 检查",
      whatZh: "运行项目的测试、类型检查、代码格式化或本地构建脚本。",
      impactZh:
        "通常仅读取代码并在工作区内生成构建/缓存产物，风险较低；若脚本包含自定义命令请留意参数。",
    };
  }
  if (
    /\bgit\s+(?:status|diff|log|show|branch(?!\s+-[dD])|rev-parse|grep|ls-files)\b/i.test(lower)
  ) {
    return {
      level: "info",
      categoryLabel: "Git 只读查询",
      whatZh: "查询当前 Git 仓库的状态、提交历史、分支或差异信息。",
      impactZh: "纯只读查看，不会修改工作区文件或推送远端仓库。",
    };
  }
  if (
    /\bgit\s+(?:commit|checkout|switch|merge|rebase|cherry-pick|stash|tag|push|pull|fetch|add)\b/i.test(
      lower,
    )
  ) {
    const isRemote = /\bgit\s+push\b/i.test(lower);
    return {
      level: isRemote ? "danger" : "caution",
      categoryLabel: isRemote ? "Git 远端推送" : "Git 仓库状态变更",
      whatZh: isRemote
        ? "将本地提交推送至远端 Git 仓库。"
        : "修改本地 Git 仓库的暂存区、分支、提交或工作树状态。",
      impactZh: isRemote
        ? "会直接改动远端仓库分支状态并对外可见，请确认目标分支与提交内容无误。"
        : "会改变本地工作树或 Git 提交记录，但通常未推送到远端前仍可在本地回退。",
    };
  }
  if (
    /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|gh\s+|ssh\s+|scp\s+|rsync\s+)\b/i.test(
      lower,
    )
  ) {
    return {
      level: "caution",
      categoryLabel: "网络请求 / 远端交互",
      whatZh: "向外部网络地址或远端主机发起请求、下载文件或调用远程 API。",
      impactZh: "可能触发外部接口副作用、发送本机信息或下载未知内容；请核对目标 URL 与请求参数。",
    };
  }
  if (/\b(?:rm|del|erase|remove-item|rmdir|rd|mv|move-item)\b/i.test(lower)) {
    return {
      level: "caution",
      categoryLabel: "文件删除 / 移动",
      whatZh: "删除、清空或移动指定路径下的文件或目录。",
      impactZh: "被删除或覆写的文件可能无法通过回收站恢复，请核对路径是否严格位于预期工作区内。",
    };
  }
  if (
    /\b(?:docker|kubectl|terraform|helm|systemctl|service|net\s+stop|taskkill|stop-process)\b/i.test(
      lower,
    )
  ) {
    return {
      level: "caution",
      categoryLabel: "进程 / 容器 / 基础设施操作",
      whatZh: "控制本机进程、容器服务或云端基础设施资源。",
      impactZh: "可能中止运行中的服务、重启容器或变更环境状态，请确认影响对象准确无误。",
    };
  }
  if (
    /\b(?:cat|type|get-content|head|tail|ls|dir|get-childitem|find|rg|grep|select-string|pwd|whoami|which|where)\b/i.test(
      lower,
    )
  ) {
    return {
      level: "info",
      categoryLabel: "只读查看 / 检索",
      whatZh: "查看目录结构、文件内容或系统环境信息。",
      impactZh: "通常为只读操作，不会修改文件内容；若路径指向敏感目录（如密钥/凭据）请注意隐私。",
    };
  }
  return {
    level: "caution",
    categoryLabel: "终端命令执行",
    whatZh: "在终端中执行一次外部命令或脚本（仅对本次调用生效，不会形成长期授权）。",
    impactZh:
      "批准后命令将按当前终端权限运行，可能读写工作区文件、调用子进程或访问本机环境；请先核对下方命令全文。",
  };
}

function requestKindLabelZh(kind: string): string {
  switch (kind) {
    case "command":
      return "终端命令执行";
    case "file-change":
      return "文件写入 / 修改";
    case "file-read":
      return "文件读取";
    case "mcp-elicitation":
    case "mcp":
      return "MCP 工具 / 应用调用";
    case "permission":
      return "工具权限授权";
    default:
      return "操作权限确认";
  }
}

/**
 * Pure 0-token Chinese approval guide generator (inspired by `@fish-under-sea/dsh-approval-guide`
 * and generalized across DSH, Antigravity, Claude Code, Codex, OpenCode, Pi, and ACP providers).
 * Explains: (1) What this approval does, (2) What it affects & risk level, (3) Structured facts, (4) Advice.
 */
export function explainApprovalOperation(input: ExplainApprovalInput): ApprovalOperationGuide {
  const kind = (input.requestKind ?? "permission").trim().toLowerCase();
  const detail = (input.detail ?? "").trim();
  const reason = (input.reason ?? "").trim();
  const appName = (input.appName ?? "").trim();
  const toolLabel = (input.toolName ?? appName).trim();

  const extreme = assessExtremeHighRiskOperation({
    title: appName || toolLabel || undefined,
    detail: detail || undefined,
    toolName: toolLabel || undefined,
    kind,
  });

  const sandbox = parseSandboxEscalation(reason, input.sandboxPermissions);
  const facts: ApprovalGuideFact[] = [{ label: "审批类型", value: requestKindLabelZh(kind) }];

  if (toolLabel) {
    facts.push({ label: "来源工具 / 应用", value: toolLabel });
  }

  // 1. Extreme high-risk takes top precedence with explicit red danger alert
  if (extreme.isExtremeHighRisk) {
    if (sandbox) {
      facts.push({
        label: "目标权限范围",
        value: SANDBOX_MODE_LABELS[sandbox.mode] ?? sandbox.mode,
      });
    }
    if (sandbox?.justification || reason) {
      facts.push({ label: "模型说明理由", value: sandbox?.justification ?? reason });
    }
    facts.push({
      label: "生效范围",
      value: input.isChiefWorkspace
        ? "仅本次调用 · 已同步推送至主人 QQ 私聊远程审批"
        : "仅本次调用（不形成长期授权）",
    });
    return {
      level: "danger",
      levelLabelZh: "极度高危",
      scope: "extreme-high-risk",
      titleZh: extreme.summaryZh ?? "极度高危操作审批",
      whatZh: `即将执行高破坏性或敏感边界操作：${extreme.summaryZh ?? "高危系统/数据变更"}。`,
      impactZh:
        extreme.reasonZh ??
        "此操作可能导致数据永久丢失、远端历史被覆盖或核心凭据/配置受损，放行后难以撤销。",
      adviceZh: EXTREME_ADVICE_ZH,
      facts,
      isExtremeHighRisk: true,
      ...(extreme.category ? { extremeRiskCategory: extreme.category } : {}),
      ...(sandbox ? { sandboxTargetMode: sandbox.mode } : {}),
    };
  }

  // 2. Sandbox escalation (DSH / Codex `escalate sandbox to <mode>: <justification>`)
  if (sandbox) {
    const mode = sandbox.mode;
    const isDanger = mode === "danger-full-access";
    const known = Object.prototype.hasOwnProperty.call(SANDBOX_MODE_LABELS, mode);
    const displayTool = toolLabel || "当前工具";
    const shared = "仅对本次调用生效：不会产生长期授权，也不影响之后的命令。";

    let whatZh: string;
    let impactZh: string;
    if (isDanger) {
      whatZh = `把这一次 ${displayTool} 调用的文件沙箱范围提升到「完全放开」（${mode}）。${shared}`;
      impactZh =
        "放开后该命令将不再受工作区边界约束：可读写本机任意文件（包括系统目录、其他项目、SSH 密钥与凭据文件），且本次执行不再逐条征求同意。仅在你完全信任这条命令时才应允许。";
    } else if (mode === "workspace-write") {
      whatZh = `把这一次 ${displayTool} 调用的文件沙箱范围提升到「工作区可写」（${mode}）。${shared}`;
      impactZh =
        "命令可写入当前工作区及其子目录和系统临时目录，工作区以外的位置仍不可写；请留意命令中是否出现预期外的文件覆盖。";
    } else if (known) {
      whatZh = `把这一次 ${displayTool} 调用的沙箱权限调整为「${SANDBOX_MODE_LABELS[mode]}」。${shared}`;
      impactZh = "将按目标只读/受限沙箱模式运行，请先确认命令内容符合预期。";
    } else {
      whatZh = `把这一次 ${displayTool} 调用的权限范围提升到「${mode}」。${shared}`;
      impactZh =
        "这不是内置标准沙箱模式，无法精确界定写入边界；批准后可能影响工作区之外的本机内容，请先确认命令可信。";
    }

    facts.push({
      label: "目标沙箱权限",
      value: SANDBOX_MODE_LABELS[mode] ?? mode,
    });
    if (sandbox.justification) {
      facts.push({ label: "模型说明理由", value: sandbox.justification });
    }
    facts.push({ label: "生效范围", value: "仅本次调用（不形成长期授权）" });

    return {
      level: isDanger ? "danger" : "caution",
      levelLabelZh: isDanger ? "高风险 · 完全放开" : "权限升级",
      scope: "sandbox-escalation",
      titleZh: isDanger ? "沙箱权限提升至完全放开" : "沙箱权限升级审批",
      whatZh,
      impactZh,
      adviceZh: DEFAULT_ADVICE_ZH,
      facts,
      isExtremeHighRisk: false,
      sandboxTargetMode: mode,
    };
  }

  // 3. Structured MCP / tool invocation payloads take priority over generic `"command"` fallback
  //    so ACP/MCP calls like `{ "tool": "prismux_thread_read", "arguments": ... }` are never
  //    mislabeled as raw terminal shell commands.
  const structuredTool = parseStructuredToolApprovalPayload(detail);
  const matchedMcpToken = /\b(mcp[_:-][A-Za-z0-9_:-]+)/i.exec(detail)?.[1];
  const classifiedOperation = classifyToolOperationCapability({
    kind,
    title: toolLabel || undefined,
    toolName: structuredTool?.toolName ?? (toolLabel || matchedMcpToken || undefined),
    detail,
  });
  const isMcpToolRequest =
    kind === "mcp-elicitation" ||
    kind === "mcp" ||
    structuredTool !== null ||
    matchedMcpToken !== undefined;

  if (isMcpToolRequest) {
    const resolvedToolName = structuredTool?.toolName ?? (toolLabel || matchedMcpToken || "");
    const isReadOnlyTool =
      classifiedOperation.capability === "read_observe" ||
      /mcp_prismux_prismux_(?:project|thread_list|thread_read|memory_search|capabilities)\b/i.test(
        detail,
      );
    facts[0] = {
      label: "审批类型",
      value: isReadOnlyTool ? "只读工具查询" : "MCP 工具 / 应用调用",
    };
    if (resolvedToolName && resolvedToolName !== toolLabel) {
      facts.push({ label: "调用工具", value: resolvedToolName });
    }
    if (structuredTool?.action) {
      facts.push({ label: "操作动作", value: structuredTool.action });
    }
    if (reason) facts.push({ label: "模型说明理由", value: reason });
    facts.push({
      label: "生效范围",
      value: isReadOnlyTool ? "只读查询（不修改文件或外部数据）" : "仅本次工具调用",
    });
    return {
      level: isReadOnlyTool ? "info" : "caution",
      levelLabelZh: isReadOnlyTool ? "低风险 · 只读查询" : "MCP 工具调用",
      scope: "mcp",
      titleZh: isReadOnlyTool
        ? `只读工具查询审批${resolvedToolName ? ` · ${resolvedToolName}` : ""}`
        : `工具调用审批${resolvedToolName ? ` · ${resolvedToolName}` : ""}`,
      whatZh: isReadOnlyTool
        ? `调用只读工具${resolvedToolName ? `（${resolvedToolName}）` : ""}查询工作区、会话或上下文状态。`
        : `调用扩展 / MCP 工具${resolvedToolName ? `（${resolvedToolName}）` : ""}执行请求动作。`,
      impactZh: isReadOnlyTool
        ? "纯只读状态读取，不会修改代码、文件或外部服务数据。"
        : "将把参数交给对应工具服务执行，可能读写本地状态或触发外部服务副作用；请核对下方工具名与参数。",
      adviceZh: DEFAULT_ADVICE_ZH,
      facts,
      isExtremeHighRisk: false,
    };
  }

  // 4. Kind-specific concrete Chinese breakdown
  if (kind === "command") {
    const cmdInfo = classifyCommandSemantics(detail);
    facts.push({ label: "动作分类", value: cmdInfo.categoryLabel });
    if (reason) facts.push({ label: "模型说明理由", value: reason });
    facts.push({ label: "生效范围", value: "仅本次命令调用" });
    return {
      level: cmdInfo.level,
      levelLabelZh:
        cmdInfo.level === "danger" ? "高风险" : cmdInfo.level === "info" ? "低风险" : "需确认",
      scope: "command",
      titleZh: `终端命令审批 · ${cmdInfo.categoryLabel}`,
      whatZh: cmdInfo.whatZh,
      impactZh: cmdInfo.impactZh,
      adviceZh: DEFAULT_ADVICE_ZH,
      facts,
      isExtremeHighRisk: false,
    };
  }

  if (kind === "file-change") {
    if (reason) facts.push({ label: "模型说明理由", value: reason });
    facts.push({ label: "生效范围", value: "写入或修改指定文件" });
    return {
      level: "caution",
      levelLabelZh: "文件变更",
      scope: "file-change",
      titleZh: "文件修改审批",
      whatZh: "代理请求创建、覆写、编辑或移动工作区/目标路径下的文件。",
      impactZh:
        "会直接变更目标文件内容；若为 Git 仓库可通过 diff 对比与撤回，未纳入版本控制的文件请提前确认。",
      adviceZh: DEFAULT_ADVICE_ZH,
      facts,
      isExtremeHighRisk: false,
    };
  }

  if (kind === "file-read") {
    if (reason) facts.push({ label: "模型说明理由", value: reason });
    facts.push({ label: "生效范围", value: "只读读取，不修改磁盘" });
    return {
      level: "info",
      levelLabelZh: "只读查看",
      scope: "file-read",
      titleZh: "文件读取审批",
      whatZh: "代理请求读取指定文件或目录内容（可能位于当前工作区之外）。",
      impactZh:
        "不会修改或删除任何文件，但文件内容将进入当前会话上下文；请确认目标文件不含未授权泄露的私钥或密码。",
      adviceZh: DEFAULT_ADVICE_ZH,
      facts,
      isExtremeHighRisk: false,
    };
  }

  if (reason) facts.push({ label: "模型说明理由", value: reason });
  facts.push({ label: "生效范围", value: "仅本次调用（不形成长期授权）" });
  return {
    level: "caution",
    levelLabelZh: "权限确认",
    scope: "permission",
    titleZh: "工具权限审批",
    whatZh: `${toolLabel || "当前代理"} 请求以更高权限执行本次操作。`,
    impactZh:
      "批准后将按其请求的权限执行，可能修改文件、运行本机命令或访问外部资源；请先核对下方详情与依据。",
    adviceZh: DEFAULT_ADVICE_ZH,
    facts,
    isExtremeHighRisk: false,
  };
}
