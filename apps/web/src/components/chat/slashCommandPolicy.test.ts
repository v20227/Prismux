import { ProviderDriverKind, type ServerProviderSlashCommand } from "@prismux/core-contracts";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import {
  describeUnsupportedSlashCommand,
  evaluateSlashCommandSubmission,
  resolveProviderDriverModeLabel,
} from "./slashCommandPolicy";

const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");
const opencode = ProviderDriverKind.make("opencode");
const pi = ProviderDriverKind.make("pi");
const agy = ProviderDriverKind.make("antigravity");
const acp = ProviderDriverKind.make("acpRegistry");

const passthroughResolve = m;

describe("slashCommandPolicy", () => {
  it("reports accurate driver mode labels for all six built-in drivers", () => {
    expect(resolveProviderDriverModeLabel(codex)).toContain("app-server");
    expect(resolveProviderDriverModeLabel(claude)).toContain("Claude Agent SDK");
    expect(resolveProviderDriverModeLabel(opencode)).toContain("OpenCode");
    expect(resolveProviderDriverModeLabel(pi)).toContain("Pi RPC");
    expect(resolveProviderDriverModeLabel(agy)).toContain("Antigravity ACP");
    expect(resolveProviderDriverModeLabel(acp, "DSH")).toContain("DSH");
    expect(resolveProviderDriverModeLabel(acp)).toContain("ACP");
  });

  it("explains /arena and /vs removal in both menu empty-state and submission guard", () => {
    const menuHint = describeUnsupportedSlashCommand({
      query: "arena",
      driverKind: codex,
      advertisedSlashCommands: [{ name: "compact", description: "" }],
      resolve: passthroughResolve,
    });
    expect(menuHint).toContain("/arena");

    const blockedArena = evaluateSlashCommandSubmission({
      text: "/arena compare approaches",
      driverKind: codex,
      advertisedSlashCommands: [{ name: "compact", description: "" }],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(blockedArena.blocked).toBe(true);
    if (blockedArena.blocked) {
      expect(blockedArena.title).toContain("/arena");
    }

    const blockedVs = evaluateSlashCommandSubmission({
      text: "/vs",
      driverKind: claude,
      advertisedSlashCommands: [{ name: "compact", description: "" }],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(blockedVs.blocked).toBe(true);
  });

  it("blocks unsupported TUI-only native commands across all drivers instead of sending plain text", () => {
    const cases: ReadonlyArray<{
      driver: ProviderDriverKind;
      command: string;
      advertised: ReadonlyArray<ServerProviderSlashCommand>;
      providerName?: string;
    }> = [
      {
        driver: codex,
        command: "/diff",
        advertised: [
          { name: "compact", description: "" },
          { name: "review", description: "" },
          { name: "goal", description: "" },
          { name: "feedback", description: "" },
        ],
      },
      {
        driver: codex,
        command: "/status",
        advertised: [{ name: "compact", description: "" }],
      },
      {
        driver: claude,
        command: "/vim",
        advertised: [{ name: "compact", description: "" }],
      },
      {
        driver: opencode,
        command: "/connect",
        advertised: [{ name: "compact", description: "" }],
      },
      {
        driver: pi,
        command: "/tree",
        advertised: [{ name: "compact", description: "" }],
      },
      {
        driver: pi,
        command: "/llama",
        advertised: [
          { name: "compact", description: "" },
          { name: "llama", description: "Manage llama.cpp router models" },
        ],
      },
      {
        driver: agy,
        command: "/diff",
        advertised: [{ name: "plan", description: "" }],
      },
      {
        driver: acp,
        command: "/status",
        advertised: [{ name: "plan", description: "" }],
        providerName: "DSH",
      },
    ];

    for (const item of cases) {
      const verdict = evaluateSlashCommandSubmission({
        text: item.command,
        driverKind: item.driver,
        providerDisplayName: item.providerName,
        advertisedSlashCommands: item.advertised,
        advertisedSkillNames: [],
        freshSessionAvailable: true,
        resolve: passthroughResolve,
      });
      expect(verdict.blocked, `${item.driver} should block ${item.command}`).toBe(true);
      if (verdict.blocked) {
        expect(verdict.description.length).toBeGreaterThan(10);
      }
    }
  });

  it("allows commands when the active agent dynamically advertises them, plus skills and paths", () => {
    const allowedReview = evaluateSlashCommandSubmission({
      text: "/review --base main",
      driverKind: codex,
      advertisedSlashCommands: [{ name: "review", description: "Review changes" }],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(allowedReview).toEqual({ blocked: false });

    const allowedDynamicCodeReview = evaluateSlashCommandSubmission({
      text: "/code-review medium",
      driverKind: claude,
      advertisedSlashCommands: [{ name: "code-review", description: "Review code" }],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(allowedDynamicCodeReview).toEqual({ blocked: false });

    const blockedUiDuplicatedContext = evaluateSlashCommandSubmission({
      text: "/context",
      driverKind: claude,
      advertisedSlashCommands: [{ name: "context", description: "Show context" }],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(blockedUiDuplicatedContext.blocked).toBe(true);

    const blockedUiDuplicatedEffort = evaluateSlashCommandSubmission({
      text: "/effort high",
      driverKind: claude,
      advertisedSlashCommands: [{ name: "effort", description: "Set reasoning effort" }],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(blockedUiDuplicatedEffort.blocked).toBe(true);

    const blockedChatUnsuitableAdvisor = evaluateSlashCommandSubmission({
      text: "/advisor opus",
      driverKind: claude,
      advertisedSlashCommands: [{ name: "advisor", description: "Advisor model" }],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(blockedChatUnsuitableAdvisor.blocked).toBe(true);

    const uiHintContext = describeUnsupportedSlashCommand({
      query: "context",
      driverKind: claude,
      advertisedSlashCommands: [{ name: "context", description: "Show context" }],
      resolve: passthroughResolve,
    });
    expect(uiHintContext).toContain("context");

    const cliHintDebug = describeUnsupportedSlashCommand({
      query: "debug",
      driverKind: claude,
      advertisedSlashCommands: [{ name: "debug", description: "Debug mode" }],
      resolve: passthroughResolve,
    });
    expect(cliHintDebug).toContain("CLI");

    const allowedSkill = evaluateSlashCommandSubmission({
      text: "/skill:tdd write tests first",
      driverKind: codex,
      advertisedSlashCommands: [],
      advertisedSkillNames: ["tdd"],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(allowedSkill).toEqual({ blocked: false });

    const allowedPath = evaluateSlashCommandSubmission({
      text: "/src/index.ts is failing",
      driverKind: codex,
      advertisedSlashCommands: [],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(allowedPath).toEqual({ blocked: false });
  });

  it("blocks raw /model submission and empty-thread /clear submission with actionable guidance", () => {
    const rawModel = evaluateSlashCommandSubmission({
      text: "/model",
      driverKind: codex,
      advertisedSlashCommands: [],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      resolve: passthroughResolve,
    });
    expect(rawModel.blocked).toBe(true);

    const emptyClear = evaluateSlashCommandSubmission({
      text: "/clear",
      driverKind: codex,
      advertisedSlashCommands: [],
      advertisedSkillNames: [],
      freshSessionAvailable: false,
      resolve: passthroughResolve,
    });
    expect(emptyClear.blocked).toBe(true);

    // Universal built-in /compact is allowed across ALL drivers (including AGY/ACP), and blocked only when conversation is empty
    const allowedAgyCompact = evaluateSlashCommandSubmission({
      text: "/compact keep architecture notes",
      driverKind: agy,
      advertisedSlashCommands: [],
      advertisedSkillNames: [],
      freshSessionAvailable: true,
      compactAvailable: true,
      resolve: passthroughResolve,
    });
    expect(allowedAgyCompact).toEqual({ blocked: false });

    const blockedEmptyCompact = evaluateSlashCommandSubmission({
      text: "/compact",
      driverKind: agy,
      advertisedSlashCommands: [],
      advertisedSkillNames: [],
      freshSessionAvailable: false,
      compactAvailable: false,
      resolve: passthroughResolve,
    });
    expect(blockedEmptyCompact.blocked).toBe(true);

    // Universal /plan and /browser are allowed across ALL drivers (including Codex, Claude, Pi, DSH/ACP)
    for (const driver of [codex, claude, opencode, pi, agy, acp]) {
      expect(
        evaluateSlashCommandSubmission({
          text: "/plan design mobile emulator bootstrap",
          driverKind: driver,
          advertisedSlashCommands: [],
          advertisedSkillNames: [],
          freshSessionAvailable: false,
          resolve: passthroughResolve,
        }),
      ).toEqual({ blocked: false });
      expect(
        evaluateSlashCommandSubmission({
          text: "/browser open localhost:3000",
          driverKind: driver,
          advertisedSlashCommands: [],
          advertisedSkillNames: [],
          freshSessionAvailable: false,
          resolve: passthroughResolve,
        }),
      ).toEqual({ blocked: false });
    }

    // Removed /undo & /rewind commands are blocked with UI guidance instead of being sent as text
    for (const removed of ["/undo", "/rewind"]) {
      const verdict = evaluateSlashCommandSubmission({
        text: removed,
        driverKind: codex,
        advertisedSlashCommands: [],
        advertisedSkillNames: [],
        freshSessionAvailable: true,
        resolve: passthroughResolve,
      });
      expect(verdict.blocked).toBe(true);
    }
  });
});
