import { describe, expect, it } from "vite-plus/test";
import { explainApprovalOperation } from "./approvalGuide.ts";

describe("explainApprovalOperation", () => {
  it("explains DSH/Codex sandbox escalation to danger-full-access with red warning and structured facts", () => {
    const guide = explainApprovalOperation({
      requestKind: "command",
      toolName: "pwsh",
      detail: "pwsh -Command Get-Process",
      reason: "escalate sandbox to danger-full-access: 需要检查系统监听端口",
    });
    expect(guide.level).toBe("danger");
    expect(guide.scope).toBe("sandbox-escalation");
    expect(guide.sandboxTargetMode).toBe("danger-full-access");
    expect(guide.whatZh).toContain("完全放开");
    expect(guide.impactZh).toContain("不再受工作区边界约束");
    expect(guide.facts).toEqual(
      expect.arrayContaining([
        { label: "目标沙箱权限", value: "完全放开（danger-full-access）" },
        { label: "模型说明理由", value: "需要检查系统监听端口" },
      ]),
    );
  });

  it("flags catastrophic rm -rf / git push --force as extreme-high-risk with QQ DM hint in Chief workspace", () => {
    const guide = explainApprovalOperation({
      requestKind: "command",
      detail: "git push --force origin main",
      isChiefWorkspace: true,
    });
    expect(guide.level).toBe("danger");
    expect(guide.scope).toBe("extreme-high-risk");
    expect(guide.isExtremeHighRisk).toBe(true);
    expect(guide.levelLabelZh).toBe("极度高危");
    expect(guide.facts.some((f) => f.value.includes("QQ 私聊远程审批"))).toBe(true);
  });

  it("explains ordinary build/test commands as low-risk info and package installs as caution", () => {
    const testGuide = explainApprovalOperation({
      requestKind: "command",
      detail: "pnpm test",
    });
    expect(testGuide.level).toBe("info");
    expect(testGuide.whatZh).toContain("测试");

    const installGuide = explainApprovalOperation({
      requestKind: "command",
      detail: "pnpm install",
    });
    expect(installGuide.level).toBe("caution");
    expect(installGuide.whatZh).toContain("依赖包");
  });

  it("explains Prismux readonly MCP tools cleanly", () => {
    const guide = explainApprovalOperation({
      requestKind: "permission",
      detail: "Run mcp_prismux_prismux_project",
    });
    expect(guide.level).toBe("info");
    expect(guide.scope).toBe("mcp");
    expect(guide.whatZh).toContain("只读工具");
  });

  it("classifies structured JSON read-only MCP payloads (like prismux_thread_read) as readonly MCP even when requestKind falls back to command", () => {
    const guide = explainApprovalOperation({
      requestKind: "command",
      detail: JSON.stringify(
        {
          arguments: {
            limit: 5,
            threadId: "2de7491f-24c5-4aa4-8c58-b4b14754b5b2",
          },
          tool: "prismux_thread_read",
        },
        null,
        2,
      ),
    });
    expect(guide.scope).toBe("mcp");
    expect(guide.level).toBe("info");
    expect(guide.titleZh).toBe("只读工具查询审批 · prismux_thread_read");
    expect(guide.whatZh).toContain("prismux_thread_read");
    expect(guide.whatZh).toContain("只读工具");
    expect(guide.whatZh).not.toContain("终端命令");
    expect(guide.facts).toEqual(
      expect.arrayContaining([{ label: "审批类型", value: "只读工具查询" }]),
    );
    expect(guide.facts.some((f) => f.value.includes("终端命令"))).toBe(false);
  });

  it("classifies structured JSON mutating MCP payloads as caution MCP tool calls rather than shell commands", () => {
    const guide = explainApprovalOperation({
      requestKind: "command",
      detail: JSON.stringify({
        tool: "prismux_thread_send",
        arguments: { threadId: "t-1", text: "deploy" },
      }),
    });
    expect(guide.scope).toBe("mcp");
    expect(guide.level).toBe("caution");
    expect(guide.titleZh).toBe("工具调用审批 · prismux_thread_send");
    expect(guide.whatZh).toContain("prismux_thread_send");
  });
});
