import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export type StorageScope = "prismux" | "agent" | "project";
export type StorageSurgeLevel = "none" | "rising" | "surging";
export type AgentArtifactKey = "dsh" | "antigravity" | "codex" | "pi" | "claude" | "opencode";

export interface StorageSurgeEntry {
  id: string;
  scope: StorageScope;
  name: string;
  path: string;
  bytes: number;
  delta7dBytes: number;
  delta24hBytes: number;
  surgeLevel: StorageSurgeLevel;
  tier: "disposable" | "managed" | "protected";
  cleanable: boolean;
}

export interface StorageAutoCleanupConfig {
  stateDbWalMaintenance: boolean;
  orphanAttachmentRetentionDays: number;
  archivedArtifactRetentionDays: number;
  sessionMediaRetentionDays: number;
  autoCleanDisposableOverQuota: boolean;
  lastRunAt: string | null;
  lastRunFreedBytes: number;
  lastRunRemovedCount: number;
}

export interface RegisteredProjectInfo {
  projectId: string;
  title: string;
  workspaceRoot: string;
}

export interface StorageLocationSettingsSnapshot {
  worktreeLocationMode: "project-sibling" | "project-inside" | "custom" | "prismux-home";
  worktreesDirectory?: string;
  previousWorktreesDirectories: string[];
  artifactLocationMode: "project-sibling" | "project-inside" | "custom" | "prismux-home";
  artifactsDirectory?: string;
  previousArtifactsDirectories: string[];
}

export interface ThreadRetentionSnapshot {
  available: boolean;
  activeThreadIds: Set<string>;
  archivedThreadAtMs: Map<string, number>;
  deletedThreadIds: Set<string>;
}

export interface StorageDailySnapshot {
  date: string;
  entries: Record<string, number>;
}

export interface AgentDirectorySpec {
  key: AgentArtifactKey;
  id: string;
  name: string;
  roots: string[];
}

export const DEFAULT_AUTO_CLEANUP_CONFIG: StorageAutoCleanupConfig = {
  stateDbWalMaintenance: true,
  orphanAttachmentRetentionDays: 14,
  archivedArtifactRetentionDays: 30,
  sessionMediaRetentionDays: 14,
  autoCleanDisposableOverQuota: true,
  lastRunAt: null,
  lastRunFreedBytes: 0,
  lastRunRemovedCount: 0,
};

const MAX_SNAPSHOT_DAYS = 30;
const SURGING_MIN_BYTES = 50 * 1024 * 1024; // 50 MiB
const SURGING_RATIO_MIN_BYTES = 10 * 1024 * 1024; // 10 MiB
const SURGING_RATIO_THRESHOLD = 0.3;
const RISING_MIN_BYTES = 5 * 1024 * 1024; // 5 MiB
const RISING_RATIO_MIN_BYTES = 2 * 1024 * 1024; // 2 MiB
const RISING_RATIO_THRESHOLD = 0.2;

const AGENT_PROTECTED_NAME_RE =
  /^(?:auth|cred|credentials|secret|secrets|token|key|settings|config|skills|plugins|prompts|commands|extensions|agents|hooks|mcp|claude\.md|agents\.md|gemini\.md|memory|rules|profiles|bin|builtin|\.credentials\.json|models_cache\.json)$/i;

const AGENT_PROTECTED_EXT_RE = /\.(?:sqlite|sqlite3|db|key|enc|pem|toml|env)(?:-(?:wal|shm))?$/i;

export function normalizeFsKey(targetPath: string): string {
  const resolved = NodePath.resolve(targetPath);
  // oxlint-disable-next-line prismux/no-global-process-runtime -- @prismux/daemon is a standalone Node service outside the Effect HostProcess runtime
  return NodeOS.platform() === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Hardcoded server-side safety redline for third-party Agent home directories.
 * Credentials, configs, skills, plugins, prompts, rules, and SQLite databases are ALWAYS protected.
 */
export function isProtectedAgentPath(candidatePath: string, agentRoot: string): boolean {
  const resolvedTarget = NodePath.resolve(candidatePath);
  const resolvedRoot = NodePath.resolve(agentRoot);
  if (normalizeFsKey(resolvedTarget) === normalizeFsKey(resolvedRoot)) {
    return true;
  }
  const rel = NodePath.relative(resolvedRoot, resolvedTarget);
  if (rel === "" || rel.startsWith("..") || NodePath.isAbsolute(rel)) {
    return true;
  }
  const segments = rel.split(/[\\/]/).filter(Boolean);
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (
      AGENT_PROTECTED_NAME_RE.test(lower) ||
      AGENT_PROTECTED_EXT_RE.test(lower) ||
      lower.startsWith("auth.") ||
      lower.startsWith("settings.") ||
      lower.startsWith("config.") ||
      lower.startsWith("state_") ||
      lower.startsWith("goals_")
    ) {
      return true;
    }
  }
  return false;
}

