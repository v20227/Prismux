import { createHash } from "node:crypto";
import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import type { SqliteMemoryStore } from "@prismux/memory-core";
import { BRAND } from "@prismux/protocol";
import type { AppUpdater } from "../updater/AppUpdater.js";
import {
  type AgentArtifactKey,
  type RegisteredProjectInfo,
  type StorageAutoCleanupConfig,
  type StorageScope,
  type StorageSurgeEntry,
  type StorageSurgeLevel,
  checkpointStateV2Database,
  classifyAgentTopLevelEntry,
  computeNodeSurgeDelta,
  defaultAgentSpecs,
  isGitWorktreeDirty,
  isProtectedAgentPath,
  loadAutoCleanupConfig,
  loadStorageSnapshots,
  readRegisteredProjectsFromStateDb,
  readStorageLocationSettings,
  readThreadRetentionFromStateDb,
  recordDailyStorageSnapshot,
  saveAutoCleanupConfig,
} from "./StorageQuotaTrackers.js";

export type {
  AgentArtifactKey,
  RegisteredProjectInfo,
  StorageAutoCleanupConfig,
  StorageScope,
  StorageSurgeEntry,
  StorageSurgeLevel,
} from "./StorageQuotaTrackers.js";

export const STORAGE_WARNING_THRESHOLD_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB
export const DEFAULT_STORAGE_CACHE_TTL_MS = 60_000; // 60s
const MAX_CHILDREN_PER_CATEGORY = 25;
const MAX_SCAN_DEPTH = 16;
const ACTIVE_BRAIN_PROTECT_MS = 6 * 60 * 60 * 1000; // 6 hours

export type StorageSafetyTier = "disposable" | "managed" | "protected";

export type StorageCleanAction =
  | "clean-cache"
  | "clean-logs"
  | "clean-updates"
  | "clean-legacy"
  | "clean-artifacts"
  | "clean-session-media"
  | "clean-worktrees"
  | "clean-wallpapers"
  | "clean-tools"
  | "clean-plugin-data"
  | "clean-attachments"
  | "clean-models"
  | "clean-agent-cache"
  | "clean-agent-managed"
  | "clean-project-assets"
  | "compact-db";

const SUPPORTED_CLEAN_ACTIONS = new Set<string>([
  "clean-cache",
  "clean-logs",
  "clean-updates",
  "clean-legacy",
  "clean-artifacts",
  "clean-session-media",
  "clean-worktrees",
  "clean-wallpapers",
  "clean-tools",
  "clean-plugin-data",
  "clean-attachments",
  "clean-models",
  "clean-agent-cache",
  "clean-agent-managed",
  "clean-project-assets",
  "compact-db",
]);

const SESSION_MEDIA_SUBDIR_LABELS: Readonly<Record<string, string>> = {
  recordings: "录屏",
  screenshots: "截图",
  "device-files": "设备拉取文件",
};
const SESSION_MEDIA_SUBDIR_NAMES = new Set<string>(Object.keys(SESSION_MEDIA_SUBDIR_LABELS));

export interface StorageRootSummary {
  id: string;
  label: string;
  path: string;
  bytes: number;
  exists: boolean;
}

export interface StorageCategoryEntry {
  id: string;
  name: string;
  path: string;
  bytes: number;
  fileCount: number;
  tier: StorageSafetyTier;
  categoryId: string;
  cleanable: boolean;
  cleanAction?: StorageCleanAction;
  scope?: StorageScope;
  delta24hBytes?: number;
  delta7dBytes?: number;
  surgeLevel?: StorageSurgeLevel;
  safetyNote?: string;
  children?: StorageCategoryEntry[];
}

export interface StoragePolicySummary {
  id: string;
  label: string;
  limitLabel: string;
  active: boolean;
}

export interface StorageInventoryResponse {
  ok: true;
  scannedAt: string;
  durationMs: number;
  totalBytes: number;
  reclaimableDisposableBytes: number;
  reclaimableManagedBytes: number;
  protectedBytes: number;
  warningThresholdBytes: number;
  roots: StorageRootSummary[];
  categories: StorageCategoryEntry[];
  agentCategories: StorageCategoryEntry[];
  agentTotalBytes: number;
  projectCategories: StorageCategoryEntry[];
  projectTotalBytes: number;
  surgingHighlights: StorageSurgeEntry[];
  autoCleanup: StorageAutoCleanupConfig;
  policies: StoragePolicySummary[];
}

export interface StorageCleanRequest {
  targetIds?: string[];
  actions?: string[];
}

export interface StorageCleanResponse {
  ok: true;
  freedBytes: number;
  removedCount: number;
  errors: string[];
  inventory: StorageInventoryResponse;
}

export interface StorageAutoCleanupRunResult {
  ok: true;
  ranAt: string;
  freedBytes: number;
  removedCount: number;
  actionsExecuted: string[];
  errors: string[];
  config: StorageAutoCleanupConfig;
  inventory: StorageInventoryResponse;
}

export interface StorageQuotaServiceOptions {
  /** Primary Prismux data directory (`~/.prismux`). */
  dataDir: string;
  /** Optional override for Electron userData dir (`%APPDATA%\prismux`). */
  electronUserDataDir?: string;
  /** Optional override for updater local cache dir (`%LOCALAPPDATA%\prismux-updater`). */
  updaterLocalCacheDir?: string;
  /** Optional override for temp cache dirs (`%TEMP%\prismux`, `%TEMP%\prismux-factory-worktrees`). */
  tempCacheDirs?: string[];
  /** Optional override for legacy `~/.t3` directory (set `null` to skip). */
  legacyT3Dir?: string | null;
  /** Optional override for third-party Agent home directories (set `null` to skip). */
  agentHomes?: Partial<Record<AgentArtifactKey, string | string[] | null>> | null;
  /** Optional override for registered projects discovery (primarily for tests). */
  getRegisteredProjects?: () => Promise<RegisteredProjectInfo[]> | RegisteredProjectInfo[];
  /** Optional MemoryStore for safe `compact-db` execution. */
  memoryStore?: SqliteMemoryStore;
  /** Optional AppUpdater for safe `clean-updates` execution. */
  appUpdater?: AppUpdater;
  /** In-memory cache TTL in ms (default: 60s). */
  cacheTtlMs?: number;
  /** Warning threshold in bytes (default: 5 GiB). */
  warningThresholdBytes?: number;
  /** Injectable clock for deterministic unit tests. */
  now?: () => number;
}

const ELECTRON_DISPOSABLE_CACHE_NAMES = new Set<string>([
  "cache",
  "code cache",
  "gpucache",
  "dawngraphitecache",
  "dawnwebgpucache",
  "grshadercache",
  "shadercache",
  "blob_storage",
  "crashpad",
  "logs",
  "crash reports",
]);

const PROTECTED_DIR_NAMES = new Set<string>([
  "credentials",
  "secrets",
  "config",
  "chief-workspace",
  "plugins",
]);

const DATABASE_FILE_RE =
  /(?:^|[\\/])(?:memory\.db(?:-(?:wal|shm))?|statev2\.sqlite(?:-(?:wal|shm))?|[^\\/]+\.(?:sqlite|sqlite3|db)(?:-(?:wal|shm))?)$/i;

const ALWAYS_PROTECTED_FILE_RE =
  /(?:^|[\\/])(?:credentials-master\.key|memory\.db(?:-(?:wal|shm))?|statev2\.sqlite(?:-(?:wal|shm))?|[^\\/]+\.(?:enc|key|sqlite|sqlite3|db)(?:-(?:wal|shm))?)$/i;

interface ScannedStats {
  bytes: number;
  fileCount: number;
}

interface ChildTargetDescriptor {
  id: string;
  path: string;
  rootDir: string;
  tier: StorageSafetyTier;
  cleanable: boolean;
  cleanAction?: StorageCleanAction;
  isDirectory: boolean;
  scope: StorageScope;
  requireCleanGitWorktree?: boolean;
  allowEqualRoot?: boolean;
}

interface CategoryCleanSpec {
  id: string;
  tier: StorageSafetyTier;
  cleanable: boolean;
  cleanAction?: StorageCleanAction;
  scope: StorageScope;
  /** Paths whose contents (or self for files) may be removed when this category is cleaned. */
  cleanTargets: Array<{
    path: string;
    rootDir: string;
    preserveRootDir: boolean;
    requireCleanGitWorktree?: boolean;
  }>;
}

function normalizePathKey(p: string): string {
  const resolved = resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function stableShortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 10);
}

function isProtectedPathInsideAppData(
  candidatePath: string,
  baseDir: string,
  electronUserDataDir: string,
): boolean {
  const normalized = normalizePathKey(candidatePath);
  const nameLower = basename(candidatePath).toLowerCase();

  if (ALWAYS_PROTECTED_FILE_RE.test(candidatePath)) {
    return true;
  }

  // Check path segments inside baseDir
  const relBase = relative(resolve(baseDir), resolve(candidatePath));
  if (relBase !== "" && !relBase.startsWith("..") && !isAbsolute(relBase)) {
    const segments = relBase.split(/[\\/]/).filter(Boolean);
    const first = segments[0]?.toLowerCase() ?? "";
    if (PROTECTED_DIR_NAMES.has(first)) {
      return true;
    }
    if (segments.length === 1 && nameLower.endsWith(".json")) {
      return true;
    }
    if (
      first === "userdata" &&
      segments.length === 2 &&
      (nameLower.endsWith(".json") || DATABASE_FILE_RE.test(nameLower))
    ) {
      return true;
    }
    if (
      first === "data" &&
      segments.length === 2 &&
      (nameLower.endsWith(".json") || DATABASE_FILE_RE.test(nameLower))
    ) {
      return true;
    }
  }

  // Check path segments inside electronUserDataDir: ONLY known cache subdirs are non-protected
  const relElectron = relative(resolve(electronUserDataDir), resolve(candidatePath));
  if (relElectron !== "" && !relElectron.startsWith("..") && !isAbsolute(relElectron)) {
    const segments = relElectron.split(/[\\/]/).filter(Boolean);
    const first = segments[0]?.toLowerCase() ?? "";
    const second = segments[1]?.toLowerCase() ?? "";
    const isServiceWorkerCache =
      first === "service worker" && (second === "cachestorage" || second === "scriptcache");
    if (!ELECTRON_DISPOSABLE_CACHE_NAMES.has(first) && !isServiceWorkerCache) {
      return true;
    }
  }

  // Also guard against deleting baseDir or electronUserDataDir themselves
  if (
    normalized === normalizePathKey(baseDir) ||
    normalized === normalizePathKey(electronUserDataDir)
  ) {
    return true;
  }

  return false;
}

async function isStrictlyInsideDirAsync(targetPath: string, allowedRoot: string): Promise<boolean> {
  try {
    const [realRoot, realTarget] = await Promise.all([realpath(allowedRoot), realpath(targetPath)]);
    const a = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;
    const b = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
    const rel = relative(b, a);
    return (
      rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(/[\\/]/).includes("..")
    );
  } catch {
    return false;
  }
}

async function isEqualOrInsideDirAsync(targetPath: string, allowedRoot: string): Promise<boolean> {
  try {
    const [realRoot, realTarget] = await Promise.all([realpath(allowedRoot), realpath(targetPath)]);
    const a = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;
    const b = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
    const rel = relative(b, a);
    return (
      rel === "" ||
      (!rel.startsWith("..") && !isAbsolute(rel) && !rel.split(/[\\/]/).includes(".."))
    );
  } catch {
    return false;
  }
}

function defaultElectronUserDataDir(): string {
  const override = process.env["PRISMUX_ELECTRON_USER_DATA_DIR"]?.trim();
  if (override && override.length > 0) {
    return resolve(override);
  }
  const home = homedir();
  if (process.platform === "win32") {
    const appData = process.env["APPDATA"]?.trim() || join(home, "AppData", "Roaming");
    return join(appData, BRAND.appSlug);
  }
  if (process.platform === "darwin") {
    return join(home, "Library", "Application Support", BRAND.appSlug);
  }
  const xdgConfig = process.env["XDG_CONFIG_HOME"]?.trim() || join(home, ".config");
  return join(xdgConfig, BRAND.appSlug);
}

