import {
  matchComposerThreadItems,
  type ComposerThreadCandidate,
} from "@prismux/client-runtime/composerThreadItems";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
  type ServerProviderSkill,
} from "@prismux/core-contracts";
import {
  ClockIcon,
  TerminalIcon,
  UserRoundIcon,
  UsersIcon,
  FolderIcon,
  BlocksIcon,
  SettingsIcon,
} from "lucide-react";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { matchComposerModelItems } from "./composerModelMentions";
import {
  BUILTIN_SKILL_ZH_DESCRIPTIONS,
  SLASH_COMMAND_CATALOG,
  classifyComposerSkillCategory,
  classifyProviderSlashCommandAsSkill,
  isEgoBrowserIdentifier,
  isHiddenSlashCommand,
  resolveBundledSkillCommandPresentation,
  resolveSkillPresentation,
  resolveSlashCommandPresentation,
} from "./composerSlashCatalog";
import {
  buildComposerSlashMenuItems,
  orderSlashCommandItems,
  searchSlashCommandItems,
  type SlashSearchItem,
} from "./composerSlashCommandSearch";
import {
  buildComposerSkillTriggerItems,
  buildComposerSlashTriggerItems,
} from "./useComposerMenuItems";
import type { ModelEsque } from "./providerIconUtils";

function makeSkill(
  name: string,
  overrides: Partial<ServerProviderSkill> = {},
): ServerProviderSkill {
  return {
    name,
    path: `/skills/${name}/SKILL.md`,
    enabled: true,
    scope: "user",
    description: `${name} original english description`,
    ...overrides,
  };
}

function makeProviderSlashItem(
  name: string,
  description = `Run ${name}`,
  provider: ProviderDriverKind = ProviderDriverKind.make("codex"),
): Extract<SlashSearchItem, { type: "provider-slash-command" }> {
  return {
    id: `provider-slash-command:${provider}:${name}`,
    type: "provider-slash-command",
    provider,
    command: {
      name,
      description,
    },
    label: `/${name}`,
    description,
  };
}

function makeSkillItem(
  skill: ServerProviderSkill,
  provider: ProviderDriverKind = ProviderDriverKind.make("codex"),
): Extract<SlashSearchItem, { type: "skill" }> {
  return {
    id: `skill:${provider}:${skill.name}`,
    type: "skill",
    provider,
    skill,
    label: `/skill:${skill.name}`,
    description: skill.shortDescription ?? skill.description ?? "",
  };
}

function makeThreadShell(
  id: string,
  title: string,
  overrides: Partial<ComposerThreadCandidate> = {},
): ComposerThreadCandidate {
  const threadId = ThreadId.make(id);
  return {
    environmentId: EnvironmentId.make("env-local"),
    id: threadId,
    title,
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: null,
    opens: null,
    archivedAt: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    ...overrides,
  };
}

