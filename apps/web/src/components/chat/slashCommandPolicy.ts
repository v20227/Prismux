import type { ProviderDriverKind, ServerProviderSlashCommand } from "@prismux/core-contracts";
import { isPathWord } from "@prismux/core-shared/composerTrigger";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import {
  CHAT_UNSUITABLE_SLASH_COMMANDS,
  HIDDEN_SLASH_COMMAND_KEYS,
  PRISMUX_UI_DUPLICATED_SLASH_COMMANDS,
  normalizeSlashCommandKey,
} from "./composerSlashCatalog";

const REMOVED_ARENA_COMMANDS = new Set(["arena", "vs"]);

/** 各驱动仅在交互式终端 TUI 可用、未暴露给当前协议（SDK/ACP/RPC/app-server）的原生斜杠命令。 */
const TUI_ONLY_NATIVE_COMMANDS_BY_DRIVER: Readonly<Record<string, ReadonlySet<string>>> = {
  codex: new Set([
    "diff",
    "status",
    "init",
    "mcp",
    "permissions",
    "approvals",
    "resume",
    "fork",
    "rename",
    "new",
    "logout",
    "login",
    "quit",
    "exit",
    "ps",
    "experimental",
    "debug-config",
    "personality",
    "mention",
    "fast",
    "config",
    "settings",
    "cost",
    "doctor",
    "memory",
    "hooks",
    "tasks",
    "export",
    "context",
    "add-dir",
    "debug",
    "help",
    "theme",
    "vim",
    "copy",
  ]),
  claudeAgent: new Set([
    "vim",
    "terminal-setup",
    "ide",
    "install-github-app",
    "login",
    "logout",
    "exit",
    "quit",
    "permissions",
    "config",
    "settings",
    "theme",
    "statusline",
    "bug",
    "resume",
    "help",
    "memory",
    "mcp",
    "add-dir",
    "cost",
    "doctor",
    "export",
    "context",
    "copy",
    "rename",
    "fork",
    "diff",
    "status",
    "init",
    "review",
  ]),
  opencode: new Set([
    "connect",
    "models",
    "themes",
    "theme",
    "sessions",
    "share",
    "unshare",
    "export",
    "editor",
    "help",
    "details",
    "thinking",
    "new",
    "redo",
    "init",
    "status",
    "mcp",
    "login",
    "logout",
    "exit",
    "quit",
    "diff",
    "permissions",
    "config",
    "settings",
  ]),
  pi: new Set([
    "settings",
    "config",
    "scoped-models",
    "export",
    "share",
    "copy",
    "name",
    "session",
    "sessions",
    "changelog",
    "hotkeys",
    "fork",
    "tree",
    "login",
    "logout",
    "new",
    "resume",
    "reload",
    "quit",
    "exit",
    "thinking",
    "help",
    "diff",
    "status",
    "mcp",
    "permissions",
    "llama",
  ]),
  antigravity: new Set([
    "diff",
    "status",
    "init",
    "mcp",
    "permissions",
    "config",
    "settings",
    "theme",
    "vim",
    "login",
    "logout",
    "exit",
    "quit",
    "resume",
    "fork",
    "export",
    "help",
    "doctor",
    "cost",
    "context",
    "memory",
    "add-dir",
    "review",
  ]),
  acpRegistry: new Set([
    "diff",
    "status",
    "init",
    "mcp",
    "permissions",
    "config",
    "settings",
    "theme",
    "vim",
    "login",
    "logout",
    "exit",
    "quit",
    "resume",
    "fork",
    "export",
    "help",
    "doctor",
    "cost",
    "context",
    "memory",
    "add-dir",
    "review",
  ]),
};

const AGENT_SPECIFIC_NATIVE_COMMANDS = new Set([
  "review",
  "goal",
  "feedback",
  "permission",
  "swarm",
  "teamwork",
  "schedule",
  "grill-me",
  "learn",
  "boost",
]);

const UI_ALTERNATIVE_CATEGORY_BY_COMMAND: Readonly<
  Record<string, "model" | "effort" | "diff" | "permissions" | "threads" | "status" | "settings">
> = {
  model: "model",
  models: "model",
  "scoped-models": "model",
  llama: "model",
  advisor: "model",
  effort: "effort",
  thinking: "effort",
  fast: "effort",
  diff: "diff",
  permissions: "permissions",
  permission: "permissions",
  approvals: "permissions",
  resume: "threads",
  sessions: "threads",
  session: "threads",
  fork: "threads",
  new: "threads",
  tree: "threads",
  rename: "threads",
  name: "threads",
  undo: "threads",
  rewind: "threads",
  status: "status",
  statusline: "status",
  context: "status",
  cost: "status",
  stats: "status",
  usage: "status",
  "usage-limits": "status",
  limits: "status",
  "rate-limits": "status",
  mcp: "settings",
  memory: "settings",
  hooks: "settings",
  agents: "settings",
  tasks: "settings",
  plugin: "settings",
  plugins: "settings",
  "reload-plugins": "settings",
  "reload-skills": "settings",
  config: "settings",
  settings: "settings",
  theme: "settings",
  themes: "settings",
  color: "settings",
  voice: "settings",
  login: "settings",
  logout: "settings",
  connect: "settings",
  "add-dir": "settings",
};