function defaultUpdaterLocalCacheDir(): string {
  const home = homedir();
  if (process.platform === "win32") {
    const localAppData = process.env["LOCALAPPDATA"]?.trim() || join(home, "AppData", "Local");
    return join(localAppData, `${BRAND.appSlug}-updater`);
  }
  if (process.platform === "darwin") {
    return join(home, "Library", "Caches", `${BRAND.appSlug}-updater`);
  }
  const xdgCache = process.env["XDG_CACHE_HOME"]?.trim() || join(home, ".cache");
  return join(xdgCache, `${BRAND.appSlug}-updater`);
}

function defaultTempCacheDirs(): string[] {
  const tmp = tmpdir();
  return [join(tmp, BRAND.appSlug), join(tmp, `${BRAND.appSlug}-factory-worktrees`)];
}

/**
 * Recursively computes byte size and file count for a file or directory using
 * async `fs/promises` `lstat`/`readdir` with strict symlink & inode loop protection.
 */
async function measureTreeAsync(
  targetPath: string,
  visitedInodes: Set<string>,
  depth = 0,
): Promise<ScannedStats> {
  if (depth > MAX_SCAN_DEPTH) {
    return { bytes: 0, fileCount: 0 };
  }
  let st;
  try {
    st = await lstat(targetPath);
  } catch {
    return { bytes: 0, fileCount: 0 };
  }

  // Never traverse symlinks / Windows junctions to guarantee zero symlink loops and zero escape.
  if (st.isSymbolicLink()) {
    return { bytes: 0, fileCount: 0 };
  }
  if (st.isFile()) {
    return { bytes: st.size, fileCount: 1 };
  }
  if (!st.isDirectory()) {
    return { bytes: 0, fileCount: 0 };
  }

  if (st.ino > 0) {
    const inodeKey = `${st.dev}:${st.ino}`;
    if (visitedInodes.has(inodeKey)) {
      return { bytes: 0, fileCount: 0 };
    }
    visitedInodes.add(inodeKey);
  }

  let entries: string[];
  try {
    entries = await readdir(targetPath);
  } catch {
    return { bytes: 0, fileCount: 0 };
  }

  let bytes = 0;
  let fileCount = 0;
  // Measure children in bounded chunks to avoid fd exhaustion on large directories.
  const CHUNK_SIZE = 16;
  for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
    const chunk = entries.slice(i, i + CHUNK_SIZE);
    const results = await Promise.all(
      chunk.map((name) => measureTreeAsync(join(targetPath, name), visitedInodes, depth + 1)),
    );
    for (const res of results) {
      bytes += res.bytes;
      fileCount += res.fileCount;
    }
  }
  return { bytes, fileCount };
}

async function listDirectChildrenStats(
  dirPath: string,
  visitedInodes: Set<string>,
): Promise<
  Array<{ name: string; path: string; bytes: number; fileCount: number; isDirectory: boolean }>
> {
  let names: string[];
  try {
    names = await readdir(dirPath);
  } catch {
    return [];
  }
  const items: Array<{
    name: string;
    path: string;
    bytes: number;
    fileCount: number;
    isDirectory: boolean;
  }> = [];

  const CHUNK_SIZE = 12;
  for (let i = 0; i < names.length; i += CHUNK_SIZE) {
    const chunk = names.slice(i, i + CHUNK_SIZE);
    const chunkResults = await Promise.all(
      chunk.map(async (name) => {
        const fullPath = join(dirPath, name);
        let st;
        try {
          st = await lstat(fullPath);
        } catch {
          return null;
        }
        if (st.isSymbolicLink()) {
          return null;
        }
        if (st.isFile()) {
          return {
            name,
            path: fullPath,
            bytes: st.size,
            fileCount: 1,
            isDirectory: false,
          };
        }
        if (st.isDirectory()) {
          const stats = await measureTreeAsync(fullPath, visitedInodes, 1);
          return {
            name,
            path: fullPath,
            bytes: stats.bytes,
            fileCount: stats.fileCount,
            isDirectory: true,
          };
        }
        return null;
      }),
    );
    for (const item of chunkResults) {
      if (item !== null) items.push(item);
    }
  }
  return items;
}

/**
 * On-demand C-drive storage analyzer & tiered safe cleaner powering
 * `GET /v1/system/storage` and `POST /v1/system/storage/clean` for the WizTree Treemap UI.
 *
 * Design guarantees:
 * - Strictly on-demand (60s in-memory cache, NEVER polled in background)
 * - Async `fs/promises` traversal with symlink & inode loop protection
 * - Hardcoded safety-tier enforcement: NEVER deletes `protected` items
 */
export class StorageQuotaService {
  private readonly baseDir: string;
  private readonly electronUserDataDir: string;
  private readonly updaterLocalCacheDir: string;
  private readonly tempCacheDirs: string[];
  private readonly legacyT3Dir: string | null;
  private readonly agentHomesOption: StorageQuotaServiceOptions["agentHomes"];
  private readonly getRegisteredProjectsOption: StorageQuotaServiceOptions["getRegisteredProjects"];
  private readonly memoryStore: SqliteMemoryStore | undefined;
  private readonly appUpdater: AppUpdater | undefined;
  private readonly cacheTtlMs: number;
  private readonly warningThresholdBytes: number;
  private readonly now: () => number;