function makeProviderEntry(
  instanceId: string,
  driverKind: string,
  displayName: string,
  overrides: Partial<ProviderInstanceEntry> = {},
): ProviderInstanceEntry {
  const id = ProviderInstanceId.make(instanceId);
  const driver = ProviderDriverKind.make(driverKind);
  const snapshot: ServerProvider = {
    instanceId: id,
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-24T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
  return {
    instanceId: id,
    driverKind: driver,
    displayName,
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: true,
    isAvailable: true,
    snapshot,
    models: [],
    ...overrides,
  };
}

describe("composerSlashCatalog — native slash commands", () => {
  it("resolves icons, Chinese titles, smaller native English names, and Chinese descriptions for all required commands", () => {
    const requiredCommands = [
      "side",
      "btw",
      "clear",
      "goal",
      "swarm",
      "teamwork",
      "schedule",
      "compact",
      "plan",
      "review",
      "code-review",
      "feedback",
      "usage-limits",
      "usage",
      "browser",
      "grill-me",
      "learn",
      "boost",
      "handoff",
      "plugin",
      "plugins",
      "automation",
      "init",
      "status",
      "cost",
      "doctor",
      "mcp",
      "memory",
      "permissions",
      "diff",
      "resume",
      "help",
    ];

    for (const command of requiredCommands) {
      expect(SLASH_COMMAND_CATALOG[command]).toBeDefined();
      const resolved = resolveSlashCommandPresentation(command, "English fallback");
      expect(resolved.isLocalized).toBe(true);
      expect(resolved.zhTitle).toBeTruthy();
      expect(resolved.nativeName).toBe(command);
      expect(resolved.description).toMatch(/[\u4e00-\u9fff]/u);
    }

    const swarm = resolveSlashCommandPresentation("swarm");
    expect(swarm.icon).toEqual({ kind: "swarm-bee" });
    expect(swarm.zhTitle).toBe("蜂群");
    expect(swarm.nativeName).toBe("swarm");
    expect(swarm.description).toContain("多智能体蜂群协作");

    // teamwork must NOT use bee icon
    const teamwork = resolveSlashCommandPresentation("teamwork");
    expect(teamwork.icon).toEqual({ kind: "lucide", icon: UsersIcon });
    expect(teamwork.zhTitle).toBe("团队协作");

    const schedule = resolveSlashCommandPresentation("schedule");
    expect(schedule.icon).toEqual({ kind: "lucide", icon: ClockIcon });
    expect(schedule.zhTitle).toBe("定时任务");
    expect(schedule.nativeName).toBe("schedule");

    // Usage limits, AGY doc/meta commands & Claude internal/junk commands are hidden across ALL agents
    const hiddenCommands = [
      "model",
      "context",
      "effort",
      "thinking",
      "fast",
      "cost",
      "status",
      "diff",
      "permissions",
      "permission",
      "config",
      "settings",
      "theme",
      "mcp",
      "memory",
      "hooks",
      "advisor",
      "debug",
      "reload-skills",
      "reload-plugins",
      "usage-limits",
      "usage_limits",
      "usage",
      "limits",
      "rate-limits",
      "rate_limits",
      "agy-customizations",
      "antigravity-guide",
      "run-workflow",
      "run_workflow",
      "__remote-workflow",
      "workflow-launch-exec",
      "agents",
      "heapdump",
      "color",
      "focus",
      "design-consent",
      "design-revoke",
    ];
    for (const hiddenCmd of hiddenCommands) {
      expect(isHiddenSlashCommand(hiddenCmd), hiddenCmd).toBe(true);
      expect(isHiddenSlashCommand(`/${hiddenCmd}`), `/${hiddenCmd}`).toBe(true);
    }
    expect(isHiddenSlashCommand("btw")).toBe(false);
    expect(isHiddenSlashCommand("compact")).toBe(false);
    expect(isHiddenSlashCommand("browser")).toBe(false);
    expect(isHiddenSlashCommand("swarm")).toBe(false);
    expect(isHiddenSlashCommand("teamwork")).toBe(false);
    expect(isHiddenSlashCommand("code-review")).toBe(false);
    expect(resolveSlashCommandPresentation("code_review").zhTitle).toBe("代码审查");

    // ego-browser promotion identifier
    expect(isEgoBrowserIdentifier("ego-browser")).toBe(true);
    expect(isEgoBrowserIdentifier("/ego_browser")).toBe(true);
    expect(isEgoBrowserIdentifier("browser")).toBe(false);

    // Claude Code bundled skills emitted as slashCommands fold into 自带技能 with Chinese descriptions
    // (CLI config/permission setup commands like update-config/auto-mode-setup/fewer-permission-prompts are hidden)
    const claudeBundledSkills = [
      "deep-research",
      "design",
      "design-sync",
      "dataviz",
      "verify",
      "simplify",
      "batch",
      "claude-api",
      "workflow-authoring",
      "run",
      "run-skill-generator",
      "plugin-authoring",
      "team-onboarding",
      "insights",
    ];
    for (const skillCmd of claudeBundledSkills) {
      expect(classifyProviderSlashCommandAsSkill(skillCmd, "Original EN")).toBe("builtin");
      const pres = resolveBundledSkillCommandPresentation(skillCmd, "Original EN", "builtin");
      expect(pres.isLocalized).toBe(true);
      expect(pres.description).toMatch(/[\u4e00-\u9fff]/u);
    }

    // Dynamic fallback catches future Claude/AGY skills with "Use this skill..." descriptions
    expect(
      classifyProviderSlashCommandAsSkill(
        "future-new-skill",
        "Use this skill whenever you need future behavior",
      ),
    ).toBe("builtin");
    // Personal skills leaked into slashCommands stay untranslated under 个人技能
    expect(classifyProviderSlashCommandAsSkill("brainstorming", "My note (user)")).toBe("personal");
    expect(
      classifyProviderSlashCommandAsSkill("brainstorming", "My note", new Set(["brainstorming"])),
    ).toBe("personal");
    const personalLeaked = resolveBundledSkillCommandPresentation(
      "brainstorming",
      "Custom prompt (user)",
      "personal",
    );
    expect(personalLeaked.description).toBe("Custom prompt");
    expect(personalLeaked.isLocalized).toBe(false);

    // Claude native commands & Codex system skills are localized
    for (const nativeCmd of [
      "loop",
      "debug",
      "advisor",
      "autocompact",
      "output-style",
      "reload-plugins",
      "reload-skills",
      "recap",
      "list-agents",
    ]) {
      const pres = resolveSlashCommandPresentation(nativeCmd);
      expect(pres.isLocalized).toBe(true);
      expect(pres.zhTitle).toBeTruthy();
      expect(pres.description).toMatch(/[\u4e00-\u9fff]/u);
    }
    expect(BUILTIN_SKILL_ZH_DESCRIPTIONS["create-statusline"]).toMatch(/[\u4e00-\u9fff]/u);
    expect(BUILTIN_SKILL_ZH_DESCRIPTIONS["review-agent"]).toMatch(/[\u4e00-\u9fff]/u);
  });

  it("respects explicit descriptionOverride (e.g. sideChatDisabledReason) and falls back cleanly for unknown commands", () => {
    const disabledSide = resolveSlashCommandPresentation(
      "side",
      "Ask a side question",
      "仅主线程支持旁路提问",
    );
    expect(disabledSide.zhTitle).toBe("旁路提问");
    expect(disabledSide.description).toBe("仅主线程支持旁路提问");

    const custom = resolveSlashCommandPresentation("my-custom-cmd", "Custom provider action");
    expect(custom.isLocalized).toBe(false);
    expect(custom.zhTitle).toBeNull();
    expect(custom.nativeName).toBe("/my-custom-cmd");
    expect(custom.description).toBe("Custom provider action");
    expect(custom.icon).toEqual({ kind: "lucide", icon: TerminalIcon });
  });
});

describe("composerSlashCatalog — personal vs built-in skill localization rule", () => {
  it("NEVER translates personal, repo, or project skill names or descriptions even if names collide with built-in skills", () => {
    const personalEgo = resolveSkillPresentation(
      makeSkill("ego-browser", {
        scope: "user",
        shortDescription: "Automate logged-in web tasks",
      }),
    );
    expect(personalEgo.category).toBe("personal");
    expect(personalEgo.icon).toBe(UserRoundIcon);
    expect(personalEgo.sourceBadgeLabel).toBe("个人");
    expect(personalEgo.nativeName).toBe("ego-browser");
    expect(personalEgo.description).toBe("Automate logged-in web tasks");
    expect(personalEgo.isLocalized).toBe(false);

    // Even when a personal/repo skill is named "pdf" or "plugin", NEVER localize it.
    const repoPdf = resolveSkillPresentation(
      makeSkill("pdf", {
        scope: "repo",
        description: "My custom internal PDF script",
      }),
    );
    expect(repoPdf.category).toBe("personal");
    expect(repoPdf.icon).toBe(FolderIcon);
    expect(repoPdf.sourceBadgeLabel).toBe("仓库");
    expect(repoPdf.description).toBe("My custom internal PDF script");
    expect(repoPdf.isLocalized).toBe(false);

    const projectPlugin = resolveSkillPresentation(
      makeSkill("plugin", {
        scope: "project",
        description: "Workspace local plugin helper",
      }),
    );
    expect(projectPlugin.category).toBe("personal");
    expect(projectPlugin.sourceBadgeLabel).toBe("项目");
    expect(projectPlugin.description).toBe("Workspace local plugin helper");
    expect(projectPlugin.isLocalized).toBe(false);
  });

  it("localizes built-in/system/app/other skills into Chinese while preserving native skill names", () => {
    const systemAgy = resolveSkillPresentation(
      makeSkill("agy-customizations", {
        scope: "system",
        description: "Comprehensive guide for Antigravity Customization System",
      }),
    );
    expect(systemAgy.category).toBe("builtin");
    expect(systemAgy.icon).toBe(SettingsIcon);
    expect(systemAgy.sourceBadgeLabel).toBe("系统");
    expect(systemAgy.nativeName).toBe("agy-customizations");
    expect(systemAgy.isLocalized).toBe(true);
    expect(systemAgy.description).toBe(BUILTIN_SKILL_ZH_DESCRIPTIONS["agy-customizations"]);

    const appPdf = resolveSkillPresentation(
      makeSkill("pdf", {
        path: "/home/u/.codex/plugins/doc/skills/pdf/SKILL.md",
        scope: "user",
        description: "Work with PDFs",
      }),
    );
    expect(appPdf.category).toBe("builtin");
    expect(appPdf.icon).toBe(BlocksIcon);
    expect(appPdf.sourceBadgeLabel).toBe("自带");
    expect(appPdf.isLocalized).toBe(true);
    expect(appPdf.description).toContain("PDF");

    // Verify all core built-in skills listed in spec have Chinese descriptions.
    const requiredBuiltinSkills = [
      "agy-customizations",
      "antigravity-guide",
      "generative_ui",
      "run-workflow",
      "mcp-app-development",
      "migrate-agent-settings",
      "migrate-workflows",
      "plugin",
      "automation",
      "swarm_monitor",
      "swarm_pane",
      "ui-plugin-navigation",
      "skill-creator",
      "skill-installer",
      "pdf",
      "docx",
      "xlsx",
      "pptx",
      "frontend-design",
      "webapp-testing",
      "mcp-builder",
    ];
    for (const skillName of requiredBuiltinSkills) {
      const pres = resolveSkillPresentation(
        makeSkill(skillName, { scope: "system", description: "Original EN" }),
      );
      expect(pres.isLocalized).toBe(true);
      expect(pres.description).toMatch(/[\u4e00-\u9fff]/u);
    }

    expect(classifyComposerSkillCategory("personal")).toBe("personal");
    expect(classifyComposerSkillCategory("repo")).toBe("personal");
    expect(classifyComposerSkillCategory("project")).toBe("personal");
    expect(classifyComposerSkillCategory("system")).toBe("builtin");
    expect(classifyComposerSkillCategory("app")).toBe("builtin");
    expect(classifyComposerSkillCategory("other")).toBe("builtin");
  });
});

describe("composerSlashCommandSearch — ordering, collapsible skills folder & bilingual search", () => {
  const sampleItems: SlashSearchItem[] = [
    // Deliberately scrambled input order to prove strict tier sorting
    makeSkillItem(makeSkill("agy-customizations", { scope: "system" })),
    makeProviderSlashItem("swarm", "Coordinate multi-agent swarm"),
    makeSkillItem(
      makeSkill("ego-browser", {
        scope: "user",
        shortDescription: "Automate logged-in web tasks",
      }),
    ),
    {
      id: "slash:btw",
      type: "slash-command",
      command: "btw",
      label: "/btw",
      description: "Ask a side question",
    },
    makeSkillItem(makeSkill("pdf", { path: "/u/.codex/plugins/pdf/SKILL.md", scope: "system" })),
    makeProviderSlashItem("goal", "Set a goal Codex keeps working toward until it is done"),
    makeProviderSlashItem("usage-limits", "Show this provider's usage limits"),
    makeProviderSlashItem("review", "Review code changes"),
    makeProviderSlashItem("feedback", "Send this thread and logs"),
    makeSkillItem(
      makeSkill("brainstorming", {
        scope: "repo",
        shortDescription: "【需求探索】头脑风暴与设计关卡",
      }),
    ),
  ];

  it("orders bare `/` as native commands first, hides usage-limits/noise, and collapses personal + built-in skills into a single folder toggle", () => {
    const collapsed = buildComposerSlashMenuItems({
      items: [
        ...sampleItems,
        makeProviderSlashItem("agy-customizations", "AGY customization guide"),
        makeProviderSlashItem("antigravity-guide", "AGY usage guide"),
        makeProviderSlashItem("run-workflow", "Run workflow script"),
        {
          ...makeProviderSlashItem("deep-research", "Deep research harness"),
          skillCategory: "builtin" as const,
        },
      ],
      query: "",
      skillsExpanded: false,
    });

    expect(collapsed.map((item) => item.id)).toEqual([
      "slash:btw",
      "provider-slash-command:codex:swarm",
      "provider-slash-command:codex:goal",
      "provider-slash-command:codex:review",
      "slash:skills-folder",
    ]);

    const folder = collapsed.at(-1);
    expect(folder).toMatchObject({
      id: "slash:skills-folder",
      type: "skill-group-toggle",
      expanded: false,
      personalCount: 2,
      builtinCount: 3,
      totalCount: 5,
      label: "技能",
      description: "个人 2 · 自带 3",
    });
  });

  it("expands bare `/` into toggle row -> personal skills -> built-in skills (including folded bundled slash commands)", () => {
    const expanded = buildComposerSlashMenuItems({
      items: [
        ...sampleItems,
        {
          ...makeProviderSlashItem("deep-research", "Deep research harness"),
          skillCategory: "builtin" as const,
        },
      ],
      query: "",
      skillsExpanded: true,
    });

    expect(expanded.map((item) => item.id)).toEqual([
      "slash:btw",
      "provider-slash-command:codex:swarm",
      "provider-slash-command:codex:goal",
      "provider-slash-command:codex:review",
      "slash:skills-folder",
      "skill:codex:ego-browser",
      "skill:codex:brainstorming",
      "skill:codex:agy-customizations",
      "skill:codex:pdf",
      "provider-slash-command:codex:deep-research",
    ]);
    const folder = expanded.find(
      (item): item is Extract<ComposerCommandItem, { type: "skill-group-toggle" }> =>
        item.type === "skill-group-toggle",
    );
    expect(folder?.expanded).toBe(true);
    expect(folder?.label).toBe("收起技能");
  });

  it("auto-expands and matches bilingual English & Chinese queries across commands and skills while hiding usage-limits", () => {
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "蜂群", skillsExpanded: false })[0]
        ?.id,
    ).toBe("provider-slash-command:codex:swarm");
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "sw", skillsExpanded: false })[0]
        ?.id,
    ).toBe("provider-slash-command:codex:swarm");
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "目标", skillsExpanded: false })[0]
        ?.id,
    ).toBe("provider-slash-command:codex:goal");
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "旁路", skillsExpanded: false })[0]
        ?.id,
    ).toBe("slash:btw");
    // usage-limits is hidden across all agents
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "限额", skillsExpanded: false }),
    ).toEqual([]);
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "审查", skillsExpanded: false })[0]
        ?.id,
    ).toBe("provider-slash-command:codex:review");
    // feedback is hidden in Chat mode
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "反馈", skillsExpanded: false }),
    ).toEqual([]);
    // Auto-expands skills even when skillsExpanded is false
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "ego", skillsExpanded: false }).map(
        (item) => item.id,
      ),
    ).toEqual(["skill:codex:ego-browser"]);
    expect(
      buildComposerSlashMenuItems({ items: sampleItems, query: "pdf", skillsExpanded: false }).map(
        (item) => item.id,
      ),
    ).toEqual(["skill:codex:pdf"]);
    expect(searchSlashCommandItems(sampleItems, "技能").map((item) => item.id)).toEqual([
      "skill:codex:brainstorming",
      "skill:codex:ego-browser",
      "skill:codex:agy-customizations",
      "skill:codex:pdf",
    ]);
    expect(orderSlashCommandItems(sampleItems).map((item) => item.id)).toEqual([
      "slash:btw",
      "provider-slash-command:codex:swarm",
      "provider-slash-command:codex:goal",
      "provider-slash-command:codex:review",
      "skill:codex:ego-browser",
      "skill:codex:brainstorming",
      "skill:codex:agy-customizations",
      "skill:codex:pdf",
    ]);
  });
});