export function resolveProviderDriverModeLabel(
  driverKind: ProviderDriverKind,
  providerDisplayName?: string,
): string {
  const customName = providerDisplayName?.trim();
  switch (driverKind) {
    case "codex":
      // oxlint-disable-next-line prismux/no-untranslated-copy -- protocol & runtime proper noun
      return "Codex app-server (JSON-RPC v2)";
    case "claudeAgent":
      // oxlint-disable-next-line prismux/no-untranslated-copy -- protocol & runtime proper noun
      return "Claude Agent SDK";
    case "opencode":
      // oxlint-disable-next-line prismux/no-untranslated-copy -- protocol & runtime proper noun
      return "OpenCode HTTP SDK";
    case "pi":
      // oxlint-disable-next-line prismux/no-untranslated-copy -- protocol & runtime proper noun
      return "Pi RPC";
    case "antigravity":
      // oxlint-disable-next-line prismux/no-untranslated-copy -- protocol & runtime proper noun
      return "Antigravity ACP";
    case "acpRegistry":
      return customName ? `${customName} (ACP)` : "ACP";
    default:
      return customName ? `${customName} (${driverKind})` : String(driverKind);
  }
}

export function extractLeadingSlashCommandName(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  if (isPathWord(trimmed, 0, trimmed.length, (char) => /\s/.test(char))) {
    return null;
  }
  const match = /^\/([A-Za-z0-9][A-Za-z0-9:_.-]*)(?:\s|$)/u.exec(trimmed);
  if (match === null) return null;
  return match[1] ?? null;
}

function buildAlternativeHint(commandKey: string, resolve: MessageResolver): string | null {
  const category = UI_ALTERNATIVE_CATEGORY_BY_COMMAND[commandKey];
  switch (category) {
    case "model":
      return resolve(msg("Use the model selector below the composer to switch models."));
    case "effort":
      return resolve(
        msg("Use the reasoning effort and speed controls in the model picker below the composer."),
      );
    case "diff":
      return resolve(msg("Use Prismux's Diff panel to inspect workspace changes."));
    case "permissions":
      return resolve(msg("Use the runtime mode and approval controls below the composer."));
    case "threads":
      return resolve(msg("Use the sidebar thread list to switch, create, or branch threads."));
    case "status":
      return resolve(msg("Check the context and quota status bar below the composer."));
    case "settings":
      return resolve(msg("Configure this option in Prismux Settings."));
    default:
      return null;
  }
}

function isCommandAdvertised(
  commandKey: string,
  advertisedSlashCommands: ReadonlyArray<ServerProviderSlashCommand>,
): boolean {
  return advertisedSlashCommands.some(
    (command) => normalizeSlashCommandKey(command.name) === commandKey,
  );
}

function isKnownUnsupportedNativeCommand(
  commandKey: string,
  driverKind: ProviderDriverKind,
): boolean {
  const normalizedDash = commandKey.replaceAll("_", "-");
  if (HIDDEN_SLASH_COMMAND_KEYS.has(commandKey) || HIDDEN_SLASH_COMMAND_KEYS.has(normalizedDash)) {
    return true;
  }
  const driverSet = TUI_ONLY_NATIVE_COMMANDS_BY_DRIVER[driverKind];
  if (driverSet?.has(commandKey) || driverSet?.has(normalizedDash)) {
    return true;
  }
  return (
    AGENT_SPECIFIC_NATIVE_COMMANDS.has(commandKey) ||
    AGENT_SPECIFIC_NATIVE_COMMANDS.has(normalizedDash)
  );
}

/** 为 `/` 菜单空态生成准确的未支持/已移除命令说明。 */
export function describeUnsupportedSlashCommand(input: {
  readonly query: string;
  readonly driverKind: ProviderDriverKind;
  readonly providerDisplayName?: string | undefined;
  readonly advertisedSlashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  readonly resolve?: MessageResolver | undefined;
}): string | null {
  const resolve = input.resolve ?? m;
  const key = normalizeSlashCommandKey(input.query);
  if (!key) return null;

  if (REMOVED_ARENA_COMMANDS.has(key)) {
    return resolve(
      msg(
        "/{command} slash entry was removed. Use the Split Arena button in the composer toolbar instead.",
        { command: key },
      ),
    );
  }

  const normalizedDash = key.replaceAll("_", "-");
  if (
    PRISMUX_UI_DUPLICATED_SLASH_COMMANDS.has(key) ||
    PRISMUX_UI_DUPLICATED_SLASH_COMMANDS.has(normalizedDash)
  ) {
    const alt = buildAlternativeHint(normalizedDash, resolve);
    const base = resolve(
      msg("/{command} is already provided by Prismux UI controls.", { command: key }),
    );
    return alt ? `${base} ${alt}` : base;
  }

  if (
    CHAT_UNSUITABLE_SLASH_COMMANDS.has(key) ||
    CHAT_UNSUITABLE_SLASH_COMMANDS.has(normalizedDash)
  ) {
    return resolve(
      msg("/{command} is for interactive CLI mode and is hidden in Chat mode.", { command: key }),
    );
  }

  if (isCommandAdvertised(key, input.advertisedSlashCommands)) {
    return null;
  }

  if (!isKnownUnsupportedNativeCommand(key, input.driverKind)) {
    return null;
  }

  const driverMode = resolveProviderDriverModeLabel(input.driverKind, input.providerDisplayName);
  const alt = buildAlternativeHint(key, resolve);
  const base = resolve(
    msg("/{command} is not supported in {driverMode} mode.", {
      command: key,
      driverMode,
    }),
  );
  return alt ? `${base} ${alt}` : base;
}