export function defaultAgentSpecs(
  overrides?: Partial<Record<AgentArtifactKey, string | string[] | null>> | null,
): AgentDirectorySpec[] {
  if (overrides === null) {
    return [];
  }
  const home = NodeOS.homedir();
  const xdgConfig = NodeProcess.env["XDG_CONFIG_HOME"]?.trim() || NodePath.join(home, ".config");
  const xdgData =
    NodeProcess.env["XDG_DATA_HOME"]?.trim() || NodePath.join(home, ".local", "share");

  const defaults: Record<AgentArtifactKey, { id: string; name: string; roots: string[] }> = {
    dsh: {
      id: "agent:dsh",
      name: "DSH (~/.dsh)",
      roots: [NodePath.join(home, ".dsh")],
    },
    antigravity: {
      id: "agent:antigravity",
      name: "Antigravity (~/.gemini/antigravity/brain)",
      roots: [NodePath.join(home, ".gemini", "antigravity", "brain")],
    },
    codex: {
      id: "agent:codex",
      name: "Codex (~/.codex)",
      roots: [NodePath.join(home, ".codex")],
    },
    pi: {
      id: "agent:pi",
      name: "Pi (~/.pi)",
      roots: [NodePath.join(home, ".pi")],
    },
    claude: {
      id: "agent:claude",
      name: "Claude Code (~/.claude)",
      roots: [NodePath.join(home, ".claude")],
    },
    opencode: {
      id: "agent:opencode",
      name: "OpenCode (~/.local/share/opencode)",
      roots: [NodePath.join(xdgData, "opencode"), NodePath.join(xdgConfig, "opencode")],
    },
  };

  const keys: AgentArtifactKey[] = ["dsh", "antigravity", "codex", "pi", "claude", "opencode"];
  const specs: AgentDirectorySpec[] = [];
  for (const key of keys) {
    const base = defaults[key];
    const override = overrides?.[key];
    if (override === null) {
      continue;
    }
    const roots =
      override === undefined
        ? base.roots
        : (Array.isArray(override) ? override : [override])
            .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
            .map((p) => NodePath.resolve(p));
    if (roots.length === 0) continue;
    specs.push({
      key,
      id: base.id,
      name: base.name,
      roots: roots.map((r) => NodePath.resolve(r)),
    });
  }
  return specs;
}

export interface AgentEntryClassification {
  tier: "disposable" | "managed" | "protected";
  cleanable: boolean;
  cleanAction?: "clean-agent-cache" | "clean-agent-managed";
  safetyNote: string;
}

const DISPOSABLE_NAMES_BY_AGENT: Record<AgentArtifactKey, ReadonlySet<string>> = {
  dsh: new Set([
    "logs",
    "log",
    "cache",
    "caches",
    "tmp",
    "temp",
    "debug",
    "shell-snapshots",
    "paste-cache",
    "backups",
    "recovery",
  ]),
  antigravity: new Set(["logs", "log", "cache", "tmp", "scratch"]),
  codex: new Set([
    "log",
    "logs",
    "tmp",
    "temp",
    "cache",
    "caches",
    "shell_snapshots",
    "shell-snapshots",
  ]),
  pi: new Set(["logs", "log", "cache", "caches", "tmp", "temp"]),
  claude: new Set([
    "debug",
    "paste-cache",
    "shell-snapshots",
    "file-history",
    "todos",
    "logs",
    "log",
    "cache",
    "tmp",
    "backups",
    "statsig",
  ]),
  opencode: new Set(["log", "logs", "cache", "caches", "tmp", "temp", "snapshot", "snapshots"]),
};

