// @effect-diagnostics-next-line nodeBuiltinImport:off -- Runs git CLI operations directly for warm worktree pool management.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Uses direct fs/promises stat and rm for best-effort Windows worktree cleanup.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolves canonical repository/worktree paths synchronously.
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { ProjectId } from "@prismux/core-contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export const DEFAULT_WORKTREE_POOL_MAX_PER_REPO = 2;
export const DEFAULT_WORKTREE_POOL_IDLE_TTL_MS = 30 * 60 * 1_000;
const GIT_CMD_TIMEOUT_MS = 30_000;

export interface WarmWorktreeEntry {
  readonly projectId: ProjectId;
  readonly baseRepoRoot: string;
  readonly worktreePath: string;
  readonly detachedAtMs: number;
  readonly lastUsedAtMs: number;
  readonly reuseCount: number;
}

export interface AcquireWarmWorktreeInput {
  readonly projectId: ProjectId;
  readonly baseRepoRoot: string;
  readonly startRef: string;
  readonly newBranch: string;
  readonly baseRefName?: string | undefined;
}

export interface AcquiredWarmWorktree {
  readonly path: string;
  readonly refName: string;
  readonly reused: true;
}

export interface ReclaimWorktreeInput {
  readonly projectId: ProjectId;
  readonly baseRepoRoot: string;
  readonly worktreePath: string;
  readonly branch?: string | null | undefined;
  readonly forceRemove?: boolean | undefined;
  readonly maxPoolSize?: number | undefined;
}

export type ReclaimWorktreeOutcome =
  | "pooled"
  | "removed"
  | "skipped_dirty"
  | "skipped_missing"
  | "skipped_unsafe";

export interface ReclaimWorktreeResult {
  readonly outcome: ReclaimWorktreeOutcome;
  readonly worktreePath: string;
  readonly poolSize: number;
  readonly reason?: string | undefined;
}