export type SlashSubmissionGuardVerdict =
  | { readonly blocked: false }
  | { readonly blocked: true; readonly title: string; readonly description: string };

/** 发送前校验：阻止将未支持的原生/TUI 命令或已移除的 `/arena` 当成普通文本发给模型。 */
export function evaluateSlashCommandSubmission(input: {
  readonly text: string;
  readonly driverKind: ProviderDriverKind;
  readonly providerDisplayName?: string | undefined;
  readonly advertisedSlashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  readonly advertisedSkillNames: ReadonlyArray<string>;
  readonly freshSessionAvailable: boolean;
  readonly compactAvailable?: boolean | undefined;
  readonly resolve?: MessageResolver | undefined;
}): SlashSubmissionGuardVerdict {
  const resolve = input.resolve ?? m;
  const rawName = extractLeadingSlashCommandName(input.text);
  if (!rawName) {
    return { blocked: false };
  }

  const key = normalizeSlashCommandKey(rawName);
  if (!key) {
    return { blocked: false };
  }

  // `/skill:<name>` always routes through skill invocation.
  if (key.startsWith("skill:")) {
    return { blocked: false };
  }

  if (REMOVED_ARENA_COMMANDS.has(key)) {
    return {
      blocked: true,
      title: resolve(msg("/{command} slash command has been removed", { command: key })),
      description: resolve(
        msg(
          "Use the Split Arena button in the composer toolbar to launch a multi-model comparison.",
        ),
      ),
    };
  }

  if (key === "model") {
    return {
      blocked: true,
      title: resolve(msg("Use the model picker to switch models")),
      description: resolve(msg("Use the model selector below the composer to switch models.")),
    };
  }

  const normalizedDash = key.replaceAll("_", "-");
  if (
    PRISMUX_UI_DUPLICATED_SLASH_COMMANDS.has(key) ||
    PRISMUX_UI_DUPLICATED_SLASH_COMMANDS.has(normalizedDash)
  ) {
    const alt = buildAlternativeHint(normalizedDash, resolve);
    const base = resolve(
      msg("/{command} is already provided by Prismux UI controls.", { command: key }),
    );
    return {
      blocked: true,
      title: resolve(msg("/{command} is managed in Prismux UI", { command: key })),
      description: alt ? `${base} ${alt}` : base,
    };
  }

  if (
    CHAT_UNSUITABLE_SLASH_COMMANDS.has(key) ||
    CHAT_UNSUITABLE_SLASH_COMMANDS.has(normalizedDash)
  ) {
    return {
      blocked: true,
      title: resolve(msg("/{command} is unavailable in Chat mode", { command: key })),
      description: resolve(
        msg(
          "/{command} is for interactive CLI mode and was not sent as plain text. Launch a CLI mode session from the top + menu if needed.",
          { command: key },
        ),
      ),
    };
  }

  if (key === "compact") {
    if (input.compactAvailable === false) {
      return {
        blocked: true,
        title: resolve(msg("Nothing to compact yet")),
        description: resolve(msg("Send a message first before compacting context with /compact.")),
      };
    }
    return { blocked: false };
  }

  if (key === "plan" || key === "browser") {
    return { blocked: false };
  }

  if (key === "clear" && !input.freshSessionAvailable) {
    return {
      blocked: true,
      title: resolve(msg("Already on a fresh session")),
      description: resolve(
        msg("Send a message first before starting a fresh session with /clear."),
      ),
    };
  }

  // Advertised native slash commands and skills on the active Agent pass straight through.
  if (isCommandAdvertised(key, input.advertisedSlashCommands)) {
    return { blocked: false };
  }
  if (input.advertisedSkillNames.some((skillName) => normalizeSlashCommandKey(skillName) === key)) {
    return { blocked: false };
  }

  if (!isKnownUnsupportedNativeCommand(key, input.driverKind)) {
    return { blocked: false };
  }

  const driverMode = resolveProviderDriverModeLabel(input.driverKind, input.providerDisplayName);
  const alt = buildAlternativeHint(key, resolve);
  const driverNote = resolve(
    msg(
      "/{command} is unavailable in {driverMode} mode and was not sent as plain text. Run it in the Agent's interactive terminal CLI if needed.",
      { command: key, driverMode },
    ),
  );
  return {
    blocked: true,
    title: resolve(msg("/{command} is not supported in this driver mode", { command: key })),
    description: alt ? `${driverNote} ${alt}` : driverNote,
  };
}