const MANAGED_NAMES_BY_AGENT: Record<AgentArtifactKey, ReadonlySet<string>> = {
  dsh: new Set([
    "sessions",
    "attachments",
    "whale-bubble-imgs",
    "history",
    "history.jsonl",
    "projects",
    "todos",
    "plans",
  ]),
  antigravity: new Set([]),
  codex: new Set(["sessions", "archived_sessions", "history.jsonl"]),
  pi: new Set(["sessions", "history", "history.jsonl"]),
  claude: new Set(["projects", "session-env", "plans", "history.jsonl"]),
  opencode: new Set(["storage", "sessions", "project"]),
};

export function classifyAgentTopLevelEntry(
  agentKey: AgentArtifactKey,
  entryName: string,
  entryPath: string,
  agentRoot: string,
  isConfigOnlyRoot: boolean,
): AgentEntryClassification {
  if (isConfigOnlyRoot || isProtectedAgentPath(entryPath, agentRoot)) {
    return {
      tier: "protected",
      cleanable: false,
      safetyNote: "核心凭据、配置、Skill 或数据库（硬编码只读保护）",
    };
  }
  const lower = entryName.toLowerCase();
  if (DISPOSABLE_NAMES_BY_AGENT[agentKey].has(lower)) {
    return {
      tier: "disposable",
      cleanable: true,
      cleanAction: "clean-agent-cache",
      safetyNote: "日志、调试缓存或临时快照（安全可一键清理，不影响会话和配置）",
    };
  }
  if (MANAGED_NAMES_BY_AGENT[agentKey].has(lower)) {
    return {
      tier: "managed",
      cleanable: true,
      cleanAction: "clean-agent-managed",
      safetyNote: "历史会话记录、附件或计划产物（需二次确认后清理）",
    };
  }
  return {
    tier: "protected",
    cleanable: false,
    safetyNote: "未分类 Agent 目录，默认受保护以防误删重要配置",
  };
}

/**
 * Checks whether a Git worktree has uncommitted changes.
 * Returns `true` (dirty / fail-closed) if changes exist OR if git cannot verify cleanly.
 */
export async function isGitWorktreeDirty(worktreePath: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", worktreePath, "status", "--porcelain", "--untracked-files=normal"],
      { timeout: 4_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
    return stdout.trim().length > 0;
  } catch {
    // If `.git` does not exist at all, it's a leftover plain directory rather than an active git repo.
    const dotGit = NodePath.join(worktreePath, ".git");
    if (!NodeFS.existsSync(dotGit)) {
      return false;
    }
    // Otherwise fail-closed to protect uncommitted work.
    return true;
  }
}

function findStateV2DbPaths(baseDir: string): string[] {
  const candidates = [
    NodePath.join(baseDir, "userdata", "statev2.sqlite"),
    NodePath.join(baseDir, "statev2.sqlite"),
  ];
  const seen = new Set<string>();
  const existing: string[] = [];
  for (const p of candidates) {
    const key = normalizeFsKey(p);
    if (seen.has(key)) continue;
    seen.add(key);
    if (NodeFS.existsSync(p)) {
      existing.push(p);
    }
  }
  return existing;
}

export function readStorageLocationSettings(baseDir: string): StorageLocationSettingsSnapshot {
  const fallback: StorageLocationSettingsSnapshot = {
    worktreeLocationMode: "project-sibling",
    previousWorktreesDirectories: [],
    artifactLocationMode: "project-sibling",
    previousArtifactsDirectories: [],
  };
  const candidates = [
    NodePath.join(baseDir, "userdata", "settings.json"),
    NodePath.join(baseDir, "settings.json"),
  ];
  for (const settingsPath of candidates) {
    if (!NodeFS.existsSync(settingsPath)) continue;
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8")) as Record<
        string,
        unknown
      >;
      const validModes = new Set(["project-sibling", "project-inside", "custom", "prismux-home"]);
      const wtMode =
        typeof parsed["worktreeLocationMode"] === "string" &&
        validModes.has(parsed["worktreeLocationMode"])
          ? (parsed[
              "worktreeLocationMode"
            ] as StorageLocationSettingsSnapshot["worktreeLocationMode"])
          : "project-sibling";
      const artMode =
        typeof parsed["artifactLocationMode"] === "string" &&
        validModes.has(parsed["artifactLocationMode"])
          ? (parsed[
              "artifactLocationMode"
            ] as StorageLocationSettingsSnapshot["artifactLocationMode"])
          : "project-sibling";
      const wtDir =
        typeof parsed["worktreesDirectory"] === "string" &&
        parsed["worktreesDirectory"].trim().length > 0
          ? parsed["worktreesDirectory"].trim()
          : undefined;
      const artDir =
        typeof parsed["artifactsDirectory"] === "string" &&
        parsed["artifactsDirectory"].trim().length > 0
          ? parsed["artifactsDirectory"].trim()
          : undefined;
      const prevWt = Array.isArray(parsed["previousWorktreesDirectories"])
        ? parsed["previousWorktreesDirectories"].filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
        : [];
      const prevArt = Array.isArray(parsed["previousArtifactsDirectories"])
        ? parsed["previousArtifactsDirectories"].filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
        : [];
      return {
        worktreeLocationMode: wtMode,
        ...(wtDir !== undefined ? { worktreesDirectory: wtDir } : {}),
        previousWorktreesDirectories: prevWt,
        artifactLocationMode: artMode,
        ...(artDir !== undefined ? { artifactsDirectory: artDir } : {}),
        previousArtifactsDirectories: prevArt,
      };
    } catch {
      // try next candidate
    }
  }
  return fallback;
}