export interface WorktreePoolOptions {
  readonly maxPerRepo?: number | undefined;
  readonly idleTtlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface WorktreePoolServiceShape {
  readonly acquire: (
    input: AcquireWarmWorktreeInput,
  ) => Effect.Effect<Option.Option<AcquiredWarmWorktree>>;
  readonly reclaim: (input: ReclaimWorktreeInput) => Effect.Effect<ReclaimWorktreeResult>;
  readonly listWarm: (filter?: {
    readonly projectId?: ProjectId | undefined;
    readonly baseRepoRoot?: string | undefined;
  }) => Effect.Effect<ReadonlyArray<WarmWorktreeEntry>>;
  readonly getWarmPaths: Effect.Effect<ReadonlySet<string>>;
  readonly evictExpired: (nowMs?: number) => Effect.Effect<number>;
  readonly drain: (filter?: {
    readonly projectId?: ProjectId | undefined;
    readonly baseRepoRoot?: string | undefined;
  }) => Effect.Effect<number>;
}

/** Bounded warm worktree pool preserving ignored build caches across delegated runs. */
export class WorktreePoolService extends Context.Service<
  WorktreePoolService,
  WorktreePoolServiceShape
>()("@prismux/server/workspace/WorktreePoolService") {}

function normalizePathKey(rawPath: string): string {
  const normalized = NodePath.resolve(rawPath).replaceAll("\\", "/").replace(/\/+$/, "");
  return /^[a-zA-Z]:/.test(normalized) ? normalized.toLowerCase() : normalized;
}

function poolBucketKey(projectId: ProjectId, baseRepoRoot: string): string {
  return `${projectId}\u0000${normalizePathKey(baseRepoRoot)}`;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await NodeFSP.stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function runGit(
  cwd: string,
  args: ReadonlyArray<string>,
): Promise<{
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}> {
  try {
    const result = await execFileAsync("git", [...args], {
      cwd,
      timeout: GIT_CMD_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return {
      ok: true,
      stdout: typeof result.stdout === "string" ? result.stdout : String(result.stdout),
      stderr: typeof result.stderr === "string" ? result.stderr : String(result.stderr),
    };
  } catch (error) {
    const err = error as { stdout?: unknown; stderr?: unknown; message?: string };
    return {
      ok: false,
      stdout: err.stdout !== undefined ? String(err.stdout) : "",
      stderr: err.stderr !== undefined ? String(err.stderr) : (err.message ?? String(error)),
    };
  }
}

async function isCleanWorktree(worktreePath: string): Promise<boolean> {
  const status = await runGit(worktreePath, ["status", "--porcelain", "--untracked-files=normal"]);
  return status.ok && status.stdout.trim().length === 0;
}

async function removeWorktreePhysically(
  baseRepoRoot: string,
  worktreePath: string,
): Promise<boolean> {
  const removed = await runGit(baseRepoRoot, ["worktree", "remove", "--force", worktreePath]);
  if (removed.ok && !(await pathExists(worktreePath))) {
    await runGit(baseRepoRoot, ["worktree", "prune"]);
    return true;
  }
  try {
    await NodeFSP.rm(worktreePath, { recursive: true, force: true });
  } catch {
    // Best-effort physical cleanup on Windows file locks.
  }
  await runGit(baseRepoRoot, ["worktree", "prune"]);
  return !(await pathExists(worktreePath));
}

export function createWorktreePool(options: WorktreePoolOptions = {}): WorktreePoolServiceShape {
  const defaultMaxPerRepo = Math.max(0, options.maxPerRepo ?? DEFAULT_WORKTREE_POOL_MAX_PER_REPO);
  const idleTtlMs = Math.max(0, options.idleTtlMs ?? DEFAULT_WORKTREE_POOL_IDLE_TTL_MS);
  // @effect-diagnostics-next-line globalDate:off -- Supports injectable wall-clock timestamps for deterministic TTL tests.
  const now = options.now ?? (() => Date.now());
  const buckets = new Map<string, Array<WarmWorktreeEntry>>();

  const countBucket = (key: string): number => buckets.get(key)?.length ?? 0;

  const acquire: WorktreePoolServiceShape["acquire"] = (input) =>
    Effect.promise(async () => {
      const key = poolBucketKey(input.projectId, input.baseRepoRoot);
      const entries = buckets.get(key);
      if (!entries || entries.length === 0) return Option.none<AcquiredWarmWorktree>();

      while (entries.length > 0) {
        // Pop most-recently-used entry for warmest cache locality.
        const entry = entries.pop()!;
        if (entries.length === 0) buckets.delete(key);

        const hasDir = await pathExists(entry.worktreePath);
        const hasGit = hasDir && (await pathExists(NodePath.join(entry.worktreePath, ".git")));
        if (!hasGit) {
          await runGit(input.baseRepoRoot, ["worktree", "prune"]);
          continue;
        }

        // Preserve gitignored node_modules & build caches (`-fd`, NOT `-fdx`).
        const resetRes = await runGit(entry.worktreePath, ["reset", "--hard", "HEAD"]);
        const cleanRes = resetRes.ok
          ? await runGit(entry.worktreePath, ["clean", "-fd"])
          : resetRes;
        if (!cleanRes.ok) {
          await removeWorktreePhysically(input.baseRepoRoot, entry.worktreePath);
          continue;
        }

        const startRef = input.startRef === "-" ? "@{-1}" : input.startRef;
        const checkoutRes = await runGit(entry.worktreePath, [
          "checkout",
          "-B",
          input.newBranch,
          startRef,
        ]);
        if (!checkoutRes.ok) {
          // Detach and re-park if startRef failed, or drop if broken.
          const detached = await runGit(entry.worktreePath, ["checkout", "--detach", "HEAD"]);
          if (detached.ok) {
            const list = buckets.get(key) ?? [];
            list.push({ ...entry, lastUsedAtMs: now() });
            buckets.set(key, list);
          } else {
            await removeWorktreePhysically(input.baseRepoRoot, entry.worktreePath);
          }
          return Option.none<AcquiredWarmWorktree>();
        }

        if (input.baseRefName && input.baseRefName.startsWith("refs/remotes/")) {
          const upstream = input.baseRefName.slice("refs/remotes/".length);
          await runGit(entry.worktreePath, [
            "branch",
            "--set-upstream-to",
            upstream,
            input.newBranch,
          ]);
        }

        return Option.some<AcquiredWarmWorktree>({
          path: entry.worktreePath,
          refName: input.newBranch,
          reused: true,
        });
      }

      return Option.none<AcquiredWarmWorktree>();
    });

  const reclaim: WorktreePoolServiceShape["reclaim"] = (input) =>
    Effect.promise(async () => {
      const resolvedWorktree = NodePath.resolve(input.worktreePath);
      const resolvedBase = NodePath.resolve(input.baseRepoRoot);
      const key = poolBucketKey(input.projectId, resolvedBase);

      if (normalizePathKey(resolvedWorktree) === normalizePathKey(resolvedBase)) {
        return {
          outcome: "skipped_unsafe",
          worktreePath: resolvedWorktree,
          poolSize: countBucket(key),
          reason: "Refusing to reclaim the primary repository root.",
        } satisfies ReclaimWorktreeResult;
      }

      if (!(await pathExists(resolvedWorktree))) {
        return {
          outcome: "skipped_missing",
          worktreePath: resolvedWorktree,
          poolSize: countBucket(key),
          reason: "Worktree directory does not exist.",
        } satisfies ReclaimWorktreeResult;
      }

      const dotGitPath = NodePath.join(resolvedWorktree, ".git");
      if (!(await pathExists(dotGitPath))) {
        return {
          outcome: "skipped_unsafe",
          worktreePath: resolvedWorktree,
          poolSize: countBucket(key),
          reason: "Directory is not a git worktree.",
        } satisfies ReclaimWorktreeResult;
      }

      const worktreeKey = normalizePathKey(resolvedWorktree);
      const existingList = buckets.get(key) ?? [];
      if (existingList.some((entry) => normalizePathKey(entry.worktreePath) === worktreeKey)) {
        if (input.forceRemove) {
          const filtered = existingList.filter(
            (entry) => normalizePathKey(entry.worktreePath) !== worktreeKey,
          );
          if (filtered.length === 0) buckets.delete(key);
          else buckets.set(key, filtered);
          await removeWorktreePhysically(resolvedBase, resolvedWorktree);
          return {
            outcome: "removed",
            worktreePath: resolvedWorktree,
            poolSize: countBucket(key),
          } satisfies ReclaimWorktreeResult;
        }
        return {
          outcome: "pooled",
          worktreePath: resolvedWorktree,
          poolSize: existingList.length,
        } satisfies ReclaimWorktreeResult;
      }

      const clean = await isCleanWorktree(resolvedWorktree);
      if (!clean && !input.forceRemove) {
        return {
          outcome: "skipped_dirty",
          worktreePath: resolvedWorktree,
          poolSize: existingList.length,
          reason: "Worktree has uncommitted changes.",
        } satisfies ReclaimWorktreeResult;
      }

      const limit = Math.max(0, input.maxPoolSize ?? defaultMaxPerRepo);
      if (!input.forceRemove && existingList.length < limit) {
        const detachRes = await runGit(resolvedWorktree, ["checkout", "--detach", "HEAD"]);
        const cleanRes = detachRes.ok
          ? await runGit(resolvedWorktree, ["clean", "-fd"])
          : detachRes;
        if (cleanRes.ok) {
          const ts = now();
          const next = [
            ...existingList,
            {
              projectId: input.projectId,
              baseRepoRoot: resolvedBase,
              worktreePath: resolvedWorktree,
              detachedAtMs: ts,
              lastUsedAtMs: ts,
              reuseCount: 0,
            } satisfies WarmWorktreeEntry,
          ];
          buckets.set(key, next);
          return {
            outcome: "pooled",
            worktreePath: resolvedWorktree,
            poolSize: next.length,
          } satisfies ReclaimWorktreeResult;
        }
      }

      await removeWorktreePhysically(resolvedBase, resolvedWorktree);
      return {
        outcome: "removed",
        worktreePath: resolvedWorktree,
        poolSize: countBucket(key),
      } satisfies ReclaimWorktreeResult;
    });

  const listWarm: WorktreePoolServiceShape["listWarm"] = (filter) =>
    Effect.sync(() => {
      const result: Array<WarmWorktreeEntry> = [];
      const baseKey =
        filter?.baseRepoRoot !== undefined ? normalizePathKey(filter.baseRepoRoot) : undefined;
      for (const entries of buckets.values()) {
        for (const entry of entries) {
          if (filter?.projectId !== undefined && entry.projectId !== filter.projectId) continue;
          if (baseKey !== undefined && normalizePathKey(entry.baseRepoRoot) !== baseKey) continue;
          result.push(entry);
        }
      }
      return result;
    });

  const getWarmPaths: WorktreePoolServiceShape["getWarmPaths"] = Effect.sync(() => {
    const paths = new Set<string>();
    for (const entries of buckets.values()) {
      for (const entry of entries) {
        paths.add(normalizePathKey(entry.worktreePath));
      }
    }
    return paths;
  });

  const evictExpired: WorktreePoolServiceShape["evictExpired"] = (nowMs) =>
    Effect.promise(async () => {
      const currentMs = nowMs ?? now();
      let evicted = 0;
      for (const [key, entries] of buckets.entries()) {
        const kept: Array<WarmWorktreeEntry> = [];
        for (const entry of entries) {
          if (currentMs - entry.lastUsedAtMs >= idleTtlMs) {
            await removeWorktreePhysically(entry.baseRepoRoot, entry.worktreePath);
            evicted += 1;
          } else {
            kept.push(entry);
          }
        }
        if (kept.length === 0) buckets.delete(key);
        else buckets.set(key, kept);
      }
      return evicted;
    });

  const drain: WorktreePoolServiceShape["drain"] = (filter) =>
    Effect.promise(async () => {
      const baseKey =
        filter?.baseRepoRoot !== undefined ? normalizePathKey(filter.baseRepoRoot) : undefined;
      let drained = 0;
      for (const [key, entries] of buckets.entries()) {
        const kept: Array<WarmWorktreeEntry> = [];
        for (const entry of entries) {
          const matchesProject =
            filter?.projectId === undefined || entry.projectId === filter.projectId;
          const matchesBase =
            baseKey === undefined || normalizePathKey(entry.baseRepoRoot) === baseKey;
          if (matchesProject && matchesBase) {
            await removeWorktreePhysically(entry.baseRepoRoot, entry.worktreePath);
            drained += 1;
          } else {
            kept.push(entry);
          }
        }
        if (kept.length === 0) buckets.delete(key);
        else buckets.set(key, kept);
      }
      return drained;
    });

  return WorktreePoolService.of({
    acquire,
    reclaim,
    listWarm,
    getWarmPaths,
    evictExpired,
    drain,
  });
}

const sharedDefaultPool = createWorktreePool();

export const make = (options?: WorktreePoolOptions) =>
  Effect.sync(() => createWorktreePool(options));

export const layer = (options?: WorktreePoolOptions): Layer.Layer<WorktreePoolService> =>
  Layer.effect(WorktreePoolService, make(options));

export const defaultLayer: Layer.Layer<WorktreePoolService> = layer();

/** Resolves explicit WorktreePoolService from context, or falls back to the process pool. */
export const getOrDefault: Effect.Effect<WorktreePoolServiceShape> = Effect.serviceOption(
  WorktreePoolService,
).pipe(Effect.map(Option.getOrElse(() => sharedDefaultPool)));
