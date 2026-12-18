import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@prismux/core-contracts";
import { describe, expect, it } from "vite-plus/test";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { hasDismissedResumeCompaction } from "@prismux/client-runtime/state/context-window";
import {
  buildPrismuxFreshCompactionPrompt,
  hasAvailableCompactionProvider,
  parseCompactSlashCommand,
  resolveCompactExecutionStrategy,
} from "./compaction.logic";

function claudeProvider(input: {
  instanceId: string;
  continuationGroupKey: string;
  enabled?: boolean;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make("claudeAgent"),
    continuation: { groupKey: input.continuationGroupKey },
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-24T12:00:00.000Z",
    models: [],
    slashCommands: [{ name: "compact", description: "" }],
    skills: [],
  };
}

describe("hasAvailableCompactionProvider", () => {
  const originalInstanceId = ProviderInstanceId.make("claude_original");

  it("rejects a fallback in a different locked continuation group", () => {
    const providers = deriveProviderInstanceEntries([
      claudeProvider({
        instanceId: originalInstanceId,
        continuationGroupKey: "claude:home:/original",
        enabled: false,
      }),
      claudeProvider({
        instanceId: "claude_other",
        continuationGroupKey: "claude:home:/other",
      }),
    ]);

    expect(
      hasAvailableCompactionProvider({
        providers,
        driverKind: ProviderDriverKind.make("claudeAgent"),
        instanceId: originalInstanceId,
        lockedInstanceId: originalInstanceId,
      }),
    ).toBe(false);
  });

  it("accepts an enabled fallback in the locked continuation group", () => {
    const providers = deriveProviderInstanceEntries([
      claudeProvider({
        instanceId: originalInstanceId,
        continuationGroupKey: "claude:home:/original",
        enabled: false,
      }),
      claudeProvider({
        instanceId: "claude_fallback",
        continuationGroupKey: "claude:home:/original",
      }),
    ]);

    expect(
      hasAvailableCompactionProvider({
        providers,
        driverKind: ProviderDriverKind.make("claudeAgent"),
        instanceId: originalInstanceId,
        lockedInstanceId: originalInstanceId,
      }),
    ).toBe(true);
  });

  it("resolves workspace-scoped compact command when top-level slashCommands is empty", () => {
    const workspaceOnlyProvider: ServerProvider = {
      ...claudeProvider({
        instanceId: "claude_ws",
        continuationGroupKey: "claude:home:/ws",
      }),
      slashCommands: [],
      workspaceSnapshots: [
        {
          cwd: "/repo/app",
          checkedAt: "2026-08-24T12:00:00.000Z",
          skills: [],
          slashCommands: [{ name: "Compact", description: "Compact conversation" }],
        },
      ],
    };
    const providers = deriveProviderInstanceEntries([workspaceOnlyProvider]);

    expect(
      hasAvailableCompactionProvider({
        providers,
        driverKind: ProviderDriverKind.make("claudeAgent"),
        instanceId: ProviderInstanceId.make("claude_ws"),
        lockedInstanceId: null,
        cwd: "/repo/app",
      }),
    ).toBe(true);
    expect(
      hasAvailableCompactionProvider({
        providers,
        driverKind: ProviderDriverKind.make("claudeAgent"),
        instanceId: ProviderInstanceId.make("claude_ws"),
        lockedInstanceId: null,
        cwd: "/repo/other",
      }),
    ).toBe(false);
  });

  it("parses /compact case-insensitively with optional custom instructions and ignores unrelated prefixes", () => {
    expect(parseCompactSlashCommand("/compact")).toEqual({ instructions: "" });
    expect(parseCompactSlashCommand("  /COMPACT   保留架构决策和失败单测  ")).toEqual({
      instructions: "保留架构决策和失败单测",
    });
    expect(parseCompactSlashCommand("/compacted please")).toBeNull();
    expect(parseCompactSlashCommand("/compactness")).toBeNull();
    expect(parseCompactSlashCommand("normal text /compact")).toBeNull();
  });

  it("selects native compaction first for all 6 drivers (including AGY/ACP advertising compact) and fresh-context fallback only when native is absent", () => {
    expect(
      resolveCompactExecutionStrategy({
        driverKind: ProviderDriverKind.make("codex"),
        nativeCompactionAvailable: true,
        freshContextAvailable: true,
      }),
    ).toBe("native-bare");
    expect(
      resolveCompactExecutionStrategy({
        driverKind: ProviderDriverKind.make("opencode"),
        nativeCompactionAvailable: true,
        freshContextAvailable: true,
      }),
    ).toBe("native-bare");
    for (const driver of ["claudeAgent", "pi", "antigravity", "acpRegistry"] as const) {
      expect(
        resolveCompactExecutionStrategy({
          driverKind: ProviderDriverKind.make(driver),
          nativeCompactionAvailable: true,
          freshContextAvailable: true,
        }),
        driver,
      ).toBe("native-with-instructions");
    }
    expect(
      resolveCompactExecutionStrategy({
        driverKind: ProviderDriverKind.make("acpRegistry"),
        nativeCompactionAvailable: false,
        freshContextAvailable: true,
      }),
    ).toBe("prismux-fresh-context");
    expect(
      resolveCompactExecutionStrategy({
        driverKind: ProviderDriverKind.make("acpRegistry"),
        nativeCompactionAvailable: false,
        freshContextAvailable: false,
      }),
    ).toBe("unavailable");
  });

  it("builds a bounded Prismux fresh-context compaction digest preserving earliest goal, recent turns, and focus instructions", () => {
    const fakeItems = [
      { type: "user_message", text: "帮我重构 Prismux 权限边界并发布正式版" },
      { type: "assistant_message", text: "已完成 permissionPolicy.ts 声明式边界建模。" },
      { type: "user_message", text: "/compact 保留版本发布清单" },
      { type: "assistant_message", text: "已通过全部 83 项仓库治理守卫测试。" },
    ];

    const prompt = buildPrismuxFreshCompactionPrompt({
      items: fakeItems,
      instructions: "保留版本发布清单",
    });
    expect(prompt).toContain("[Prismux 上下文压缩 · 新上下文接续摘要]");
    expect(prompt).toContain("[初始目标·用户] 帮我重构 Prismux 权限边界并发布正式版");
    expect(prompt).toContain("已通过全部 83 项仓库治理守卫测试。");
    expect(prompt).not.toContain("/compact 保留版本发布清单");
    expect(prompt).toContain("用户指定的压缩保留重点：保留版本发布清单");
  });
});

describe("hasDismissedResumeCompaction", () => {
  it("recognizes the native resume dialog's permanent dismissal", () => {
    expect(
      hasDismissedResumeCompaction([
        {
          kind: "user-input.resolved",
          payload: {
            answers: {
              "This session is 2h 0m old and uses 250,000 tokens. Compact it before continuing?":
                "Don't ask again",
            },
          },
        },
      ]),
    ).toBe(true);
  });

  it("ignores unrelated questions that end with Claude's compaction prompt", () => {
    expect(
      hasDismissedResumeCompaction([
        {
          kind: "user-input.resolved",
          payload: {
            answers: {
              "The build cache is large. Compact it before continuing?": "Don't ask again",
            },
          },
        },
      ]),
    ).toBe(false);
  });
});