export function readRegisteredProjectsFromStateDb(baseDir: string): RegisteredProjectInfo[] {
  const dbPaths = findStateV2DbPaths(baseDir);
  if (dbPaths.length === 0) return [];

  const seenRoots = new Set<string>();
  const projects: RegisteredProjectInfo[] = [];

  for (const dbPath of dbPaths) {
    let db: NodeSqlite.DatabaseSync | null = null;
    try {
      db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT project_id, title, workspace_root FROM projection_projects WHERE deleted_at IS NULL",
        )
        .all() as Array<{ project_id?: unknown; title?: unknown; workspace_root?: unknown }>;
      for (const row of rows) {
        const root = typeof row.workspace_root === "string" ? row.workspace_root.trim() : "";
        if (!root) continue;
        const key = normalizeFsKey(root);
        if (seenRoots.has(key)) continue;
        seenRoots.add(key);
        projects.push({
          projectId: typeof row.project_id === "string" ? row.project_id : key,
          title:
            typeof row.title === "string" && row.title.trim().length > 0
              ? row.title.trim()
              : NodePath.basename(root),
          workspaceRoot: NodePath.resolve(root),
        });
      }
    } catch {
      // Table may not exist yet or DB locked; non-fatal.
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }
  return projects;
}

export function readThreadRetentionFromStateDb(baseDir: string): ThreadRetentionSnapshot {
  const result: ThreadRetentionSnapshot = {
    available: false,
    activeThreadIds: new Set<string>(),
    archivedThreadAtMs: new Map<string, number>(),
    deletedThreadIds: new Set<string>(),
  };
  const dbPaths = findStateV2DbPaths(baseDir);
  if (dbPaths.length === 0) return result;

  for (const dbPath of dbPaths) {
    let db: NodeSqlite.DatabaseSync | null = null;
    try {
      db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT thread_id, archived_at, deleted_at, updated_at FROM orchestration_v2_projection_threads",
        )
        .all() as Array<{
        thread_id?: unknown;
        archived_at?: unknown;
        deleted_at?: unknown;
        updated_at?: unknown;
      }>;
      result.available = true;
      for (const row of rows) {
        const threadId = typeof row.thread_id === "string" ? row.thread_id.trim() : "";
        if (!threadId) continue;
        const deletedAt = typeof row.deleted_at === "string" ? row.deleted_at.trim() : "";
        const archivedAt = typeof row.archived_at === "string" ? row.archived_at.trim() : "";
        if (deletedAt.length > 0) {
          result.deletedThreadIds.add(threadId);
        } else if (archivedAt.length > 0) {
          const ts = Date.parse(archivedAt);
          result.archivedThreadAtMs.set(threadId, Number.isFinite(ts) ? ts : 0);
        } else {
          result.activeThreadIds.add(threadId);
        }
      }
    } catch {
      // non-fatal
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }
  return result;
}

async function measureDbFilesBytes(dbPath: string): Promise<number> {
  let total = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      const st = await NodeFSP.lstat(`${dbPath}${suffix}`);
      if (st.isFile()) total += st.size;
    } catch {
      // ignore missing wal/shm
    }
  }
  return total;
}