describe("@ mention enhancements — @对话 and @工作Agent", () => {
  const localEnv = EnvironmentId.make("env-local");
  const vpsEnv = EnvironmentId.make("env-vps");

  it("surfaces up to 4 most recent threads on bare `@` when includeRecentOnEmptyQuery is true and on `@对话`", () => {
    const shells: ComposerThreadCandidate[] = [
      makeThreadShell("t1", "Old thread", { updatedAt: "2026-10-01T00:00:00.000Z" }),
      makeThreadShell("t2", "Newest local thread", { updatedAt: "2026-10-10T00:00:00.000Z" }),
      makeThreadShell("t3", "Remote deploy thread", {
        environmentId: vpsEnv,
        updatedAt: "2026-10-09T00:00:00.000Z",
      }),
      makeThreadShell("t4", "Mid thread", { updatedAt: "2026-10-08T00:00:00.000Z" }),
      makeThreadShell("t5", "Fifth thread", { updatedAt: "2026-10-07T00:00:00.000Z" }),
      makeThreadShell("active", "Active thread", { updatedAt: "2026-10-12T00:00:00.000Z" }),
      makeThreadShell("archived", "Archived thread", {
        updatedAt: "2026-10-11T00:00:00.000Z",
        archivedAt: "2026-10-11T01:00:00.000Z",
      }),
    ];

    // Default remains backward-compatible: empty query returns []
    expect(
      matchComposerThreadItems({
        shells,
        environmentId: localEnv,
        linkedEnvironments: new Map([[vpsEnv, "Prod VPS"]]),
        excludeThreadId: ThreadId.make("active"),
        query: "",
        now: Date.parse("2026-10-15T00:00:00.000Z"),
      }),
    ).toEqual([]);

    // Opt-in empty query returns up to 4 recent threads with Chinese labels
    const recent = matchComposerThreadItems({
      shells,
      environmentId: localEnv,
      linkedEnvironments: new Map([[vpsEnv, "Prod VPS"]]),
      excludeThreadId: ThreadId.make("active"),
      query: "",
      now: Date.parse("2026-10-15T00:00:00.000Z"),
      includeRecentOnEmptyQuery: true,
    });
    expect(recent.map((item) => item.thread.threadId)).toEqual(["t2", "t3", "t4", "t5"]);
    expect(recent[0]?.description).toBe("当前工作区对话");
    expect(recent[1]?.description).toBe("Prod VPS 上的对话");

    // Chinese keyword `@对话` surfaces conversations immediately
    const byKeyword = matchComposerThreadItems({
      shells,
      environmentId: localEnv,
      linkedEnvironments: new Map([[vpsEnv, "Prod VPS"]]),
      excludeThreadId: ThreadId.make("active"),
      query: "对话",
      now: Date.parse("2026-10-15T00:00:00.000Z"),
      includeRecentOnEmptyQuery: true,
    });
    expect(byKeyword.length).toBe(5);
    expect(byKeyword[0]?.thread.threadId).toBe("t2");
  });

  it("surfaces ready working Agents on bare `@` and `@agent` / `@代理` while preserving backward compatibility", () => {
    const entries: ProviderInstanceEntry[] = [
      makeProviderEntry("codex", "codex", "Codex"),
      makeProviderEntry("claude", "claudeAgent", "Claude Code"),
      makeProviderEntry("antigravity", "antigravity", "Antigravity"),
      makeProviderEntry("disabled", "opencode", "OpenCode", { enabled: false }),
    ];
    const modelOptionsByInstance = new Map<ProviderInstanceId, ReadonlyArray<ModelEsque>>([
      [
        ProviderInstanceId.make("codex"),
        [
          { slug: "gpt-legacy", name: "GPT Legacy", isLegacy: true },
          { slug: "gpt-5.4-codex", name: "GPT-5.4 Codex", isDefault: true },
        ],
      ],
      [
        ProviderInstanceId.make("claude"),
        [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6", isDefault: true }],
      ],
      [
        ProviderInstanceId.make("antigravity"),
        [{ slug: "gemini-3-pro", name: "Gemini 3 Pro", isDefault: true }],
      ],
      [
        ProviderInstanceId.make("disabled"),
        [{ slug: "opencode-default", name: "OpenCode Default", isDefault: true }],
      ],
    ]);

    // Default stays empty on bare query
    expect(
      matchComposerModelItems({
        instanceEntries: entries,
        modelOptionsByInstance,
        query: "",
      }),
    ).toEqual([]);

    // Opt-in surfaces ready Agents with primary models
    const bareAgents = matchComposerModelItems({
      instanceEntries: entries,
      modelOptionsByInstance,
      query: "",
      includeReadyAgentsOnEmptyQuery: true,
    });
    expect(
      bareAgents.map((item) => ({ label: item.label, model: item.model, desc: item.description })),
    ).toEqual([
      { label: "Codex", model: "gpt-5.4-codex", desc: "工作 Agent · GPT-5.4 Codex" },
      { label: "Claude Code", model: "claude-opus-4-6", desc: "工作 Agent · Claude Opus 4.6" },
      { label: "Antigravity", model: "gemini-3-pro", desc: "工作 Agent · Gemini 3 Pro" },
    ]);

    // `@agent` and `@代理` surface all ready working Agents
    const byAgent = matchComposerModelItems({
      instanceEntries: entries,
      modelOptionsByInstance,
      query: "agent",
      includeReadyAgentsOnEmptyQuery: true,
    });
    expect(byAgent.slice(0, 3).map((item) => item.label)).toEqual([
      "Codex",
      "Claude Code",
      "Antigravity",
    ]);

    const byZhAgent = matchComposerModelItems({
      instanceEntries: entries,
      modelOptionsByInstance,
      query: "代理",
      includeReadyAgentsOnEmptyQuery: true,
    });
    expect(byZhAgent.map((item) => item.label)).toEqual(["Codex", "Claude Code", "Antigravity"]);
  });
});

describe("useComposerMenuItems — universal /btw, /compact, cross-provider /browser & Claude layout", () => {
  const defaultSlashLabels = {
    switchModel: "Switch response model for this thread",
    askSideQuestion: "Ask a side question in a new side chat",
    compactConversation: "Summarize the conversation and reduce context usage",
    invokeBrowser: "Invoke a browser agent for web tasks.",
    freshSession: "Start a fresh session; earlier messages stay visible",
    runProviderCommand: "Run provider command",
    formatScopedSkill: (scope: string) => `${scope} skill`,
  };
  const defaultSkillLabels = {
    runProviderSkill: "Run provider skill",
    formatScopedSkill: (scope: string) => `${scope} skill`,
  };

  it("promotes /browser universally whenever ego-browser is equipped on ANY local provider and hides ego-browser from 技能 & $ lists", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    const codex = ProviderDriverKind.make("codex");
    const agy = ProviderDriverKind.make("antigravity");

    const egoSkill = makeSkill("ego-browser", {
      scope: "user",
      shortDescription: "Operate logged-in Chromium browser",
    });
    const personalSkill = makeSkill("brainstorming", {
      scope: "user",
      shortDescription: "【需求探索】头脑风暴",
    });

    // Only Antigravity has ego-browser equipped in instanceEntries; active provider is Claude Code with NO ego-browser or native /browser
    const agyBase = makeProviderEntry("antigravity", "antigravity", "Antigravity");
    const agyWithEgo = makeProviderEntry("antigravity", "antigravity", "Antigravity", {
      snapshot: { ...agyBase.snapshot, skills: [egoSkill, personalSkill] },
    });
    const claudeEntry = makeProviderEntry("claude", "claudeAgent", "Claude Code");

    const claudeItems = buildComposerSlashTriggerItems({
      query: "",
      isAtPromptStart: true,
      sideChatAvailable: true,
      sideChatOffered: true,
      sideChatDisabledReason: null,
      freshSessionAvailable: true,
      compactSlashCommandAvailable: true,
      selectedProvider: claude,
      selectedProviderSkills: [],
      selectedProviderSlashCommands: [
        { name: "btw", description: "Native btw" },
        { name: "compact", description: "Native compact" },
        { name: "code-review", description: "Review the current diff" },
        { name: "model", description: "Switch model" },
        { name: "context", description: "Show context" },
        { name: "effort", description: "Set reasoning effort" },
        { name: "advisor", description: "Advisor model" },
        { name: "debug", description: "Debug session" },
        { name: "reload-skills", description: "Reload skills" },
        { name: "usage-limits", description: "Usage limits" },
        { name: "usage", description: "Usage" },
        { name: "limits", description: "Limits" },
        { name: "rate-limits", description: "Rate limits" },
        { name: "__remote-workflow", description: "Internal" },
        { name: "workflow-launch-exec", description: "Internal" },
        { name: "agents", description: "Agents" },
        { name: "heapdump", description: "Heapdump" },
        { name: "color", description: "Color" },
        { name: "focus", description: "Focus" },
        { name: "design-consent", description: "Consent" },
        { name: "design-revoke", description: "Revoke" },
        { name: "deep-research", description: "Deep research" },
        { name: "design", description: "Claude Design" },
        { name: "design-sync", description: "Sync design" },
        { name: "dataviz", description: "Data viz" },
        { name: "update-config", description: "Update config" },
        { name: "verify", description: "Verify changes" },
        { name: "simplify", description: "Simplify code" },
        { name: "batch", description: "Batch refactor" },
        { name: "fewer-permission-prompts", description: "Fewer prompts" },
        { name: "claude-api", description: "Claude API" },
        { name: "workflow-authoring", description: "Workflow authoring" },
        { name: "run", description: "Run app" },
        { name: "run-skill-generator", description: "Generate run skill" },
        { name: "plugin-authoring", description: "Plugin authoring" },
        { name: "auto-mode-setup", description: "Auto mode setup" },
        { name: "team-onboarding", description: "Team onboarding" },
        { name: "insights", description: "Insights" },
        { name: "future-dynamic-skill", description: "Use this skill when doing future things" },
        { name: "design", description: "My custom personal design note (user)" },
      ],
      showSkillsInSlashMenu: true,
      slashSkillsExpanded: true,
      instanceEntries: [claudeEntry, agyWithEgo],
      labels: defaultSlashLabels,
    });

    const ids = claudeItems.map((item) => item.id);
    // Universal Prismux extensions appear FIRST (with /compact at #1!), deduplicating native /compact & /btw, and /model is removed
    expect(ids[0]).toBe("slash:compact");
    expect(ids.filter((id) => id === "slash:compact")).toHaveLength(1);
    expect(ids.filter((id) => id === "slash:btw")).toHaveLength(1);
    expect(
      ids.filter((id) => id === "provider-slash-command:claudeAgent:code-review"),
    ).toHaveLength(1);
    expect(ids.filter((id) => id === "slash:browser")).toHaveLength(1);
    expect(ids.indexOf("slash:compact")).toBeLessThan(ids.indexOf("slash:btw"));
    expect(ids.indexOf("slash:btw")).toBeLessThan(
      ids.indexOf("provider-slash-command:claudeAgent:code-review"),
    );
    expect(ids.indexOf("slash:browser")).toBeLessThan(
      ids.indexOf("provider-slash-command:claudeAgent:code-review"),
    );
    expect(
      ids.some((id) => id === "slash:model" || id === "slash:arena" || id === "slash:vs"),
    ).toBe(false);
    expect(ids.some((id) => id === "provider-slash-command:claudeAgent:btw")).toBe(false);
    expect(ids.some((id) => id === "provider-slash-command:claudeAgent:compact")).toBe(false);
    // /compact delegates to native compaction for native drivers (shows Native badge, never Prismux override),
    // while /btw genuinely overrides the Agent's same-name command with Prismux's side-chat drawer.
    const compactItem = claudeItems.find((item) => item.id === "slash:compact");
    expect(compactItem).toMatchObject({
      type: "slash-command",
      command: "compact",
      commandSource: "agent",
    });
    expect(compactItem && "overridesNativeCommand" in compactItem).toBe(false);
    const btwItem = claudeItems.find((item) => item.id === "slash:btw");
    expect(btwItem).toMatchObject({
      type: "slash-command",
      commandSource: "prismux",
    });
    expect(btwItem && "overridesNativeCommand" in btwItem).toBe(false);

    // /plan sits directly below /compact (#2) and adapts Native vs Prismux badge per driver
    expect(claudeItems[0]?.id).toBe("slash:compact");
    expect(claudeItems[1]).toMatchObject({
      id: "slash:plan",
      type: "slash-command",
      command: "plan",
      commandSource: "agent",
    });
    expect(ids.some((id) => id === "provider-slash-command:claudeAgent:plan")).toBe(false);

    // Without local ego-browser on the active Agent, /browser falls back to Prismux built-in MCP
    // instead of leaking another provider's `$ego-browser` skill.
    const browserItem = claudeItems.find((item) => item.id === "slash:browser");
    expect(browserItem).toMatchObject({
      type: "slash-command",
      command: "browser",
      browserDispatchMode: "prismux-mcp",
    });
    expect(browserItem?.description).toContain("Prismux 内置浏览器");

    // All hidden/UI-duplicated/CLI-only/junk commands excluded
    for (const hidden of [
      "model",
      "context",
      "effort",
      "advisor",
      "debug",
      "reload-skills",
      "usage-limits",
      "usage",
      "limits",
      "rate-limits",
      "__remote-workflow",
      "workflow-launch-exec",
      "agents",
      "heapdump",
      "color",
      "focus",
      "design-consent",
      "design-revoke",
      "update-config",
      "auto-mode-setup",
      "fewer-permission-prompts",
    ]) {
      expect(ids.some((id) => id.endsWith(`:${hidden}`))).toBe(false);
    }

    // Skills folder holds personal `(user)` skill (untranslated) + 14 bundled skills + dynamic fallback
    const folder = claudeItems.find((item) => item.type === "skill-group-toggle");
    expect(folder).toMatchObject({
      personalCount: 1,
      builtinCount: 15,
      totalCount: 16,
    });
    const personalItem = claudeItems.find(
      (item) => item.type === "provider-slash-command" && item.skillCategory === "personal",
    );
    expect(personalItem).toMatchObject({
      label: "/design",
      description: "My custom personal design note",
    });
    const foldedBuiltins = claudeItems.filter(
      (item) => item.type === "provider-slash-command" && item.skillCategory === "builtin",
    );
    expect(foldedBuiltins).toHaveLength(15);
    expect(
      foldedBuiltins.every(
        (item) => item.type === "provider-slash-command" && item.label.startsWith("/"),
      ),
    ).toBe(true);

    // On Codex where ego-browser IS equipped directly, it is promoted to /browser and NEVER appears in 技能 or $
    const codexItems = buildComposerSlashTriggerItems({
      query: "",
      isAtPromptStart: true,
      sideChatAvailable: true,
      sideChatOffered: true,
      sideChatDisabledReason: null,
      freshSessionAvailable: false,
      compactSlashCommandAvailable: false,
      selectedProvider: codex,
      selectedProviderSkills: [egoSkill, personalSkill],
      selectedProviderSlashCommands: [{ name: "ego-browser", description: "Browser skill" }],
      showSkillsInSlashMenu: true,
      slashSkillsExpanded: true,
      instanceEntries: [],
      labels: defaultSlashLabels,
    });
    expect(codexItems.find((item) => item.id === "slash:browser")).toMatchObject({
      browserDispatchMode: "ego-skill",
      egoBrowserSkillName: "ego-browser",
    });
    expect(codexItems.some((item) => item.id.includes("ego-browser"))).toBe(false);
    expect(codexItems.find((item) => item.type === "skill-group-toggle")).toMatchObject({
      personalCount: 1,
      builtinCount: 0,
      totalCount: 1,
    });

    // `$` skill trigger NEVER shows ego-browser
    const dollarSkills = buildComposerSkillTriggerItems({
      query: "",
      selectedProvider: codex,
      selectedProviderSkills: [egoSkill, personalSkill],
      labels: defaultSkillLabels,
    });
    expect(dollarSkills.map((item) => item.id)).toEqual(["skill:codex:brainstorming"]);

    // Native `/browser` stays an Agent native command even when another provider has ego-browser,
    // while AGY native `/compact` is promoted to Prismux #1 with zero duplication.
    const agyNativeBrowser = buildComposerSlashTriggerItems({
      query: "",
      isAtPromptStart: true,
      sideChatAvailable: true,
      sideChatOffered: true,
      sideChatDisabledReason: null,
      freshSessionAvailable: false,
      compactSlashCommandAvailable: true,
      selectedProvider: agy,
      selectedProviderSkills: [],
      selectedProviderSlashCommands: [
        { name: "compact", description: "Compact context" },
        { name: "browser", description: "Native browser" },
        { name: "agy-customizations", description: "Docs" },
        { name: "antigravity-guide", description: "Docs" },
        { name: "run-workflow", description: "Docs" },
      ],
      showSkillsInSlashMenu: true,
      slashSkillsExpanded: false,
      instanceEntries: [agyWithEgo],
      labels: defaultSlashLabels,
    });
    expect(agyNativeBrowser[0]).toMatchObject({
      id: "slash:compact",
      type: "slash-command",
      command: "compact",
      commandSource: "agent",
    });
    expect(agyNativeBrowser[0] && "overridesNativeCommand" in agyNativeBrowser[0]).toBe(false);
    expect(
      agyNativeBrowser.some((item) => item.id === "provider-slash-command:antigravity:compact"),
    ).toBe(false);
    expect(
      agyNativeBrowser.find((item) => item.id === "provider-slash-command:antigravity:browser"),
    ).toMatchObject({
      type: "provider-slash-command",
      commandSource: "agent",
      label: "/browser",
    });
    expect(agyNativeBrowser.some((item) => item.id === "slash:browser")).toBe(false);

    // No ego-browser on any provider & no native /browser => /compact #1, /plan #2, /browser Prismux MCP fallback
    const noBrowserItems = buildComposerSlashTriggerItems({
      query: "",
      isAtPromptStart: true,
      sideChatAvailable: true,
      sideChatOffered: true,
      sideChatDisabledReason: null,
      freshSessionAvailable: false,
      compactSlashCommandAvailable: true,
      selectedProvider: codex,
      selectedProviderSkills: [],
      selectedProviderSlashCommands: [],
      showSkillsInSlashMenu: true,
      slashSkillsExpanded: false,
      instanceEntries: [claudeEntry],
      labels: defaultSlashLabels,
    });
    expect(noBrowserItems[0]).toMatchObject({
      id: "slash:compact",
      type: "slash-command",
      command: "compact",
      commandSource: "agent",
    });
    expect(noBrowserItems[1]).toMatchObject({
      id: "slash:plan",
      type: "slash-command",
      command: "plan",
      commandSource: "agent",
    });

    // Pi: native /compact displays as agent-native, /plan #2 displays as Prismux, and /llama is filtered out.
    const pi = ProviderDriverKind.make("pi");
    const piItems = buildComposerSlashTriggerItems({
      query: "",
      isAtPromptStart: true,
      sideChatAvailable: true,
      sideChatOffered: true,
      sideChatDisabledReason: null,
      freshSessionAvailable: true,
      compactSlashCommandAvailable: true,
      selectedProvider: pi,
      selectedProviderSkills: [],
      selectedProviderSlashCommands: [
        {
          name: "compact",
          description: "Compact conversation",
          input: { hint: "Optional instructions" },
        },
        { name: "llama", description: "Manage llama.cpp router models" },
      ],
      showSkillsInSlashMenu: true,
      slashSkillsExpanded: false,
      instanceEntries: [],
      labels: defaultSlashLabels,
    });
    expect(piItems[0]).toMatchObject({
      id: "slash:compact",
      type: "slash-command",
      command: "compact",
      commandSource: "agent",
      inputHint: "Optional instructions",
    });
    expect(piItems[1]).toMatchObject({
      id: "slash:plan",
      type: "slash-command",
      command: "plan",
      commandSource: "prismux",
    });
    expect(piItems[0] && "overridesNativeCommand" in piItems[0]).toBe(false);
    expect(piItems.some((item) => item.id.endsWith(":llama"))).toBe(false);
    expect(piItems.some((item) => item.id === "provider-slash-command:pi:compact")).toBe(false);

    // Generic ACP agent (e.g. DSH without native commands) shows both /compact #1 and /plan #2 with Prismux badge
    const acp = ProviderDriverKind.make("acpRegistry");
    const genericAcpItems = buildComposerSlashTriggerItems({
      query: "",
      isAtPromptStart: true,
      sideChatAvailable: false,
      sideChatOffered: false,
      sideChatDisabledReason: null,
      freshSessionAvailable: false,
      compactSlashCommandAvailable: true,
      selectedProvider: acp,
      selectedProviderSkills: [],
      selectedProviderSlashCommands: [],
      showSkillsInSlashMenu: false,
      slashSkillsExpanded: false,
      instanceEntries: [],
      labels: defaultSlashLabels,
    });
    expect(genericAcpItems[0]).toMatchObject({
      id: "slash:compact",
      type: "slash-command",
      command: "compact",
      commandSource: "prismux",
    });
    expect(genericAcpItems[1]).toMatchObject({
      id: "slash:plan",
      type: "slash-command",
      command: "plan",
      commandSource: "prismux",
    });
    expect(genericAcpItems[0] && "overridesNativeCommand" in genericAcpItems[0]).toBe(false);
    expect(noBrowserItems.some((item) => item.id === "slash:browser")).toBe(true);
    expect(noBrowserItems.some((item) => item.id === "slash:btw")).toBe(true);
    expect(noBrowserItems.some((item) => item.id === "slash:undo")).toBe(false);
    expect(noBrowserItems.some((item) => item.id.includes("arena") || item.id.includes("vs"))).toBe(
      false,
    );
  });

  it("removes /undo & /rewind from the slash menu and keeps /arena & /vs absent from search", () => {
    const codex = ProviderDriverKind.make("codex");
    for (const removedQuery of ["undo", "rewind", "arena", "vs", "竞技场"]) {
      const removedMatches = buildComposerSlashTriggerItems({
        query: removedQuery,
        isAtPromptStart: true,
        sideChatAvailable: true,
        sideChatOffered: true,
        sideChatDisabledReason: null,
        freshSessionAvailable: true,
        compactSlashCommandAvailable: true,
        selectedProvider: codex,
        selectedProviderSkills: [],
        selectedProviderSlashCommands: [{ name: "review", description: "Review code" }],
        showSkillsInSlashMenu: true,
        slashSkillsExpanded: false,
        instanceEntries: [],
        labels: defaultSlashLabels,
      });
      expect(removedMatches).toEqual([]);
    }
  });

  it("supports bilingual search on folded bundled skill commands and untranslated personal slash-command skills", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    const items: SlashSearchItem[] = [
      {
        ...makeProviderSlashItem("deep-research", "Run multi-agent web research", claude),
        skillCategory: "builtin",
      },
      {
        ...makeProviderSlashItem("custom-note", "Custom markdown notes workflow (user)", claude),
        skillCategory: "personal",
      },
    ];
    expect(searchSlashCommandItems(items, "联网检索").map((item) => item.id)).toEqual([
      "provider-slash-command:claudeAgent:deep-research",
    ]);
    expect(searchSlashCommandItems(items, "multi-agent").map((item) => item.id)).toEqual([
      "provider-slash-command:claudeAgent:deep-research",
    ]);
    expect(searchSlashCommandItems(items, "markdown").map((item) => item.id)).toEqual([
      "provider-slash-command:claudeAgent:custom-note",
    ]);
  });
});