  private cachedInventory: {
    response: StorageInventoryResponse;
    cachedAtMs: number;
  } | null = null;
  private inflightScan: Promise<StorageInventoryResponse> | null = null;
  private lastCategorySpecs = new Map<string, CategoryCleanSpec>();
  private lastChildTargets = new Map<string, ChildTargetDescriptor>();
  private autoCleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: StorageQuotaServiceOptions) {
    this.baseDir = resolve(options.dataDir);
    this.electronUserDataDir = resolve(options.electronUserDataDir ?? defaultElectronUserDataDir());
    this.updaterLocalCacheDir = resolve(
      options.updaterLocalCacheDir ?? defaultUpdaterLocalCacheDir(),
    );
    this.tempCacheDirs = (options.tempCacheDirs ?? defaultTempCacheDirs()).map((d) => resolve(d));
    if (options.legacyT3Dir === null) {
      this.legacyT3Dir = null;
    } else {
      const candidateLegacy = resolve(options.legacyT3Dir ?? join(homedir(), ".t3"));
      this.legacyT3Dir =
        normalizePathKey(candidateLegacy) === normalizePathKey(this.baseDir)
          ? null
          : candidateLegacy;
    }
    this.agentHomesOption = options.agentHomes;
    this.getRegisteredProjectsOption = options.getRegisteredProjects;
    this.memoryStore = options.memoryStore;
    this.appUpdater = options.appUpdater;
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? DEFAULT_STORAGE_CACHE_TTL_MS);
    this.warningThresholdBytes = Math.max(
      1,
      options.warningThresholdBytes ?? STORAGE_WARNING_THRESHOLD_BYTES,
    );
    this.now = options.now ?? (() => Date.now());
  }

  clearCache(): void {
    this.cachedInventory = null;
  }

  getAutoCleanupConfig(): StorageAutoCleanupConfig {
    return loadAutoCleanupConfig(this.baseDir);
  }

  updateAutoCleanupConfig(patch: Partial<StorageAutoCleanupConfig>): StorageAutoCleanupConfig {
    const current = loadAutoCleanupConfig(this.baseDir);
    const next: StorageAutoCleanupConfig = {
      stateDbWalMaintenance:
        typeof patch.stateDbWalMaintenance === "boolean"
          ? patch.stateDbWalMaintenance
          : current.stateDbWalMaintenance,
      orphanAttachmentRetentionDays:
        typeof patch.orphanAttachmentRetentionDays === "number" &&
        Number.isFinite(patch.orphanAttachmentRetentionDays)
          ? Math.max(0, Math.min(365, Math.round(patch.orphanAttachmentRetentionDays)))
          : current.orphanAttachmentRetentionDays,
      archivedArtifactRetentionDays:
        typeof patch.archivedArtifactRetentionDays === "number" &&
        Number.isFinite(patch.archivedArtifactRetentionDays)
          ? Math.max(0, Math.min(365, Math.round(patch.archivedArtifactRetentionDays)))
          : current.archivedArtifactRetentionDays,
      sessionMediaRetentionDays:
        typeof patch.sessionMediaRetentionDays === "number" &&
        Number.isFinite(patch.sessionMediaRetentionDays)
          ? Math.max(0, Math.min(365, Math.round(patch.sessionMediaRetentionDays)))
          : current.sessionMediaRetentionDays,
      autoCleanDisposableOverQuota:
        typeof patch.autoCleanDisposableOverQuota === "boolean"
          ? patch.autoCleanDisposableOverQuota
          : current.autoCleanDisposableOverQuota,
      lastRunAt: current.lastRunAt,
      lastRunFreedBytes: current.lastRunFreedBytes,
      lastRunRemovedCount: current.lastRunRemovedCount,
    };
    saveAutoCleanupConfig(this.baseDir, next);
    this.clearCache();
    return next;
  }

  startPeriodicAutoCleanup(intervalMs = 6 * 60 * 60 * 1000): void {
    this.stopPeriodicAutoCleanup();
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    this.autoCleanupTimer = setInterval(() => {
      void this.runAutoCleanupNow().catch(() => {
        // Non-fatal periodic guardrail sweep
      });
    }, intervalMs);
    this.autoCleanupTimer.unref?.();
  }

  stopPeriodicAutoCleanup(): void {
    if (this.autoCleanupTimer !== null) {
      clearInterval(this.autoCleanupTimer);
      this.autoCleanupTimer = null;
    }
  }

  async runAutoCleanupNow(): Promise<StorageAutoCleanupRunResult> {
    const config = loadAutoCleanupConfig(this.baseDir);
    const nowMs = this.now();
    let freedBytes = 0;
    let removedCount = 0;
    const actionsExecuted: string[] = [];
    const errors: string[] = [];

    // 1. State & Memory SQLite WAL maintenance
    if (config.stateDbWalMaintenance) {
      let ranDbMaint = false;
      if (this.memoryStore) {
        try {
          const res = await this.memoryStore.compact();
          freedBytes += res.freedBytes;
          removedCount += res.purgedTombstones + res.trimmedRecallSnapshots;
          ranDbMaint = true;
        } catch (err) {
          errors.push(`memory.db 维护失败: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const stateWal = await checkpointStateV2Database(this.baseDir);
      if (stateWal.found) {
        freedBytes += stateWal.freedBytes;
        errors.push(...stateWal.errors);
        ranDbMaint = true;
      }
      if (ranDbMaint) {
        actionsExecuted.push("state-db-wal-maintenance");
      }
    }

    const retention = readThreadRetentionFromStateDb(this.baseDir);

    // 2. Orphan attachment cleanup (strictly requires statev2.sqlite thread list to avoid touching active threads)
    if (config.orphanAttachmentRetentionDays > 0 && retention.available) {
      const cutoffMs = nowMs - config.orphanAttachmentRetentionDays * 24 * 60 * 60 * 1000;
      const attachRoots = [
        join(this.baseDir, "attachments"),
        join(this.baseDir, "userdata", "attachments"),
      ];
      let removedAny = false;
      for (const attachRoot of attachRoots) {
        const children = await readdir(attachRoot).catch(() => [] as string[]);
        for (const name of children) {
          const fullPath = join(attachRoot, name);
          // Skip if basename matches an active thread ID (or prefix of thread attachment)
          let matchesActive = false;
          for (const activeId of retention.activeThreadIds) {
            if (
              name === activeId ||
              name.startsWith(`${activeId}-`) ||
              name.startsWith(`${activeId}_`)
            ) {
              matchesActive = true;
              break;
            }
          }
          if (matchesActive) continue;
          let st;
          try {
            st = await lstat(fullPath);
          } catch {
            continue;
          }
          if (st.isSymbolicLink() || st.mtimeMs > cutoffMs) continue;
          const inside = await isStrictlyInsideDirAsync(fullPath, attachRoot);
          if (!inside) continue;
          const stats = st.isDirectory()
            ? await measureTreeAsync(fullPath, new Set())
            : { bytes: st.size, fileCount: 1 };
          try {
            await rm(fullPath, { recursive: true, force: true });
            freedBytes += stats.bytes;
            removedCount += Math.max(1, stats.fileCount);
            removedAny = true;
          } catch (err) {
            errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      if (removedAny) {
        actionsExecuted.push("orphan-attachments-cleanup");
      }
    }

    const projects = await this.resolveRegisteredProjects();
    const locationSettings = readStorageLocationSettings(this.baseDir);

    const collectArtifactRepoRoots = (): Set<string> => {
      const rootsSet = new Set<string>();
      rootsSet.add(join(this.baseDir, "artifacts"));
      rootsSet.add(join(this.baseDir, "userdata", "artifacts"));
      for (const proj of projects) {
        const repoSlug = basename(proj.workspaceRoot);
        const parentDir = dirname(proj.workspaceRoot);
        rootsSet.add(join(parentDir, ".prismux", "artifacts", repoSlug));
        rootsSet.add(join(proj.workspaceRoot, ".prismux", "artifacts"));
        for (const customRoot of [
          ...(locationSettings.artifactsDirectory ? [locationSettings.artifactsDirectory] : []),
          ...locationSettings.previousArtifactsDirectories,
        ]) {
          rootsSet.add(join(resolve(customRoot), repoSlug));
        }
      }
      return rootsSet;
    };

    // Helper: finds `<threadId>` dirs under an artifact root (handles both `<root>/<threadId>` and `<root>/<repo>/<threadId>`).
    const discoverArtifactThreadDirs = async (
      artRoot: string,
    ): Promise<Array<{ threadId: string; fullPath: string; allowedRoot: string }>> => {
      const results: Array<{ threadId: string; fullPath: string; allowedRoot: string }> = [];
      const topEntries = await readdir(artRoot).catch(() => [] as string[]);
      for (const entryName of topEntries) {
        const entryPath = join(artRoot, entryName);
        let st;
        try {
          st = await lstat(entryPath);
        } catch {
          continue;
        }
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
        const innerNames = await readdir(entryPath).catch(() => [] as string[]);
        const looksLikeThreadDir = innerNames.some(
          (child) =>
            child === "plans" ||
            child === "walkthroughs" ||
            child === "manifest.json" ||
            SESSION_MEDIA_SUBDIR_NAMES.has(child) ||
            child.endsWith(".md"),
        );
        if (looksLikeThreadDir || innerNames.length === 0) {
          results.push({ threadId: entryName, fullPath: entryPath, allowedRoot: artRoot });
        } else {
          for (const subName of innerNames) {
            const subPath = join(entryPath, subName);
            let subStat;
            try {
              subStat = await lstat(subPath);
            } catch {
              continue;
            }
            if (subStat.isSymbolicLink() || !subStat.isDirectory()) continue;
            results.push({ threadId: subName, fullPath: subPath, allowedRoot: artRoot });
          }
        }
      }
      return results;
    };

    const artifactRepoRoots = collectArtifactRepoRoots();

    // 3. Archived/deleted thread Plan, Walkthrough & media artifacts cleanup
    if (config.archivedArtifactRetentionDays > 0 && retention.available) {
      const cutoffMs = nowMs - config.archivedArtifactRetentionDays * 24 * 60 * 60 * 1000;
      let removedAny = false;
      for (const artRoot of artifactRepoRoots) {
        const threadDirs = await discoverArtifactThreadDirs(artRoot);
        for (const { threadId: threadDirName, fullPath, allowedRoot } of threadDirs) {
          if (retention.activeThreadIds.has(threadDirName)) continue;
          const isDeleted = retention.deletedThreadIds.has(threadDirName);
          const archivedAt = retention.archivedThreadAtMs.get(threadDirName);
          if (!isDeleted && (archivedAt === undefined || archivedAt > cutoffMs)) {
            continue;
          }
          let st;
          try {
            st = await lstat(fullPath);
          } catch {
            continue;
          }
          if (st.isSymbolicLink() || !st.isDirectory()) continue;
          if (!isDeleted && st.mtimeMs > cutoffMs) continue;
          const inside = await isStrictlyInsideDirAsync(fullPath, allowedRoot);
          if (!inside) continue;
          const stats = await measureTreeAsync(fullPath, new Set());
          try {
            await rm(fullPath, { recursive: true, force: true });
            freedBytes += stats.bytes;
            removedCount += Math.max(1, stats.fileCount);
            removedAny = true;
          } catch (err) {
            errors.push(`${threadDirName}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      if (removedAny) {
        actionsExecuted.push("archived-artifacts-cleanup");
      }
    }

    // 3b. Session media (recordings, screenshots, device-files) TTL cleanup — preserves plans & walkthroughs
    if (config.sessionMediaRetentionDays > 0) {
      const cutoffMs = nowMs - config.sessionMediaRetentionDays * 24 * 60 * 60 * 1000;
      const mediaDirsToSweep: Array<{ mediaDir: string; allowedRoot: string }> = [];
      for (const artRoot of artifactRepoRoots) {
        const threadDirs = await discoverArtifactThreadDirs(artRoot);
        for (const { fullPath, allowedRoot } of threadDirs) {
          for (const subName of SESSION_MEDIA_SUBDIR_NAMES) {
            mediaDirsToSweep.push({ mediaDir: join(fullPath, subName), allowedRoot });
          }
        }
      }
      // Legacy media directories inside baseDir
      for (const legacyDir of [
        join(this.baseDir, "userdata", "browser-artifacts"),
        join(this.baseDir, "browser-artifacts"),
        join(this.baseDir, "device", "screenshots"),
      ]) {
        mediaDirsToSweep.push({ mediaDir: legacyDir, allowedRoot: this.baseDir });
      }
      let removedAnyMedia = false;
      const seenMediaKeys = new Set<string>();
      for (const { mediaDir, allowedRoot } of mediaDirsToSweep) {
        const key = normalizePathKey(mediaDir);
        if (seenMediaKeys.has(key)) continue;
        seenMediaKeys.add(key);
        const fileNames = await readdir(mediaDir).catch(() => [] as string[]);
        for (const fileName of fileNames) {
          const filePath = join(mediaDir, fileName);
          let st;
          try {
            st = await lstat(filePath);
          } catch {
            continue;
          }
          if (st.isSymbolicLink() || !st.isFile() || st.mtimeMs > cutoffMs) continue;
          const inside = await isStrictlyInsideDirAsync(filePath, allowedRoot);
          if (!inside) continue;
          try {
            await rm(filePath, { force: true });
            freedBytes += st.size;
            removedCount += 1;
            removedAnyMedia = true;
          } catch (err) {
            errors.push(`${fileName}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      if (removedAnyMedia) {
        actionsExecuted.push("session-media-cleanup");
      }
    }

    // 4. Auto-clean Prismux disposable caches if over warning threshold
    if (config.autoCleanDisposableOverQuota) {
      const currentInv = await this.getInventory({ refresh: true });
      if (
        currentInv.totalBytes >= this.warningThresholdBytes &&
        currentInv.reclaimableDisposableBytes > 0
      ) {
        const cleanRes = await this.clean({
          actions: ["clean-cache", "clean-logs", "clean-updates"],
        });
        freedBytes += cleanRes.freedBytes;
        removedCount += cleanRes.removedCount;
        errors.push(...cleanRes.errors);
        actionsExecuted.push("over-quota-disposable-cleanup");
      }
    }

    const ranAt = new Date(this.now()).toISOString();
    const updatedConfig: StorageAutoCleanupConfig = {
      ...config,
      lastRunAt: ranAt,
      lastRunFreedBytes: freedBytes,
      lastRunRemovedCount: removedCount,
    };
    saveAutoCleanupConfig(this.baseDir, updatedConfig);
    this.clearCache();
    const inventory = await this.getInventory({ refresh: true });
    return {
      ok: true,
      ranAt,
      freedBytes,
      removedCount,
      actionsExecuted,
      errors,
      config: updatedConfig,
      inventory,
    };
  }

  private async resolveRegisteredProjects(): Promise<RegisteredProjectInfo[]> {
    if (this.getRegisteredProjectsOption) {
      return await this.getRegisteredProjectsOption();
    }
    return readRegisteredProjectsFromStateDb(this.baseDir);
  }

  async getInventory(options: { refresh?: boolean } = {}): Promise<StorageInventoryResponse> {
    const refresh = options.refresh === true;
    const nowMs = this.now();
    if (
      !refresh &&
      this.cachedInventory !== null &&
      nowMs - this.cachedInventory.cachedAtMs < this.cacheTtlMs
    ) {
      return this.cachedInventory.response;
    }
    if (!refresh && this.inflightScan !== null) {
      return this.inflightScan;
    }

    const scanPromise = this.performScan()
      .then((response) => {
        this.cachedInventory = { response, cachedAtMs: this.now() };
        return response;
      })
      .finally(() => {
        if (this.inflightScan === scanPromise) {
          this.inflightScan = null;
        }
      });

    this.inflightScan = scanPromise;
    return scanPromise;
  }

  async clean(request: StorageCleanRequest = {}): Promise<StorageCleanResponse> {
    // Ensure we have up-to-date category & child target maps before executing clean.
    if (this.cachedInventory === null) {
      await this.getInventory({ refresh: true });
    }

    const requestedTargetIds = Array.isArray(request.targetIds)
      ? request.targetIds.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        )
      : [];
    const requestedActions = Array.isArray(request.actions)
      ? request.actions.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
      : [];

    let freedBytes = 0;
    let removedCount = 0;
    const errors: string[] = [];
    const executedCategories = new Set<string>();
    const executedActions = new Set<string>();
    let compactDbRan = false;

    const runCompactDb = async (): Promise<void> => {
      if (compactDbRan) return;
      compactDbRan = true;
      let ranAny = false;
      if (this.memoryStore) {
        ranAny = true;
        try {
          const result = await this.memoryStore.compact();
          freedBytes += result.freedBytes;
          removedCount += result.purgedTombstones + result.trimmedRecallSnapshots;
        } catch (err) {
          errors.push(`compact-db 失败: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const stateWal = await checkpointStateV2Database(this.baseDir);
      if (stateWal.found) {
        ranAny = true;
        freedBytes += stateWal.freedBytes;
        errors.push(...stateWal.errors);
      }
      if (!ranAny) {
        errors.push("memoryStore 未挂载且未发现 statev2.sqlite，无法执行 compact-db 维护。");
      }
    };

    const removeEntrySafely = async (
      targetPath: string,
      allowedRoot: string,
      options: {
        scope: StorageScope;
        allowLegacyRoot?: boolean;
        requireCleanGitWorktree?: boolean;
        allowEqualRoot?: boolean;
      },
    ): Promise<void> => {
      const allowLegacyRoot = options.allowLegacyRoot === true;
      if (options.scope === "agent") {
        if (isProtectedAgentPath(targetPath, allowedRoot)) {
          errors.push(`已拒绝删除受保护 Agent 路径：${targetPath}`);
          return;
        }
        const inside = await isStrictlyInsideDirAsync(targetPath, allowedRoot);
        if (!inside) {
          errors.push(`路径越界或符号链接逃逸，已拒绝删除：${targetPath}`);
          return;
        }
      } else if (options.scope === "project") {
        const inside = options.allowEqualRoot
          ? await isEqualOrInsideDirAsync(targetPath, allowedRoot)
          : await isStrictlyInsideDirAsync(targetPath, allowedRoot);
        if (
          !inside ||
          normalizePathKey(targetPath) === normalizePathKey(this.baseDir) ||
          normalizePathKey(targetPath) === normalizePathKey(this.electronUserDataDir)
        ) {
          errors.push(`项目资产路径校验失败，已拒绝删除：${targetPath}`);
          return;
        }
        if (options.requireCleanGitWorktree) {
          const dirty = await isGitWorktreeDirty(targetPath);
          if (dirty) {
            errors.push(`工作树「${basename(targetPath)}」存在未提交的本地改动，已拒绝清理。`);
            return;
          }
        }
      } else if (!allowLegacyRoot) {
        if (isProtectedPathInsideAppData(targetPath, this.baseDir, this.electronUserDataDir)) {
          errors.push(`已拒绝删除受保护路径：${targetPath}`);
          return;
        }
        const inside = await isStrictlyInsideDirAsync(targetPath, allowedRoot);
        if (!inside) {
          errors.push(`路径越界或符号链接逃逸，已拒绝删除：${targetPath}`);
          return;
        }
        if (options.requireCleanGitWorktree) {
          const dirty = await isGitWorktreeDirty(targetPath);
          if (dirty) {
            errors.push(`工作树「${basename(targetPath)}」存在未提交的本地改动，已拒绝清理。`);
            return;
          }
        }
      } else {
        const insideOrEqual = await isEqualOrInsideDirAsync(targetPath, allowedRoot);
        if (
          !insideOrEqual ||
          normalizePathKey(targetPath) === normalizePathKey(this.baseDir) ||
          normalizePathKey(targetPath) === normalizePathKey(this.electronUserDataDir)
        ) {
          errors.push(`路径校验失败，已拒绝删除：${targetPath}`);
          return;
        }
      }

      let st;
      try {
        st = await lstat(targetPath);
      } catch {
        return;
      }
      if (st.isSymbolicLink()) {
        errors.push(`跳过符号链接路径：${targetPath}`);
        return;
      }
      const stats = st.isDirectory()
        ? await measureTreeAsync(targetPath, new Set())
        : { bytes: st.size, fileCount: 1 };
      try {
        await rm(targetPath, { recursive: true, force: true });
        freedBytes += stats.bytes;
        removedCount += Math.max(1, stats.fileCount);
      } catch (err) {
        errors.push(`${basename(targetPath)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    const cleanCategorySpec = async (spec: CategoryCleanSpec): Promise<void> => {
      if (executedCategories.has(spec.id)) return;
      executedCategories.add(spec.id);

      if (spec.cleanAction === "compact-db") {
        await runCompactDb();
        return;
      }
      if (spec.tier === "protected" || !spec.cleanable) {
        errors.push(`受保护分类「${spec.id}」不可删除。`);
        return;
      }

      if (spec.id === "updates" && this.appUpdater) {
        try {
          const cleanupRes = await this.appUpdater.cleanupUpdateCache({
            maxNewerInstallers: 0,
            maxStaleTempAgeMs: 0,
          });
          freedBytes += cleanupRes.freedBytes;
          removedCount += cleanupRes.removedFiles.length;
          errors.push(...cleanupRes.errors);
        } catch (err) {
          errors.push(`updates 清理失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      const isLegacy = spec.cleanAction === "clean-legacy";
      for (const target of spec.cleanTargets) {
        let st;
        try {
          st = await lstat(target.path);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) {
          continue;
        }
        const safeOpts = {
          scope: spec.scope,
          allowLegacyRoot: isLegacy,
          ...(target.requireCleanGitWorktree ? { requireCleanGitWorktree: true } : {}),
        };
        if (st.isFile()) {
          await removeEntrySafely(target.path, target.rootDir, safeOpts);
          continue;
        }
        if (st.isDirectory()) {
          if (!target.preserveRootDir && isLegacy) {
            await removeEntrySafely(target.path, target.rootDir, {
              ...safeOpts,
              allowLegacyRoot: true,
            });
            continue;
          }
          let children: string[];
          try {
            children = await readdir(target.path);
          } catch {
            continue;
          }
          for (const childName of children) {
            await removeEntrySafely(join(target.path, childName), target.rootDir, safeOpts);
          }
        }
      }
    };

    // 1. Handle explicit targetIds (category IDs or drill-down child IDs)
    for (const rawId of requestedTargetIds) {
      const id = rawId.trim();
      const catSpec = this.lastCategorySpecs.get(id);
      if (catSpec) {
        await cleanCategorySpec(catSpec);
        continue;
      }
      const childDesc = this.lastChildTargets.get(id);
      if (childDesc) {
        if (childDesc.cleanAction === "compact-db") {
          await runCompactDb();
          continue;
        }
        if (childDesc.tier === "protected" || !childDesc.cleanable) {
          errors.push(`受保护项「${basename(childDesc.path)}」不可删除。`);
          continue;
        }
        await removeEntrySafely(childDesc.path, childDesc.rootDir, {
          scope: childDesc.scope,
          allowLegacyRoot: childDesc.cleanAction === "clean-legacy",
          ...(childDesc.requireCleanGitWorktree ? { requireCleanGitWorktree: true } : {}),
          ...(childDesc.allowEqualRoot ? { allowEqualRoot: true } : {}),
        });
        continue;
      }
      errors.push(`未找到匹配的存储目标 ID：${id}`);
    }

    // 2. Handle explicit actions (`clean-cache`, `clean-logs`, `compact-db`, etc.)
    for (const rawAction of requestedActions) {
      const action = rawAction.trim();
      if (executedActions.has(action)) continue;
      executedActions.add(action);

      if (action === "compact-db") {
        await runCompactDb();
        continue;
      }

      const matchingSpecs = [...this.lastCategorySpecs.values()].filter(
        (spec) => spec.cleanAction === action && spec.tier !== "protected" && spec.cleanable,
      );
      const matchingAgentOrProjectChildren =
        action === "clean-agent-cache"
          ? [...this.lastChildTargets.values()].filter(
              (child) =>
                child.cleanAction === action &&
                child.tier === "disposable" &&
                child.cleanable &&
                !executedCategories.has(child.id),
            )
          : [];
      if (matchingSpecs.length === 0 && matchingAgentOrProjectChildren.length === 0) {
        if (!SUPPORTED_CLEAN_ACTIONS.has(action)) {
          errors.push(`不支持的清理动作：${action}`);
        }
        continue;
      }
      for (const spec of matchingSpecs) {
        await cleanCategorySpec(spec);
      }
      for (const child of matchingAgentOrProjectChildren) {
        await removeEntrySafely(child.path, child.rootDir, {
          scope: child.scope,
          ...(child.requireCleanGitWorktree ? { requireCleanGitWorktree: true } : {}),
          ...(child.allowEqualRoot ? { allowEqualRoot: true } : {}),
        });
      }
    }

    this.clearCache();
    const inventory = await this.getInventory({ refresh: true });
    return {
      ok: true,
      freedBytes,
      removedCount,
      errors,
      inventory,
    };
  }

  private async performScan(): Promise<StorageInventoryResponse> {
    const startedAt = performance.now();
    const visitedInodes = new Set<string>();
    const categorySpecs = new Map<string, CategoryCleanSpec>();
    const childTargets = new Map<string, ChildTargetDescriptor>();

    interface BucketAccumulator {
      id: string;
      name: string;
      path: string;
      bytes: number;
      fileCount: number;
      tier: StorageSafetyTier;
      categoryId: string;
      cleanable: boolean;
      cleanAction?: StorageCleanAction;
      safetyNote?: string;
      children: StorageCategoryEntry[];
      cleanTargets: Array<{
        path: string;
        rootDir: string;
        preserveRootDir: boolean;
        requireCleanGitWorktree?: boolean;
      }>;
    }

    const buckets = new Map<string, BucketAccumulator>();
    const getOrCreateBucket = (init: {
      id: string;
      name: string;
      path: string;
      tier: StorageSafetyTier;
      categoryId: string;
      cleanable: boolean;
      cleanAction?: StorageCleanAction;
      safetyNote?: string;
    }): BucketAccumulator => {
      const existing = buckets.get(init.id);
      if (existing) return existing;
      const created: BucketAccumulator = {
        ...init,
        bytes: 0,
        fileCount: 0,
        children: [],
        cleanTargets: [],
      };
      buckets.set(init.id, created);
      return created;
    };

    const addEntryToBucket = (
      bucket: BucketAccumulator,
      entry: {
        name: string;
        path: string;
        bytes: number;
        fileCount: number;
        isDirectory: boolean;
        rootDir: string;
        preserveRootDir?: boolean;
        requireCleanGitWorktree?: boolean;
      },
    ): void => {
      bucket.bytes += entry.bytes;
      bucket.fileCount += entry.fileCount;
      const childId = `child:${bucket.id}:${stableShortHash(entry.path)}`;
      const childCleanable = bucket.tier !== "protected" && bucket.cleanable;
      const childNode: StorageCategoryEntry = {
        id: childId,
        name: entry.name,
        path: entry.path,
        bytes: entry.bytes,
        fileCount: entry.fileCount,
        tier: bucket.tier,
        categoryId: bucket.categoryId,
        cleanable: childCleanable,
        scope: "prismux",
        ...(bucket.cleanAction !== undefined ? { cleanAction: bucket.cleanAction } : {}),
        ...(bucket.safetyNote !== undefined ? { safetyNote: bucket.safetyNote } : {}),
      };
      bucket.children.push(childNode);
      childTargets.set(childId, {
        id: childId,
        path: entry.path,
        rootDir: entry.rootDir,
        tier: bucket.tier,
        cleanable: childCleanable,
        ...(bucket.cleanAction !== undefined ? { cleanAction: bucket.cleanAction } : {}),
        isDirectory: entry.isDirectory,
        scope: "prismux",
        ...(entry.requireCleanGitWorktree ? { requireCleanGitWorktree: true } : {}),
      });
      if (bucket.cleanable) {
        bucket.cleanTargets.push({
          path: entry.path,
          rootDir: entry.rootDir,
          preserveRootDir: entry.preserveRootDir ?? entry.isDirectory,
          ...(entry.requireCleanGitWorktree ? { requireCleanGitWorktree: true } : {}),
        });
      }
    };

    const expandDirChildrenIntoBucket = async (
      bucket: BucketAccumulator,
      dirPath: string,
      rootDir: string,
      preserveRootDir = true,
      requireCleanGitWorktree = false,
    ): Promise<ScannedStats> => {
      const directItems = await listDirectChildrenStats(dirPath, visitedInodes);
      let bytes = 0;
      let fileCount = 0;
      for (const item of directItems) {
        bytes += item.bytes;
        fileCount += item.fileCount;
        const childId = `child:${bucket.id}:${stableShortHash(item.path)}`;
        const childCleanable = bucket.tier !== "protected" && bucket.cleanable;
        bucket.children.push({
          id: childId,
          name: item.name,
          path: item.path,
          bytes: item.bytes,
          fileCount: item.fileCount,
          tier: bucket.tier,
          categoryId: bucket.categoryId,
          cleanable: childCleanable,
          scope: "prismux",
          ...(bucket.cleanAction !== undefined ? { cleanAction: bucket.cleanAction } : {}),
          ...(bucket.safetyNote !== undefined ? { safetyNote: bucket.safetyNote } : {}),
        });
        childTargets.set(childId, {
          id: childId,
          path: item.path,
          rootDir,
          tier: bucket.tier,
          cleanable: childCleanable,
          ...(bucket.cleanAction !== undefined ? { cleanAction: bucket.cleanAction } : {}),
          isDirectory: item.isDirectory,
          scope: "prismux",
          ...(requireCleanGitWorktree && item.isDirectory ? { requireCleanGitWorktree: true } : {}),
        });
      }
      bucket.bytes += bytes;
      bucket.fileCount += fileCount;
      if (bucket.cleanable) {
        bucket.cleanTargets.push({
          path: dirPath,
          rootDir,
          preserveRootDir,
          ...(requireCleanGitWorktree ? { requireCleanGitWorktree: true } : {}),
        });
      }
      return { bytes, fileCount };
    };

    const seenRootKeys = new Set<string>();
    const roots: StorageRootSummary[] = [];

    // ── Root 1: baseDir (~/.prismux) ────────────────────────────────────────
    seenRootKeys.add(normalizePathKey(this.baseDir));
    let baseExists = false;
    let baseBytes = 0;
    try {
      const baseStat = await lstat(this.baseDir);
      baseExists = baseStat.isDirectory();
    } catch {
      baseExists = false;
    }

    if (baseExists) {
      const topNames = await readdir(this.baseDir).catch(() => [] as string[]);

      const classifyBaseDirChild = async (
        parentDir: string,
        name: string,
        isInsideUserdata = false,
      ): Promise<number> => {
        const fullPath = join(parentDir, name);
        let st;
        try {
          st = await lstat(fullPath);
        } catch {
          return 0;
        }
        if (st.isSymbolicLink()) return 0;

        const lower = name.toLowerCase();

        // Special container subdirs (`data/`, `userdata/`): inspect 1 level deeper for accurate categorization.
        if (st.isDirectory() && !isInsideUserdata && (lower === "data" || lower === "userdata")) {
          const innerNames = await readdir(fullPath).catch(() => [] as string[]);
          let subtotal = 0;
          for (const inner of innerNames) {
            subtotal += await classifyBaseDirChild(fullPath, inner, true);
          }
          return subtotal;
        }

        // 1. Databases (protected, compact-db only)
        if (st.isFile() && DATABASE_FILE_RE.test(lower)) {
          const b = getOrCreateBucket({
            id: "databases",
            name: "核心数据库 (memory.db / statev2.sqlite)",
            path: dirname(fullPath),
            tier: "protected",
            categoryId: "databases",
            cleanable: true,
            cleanAction: "compact-db",
          });
          addEntryToBucket(b, {
            name,
            path: fullPath,
            bytes: st.size,
            fileCount: 1,
            isDirectory: false,
            rootDir: this.baseDir,
            preserveRootDir: true,
          });
          return st.size;
        }

        // 2. Logs & triage (disposable)
        if (
          (st.isDirectory() && (lower === "logs" || lower === "triage")) ||
          (st.isFile() && (lower.endsWith(".log") || lower.endsWith(".heapsnapshot")))
        ) {
          const b = getOrCreateBucket({
            id: "logs",
            name: "运行日志与终端日志",
            path: st.isDirectory() ? fullPath : join(this.baseDir, "logs"),
            tier: "disposable",
            categoryId: "logs",
            cleanable: true,
            cleanAction: "clean-logs",
          });
          if (st.isDirectory()) {
            const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
            return stats.bytes;
          }
          addEntryToBucket(b, {
            name,
            path: fullPath,
            bytes: st.size,
            fileCount: 1,
            isDirectory: false,
            rootDir: this.baseDir,
            preserveRootDir: false,
          });
          return st.size;
        }

        // 3. Updates downloads (disposable)
        if (st.isDirectory() && lower === "updates") {
          const b = getOrCreateBucket({
            id: "updates",
            name: "历史更新安装包与分卷缓存",
            path: fullPath,
            tier: "disposable",
            categoryId: "updates",
            cleanable: true,
            cleanAction: "clean-updates",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 4. General disposable caches inside baseDir (`cache/`, `caches/`, `tmp/`)
        if (st.isDirectory() && (lower === "cache" || lower === "caches" || lower === "tmp")) {
          const b = getOrCreateBucket({
            id: "base-cache",
            name: "数据目录临时缓存",
            path: fullPath,
            tier: "disposable",
            categoryId: "cache",
            cleanable: true,
            cleanAction: "clean-cache",
            safetyNote: "可随时重建的临时缓存，清理不影响会话数据",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 4b. WSL server runtime tree cache (`userdata/wsl-server-tree`)
        if (st.isDirectory() && lower === "wsl-server-tree") {
          const b = getOrCreateBucket({
            id: "wsl-cache",
            name: "WSL 服务端运行镜像缓存",
            path: fullPath,
            tier: "disposable",
            categoryId: "cache",
            cleanable: true,
            cleanAction: "clean-cache",
            safetyNote: "WSL 启动时可自动重建的运行树缓存",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 5. Legacy browser artifacts (managed session media)
        if (st.isDirectory() && lower === "browser-artifacts") {
          const b = getOrCreateBucket({
            id: "browser-artifacts",
            name: "浏览器历史截图与录屏产物",
            path: fullPath,
            tier: "managed",
            categoryId: "artifacts",
            cleanable: true,
            cleanAction: "clean-session-media",
            safetyNote: "浏览器自动化截图与录屏，清理后仅移除历史媒体文件，不影响对话与计划",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 5a. Legacy device screenshots inside baseDir (`device/screenshots/`)
        if (st.isDirectory() && lower === "device") {
          const deviceNames = await readdir(fullPath).catch(() => [] as string[]);
          let subtotal = 0;
          for (const subName of deviceNames) {
            const subPath = join(fullPath, subName);
            let subSt;
            try {
              subSt = await lstat(subPath);
            } catch {
              continue;
            }
            if (subSt.isSymbolicLink()) continue;
            if (subSt.isDirectory() && subName.toLowerCase() === "screenshots") {
              const shotBucket = getOrCreateBucket({
                id: "device-screenshots",
                name: "设备模拟器历史截图",
                path: subPath,
                tier: "managed",
                categoryId: "artifacts",
                cleanable: true,
                cleanAction: "clean-session-media",
                safetyNote: "模拟器历史截图缓存（清理后不影响模拟器镜像与配置）",
              });
              const stats = await expandDirChildrenIntoBucket(
                shotBucket,
                subPath,
                this.baseDir,
                true,
              );
              subtotal += stats.bytes;
            } else {
              const protBucket = getOrCreateBucket({
                id: "credentials-config",
                name: "凭据、插件与核心配置",
                path: this.baseDir,
                tier: "protected",
                categoryId: "credentials",
                cleanable: false,
              });
              const stats = subSt.isDirectory()
                ? await measureTreeAsync(subPath, visitedInodes, 1)
                : { bytes: subSt.size, fileCount: 1 };
              addEntryToBucket(protBucket, {
                name: `device/${subName}`,
                path: subPath,
                bytes: stats.bytes,
                fileCount: stats.fileCount,
                isDirectory: subSt.isDirectory(),
                rootDir: this.baseDir,
                preserveRootDir: true,
              });
              subtotal += stats.bytes;
            }
          }
          return subtotal;
        }

        // 5b. Session artifacts inside prismux home (`artifacts/`): split cleanly into media vs plan docs
        if (st.isDirectory() && lower === "artifacts") {
          const getHomeMediaBucket = () =>
            getOrCreateBucket({
              id: "session-media-home",
              name: "会话录屏、截图与拉取文件 (~/.prismux/artifacts 媒体)",
              path: fullPath,
              tier: "managed",
              categoryId: "artifacts",
              cleanable: true,
              cleanAction: "clean-session-media",
              safetyNote: "浏览器/模拟器录屏、截图与设备拉取文件（清理不影响实施计划与变更回顾）",
            });
          const getHomeDocBucket = () =>
            getOrCreateBucket({
              id: "plan-artifacts",
              name: "Plan 与变更回顾 (~/.prismux/artifacts 文档)",
              path: fullPath,
              tier: "managed",
              categoryId: "artifacts",
              cleanable: true,
              cleanAction: "clean-artifacts",
              safetyNote: "会话生成的实施计划（Plan）与变更回顾（Walkthrough）归档文件",
            });

          let totalArtBytes = 0;
          const inspectHomeArtifactDir = async (
            dir: string,
            labelPrefix: string,
            depth: number,
          ): Promise<void> => {
            const directItems = await listDirectChildrenStats(dir, visitedInodes);
            for (const item of directItems) {
              if (item.isDirectory && SESSION_MEDIA_SUBDIR_NAMES.has(item.name.toLowerCase())) {
                if (item.bytes > 0) {
                  const typeLabel =
                    SESSION_MEDIA_SUBDIR_LABELS[item.name.toLowerCase()] ?? item.name;
                  addEntryToBucket(getHomeMediaBucket(), {
                    name: labelPrefix ? `${labelPrefix} / ${typeLabel}` : typeLabel,
                    path: item.path,
                    bytes: item.bytes,
                    fileCount: item.fileCount,
                    isDirectory: true,
                    rootDir: this.baseDir,
                    preserveRootDir: true,
                  });
                  totalArtBytes += item.bytes;
                }
                continue;
              }
              if (
                item.isDirectory &&
                depth < 2 &&
                item.name.toLowerCase() !== "plans" &&
                item.name.toLowerCase() !== "walkthroughs"
              ) {
                const subEntries = await readdir(item.path).catch(() => [] as string[]);
                const hasMediaDescendant = subEntries.some((sub) =>
                  SESSION_MEDIA_SUBDIR_NAMES.has(sub.toLowerCase()),
                );
                if (hasMediaDescendant || depth === 0) {
                  await inspectHomeArtifactDir(
                    item.path,
                    labelPrefix ? `${labelPrefix}/${item.name}` : item.name,
                    depth + 1,
                  );
                  continue;
                }
              }
              if (item.bytes > 0) {
                addEntryToBucket(getHomeDocBucket(), {
                  name: labelPrefix ? `${labelPrefix}/${item.name}` : item.name,
                  path: item.path,
                  bytes: item.bytes,
                  fileCount: item.fileCount,
                  isDirectory: item.isDirectory,
                  rootDir: this.baseDir,
                  preserveRootDir: item.isDirectory,
                });
                totalArtBytes += item.bytes;
              }
            }
          };

          await inspectHomeArtifactDir(fullPath, "", 0);
          return totalArtBytes;
        }

        // 5c. Session checkpoints cache (`checkpoints/`)
        if (st.isDirectory() && lower === "checkpoints") {
          const b = getOrCreateBucket({
            id: "checkpoints",
            name: "会话历史快照缓存",
            path: fullPath,
            tier: "managed",
            categoryId: "artifacts",
            cleanable: true,
            cleanAction: "clean-artifacts",
            safetyNote: "会话回溯检查点文件，清理后不影响当前代码与对话正文",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 6. Git worktrees (managed, refuses dirty worktrees)
        if (st.isDirectory() && lower === "worktrees") {
          const b = getOrCreateBucket({
            id: "worktrees",
            name: "Git Worktrees 隔离工作树",
            path: fullPath,
            tier: "managed",
            categoryId: "worktrees",
            cleanable: true,
            cleanAction: "clean-worktrees",
            safetyNote: "隔离工作树目录（含未提交改动的工作树会被安全拦截）",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true, true);
          return stats.bytes;
        }

        // 7. Wallpapers (managed)
        if (st.isDirectory() && lower === "wallpapers") {
          const b = getOrCreateBucket({
            id: "wallpapers",
            name: "本地导入壁纸与场景资源",
            path: fullPath,
            tier: "managed",
            categoryId: "wallpapers",
            cleanable: true,
            cleanAction: "clean-wallpapers",
            safetyNote: "导入的动态/静态壁纸与背景素材",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 8a. Local managed toolchains (`tools/`, `device-toolchain/`)
        if (st.isDirectory() && (lower === "tools" || lower === "device-toolchain")) {
          const b = getOrCreateBucket({
            id: "local-tools",
            name: "本地工具链与内置浏览器",
            path: fullPath,
            tier: "managed",
            categoryId: "tools",
            cleanable: true,
            cleanAction: "clean-tools",
            safetyNote: "内置 Headless Chrome、模拟器工具链等，清理后可按需重新一键下载",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 8b. Plugin runtime data (`plugin-data/`)
        if (st.isDirectory() && lower === "plugin-data") {
          const b = getOrCreateBucket({
            id: "plugin-data",
            name: "插件本地运行数据",
            path: fullPath,
            tier: "managed",
            categoryId: "plugin-data",
            cleanable: true,
            cleanAction: "clean-plugin-data",
            safetyNote: "插件产生的缓存与本地索引（不影响插件配置与凭据）",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 8c. Thread attachments (`attachments/`)
        if (st.isDirectory() && lower === "attachments") {
          const b = getOrCreateBucket({
            id: "attachments",
            name: "会话图片与附件缓存",
            path: fullPath,
            tier: "managed",
            categoryId: "attachments",
            cleanable: true,
            cleanAction: "clean-attachments",
            safetyNote: "对话中上传或粘贴的图片附件，支持下钻按条目清理",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 8d. Local AI model weights (`models/`)
        if (st.isDirectory() && lower === "models") {
          const b = getOrCreateBucket({
            id: "local-models",
            name: "本地 AI 模型权重",
            path: fullPath,
            tier: "managed",
            categoryId: "models",
            cleanable: true,
            cleanAction: "clean-models",
            safetyNote: "本地翻译/嵌入模型权重，清理后再次使用时将重新下载",
          });
          const stats = await expandDirChildrenIntoBucket(b, fullPath, this.baseDir, true);
          return stats.bytes;
        }

        // 9. Credentials, secrets, configs, plugins, chief-workspace & any unknown user files (protected)
        const b = getOrCreateBucket({
          id: "credentials-config",
          name: "凭据、插件与核心配置",
          path: this.baseDir,
          tier: "protected",
          categoryId: "credentials",
          cleanable: false,
        });
        const stats = st.isDirectory()
          ? await measureTreeAsync(fullPath, visitedInodes, 1)
          : { bytes: st.size, fileCount: 1 };
        addEntryToBucket(b, {
          name,
          path: fullPath,
          bytes: stats.bytes,
          fileCount: stats.fileCount,
          isDirectory: st.isDirectory(),
          rootDir: this.baseDir,
          preserveRootDir: true,
        });
        return stats.bytes;
      };

      for (const name of topNames) {
        baseBytes += await classifyBaseDirChild(this.baseDir, name, false);
      }
    }

    roots.push({
      id: "baseDir",
      label: "Prismux 数据根目录",
      path: this.baseDir,
      bytes: baseBytes,
      exists: baseExists,
    });

    // ── Root 2: electronUserData (%APPDATA%\prismux) ────────────────────────
    const electronKey = normalizePathKey(this.electronUserDataDir);
    let electronExists = false;
    let electronBytes = 0;
    if (!seenRootKeys.has(electronKey)) {
      seenRootKeys.add(electronKey);
      try {
        const st = await lstat(this.electronUserDataDir);
        electronExists = st.isDirectory();
      } catch {
        electronExists = false;
      }
      if (electronExists) {
        const topNames = await readdir(this.electronUserDataDir).catch(() => [] as string[]);
        for (const name of topNames) {
          const fullPath = join(this.electronUserDataDir, name);
          let st;
          try {
            st = await lstat(fullPath);
          } catch {
            continue;
          }
          if (st.isSymbolicLink()) continue;
          const lower = name.toLowerCase();

          if (st.isDirectory() && ELECTRON_DISPOSABLE_CACHE_NAMES.has(lower)) {
            const b = getOrCreateBucket({
              id: "electron-cache",
              name: "桌面端 Chromium 与着色器缓存",
              path: this.electronUserDataDir,
              tier: "disposable",
              categoryId: "cache",
              cleanable: true,
              cleanAction: "clean-cache",
            });
            const stats = await measureTreeAsync(fullPath, visitedInodes, 1);
            addEntryToBucket(b, {
              name,
              path: fullPath,
              bytes: stats.bytes,
              fileCount: stats.fileCount,
              isDirectory: true,
              rootDir: this.electronUserDataDir,
              preserveRootDir: true,
            });
            electronBytes += stats.bytes;
          } else {
            const b = getOrCreateBucket({
              id: "electron-userdata",
              name: "桌面端会话状态与本地配置",
              path: this.electronUserDataDir,
              tier: "protected",
              categoryId: "userdata",
              cleanable: false,
            });
            const stats = st.isDirectory()
              ? await measureTreeAsync(fullPath, visitedInodes, 1)
              : { bytes: st.size, fileCount: 1 };
            addEntryToBucket(b, {
              name,
              path: fullPath,
              bytes: stats.bytes,
              fileCount: stats.fileCount,
              isDirectory: st.isDirectory(),
              rootDir: this.electronUserDataDir,
              preserveRootDir: true,
            });
            electronBytes += stats.bytes;
          }
        }
      }
    }
    roots.push({
      id: "electronUserData",
      label: "桌面端浏览器缓存与配置",
      path: this.electronUserDataDir,
      bytes: electronBytes,
      exists: electronExists,
    });

    // ── Root 3: updaterLocalCache (%LOCALAPPDATA%\prismux-updater) ──────────
    const updaterKey = normalizePathKey(this.updaterLocalCacheDir);
    let updaterExists = false;
    let updaterBytes = 0;
    if (!seenRootKeys.has(updaterKey)) {
      seenRootKeys.add(updaterKey);
      try {
        const st = await lstat(this.updaterLocalCacheDir);
        updaterExists = st.isDirectory();
      } catch {
        updaterExists = false;
      }
      if (updaterExists) {
        const b = getOrCreateBucket({
          id: "updater-local-cache",
          name: "更新器本地暂存包",
          path: this.updaterLocalCacheDir,
          tier: "disposable",
          categoryId: "updates",
          cleanable: true,
          cleanAction: "clean-updates",
        });
        const stats = await expandDirChildrenIntoBucket(
          b,
          this.updaterLocalCacheDir,
          this.updaterLocalCacheDir,
          true,
        );
        updaterBytes = stats.bytes;
      }
    }
    roots.push({
      id: "updaterLocalCache",
      label: "更新器本地下载缓存",
      path: this.updaterLocalCacheDir,
      bytes: updaterBytes,
      exists: updaterExists,
    });

    // ── Root 4: tempCache (%TEMP%\prismux & %TEMP%\prismux-factory-worktrees)
    let tempExists = false;
    let tempBytes = 0;
    const primaryTempPath = this.tempCacheDirs[0] ?? join(tmpdir(), BRAND.appSlug);
    for (const dir of this.tempCacheDirs) {
      const key = normalizePathKey(dir);
      if (seenRootKeys.has(key)) continue;
      seenRootKeys.add(key);
      let dirExists = false;
      try {
        const st = await lstat(dir);
        dirExists = st.isDirectory();
      } catch {
        dirExists = false;
      }
      if (!dirExists) continue;
      tempExists = true;
      const b = getOrCreateBucket({
        id: "temp-cache",
        name: "系统临时目录与工场残留工作树",
        path: primaryTempPath,
        tier: "disposable",
        categoryId: "cache",
        cleanable: true,
        cleanAction: "clean-cache",
      });
      const stats = await expandDirChildrenIntoBucket(b, dir, dir, true);
      tempBytes += stats.bytes;
    }
    roots.push({
      id: "tempCache",
      label: "临时缓存与工场残留目录",
      path: primaryTempPath,
      bytes: tempBytes,
      exists: tempExists,
    });

    // ── Root 5: Optional legacy ~/.t3 existence check ───────────────────────
    let legacyExists = false;
    let legacyBytes = 0;
    const legacyPathDisplay = this.legacyT3Dir ?? join(homedir(), ".t3");
    if (this.legacyT3Dir !== null) {
      const legacyKey = normalizePathKey(this.legacyT3Dir);
      if (!seenRootKeys.has(legacyKey)) {
        seenRootKeys.add(legacyKey);
        try {
          const st = await lstat(this.legacyT3Dir);
          legacyExists = st.isDirectory();
        } catch {
          legacyExists = false;
        }
        if (legacyExists) {
          const b = getOrCreateBucket({
            id: "legacy-t3",
            name: "历史 ~/.t3 遗留数据目录",
            path: this.legacyT3Dir,
            tier: "managed",
            categoryId: "legacy",
            cleanable: true,
            cleanAction: "clean-legacy",
          });
          const stats = await expandDirChildrenIntoBucket(
            b,
            this.legacyT3Dir,
            this.legacyT3Dir,
            false,
          );
          legacyBytes = stats.bytes;
        }
      }
    }
    roots.push({
      id: "legacyT3",
      label: "历史 ~/.t3 遗留目录",
      path: legacyPathDisplay,
      bytes: legacyBytes,
      exists: legacyExists,
    });

    // Finalize categories sorted descending by bytes, children capped at top 25
    const categories: StorageCategoryEntry[] = [];
    let totalBytes = 0;
    let reclaimableDisposableBytes = 0;
    let reclaimableManagedBytes = 0;
    let protectedBytes = 0;

    for (const bucket of buckets.values()) {
      bucket.children.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
      const topChildren = bucket.children.slice(0, MAX_CHILDREN_PER_CATEGORY);

      categories.push({
        id: bucket.id,
        name: bucket.name,
        path: bucket.path,
        bytes: bucket.bytes,
        fileCount: bucket.fileCount,
        tier: bucket.tier,
        categoryId: bucket.categoryId,
        cleanable: bucket.cleanable,
        scope: "prismux",
        ...(bucket.cleanAction !== undefined ? { cleanAction: bucket.cleanAction } : {}),
        ...(bucket.safetyNote !== undefined ? { safetyNote: bucket.safetyNote } : {}),
        ...(topChildren.length > 0 ? { children: topChildren } : {}),
      });

      categorySpecs.set(bucket.id, {
        id: bucket.id,
        tier: bucket.tier,
        cleanable: bucket.cleanable,
        scope: "prismux",
        ...(bucket.cleanAction !== undefined ? { cleanAction: bucket.cleanAction } : {}),
        cleanTargets: bucket.cleanTargets,
      });

      totalBytes += bucket.bytes;
      if (bucket.tier === "disposable") {
        reclaimableDisposableBytes += bucket.bytes;
      } else if (bucket.tier === "managed") {
        reclaimableManagedBytes += bucket.bytes;
      } else {
        protectedBytes += bucket.bytes;
      }
    }

    categories.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));

    // ── Scope 2: Third-party Agent C-drive artifacts (6 Agents) ──────────────
    const agentCategories: StorageCategoryEntry[] = [];
    let agentTotalBytes = 0;
    const nowMs = this.now();
    const agentSpecs = defaultAgentSpecs(this.agentHomesOption);

    for (const spec of agentSpecs) {
      const agentChildren: StorageCategoryEntry[] = [];
      let agentBytes = 0;
      let agentFiles = 0;
      let primaryPath = spec.roots[0] ?? "";

      for (const rootDir of spec.roots) {
        let rootStat;
        try {
          rootStat = await lstat(rootDir);
        } catch {
          continue;
        }
        if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;
        if (!primaryPath) primaryPath = rootDir;

        const isConfigOnlyRoot =
          spec.key === "opencode" &&
          rootDir.toLowerCase().includes(`${join(".config", "opencode").toLowerCase()}`);

        if (spec.key === "antigravity") {
          // Antigravity brain/<conversationId>/
          const convNames = await readdir(rootDir).catch(() => [] as string[]);
          const brainDisposableLogs: StorageCategoryEntry[] = [];
          let brainLogsBytes = 0;
          let brainLogsFiles = 0;
          const brainLogCleanTargets: CategoryCleanSpec["cleanTargets"] = [];

          for (const convName of convNames) {
            const convPath = join(rootDir, convName);
            let convStat;
            try {
              convStat = await lstat(convPath);
            } catch {
              continue;
            }
            if (convStat.isSymbolicLink() || !convStat.isDirectory()) continue;

            // Check `.system_generated/logs` & `scratch` inside conversation dir
            for (const subRel of [join(".system_generated", "logs"), "scratch"]) {
              const subPath = join(convPath, subRel);
              const subStats = await measureTreeAsync(subPath, new Set());
              if (subStats.bytes > 0) {
                const subChildId = `child:agent:antigravity:logs:${stableShortHash(subPath)}`;
                brainLogsBytes += subStats.bytes;
                brainLogsFiles += subStats.fileCount;
                brainDisposableLogs.push({
                  id: subChildId,
                  name: `${convName}/${subRel.replaceAll("\\", "/")}`,
                  path: subPath,
                  bytes: subStats.bytes,
                  fileCount: subStats.fileCount,
                  tier: "disposable",
                  categoryId: "agent-logs",
                  cleanable: true,
                  cleanAction: "clean-agent-cache",
                  scope: "agent",
                  safetyNote: "Antigravity 会话日志或临时暂存（安全可清理）",
                });
                childTargets.set(subChildId, {
                  id: subChildId,
                  path: subPath,
                  rootDir,
                  tier: "disposable",
                  cleanable: true,
                  cleanAction: "clean-agent-cache",
                  isDirectory: true,
                  scope: "agent",
                });
                brainLogCleanTargets.push({ path: subPath, rootDir, preserveRootDir: false });
              }
            }

            const convStats = await measureTreeAsync(convPath, visitedInodes);
            if (convStats.bytes <= 0) continue;
            const isRecentActive = nowMs - convStat.mtimeMs < ACTIVE_BRAIN_PROTECT_MS;
            const convId = `child:${spec.id}:conv:${stableShortHash(convPath)}`;
            agentBytes += convStats.bytes;
            agentFiles += convStats.fileCount;
            agentChildren.push({
              id: convId,
              name: isRecentActive ? `${convName} (活跃保护)` : convName,
              path: convPath,
              bytes: convStats.bytes,
              fileCount: convStats.fileCount,
              tier: isRecentActive ? "protected" : "managed",
              categoryId: "agent-brain",
              cleanable: !isRecentActive,
              ...(!isRecentActive ? { cleanAction: "clean-agent-managed" as const } : {}),
              scope: "agent",
              safetyNote: isRecentActive
                ? "近 6 小时活跃会话目录，自动受保护以防影响当前任务"
                : "历史 Antigravity 会话脑图与媒体附件（需二次确认清理）",
            });
            childTargets.set(convId, {
              id: convId,
              path: convPath,
              rootDir,
              tier: isRecentActive ? "protected" : "managed",
              cleanable: !isRecentActive,
              ...(!isRecentActive ? { cleanAction: "clean-agent-managed" as const } : {}),
              isDirectory: true,
              scope: "agent",
            });
          }

          if (brainLogsBytes > 0) {
            const logsGroupId = "agent:antigravity:disposable-logs";
            brainDisposableLogs.sort((a, b) => b.bytes - a.bytes);
            agentChildren.push({
              id: logsGroupId,
              name: ".system_generated/logs & scratch",
              path: rootDir,
              bytes: brainLogsBytes,
              fileCount: brainLogsFiles,
              tier: "disposable",
              categoryId: "agent-logs",
              cleanable: true,
              cleanAction: "clean-agent-cache",
              scope: "agent",
              safetyNote: "Antigravity 自动生成的运行日志与临时暂存，安全可一键清理",
              children: brainDisposableLogs.slice(0, MAX_CHILDREN_PER_CATEGORY),
            });
            categorySpecs.set(logsGroupId, {
              id: logsGroupId,
              tier: "disposable",
              cleanable: true,
              cleanAction: "clean-agent-cache",
              scope: "agent",
              cleanTargets: brainLogCleanTargets,
            });
          }
          continue;
        }

        const directItems = await listDirectChildrenStats(rootDir, visitedInodes);
        for (const item of directItems) {
          // For Pi (`~/.pi/agent/`), descend 1 level so `agent/sessions` is cleanable while `agent/auth.json` & `agent/skills` stay protected.
          if (spec.key === "pi" && item.isDirectory && item.name.toLowerCase() === "agent") {
            const piSubItems = await listDirectChildrenStats(item.path, new Set());
            for (const sub of piSubItems) {
              const cls = classifyAgentTopLevelEntry(
                spec.key,
                sub.name,
                sub.path,
                rootDir,
                isConfigOnlyRoot,
              );
              const subId = `child:${spec.id}:${stableShortHash(sub.path)}`;
              agentBytes += sub.bytes;
              agentFiles += sub.fileCount;
              agentChildren.push({
                id: subId,
                name: `agent/${sub.name}`,
                path: sub.path,
                bytes: sub.bytes,
                fileCount: sub.fileCount,
                tier: cls.tier,
                categoryId: `agent-${spec.key}`,
                cleanable: cls.cleanable,
                ...(cls.cleanAction !== undefined ? { cleanAction: cls.cleanAction } : {}),
                scope: "agent",
                safetyNote: cls.safetyNote,
              });
              childTargets.set(subId, {
                id: subId,
                path: sub.path,
                rootDir,
                tier: cls.tier,
                cleanable: cls.cleanable,
                ...(cls.cleanAction !== undefined ? { cleanAction: cls.cleanAction } : {}),
                isDirectory: sub.isDirectory,
                scope: "agent",
              });
            }
            continue;
          }

          const cls = classifyAgentTopLevelEntry(
            spec.key,
            item.name,
            item.path,
            rootDir,
            isConfigOnlyRoot,
          );
          const childId = `child:${spec.id}:${stableShortHash(item.path)}`;
          agentBytes += item.bytes;
          agentFiles += item.fileCount;
          agentChildren.push({
            id: childId,
            name: isConfigOnlyRoot ? `config/${item.name}` : item.name,
            path: item.path,
            bytes: item.bytes,
            fileCount: item.fileCount,
            tier: cls.tier,
            categoryId: `agent-${spec.key}`,
            cleanable: cls.cleanable,
            ...(cls.cleanAction !== undefined ? { cleanAction: cls.cleanAction } : {}),
            scope: "agent",
            safetyNote: cls.safetyNote,
          });
          childTargets.set(childId, {
            id: childId,
            path: item.path,
            rootDir,
            tier: cls.tier,
            cleanable: cls.cleanable,
            ...(cls.cleanAction !== undefined ? { cleanAction: cls.cleanAction } : {}),
            isDirectory: item.isDirectory,
            scope: "agent",
          });
        }
      }

      if (agentBytes > 0 || agentChildren.length > 0) {
        agentChildren.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
        const hasCleanable = agentChildren.some((c) => c.cleanable && c.tier !== "protected");
        const hasDisposableOnly =
          hasCleanable && agentChildren.every((c) => c.tier === "disposable");
        agentCategories.push({
          id: spec.id,
          name: spec.name,
          path: primaryPath,
          bytes: agentBytes,
          fileCount: agentFiles,
          tier: hasDisposableOnly ? "disposable" : hasCleanable ? "managed" : "protected",
          categoryId: `agent-${spec.key}`,
          cleanable: false,
          scope: "agent",
          safetyNote: "请点击下钻查看此 Agent 的各子目录，凭据、配置与 Skill 已硬编码只读保护",
          children: agentChildren.slice(0, MAX_CHILDREN_PER_CATEGORY),
        });
        agentTotalBytes += agentBytes;
      }
    }
    agentCategories.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));

    // ── Scope 3: Registered Projects Assets across all drives ────────────────
    const projectCategories: StorageCategoryEntry[] = [];
    let projectTotalBytes = 0;
    const registeredProjects = await this.resolveRegisteredProjects();
    const locationSettings = readStorageLocationSettings(this.baseDir);
    const threadRetention = readThreadRetentionFromStateDb(this.baseDir);

    for (const proj of registeredProjects) {
      const repoSlug = basename(proj.workspaceRoot);
      const parentDir = dirname(proj.workspaceRoot);
      const projChildren: StorageCategoryEntry[] = [];
      let projBytes = 0;
      let projFiles = 0;
      const seenAssetDirs = new Set<string>();

      const addWorktreeGroup = async (dirPath: string, label: string): Promise<void> => {
        const normKey = normalizePathKey(dirPath);
        if (seenAssetDirs.has(normKey)) return;
        seenAssetDirs.add(normKey);
        let st;
        try {
          st = await lstat(dirPath);
        } catch {
          return;
        }
        if (st.isSymbolicLink() || !st.isDirectory()) return;
        const items = await listDirectChildrenStats(dirPath, new Set());
        if (items.length === 0) return;

        let groupBytes = 0;
        let groupFiles = 0;
        const groupChildren: StorageCategoryEntry[] = [];
        for (const item of items) {
          groupBytes += item.bytes;
          groupFiles += item.fileCount;
          const wtChildId = `child:project:wt:${stableShortHash(item.path)}`;
          groupChildren.push({
            id: wtChildId,
            name: item.name,
            path: item.path,
            bytes: item.bytes,
            fileCount: item.fileCount,
            tier: "managed",
            categoryId: "project-worktrees",
            cleanable: true,
            cleanAction: "clean-project-assets",
            scope: "project",
            safetyNote: "隔离 Git 工作树（清理前自动检查 git status，存在未提交改动时拒绝删除）",
          });
          childTargets.set(wtChildId, {
            id: wtChildId,
            path: item.path,
            rootDir: dirPath,
            tier: "managed",
            cleanable: true,
            cleanAction: "clean-project-assets",
            isDirectory: item.isDirectory,
            scope: "project",
            requireCleanGitWorktree: true,
          });
        }
        if (groupBytes <= 0) return;
        groupChildren.sort((a, b) => b.bytes - a.bytes);
        const groupId = `project:wt:${stableShortHash(dirPath)}`;
        projBytes += groupBytes;
        projFiles += groupFiles;
        projChildren.push({
          id: groupId,
          name: label,
          path: dirPath,
          bytes: groupBytes,
          fileCount: groupFiles,
          tier: "managed",
          categoryId: "project-worktrees",
          cleanable: true,
          cleanAction: "clean-project-assets",
          scope: "project",
          safetyNote: "项目隔离工作树目录（含未提交改动的工作树会被安全跳过）",
          children: groupChildren.slice(0, MAX_CHILDREN_PER_CATEGORY),
        });
        categorySpecs.set(groupId, {
          id: groupId,
          tier: "managed",
          cleanable: true,
          cleanAction: "clean-project-assets",
          scope: "project",
          cleanTargets: [
            {
              path: dirPath,
              rootDir: dirPath,
              preserveRootDir: true,
              requireCleanGitWorktree: true,
            },
          ],
        });
      };

      const addArtifactGroup = async (
        dirPath: string,
        docLabel: string,
        mediaLabel: string,
      ): Promise<void> => {
        const normKey = normalizePathKey(dirPath);
        if (seenAssetDirs.has(normKey)) return;
        seenAssetDirs.add(normKey);
        let st;
        try {
          st = await lstat(dirPath);
        } catch {
          return;
        }
        if (st.isSymbolicLink() || !st.isDirectory()) return;
        const threadItems = await listDirectChildrenStats(dirPath, new Set());
        if (threadItems.length === 0) return;

        let docBytes = 0;
        let docFiles = 0;
        const docChildren: StorageCategoryEntry[] = [];
        const docCleanTargets: CategoryCleanSpec["cleanTargets"] = [];

        let mediaBytes = 0;
        let mediaFiles = 0;
        const mediaChildren: StorageCategoryEntry[] = [];
        const mediaCleanTargets: CategoryCleanSpec["cleanTargets"] = [];

        for (const item of threadItems) {
          const isArchivedOrDeleted =
            threadRetention.available &&
            (threadRetention.deletedThreadIds.has(item.name) ||
              threadRetention.archivedThreadAtMs.has(item.name));
          const threadDisplay = isArchivedOrDeleted ? `${item.name} (已归档)` : item.name;

          if (!item.isDirectory) {
            if (item.bytes <= 0) continue;
            docBytes += item.bytes;
            docFiles += item.fileCount;
            const artChildId = `child:project:art:${stableShortHash(item.path)}`;
            docChildren.push({
              id: artChildId,
              name: threadDisplay,
              path: item.path,
              bytes: item.bytes,
              fileCount: item.fileCount,
              tier: "managed",
              categoryId: "project-artifacts",
              cleanable: true,
              cleanAction: "clean-project-assets",
              scope: "project",
              safetyNote: "会话产物文件",
            });
            childTargets.set(artChildId, {
              id: artChildId,
              path: item.path,
              rootDir: dirPath,
              tier: "managed",
              cleanable: true,
              cleanAction: "clean-project-assets",
              isDirectory: false,
              scope: "project",
            });
            docCleanTargets.push({ path: item.path, rootDir: dirPath, preserveRootDir: false });
            continue;
          }

          // Inspect inside `<threadId>/` to cleanly partition media subdirs vs plan/walkthrough docs (zero double-counting).
          const subItems = await listDirectChildrenStats(item.path, new Set());
          const threadMediaSubItems = subItems.filter(
            (sub) => sub.isDirectory && SESSION_MEDIA_SUBDIR_NAMES.has(sub.name.toLowerCase()),
          );
          const threadDocSubItems = subItems.filter(
            (sub) => !(sub.isDirectory && SESSION_MEDIA_SUBDIR_NAMES.has(sub.name.toLowerCase())),
          );

          for (const mediaSub of threadMediaSubItems) {
            if (mediaSub.bytes <= 0) continue;
            const typeLabel =
              SESSION_MEDIA_SUBDIR_LABELS[mediaSub.name.toLowerCase()] ?? mediaSub.name;
            const mediaChildId = `child:project:media:${stableShortHash(mediaSub.path)}`;
            mediaBytes += mediaSub.bytes;
            mediaFiles += mediaSub.fileCount;
            mediaChildren.push({
              id: mediaChildId,
              name: `${threadDisplay} / ${typeLabel} (${mediaSub.name})`,
              path: mediaSub.path,
              bytes: mediaSub.bytes,
              fileCount: mediaSub.fileCount,
              tier: "managed",
              categoryId: "project-media",
              cleanable: true,
              cleanAction: "clean-session-media",
              scope: "project",
              safetyNote: "浏览器或模拟器产生的录屏、截图及设备拉取文件（可安全清理，不影响 Plan）",
            });
            childTargets.set(mediaChildId, {
              id: mediaChildId,
              path: mediaSub.path,
              rootDir: dirPath,
              tier: "managed",
              cleanable: true,
              cleanAction: "clean-session-media",
              isDirectory: true,
              scope: "project",
            });
            mediaCleanTargets.push({
              path: mediaSub.path,
              rootDir: dirPath,
              preserveRootDir: true,
            });
          }

          const threadDocBytes = threadDocSubItems.reduce((sum, sub) => sum + sub.bytes, 0);
          const threadDocFiles = threadDocSubItems.reduce((sum, sub) => sum + sub.fileCount, 0);
          if (threadDocBytes > 0) {
            docBytes += threadDocBytes;
            docFiles += threadDocFiles;
            const hasMediaSiblings = threadMediaSubItems.some((sub) => sub.bytes > 0);
            if (!hasMediaSiblings) {
              const artChildId = `child:project:art:${stableShortHash(item.path)}`;
              docChildren.push({
                id: artChildId,
                name: threadDisplay,
                path: item.path,
                bytes: threadDocBytes,
                fileCount: threadDocFiles,
                tier: "managed",
                categoryId: "project-artifacts",
                cleanable: true,
                cleanAction: "clean-project-assets",
                scope: "project",
                safetyNote: isArchivedOrDeleted
                  ? "已归档/删除会话遗留的实施计划与变更回顾文件，可安全清理"
                  : "会话生成的实施计划（Plan）与变更回顾（Walkthrough）文件",
              });
              childTargets.set(artChildId, {
                id: artChildId,
                path: item.path,
                rootDir: dirPath,
                tier: "managed",
                cleanable: true,
                cleanAction: "clean-project-assets",
                isDirectory: true,
                scope: "project",
              });
              docCleanTargets.push({ path: item.path, rootDir: dirPath, preserveRootDir: false });
            } else {
              for (const docSub of threadDocSubItems) {
                if (docSub.bytes <= 0) continue;
                const docSubId = `child:project:art:${stableShortHash(docSub.path)}`;
                docChildren.push({
                  id: docSubId,
                  name: `${threadDisplay} / ${docSub.name}`,
                  path: docSub.path,
                  bytes: docSub.bytes,
                  fileCount: docSub.fileCount,
                  tier: "managed",
                  categoryId: "project-artifacts",
                  cleanable: true,
                  cleanAction: "clean-project-assets",
                  scope: "project",
                  safetyNote: "会话实施计划或变更回顾文件（独立于录屏/截图清理）",
                });
                childTargets.set(docSubId, {
                  id: docSubId,
                  path: docSub.path,
                  rootDir: dirPath,
                  tier: "managed",
                  cleanable: true,
                  cleanAction: "clean-project-assets",
                  isDirectory: docSub.isDirectory,
                  scope: "project",
                });
                docCleanTargets.push({
                  path: docSub.path,
                  rootDir: dirPath,
                  preserveRootDir: docSub.isDirectory,
                });
              }
            }
          }
        }

        if (mediaBytes > 0) {
          mediaChildren.sort((a, b) => b.bytes - a.bytes);
          const mediaGroupId = `project:media:${stableShortHash(dirPath)}`;
          projBytes += mediaBytes;
          projFiles += mediaFiles;
          projChildren.push({
            id: mediaGroupId,
            name: mediaLabel,
            path: dirPath,
            bytes: mediaBytes,
            fileCount: mediaFiles,
            tier: "managed",
            categoryId: "project-media",
            cleanable: true,
            cleanAction: "clean-session-media",
            scope: "project",
            safetyNote:
              "浏览器/模拟器录屏、截图与设备拉取文件（安全清理，完整保留 Plan 与变更回顾）",
            children: mediaChildren.slice(0, MAX_CHILDREN_PER_CATEGORY),
          });
          categorySpecs.set(mediaGroupId, {
            id: mediaGroupId,
            tier: "managed",
            cleanable: true,
            cleanAction: "clean-session-media",
            scope: "project",
            cleanTargets: mediaCleanTargets,
          });
        }

        if (docBytes > 0) {
          docChildren.sort((a, b) => b.bytes - a.bytes);
          const groupId = `project:art:${stableShortHash(dirPath)}`;
          projBytes += docBytes;
          projFiles += docFiles;
          projChildren.push({
            id: groupId,
            name: docLabel,
            path: dirPath,
            bytes: docBytes,
            fileCount: docFiles,
            tier: "managed",
            categoryId: "project-artifacts",
            cleanable: true,
            cleanAction: "clean-project-assets",
            scope: "project",
            safetyNote: "项目实施计划（Plan）与变更回顾归档目录",
            children: docChildren.slice(0, MAX_CHILDREN_PER_CATEGORY),
          });
          categorySpecs.set(groupId, {
            id: groupId,
            tier: "managed",
            cleanable: true,
            cleanAction: "clean-project-assets",
            scope: "project",
            cleanTargets: docCleanTargets,
          });
        }
      };

      const addScratchDir = async (dirPath: string, label: string): Promise<void> => {
        const normKey = normalizePathKey(dirPath);
        if (seenAssetDirs.has(normKey)) return;
        seenAssetDirs.add(normKey);
        const stats = await measureTreeAsync(dirPath, new Set());
        if (stats.bytes <= 0) return;
        const scratchId = `child:project:scratch:${stableShortHash(dirPath)}`;
        projBytes += stats.bytes;
        projFiles += stats.fileCount;
        projChildren.push({
          id: scratchId,
          name: label,
          path: dirPath,
          bytes: stats.bytes,
          fileCount: stats.fileCount,
          tier: "disposable",
          categoryId: "project-scratch",
          cleanable: true,
          cleanAction: "clean-cache",
          scope: "project",
          safetyNote: "一次性实验与临时构建目录，安全可一键清理",
        });
        childTargets.set(scratchId, {
          id: scratchId,
          path: dirPath,
          rootDir: dirPath,
          tier: "disposable",
          cleanable: true,
          cleanAction: "clean-cache",
          isDirectory: true,
          scope: "project",
          allowEqualRoot: true,
        });
      };

      // Worktree locations: new `.prismux/worktrees`, legacy `.prismux-worktrees`, inside `.prismux/worktrees`, custom dirs
      await addWorktreeGroup(
        join(parentDir, ".prismux", "worktrees", repoSlug),
        "隔离工作树 (.prismux/worktrees)",
      );
      await addWorktreeGroup(
        join(parentDir, ".prismux-worktrees", repoSlug),
        "旧版工作树 (.prismux-worktrees)",
      );
      await addWorktreeGroup(
        join(proj.workspaceRoot, ".prismux", "worktrees"),
        "仓库内工作树 (.prismux/worktrees)",
      );
      for (const customWtRoot of [
        ...(locationSettings.worktreesDirectory ? [locationSettings.worktreesDirectory] : []),
        ...locationSettings.previousWorktreesDirectories,
      ]) {
        await addWorktreeGroup(join(resolve(customWtRoot), repoSlug), "自定义工作树目录");
      }

      // Artifact locations: `.prismux/artifacts`, inside `.prismux/artifacts`, custom dirs
      await addArtifactGroup(
        join(parentDir, ".prismux", "artifacts", repoSlug),
        "Plan 与变更回顾 (.prismux/artifacts)",
        "录屏、截图与拉取文件 (.prismux/artifacts)",
      );
      await addArtifactGroup(
        join(proj.workspaceRoot, ".prismux", "artifacts"),
        "仓库内 Plan 与变更回顾 (.prismux/artifacts)",
        "仓库内录屏、截图与拉取文件 (.prismux/artifacts)",
      );
      for (const customArtRoot of [
        ...(locationSettings.artifactsDirectory ? [locationSettings.artifactsDirectory] : []),
        ...locationSettings.previousArtifactsDirectories,
      ]) {
        await addArtifactGroup(
          join(resolve(customArtRoot), repoSlug),
          "自定义 Plan 与变更回顾目录",
          "自定义录屏、截图与拉取文件目录",
        );
      }

      // Temporary scratch directories
      await addScratchDir(join(proj.workspaceRoot, ".work"), "临时实验目录 (.work)");
      await addScratchDir(join(proj.workspaceRoot, ".prismux", "tmp"), "临时缓存 (.prismux/tmp)");

      if (projBytes > 0) {
        projChildren.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
        projectCategories.push({
          id: `project:${stableShortHash(proj.workspaceRoot)}`,
          name: proj.title,
          path: proj.workspaceRoot,
          bytes: projBytes,
          fileCount: projFiles,
          tier: projChildren.every((c) => c.tier === "disposable") ? "disposable" : "managed",
          categoryId: "project-assets",
          cleanable: false,
          scope: "project",
          safetyNote: "请点击下钻按目录清理工作树、Plan 产物或临时文件",
          children: projChildren.slice(0, MAX_CHILDREN_PER_CATEGORY),
        });
        projectTotalBytes += projBytes;
      }
    }
    projectCategories.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));

    // ── Daily Snapshots & Surge Detection across all 3 scopes ────────────────
    const todayDateKey = new Date(nowMs).toISOString().slice(0, 10);
    const existingSnapshots = loadStorageSnapshots(this.baseDir);
    const snapshotEntries: Record<string, number> = {};
    const surgingCandidates: StorageSurgeEntry[] = [];

    const collectAndAnnotateSurge = (
      nodes: StorageCategoryEntry[],
      scope: StorageScope,
      includeSelfInHighlights: boolean,
    ): void => {
      for (const node of nodes) {
        snapshotEntries[node.id] = node.bytes;
        const delta = computeNodeSurgeDelta(node.id, node.bytes, todayDateKey, existingSnapshots);
        node.delta24hBytes = delta.delta24hBytes;
        node.delta7dBytes = delta.delta7dBytes;
        node.surgeLevel = delta.surgeLevel;
        if (includeSelfInHighlights && delta.surgeLevel !== "none" && delta.delta7dBytes > 0) {
          surgingCandidates.push({
            id: node.id,
            scope,
            name: node.name,
            path: node.path,
            bytes: node.bytes,
            delta7dBytes: delta.delta7dBytes,
            delta24hBytes: delta.delta24hBytes,
            surgeLevel: delta.surgeLevel,
            tier: node.tier,
            cleanable: node.cleanable,
          });
        }
        if (node.children && node.children.length > 0) {
          collectAndAnnotateSurge(node.children, scope, !includeSelfInHighlights);
        }
      }
    };

    collectAndAnnotateSurge(categories, "prismux", true);
    collectAndAnnotateSurge(agentCategories, "agent", false);
    collectAndAnnotateSurge(projectCategories, "project", false);
    recordDailyStorageSnapshot(this.baseDir, nowMs, snapshotEntries, existingSnapshots);

    surgingCandidates.sort((a, b) => b.delta7dBytes - a.delta7dBytes || b.bytes - a.bytes);
    const surgingHighlights = surgingCandidates.slice(0, 5);

    this.lastCategorySpecs = categorySpecs;
    this.lastChildTargets = childTargets;

    const autoCleanup = loadAutoCleanupConfig(this.baseDir);
    const policies: StoragePolicySummary[] = [
      {
        id: "pty-dead-eviction",
        label: "僵死 PTY 会话环形缓冲回收",
        limitLabel: "30 分钟 / 最多保留 16 个",
        active: true,
      },
      {
        id: "memory-db-wal-cap",
        label: "记忆库 SQLite WAL 限幅与增量压缩",
        limitLabel: "WAL ≤ 64 MiB · 每日自动维护",
        active: true,
      },
      {
        id: "state-db-wal-cap",
        label: "主状态库 statev2.sqlite WAL 定期整理",
        limitLabel: "WAL TRUNCATE · 定期维护",
        active: autoCleanup.stateDbWalMaintenance,
      },
      {
        id: "updater-cache-cap",
        label: "历史更新安装包与分卷自动清理",
        limitLabel: "≤ 512 MiB · 仅保留 1 份新版",
        active: true,
      },
      {
        id: "factory-worktrees-sweep",
        label: "夜间工场临时工作树残留清扫",
        limitLabel: "崩溃残留 >24 小时自动清理",
        active: true,
      },
      {
        id: "logs-artifacts-quota",
        label: "运行日志与浏览器录屏滚动配额",
        limitLabel: "14 天保留 · 录屏上限 512 MiB",
        active: true,
      },
      {
        id: "orphan-attachments-ttl",
        label: "孤立会话附件过期自动回收",
        limitLabel:
          autoCleanup.orphanAttachmentRetentionDays > 0
            ? `${autoCleanup.orphanAttachmentRetentionDays} 天未关联自动清理`
            : "已关闭",
        active: autoCleanup.orphanAttachmentRetentionDays > 0,
      },
      {
        id: "session-media-ttl",
        label: "会话录屏、截图与拉取文件自动过期",
        limitLabel:
          autoCleanup.sessionMediaRetentionDays > 0
            ? `${autoCleanup.sessionMediaRetentionDays} 天自动回收（保留 Plan）`
            : "已关闭",
        active: autoCleanup.sessionMediaRetentionDays > 0,
      },
      {
        id: "archived-artifacts-ttl",
        label: "已归档会话产物过期清理",
        limitLabel:
          autoCleanup.archivedArtifactRetentionDays > 0
            ? `归档 >${autoCleanup.archivedArtifactRetentionDays} 天清理`
            : "已关闭",
        active: autoCleanup.archivedArtifactRetentionDays > 0,
      },
      {
        id: "over-quota-disposable-guard",
        label: "超配额自动清扫可再生缓存",
        limitLabel: "超 5 GiB 仅清可再生缓存",
        active: autoCleanup.autoCleanDisposableOverQuota,
      },
    ];

    return {
      ok: true,
      scannedAt: new Date(nowMs).toISOString(),
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      totalBytes,
      reclaimableDisposableBytes,
      reclaimableManagedBytes,
      protectedBytes,
      warningThresholdBytes: this.warningThresholdBytes,
      roots,
      categories,
      agentCategories,
      agentTotalBytes,
      projectCategories,
      projectTotalBytes,
      surgingHighlights,
      autoCleanup,
      policies,
    };
  }
}