/**
 * Safely runs `PRAGMA wal_checkpoint(TRUNCATE)` on `statev2.sqlite` (when present)
 * to reclaim runaway WAL bytes without risking corruption or interrupting active writers.
 */
export async function checkpointStateV2Database(
  baseDir: string,
): Promise<{ found: boolean; freedBytes: number; errors: string[] }> {
  const dbPaths = findStateV2DbPaths(baseDir);
  if (dbPaths.length === 0) {
    return { found: false, freedBytes: 0, errors: [] };
  }
  let freedBytes = 0;
  const errors: string[] = [];

  for (const dbPath of dbPaths) {
    const beforeBytes = await measureDbFilesBytes(dbPath);
    let db: NodeSqlite.DatabaseSync | null = null;
    try {
      db = new NodeSqlite.DatabaseSync(dbPath);
      db.exec("PRAGMA busy_timeout = 3000;");
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/locked|busy/i.test(msg)) {
        errors.push(`statev2.sqlite WAL 整理失败: ${msg}`);
      }
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
    const afterBytes = await measureDbFilesBytes(dbPath);
    if (beforeBytes > afterBytes) {
      freedBytes += beforeBytes - afterBytes;
    }
  }

  return { found: true, freedBytes, errors };
}

function getSnapshotsPath(baseDir: string): string {
  return NodePath.join(baseDir, "userdata", "storage-snapshots.json");
}

function getAutoCleanupConfigPath(baseDir: string): string {
  return NodePath.join(baseDir, "storage-auto-cleanup.json");
}

function writeJsonAtomically(filePath: string, payload: unknown): void {
  const parent = NodePath.dirname(filePath);
  if (!NodeFS.existsSync(parent)) {
    NodeFS.mkdirSync(parent, { recursive: true });
  }
  const tmpPath = `${filePath}.${NodeProcess.pid}.${Date.now()}.tmp`;
  NodeFS.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
  NodeFS.renameSync(tmpPath, filePath);
}

export function loadStorageSnapshots(baseDir: string): StorageDailySnapshot[] {
  const filePath = getSnapshotsPath(baseDir);
  if (!NodeFS.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: StorageDailySnapshot[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as { date?: unknown }).date === "string" &&
        (item as { entries?: unknown }).entries &&
        typeof (item as { entries?: unknown }).entries === "object"
      ) {
        const cleanEntries: Record<string, number> = {};
        for (const [k, v] of Object.entries(
          (item as { entries: Record<string, unknown> }).entries,
        )) {
          if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
            cleanEntries[k] = v;
          }
        }
        out.push({ date: (item as { date: string }).date, entries: cleanEntries });
      }
    }
    out.sort((a, b) => a.date.localeCompare(b.date));
    return out.slice(-MAX_SNAPSHOT_DAYS);
  } catch {
    return [];
  }
}

export function recordDailyStorageSnapshot(
  baseDir: string,
  nowMs: number,
  currentEntries: Record<string, number>,
  existingSnapshots?: StorageDailySnapshot[],
): StorageDailySnapshot[] {
  const dateKey = new Date(nowMs).toISOString().slice(0, 10);
  const history = [...(existingSnapshots ?? loadStorageSnapshots(baseDir))];
  const existingIdx = history.findIndex((snap) => snap.date === dateKey);
  const nextSnap: StorageDailySnapshot = { date: dateKey, entries: currentEntries };
  if (existingIdx >= 0) {
    history[existingIdx] = nextSnap;
  } else {
    history.push(nextSnap);
  }
  history.sort((a, b) => a.date.localeCompare(b.date));
  const trimmed = history.slice(-MAX_SNAPSHOT_DAYS);
  if (NodeFS.existsSync(baseDir)) {
    try {
      writeJsonAtomically(getSnapshotsPath(baseDir), trimmed);
    } catch {
      // non-fatal on read-only fs
    }
  }
  return trimmed;
}

