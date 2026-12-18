// @effect-diagnostics nodeBuiltinImport:off
import type { ServerProviderSkill, ServerProviderSlashCommand } from "@prismux/core-contracts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface DiskSkillScanRoot {
  readonly directory: string;
  readonly scope: "user" | "project" | "system";
}

function parseSimpleFrontmatter(raw: string): {
  readonly name?: string;
  readonly description?: string;
} {
  const normalized = raw.replace(/^\uFEFF/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized);
  if (!match?.[1]) return {};
  const lines = match[1].split(/\r?\n/);
  let name: string | undefined;
  let description: string | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const nameMatch = /^name:\s*(.+)$/.exec(line);
    if (nameMatch?.[1]) {
      name = nameMatch[1].trim().replace(/^["']|["']$/g, "");
      continue;
    }
    const descMatch = /^description:\s*(.*)$/.exec(line);
    if (descMatch) {
      const value = (descMatch[1] ?? "").trim();
      if (value === ">" || value === ">-" || value === "|" || value === "|-") {
        const folded: string[] = [];
        while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1]!)) {
          i += 1;
          folded.push(lines[i]!.trim());
        }
        description = folded.join(" ").trim();
      } else {
        description = value.replace(/^["']|["']$/g, "");
      }
    }
  }
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
  };
}

/**
 * Synchronous, symlink/junction-safe local disk fallback scanner for `SKILL.md` directories.
 * Ensures Codex `.system`/user skills, Pi skills, and OpenCode skills remain discoverable even
 * when an app-server/RPC probe times out or runs on a custom endpoint.
 */
export function discoverDiskSkillsSync(
  roots: ReadonlyArray<DiskSkillScanRoot>,
): ReadonlyArray<ServerProviderSkill> {
  const skillsByKey = new Map<string, ServerProviderSkill>();

  for (const root of roots) {
    let entries: string[];
    try {
      entries = NodeFS.readdirSync(root.directory);
    } catch {
      continue;
    }
    for (const entry of [...entries].sort()) {
      if (!entry || entry.startsWith(".")) continue;
      const skillMdPath = NodePath.join(root.directory, entry, "SKILL.md");
      let raw: string;
      try {
        raw = NodeFS.readFileSync(skillMdPath, "utf8");
      } catch {
        continue;
      }
      const fm = parseSimpleFrontmatter(raw);
      const name = (fm.name || entry).trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (skillsByKey.has(key)) continue;
      skillsByKey.set(key, {
        name,
        path: skillMdPath,
        scope: root.scope,
        enabled: true,
        ...(fm.description ? { description: fm.description } : {}),
      });
    }
  }

  return [...skillsByKey.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function discoverProviderDiskSkillsSync(input: {
  readonly homeSubdirs: ReadonlyArray<{
    readonly segments: ReadonlyArray<string>;
    readonly scope: "user" | "system";
  }>;
  readonly projectSubdirs?: ReadonlyArray<ReadonlyArray<string>> | undefined;
  readonly cwd?: string | null | undefined;
  readonly home?: string | undefined;
}): ReadonlyArray<ServerProviderSkill> {
  const homeDir = input.home ?? NodeOS.homedir();
  const roots: DiskSkillScanRoot[] = input.homeSubdirs.map((entry) => ({
    directory: NodePath.join(homeDir, ...entry.segments),
    scope: entry.scope,
  }));
  if (input.cwd && input.cwd.trim().length > 0 && input.projectSubdirs) {
    for (const segments of input.projectSubdirs) {
      roots.push({
        directory: NodePath.join(input.cwd, ...segments),
        scope: "project",
      });
    }
  }
  return discoverDiskSkillsSync(roots);
}

/**
 * Merges live RPC-discovered skills with disk-discovered skills (live RPC wins on name collision).
 */
export function mergeDiscoveredSkills(
  primary: ReadonlyArray<ServerProviderSkill>,
  fallback: ReadonlyArray<ServerProviderSkill>,
): ReadonlyArray<ServerProviderSkill> {
  if (fallback.length === 0) return primary;
  if (primary.length === 0) return fallback;
  const seen = new Set(primary.map((skill) => skill.name.trim().toLowerCase()));
  const merged = [...primary];
  for (const skill of fallback) {
    const key = skill.name.trim().toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(skill);
    }
  }
  return merged;
}

/**
 * Discovers user custom prompt slash commands stored as Markdown files (e.g. `~/.codex/prompts/*.md`).
 */
export function discoverMarkdownPromptCommandsSync(
  promptsDirectory: string,
): ReadonlyArray<ServerProviderSlashCommand> {
  let entries: string[];
  try {
    entries = NodeFS.readdirSync(promptsDirectory);
  } catch {
    return [];
  }
  const commands: ServerProviderSlashCommand[] = [];
  for (const entry of [...entries].sort()) {
    if (!entry.toLowerCase().endsWith(".md")) continue;
    const base = entry.slice(0, -3).trim();
    if (!base) continue;
    const fullPath = NodePath.join(promptsDirectory, entry);
    let description: string | undefined;
    try {
      const raw = NodeFS.readFileSync(fullPath, "utf8");
      const fm = parseSimpleFrontmatter(raw);
      description = fm.description;
      if (!description) {
        const firstLine = raw
          .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
          .split(/\r?\n/)
          .map((line) => line.replace(/^#+\s*/, "").trim())
          .find((line) => line.length > 0);
        if (firstLine) {
          description = firstLine.slice(0, 120);
        }
      }
    } catch {
      continue;
    }
    commands.push({
      name: base,
      ...(description ? { description } : {}),
    });
  }
  return commands;
}