export function computeNodeSurgeDelta(
  nodeId: string,
  currentBytes: number,
  todayDateKey: string,
  snapshots: readonly StorageDailySnapshot[],
): { delta24hBytes: number; delta7dBytes: number; surgeLevel: StorageSurgeLevel } {
  const past = snapshots.filter((s) => s.date < todayDateKey);
  if (past.length === 0) {
    return { delta24hBytes: 0, delta7dBytes: 0, surgeLevel: "none" };
  }
  const latestPast = past[past.length - 1]!;
  const todayMs = Date.parse(`${todayDateKey}T00:00:00.000Z`);
  const sevenDaysAgoMs = todayMs - 7 * 24 * 60 * 60 * 1000;
  let baseline7dSnap = past[0]!;
  for (const snap of past) {
    const snapMs = Date.parse(`${snap.date}T00:00:00.000Z`);
    if (Number.isFinite(snapMs) && snapMs >= sevenDaysAgoMs) {
      baseline7dSnap = snap;
      break;
    }
  }

  const prev24h = latestPast.entries[nodeId] ?? currentBytes;
  const prev7d = baseline7dSnap.entries[nodeId] ?? 0;
  const delta24hBytes = Math.max(0, currentBytes - prev24h);
  const delta7dBytes = Math.max(0, currentBytes - prev7d);

  let surgeLevel: StorageSurgeLevel = "none";
  if (
    delta7dBytes >= SURGING_MIN_BYTES ||
    (delta7dBytes >= SURGING_RATIO_MIN_BYTES &&
      prev7d > 0 &&
      delta7dBytes / prev7d >= SURGING_RATIO_THRESHOLD)
  ) {
    surgeLevel = "surging";
  } else if (
    delta7dBytes >= RISING_MIN_BYTES ||
    (delta7dBytes >= RISING_RATIO_MIN_BYTES &&
      prev7d > 0 &&
      delta7dBytes / prev7d >= RISING_RATIO_THRESHOLD)
  ) {
    surgeLevel = "rising";
  }
  return { delta24hBytes, delta7dBytes, surgeLevel };
}

function clampDays(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(365, Math.round(value)));
}

export function loadAutoCleanupConfig(baseDir: string): StorageAutoCleanupConfig {
  const filePath = getAutoCleanupConfigPath(baseDir);
  if (!NodeFS.existsSync(filePath)) {
    return { ...DEFAULT_AUTO_CLEANUP_CONFIG };
  }
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    return {
      stateDbWalMaintenance:
        typeof parsed["stateDbWalMaintenance"] === "boolean"
          ? parsed["stateDbWalMaintenance"]
          : DEFAULT_AUTO_CLEANUP_CONFIG.stateDbWalMaintenance,
      orphanAttachmentRetentionDays: clampDays(
        parsed["orphanAttachmentRetentionDays"],
        DEFAULT_AUTO_CLEANUP_CONFIG.orphanAttachmentRetentionDays,
      ),
      archivedArtifactRetentionDays: clampDays(
        parsed["archivedArtifactRetentionDays"],
        DEFAULT_AUTO_CLEANUP_CONFIG.archivedArtifactRetentionDays,
      ),
      sessionMediaRetentionDays: clampDays(
        parsed["sessionMediaRetentionDays"],
        DEFAULT_AUTO_CLEANUP_CONFIG.sessionMediaRetentionDays,
      ),
      autoCleanDisposableOverQuota:
        typeof parsed["autoCleanDisposableOverQuota"] === "boolean"
          ? parsed["autoCleanDisposableOverQuota"]
          : DEFAULT_AUTO_CLEANUP_CONFIG.autoCleanDisposableOverQuota,
      lastRunAt: typeof parsed["lastRunAt"] === "string" ? parsed["lastRunAt"] : null,
      lastRunFreedBytes:
        typeof parsed["lastRunFreedBytes"] === "number" &&
        Number.isFinite(parsed["lastRunFreedBytes"])
          ? Math.max(0, parsed["lastRunFreedBytes"])
          : 0,
      lastRunRemovedCount:
        typeof parsed["lastRunRemovedCount"] === "number" &&
        Number.isFinite(parsed["lastRunRemovedCount"])
          ? Math.max(0, parsed["lastRunRemovedCount"])
          : 0,
    };
  } catch {
    return { ...DEFAULT_AUTO_CLEANUP_CONFIG };
  }
}

export function saveAutoCleanupConfig(
  baseDir: string,
  config: StorageAutoCleanupConfig,
): StorageAutoCleanupConfig {
  if (NodeFS.existsSync(baseDir)) {
    try {
      writeJsonAtomically(getAutoCleanupConfigPath(baseDir), config);
    } catch {
      // non-fatal
    }
  }
  return config;
}
