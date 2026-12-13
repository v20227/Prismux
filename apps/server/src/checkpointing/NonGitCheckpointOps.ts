// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalRandom:off globalRandomInEffect:off - plain Promise checkpoint layer runs outside the Effect runtime (wrapped at Effect.tryPromise boundaries); temp-name entropy only needs uniqueness.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  VcsCheckpointStorageError,
  type CheckpointRef,
  type VcsError,
} from "@prismux/core-contracts";
import * as Effect from "effect/Effect";

import {
  CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
  type VcsCaptureCheckpointInput,
  type VcsCaptureHeadCheckpointInput,
  type VcsCheckpointOps,
  type VcsDeleteCheckpointRefsInput,
  type VcsDiffCheckpointsInput,
  type VcsListAuthoredPathsInput,
  type VcsRestoreCheckpointInput,
} from "../vcs/VcsDriver.ts";

const DEFAULT_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".work",
  "dist",
  "build",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".svelte-kit",
  ".gradle",
  "out",
  "coverage",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".mp4",
  ".mov",
  ".avi",
  ".mkv",
  ".webm",
  ".mp3",
  ".wav",
  ".flac",
  ".ogg",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".7z",
  ".rar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".bin",
  ".dat",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".gguf",
  ".safetensors",
  ".onnx",
  ".pt",
  ".pth",
  ".ckpt",
]);

export const NON_GIT_MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const NON_GIT_MAX_FILES_SOFT_CAP = 5_000;
export const NON_GIT_WORKSPACE_QUOTA_BYTES = 256 * 1024 * 1024; // 256 MiB
export const NON_GIT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const LARGE_BINARY_THRESHOLD_BYTES = 512 * 1024; // 512 KiB when over soft file cap

export interface NonGitSnapshotFileEntry {
  readonly sha256: string;
  readonly size: number;
  readonly mode: number;
  readonly mtimeMs: number;
}

export interface NonGitSnapshotManifest {
  readonly version: 1;
  readonly ref: string;
  readonly createdAt: number;
  readonly skippedCount: number;
  readonly files: Record<string, NonGitSnapshotFileEntry>;
}

interface StatCacheEntry {
  readonly mtimeMs: number;
  readonly size: number;
  readonly sha256: string;
}

interface NonGitCheckpointOpsOptions {
  /** Override base storage directory (defaults to `~/.prismux/checkpoints/non-git`). */
  readonly storageRoot?: string;
  /** Override workspace blob quota in bytes (defaults to 256 MiB). */
  readonly quotaBytes?: number;
  /** Override manifest retention window in ms (defaults to 14 days). */
  readonly retentionMs?: number;
  /** Override clock for deterministic tests. */
  readonly now?: () => number;
}

function defaultStorageRoot(): string {
  return NodePath.join(NodeOS.homedir(), ".prismux", "checkpoints", "non-git");
}

function normalizeWorkspaceRoot(cwd: string): string {
  const resolved = NodePath.resolve(cwd);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function workspaceStorageDir(storageRoot: string, cwd: string): string {
  const hash = NodeCrypto.createHash("sha256")
    .update(normalizeWorkspaceRoot(cwd))
    .digest("hex")
    .slice(0, 16);
  return NodePath.join(storageRoot, hash);
}

function manifestKeyForRef(ref: string): string {
  return NodeCrypto.createHash("sha256").update(ref).digest("hex");
}

function blobPathForHash(wsDir: string, sha256: string): string {
  return NodePath.join(wsDir, "blobs", sha256.slice(0, 2), sha256);
}

function manifestPathForRef(wsDir: string, ref: string): string {
  return NodePath.join(wsDir, "manifests", `${manifestKeyForRef(ref)}.json`);
}

function statCachePath(wsDir: string): string {
  return NodePath.join(wsDir, "stat-cache.json");
}

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function normalizeExcludePaths(
  excludePaths: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (!excludePaths || excludePaths.length === 0) return [];
  return excludePaths
    .map((entry) => normalizeRelPath(entry))
    .filter((entry) => entry.length > 0 && entry !== ".");
}

function isExcludedPath(relPath: string, excludes: ReadonlyArray<string>): boolean {
  for (const prefix of excludes) {
    if (relPath === prefix || relPath.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function isBinaryFilename(relPath: string): boolean {
  const ext = NodePath.extname(relPath).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function toVcsError(operation: string, cwd: string, cause: unknown): VcsError {
  return new VcsCheckpointStorageError({
    operation,
    cwd,
    stage:
      operation === "captureCheckpoint" || operation === "hasCheckpointRef" ? "isolate" : "publish",
    cause,
  });
}

async function readJsonSafe<T>(filePath: string): Promise<T | undefined> {
  try {
    const raw = await NodeFSP.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

async function writeFileAtomic(filePath: string, content: string | Buffer): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await NodeFSP.writeFile(tempPath, content);
  await NodeFSP.rename(tempPath, filePath);
}

async function loadStatCache(wsDir: string): Promise<Map<string, StatCacheEntry>> {
  const parsed = await readJsonSafe<Record<string, StatCacheEntry>>(statCachePath(wsDir));
  const map = new Map<string, StatCacheEntry>();
  if (parsed && typeof parsed === "object") {
    for (const [k, v] of Object.entries(parsed)) {
      if (
        v &&
        typeof v.mtimeMs === "number" &&
        typeof v.size === "number" &&
        typeof v.sha256 === "string" &&
        /^[0-9a-f]{64}$/.test(v.sha256)
      ) {
        map.set(k, v);
      }
    }
  }
  return map;
}

async function saveStatCache(wsDir: string, cache: Map<string, StatCacheEntry>): Promise<void> {
  const obj: Record<string, StatCacheEntry> = {};
  for (const [k, v] of cache) {
    obj[k] = v;
  }
  try {
    await writeFileAtomic(statCachePath(wsDir), JSON.stringify(obj));
  } catch {
    // Stat cache is purely an acceleration structure.
  }
}

async function ensureBlobStored(wsDir: string, sha256: string, data: Buffer): Promise<void> {
  const dest = blobPathForHash(wsDir, sha256);
  try {
    const st = await NodeFSP.stat(dest);
    if (st.isFile()) return;
  } catch {
    // Missing blob — write below.
  }
  await NodeFSP.mkdir(NodePath.dirname(dest), { recursive: true });
  const tempPath = `${dest}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await NodeFSP.writeFile(tempPath, data);
  try {
    await NodeFSP.rename(tempPath, dest);
  } catch {
    // Concurrent writer may have already placed the immutable content-addressed blob.
    await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

async function blobExists(wsDir: string, sha256: string): Promise<boolean> {
  try {
    const st = await NodeFSP.stat(blobPathForHash(wsDir, sha256));
    return st.isFile();
  } catch {
    return false;
  }
}

async function scanAndCaptureWorkspace(input: {
  readonly cwd: string;
  readonly wsDir: string;
  readonly ref: string;
  readonly excludes: ReadonlyArray<string>;
  readonly nowMs: number;
}): Promise<NonGitSnapshotManifest> {
  const { cwd, wsDir, ref, excludes, nowMs } = input;
  const statCache = await loadStatCache(wsDir);
  const nextStatCache = new Map<string, StatCacheEntry>();
  const files: Record<string, NonGitSnapshotFileEntry> = {};
  let skippedCount = 0;
  let capturedCount = 0;

  const visit = async (absDir: string, relDir: string): Promise<void> => {
    let entries: ReadonlyArray<NodeFS.Dirent>;
    try {
      entries = await NodeFSP.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries = [...entries].sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        skippedCount += 1;
        continue;
      }
      const relPath = relDir.length === 0 ? entry.name : `${relDir}/${entry.name}`;
      if (isExcludedPath(relPath, excludes)) continue;

      const absPath = NodePath.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(entry.name)) continue;
        await visit(absPath, relPath);
        continue;
      }
      if (!entry.isFile()) continue;

      let stat: NodeFS.Stats;
      try {
        stat = await NodeFSP.lstat(absPath);
      } catch {
        skippedCount += 1;
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        skippedCount += 1;
        continue;
      }
      if (stat.size > NON_GIT_MAX_FILE_BYTES) {
        skippedCount += 1;
        continue;
      }
      if (
        capturedCount >= NON_GIT_MAX_FILES_SOFT_CAP &&
        (isBinaryFilename(relPath) || stat.size > LARGE_BINARY_THRESHOLD_BYTES)
      ) {
        skippedCount += 1;
        continue;
      }

      const cached = statCache.get(relPath);
      let sha256: string | undefined;
      if (
        cached !== undefined &&
        cached.mtimeMs === stat.mtimeMs &&
        cached.size === stat.size &&
        (await blobExists(wsDir, cached.sha256))
      ) {
        sha256 = cached.sha256;
      } else {
        let data: Buffer;
        try {
          data = await NodeFSP.readFile(absPath);
        } catch {
          skippedCount += 1;
          continue;
        }
        sha256 = NodeCrypto.createHash("sha256").update(data).digest("hex");
        await ensureBlobStored(wsDir, sha256, data);
      }

      const entryMeta: NonGitSnapshotFileEntry = {
        sha256,
        size: stat.size,
        mode: stat.mode,
        mtimeMs: stat.mtimeMs,
      };
      files[relPath] = entryMeta;
      nextStatCache.set(relPath, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        sha256,
      });
      capturedCount += 1;
    }
  };

  await visit(cwd, "");
  const manifest: NonGitSnapshotManifest = {
    version: 1,
    ref,
    createdAt: nowMs,
    skippedCount,
    files,
  };
  await writeFileAtomic(manifestPathForRef(wsDir, ref), JSON.stringify(manifest));
  await saveStatCache(wsDir, nextStatCache);
  return manifest;
}

async function readManifest(
  wsDir: string,
  ref: string,
): Promise<NonGitSnapshotManifest | undefined> {
  const parsed = await readJsonSafe<NonGitSnapshotManifest>(manifestPathForRef(wsDir, ref));
  if (parsed?.version !== 1 || typeof parsed.files !== "object" || parsed.files === null) {
    return undefined;
  }
  return parsed;
}

async function collectCurrentManagedPaths(
  cwd: string,
  excludes: ReadonlyArray<string>,
): Promise<
  Map<string, { readonly absPath: string; readonly size: number; readonly mtimeMs: number }>
> {
  const found = new Map<
    string,
    { readonly absPath: string; readonly size: number; readonly mtimeMs: number }
  >();

  const visit = async (absDir: string, relDir: string): Promise<void> => {
    let entries: ReadonlyArray<NodeFS.Dirent>;
    try {
      entries = await NodeFSP.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relPath = relDir.length === 0 ? entry.name : `${relDir}/${entry.name}`;
      if (isExcludedPath(relPath, excludes)) continue;
      const absPath = NodePath.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(entry.name)) continue;
        await visit(absPath, relPath);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const st = await NodeFSP.lstat(absPath);
        if (st.isSymbolicLink() || !st.isFile() || st.size > NON_GIT_MAX_FILE_BYTES) continue;
        found.set(relPath, { absPath, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // Ignore transient unreadable file.
      }
    }
  };

  await visit(cwd, "");
  return found;
}

async function pruneEmptyParents(rootCwd: string, startDir: string): Promise<void> {
  const normalizedRoot = NodePath.resolve(rootCwd);
  let current = NodePath.resolve(startDir);
  while (current !== normalizedRoot && current.startsWith(normalizedRoot)) {
    try {
      const entries = await NodeFSP.readdir(current);
      if (entries.length > 0) break;
      await NodeFSP.rmdir(current);
    } catch {
      break;
    }
    const parent = NodePath.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

async function runWorkspaceGarbageCollection(input: {
  readonly wsDir: string;
  readonly quotaBytes: number;
  readonly retentionMs: number;
  readonly nowMs: number;
  readonly protectedManifestKeys?: ReadonlySet<string>;
}): Promise<void> {
  const { wsDir, quotaBytes, retentionMs, nowMs, protectedManifestKeys } = input;
  const manifestsDir = NodePath.join(wsDir, "manifests");
  let manifestNames: ReadonlyArray<string>;
  try {
    manifestNames = await NodeFSP.readdir(manifestsDir);
  } catch {
    return;
  }

  const loaded: Array<{
    readonly fileName: string;
    readonly key: string;
    readonly filePath: string;
    readonly manifest: NonGitSnapshotManifest;
  }> = [];
  for (const name of manifestNames) {
    if (!name.endsWith(".json")) continue;
    const key = name.slice(0, -5);
    const filePath = NodePath.join(manifestsDir, name);
    const manifest = await readJsonSafe<NonGitSnapshotManifest>(filePath);
    if (!manifest || manifest.version !== 1 || !manifest.files) {
      await NodeFSP.rm(filePath, { force: true }).catch(() => undefined);
      continue;
    }
    loaded.push({ fileName: name, key, filePath, manifest });
  }

  // 1. Expire manifests older than retention window (except protected refs).
  const retained: typeof loaded = [];
  for (const item of loaded) {
    const isProtected = protectedManifestKeys?.has(item.key) === true;
    const isExpired = nowMs - item.manifest.createdAt > retentionMs;
    if (isExpired && !isProtected) {
      await NodeFSP.rm(item.filePath, { force: true }).catch(() => undefined);
    } else {
      retained.push(item);
    }
  }

  const computeReferencedHashes = (items: typeof retained): Set<string> => {
    const refs = new Set<string>();
    for (const item of items) {
      for (const file of Object.values(item.manifest.files)) {
        refs.add(file.sha256);
      }
    }
    return refs;
  };

  // 2. Measure all blobs on disk.
  const blobsDir = NodePath.join(wsDir, "blobs");
  const diskBlobs: Array<{
    readonly sha256: string;
    readonly path: string;
    readonly size: number;
  }> = [];
  let totalBlobBytes = 0;
  try {
    const buckets = await NodeFSP.readdir(blobsDir, { withFileTypes: true });
    for (const bucket of buckets) {
      if (!bucket.isDirectory()) continue;
      const bucketDir = NodePath.join(blobsDir, bucket.name);
      const files = await NodeFSP.readdir(bucketDir, { withFileTypes: true }).catch(() => []);
      for (const file of files) {
        if (!file.isFile()) continue;
        const full = NodePath.join(bucketDir, file.name);
        const st = await NodeFSP.stat(full).catch(() => undefined);
        if (!st) continue;
        diskBlobs.push({ sha256: file.name, path: full, size: st.size });
        totalBlobBytes += st.size;
      }
    }
  } catch {
    // No blobs dir yet.
  }

  // 3. If over quota, evict oldest unprotected manifests until referenced bytes fit under quota.
  const sizeByHash = new Map(diskBlobs.map((b) => [b.sha256, b.size]));
  let referenced = computeReferencedHashes(retained);
  let referencedBytes = 0;
  for (const hash of referenced) {
    referencedBytes += sizeByHash.get(hash) ?? 0;
  }
  if (referencedBytes > quotaBytes && retained.length > 1) {
    const sortedOldest = [...retained].sort((a, b) => a.manifest.createdAt - b.manifest.createdAt);
    const evictedKeys = new Set<string>();
    for (const candidate of sortedOldest) {
      if (referencedBytes <= quotaBytes) break;
      if (protectedManifestKeys?.has(candidate.key)) continue;
      evictedKeys.add(candidate.key);
      await NodeFSP.rm(candidate.filePath, { force: true }).catch(() => undefined);
      const remaining = retained.filter((item) => !evictedKeys.has(item.key));
      referenced = computeReferencedHashes(remaining);
      referencedBytes = 0;
      for (const hash of referenced) {
        referencedBytes += sizeByHash.get(hash) ?? 0;
      }
    }
  }

  // 4. Delete unreferenced orphan blobs.
  for (const blob of diskBlobs) {
    if (!referenced.has(blob.sha256)) {
      await NodeFSP.rm(blob.path, { force: true }).catch(() => undefined);
    }
  }
  void totalBlobBytes;
}

function splitLines(text: string): ReadonlyArray<string> {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const raw = normalized.split("\n");
  if (raw.length > 0 && raw[raw.length - 1] === "") {
    raw.pop();
  }
  return raw;
}

function buildUnifiedDiffForText(input: {
  readonly relPath: string;
  readonly oldText: string | null;
  readonly newText: string | null;
  readonly ignoreWhitespace: boolean;
}): { readonly patch: string; readonly added: number; readonly deleted: number } {
  const oldLines = input.oldText === null ? [] : splitLines(input.oldText);
  const newLines = input.newText === null ? [] : splitLines(input.newText);
  const normalizeLine = (line: string) =>
    input.ignoreWhitespace ? line.replace(/\s+/g, " ").trim() : line;

  // Bounded LCS for standard files; fallback to full-hunk diff for very large files.
  const MAX_LCS_CELLS = 400_000;
  type EditOp = { readonly kind: "ctx" | "del" | "add"; readonly line: string };
  const ops: Array<EditOp> = [];

  if (oldLines.length * newLines.length <= MAX_LCS_CELLS) {
    const n = oldLines.length;
    const m = newLines.length;
    const dp = new Int32Array((n + 1) * (m + 1));
    const width = m + 1;
    for (let i = n - 1; i >= 0; i -= 1) {
      const normOld = normalizeLine(oldLines[i]!);
      for (let j = m - 1; j >= 0; j -= 1) {
        if (normOld === normalizeLine(newLines[j]!)) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * width + j]!;
          const right = dp[i * width + (j + 1)]!;
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (normalizeLine(oldLines[i]!) === normalizeLine(newLines[j]!)) {
        ops.push({ kind: "ctx", line: newLines[j]! });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
        ops.push({ kind: "del", line: oldLines[i]! });
        i += 1;
      } else {
        ops.push({ kind: "add", line: newLines[j]! });
        j += 1;
      }
    }
    while (i < n) {
      ops.push({ kind: "del", line: oldLines[i]! });
      i += 1;
    }
    while (j < m) {
      ops.push({ kind: "add", line: newLines[j]! });
      j += 1;
    }
  } else {
    for (const line of oldLines) ops.push({ kind: "del", line });
    for (const line of newLines) ops.push({ kind: "add", line });
  }

  let added = 0;
  let deleted = 0;
  for (const op of ops) {
    if (op.kind === "add") added += 1;
    else if (op.kind === "del") deleted += 1;
  }
  if (added === 0 && deleted === 0) {
    return { patch: "", added: 0, deleted: 0 };
  }

  const headerLines = [`diff --git a/${input.relPath} b/${input.relPath}`];
  if (input.oldText === null) {
    headerLines.push("new file mode 100644", "--- /dev/null", `+++ b/${input.relPath}`);
  } else if (input.newText === null) {
    headerLines.push("deleted file mode 100644", `--- a/${input.relPath}`, "+++ /dev/null");
  } else {
    headerLines.push(`--- a/${input.relPath}`, `+++ b/${input.relPath}`);
  }

  const CONTEXT = 3;
  const changedIndices: Array<number> = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]!.kind !== "ctx") changedIndices.push(idx);
  }

  const hunks: Array<string> = [];
  let groupStartIdx = 0;
  while (groupStartIdx < changedIndices.length) {
    let start = Math.max(0, changedIndices[groupStartIdx]! - CONTEXT);
    let end = Math.min(ops.length - 1, changedIndices[groupStartIdx]! + CONTEXT);
    let nextGroup = groupStartIdx + 1;
    while (nextGroup < changedIndices.length && changedIndices[nextGroup]! - CONTEXT <= end + 1) {
      end = Math.min(ops.length - 1, changedIndices[nextGroup]! + CONTEXT);
      nextGroup += 1;
    }

    let oldLineNum = 1;
    let newLineNum = 1;
    for (let k = 0; k < start; k += 1) {
      if (ops[k]!.kind !== "add") oldLineNum += 1;
      if (ops[k]!.kind !== "del") newLineNum += 1;
    }
    let oldCount = 0;
    let newCount = 0;
    const body: Array<string> = [];
    for (let k = start; k <= end; k += 1) {
      const op = ops[k]!;
      if (op.kind === "ctx") {
        oldCount += 1;
        newCount += 1;
        body.push(` ${op.line}`);
      } else if (op.kind === "del") {
        oldCount += 1;
        body.push(`-${op.line}`);
      } else {
        newCount += 1;
        body.push(`+${op.line}`);
      }
    }
    const oldStartHeader = oldCount === 0 ? Math.max(0, oldLineNum - 1) : oldLineNum;
    const newStartHeader = newCount === 0 ? Math.max(0, newLineNum - 1) : newLineNum;
    hunks.push(`@@ -${oldStartHeader},${oldCount} +${newStartHeader},${newCount} @@`);
    hunks.push(...body);
    groupStartIdx = nextGroup;
  }

  return {
    patch: `${headerLines.join("\n")}\n${hunks.join("\n")}\n`,
    added,
    deleted,
  };
}

/**
 * Checks whether a local path is a real non-root directory eligible for non-Git shadow snapshots.
 */
export async function isEligibleNonGitDirectory(cwd: string): Promise<boolean> {
  const trimmed = cwd.trim();
  if (trimmed.length === 0) return false;
  const resolved = NodePath.resolve(trimmed);
  // Refuse snapshotting filesystem roots (e.g., C:\ or /) or user home directly.
  if (NodePath.dirname(resolved) === resolved) return false;
  if (normalizeWorkspaceRoot(resolved) === normalizeWorkspaceRoot(NodeOS.homedir())) return false;
  try {
    const stat = await NodeFSP.stat(resolved);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Content-addressed shadow snapshot engine implementing `VcsCheckpointOps` for non-Git
 * workspaces (modeled after Cursor Shadow Checkpoints / Claude Code File History / VS Code
 * Local History): deduplicated SHA-256 blobs, mtime+size stat cache, automatic pre-rewind
 * safety snapshots, minimal atomic file restoration, unified diff generation, and quota GC.
 */
export function makeNonGitCheckpointOps(
  options: NonGitCheckpointOpsOptions = {},
): VcsCheckpointOps {
  const storageRoot = options.storageRoot ?? defaultStorageRoot();
  const quotaBytes = options.quotaBytes ?? NON_GIT_WORKSPACE_QUOTA_BYTES;
  const retentionMs = options.retentionMs ?? NON_GIT_RETENTION_MS;
  const now = options.now ?? (() => Date.now());

  const captureCheckpoint = (input: VcsCaptureCheckpointInput): Effect.Effect<void, VcsError> =>
    Effect.tryPromise({
      try: async () => {
        const wsDir = workspaceStorageDir(storageRoot, input.cwd);
        const excludes = normalizeExcludePaths(input.excludePaths);
        const nowMs = now();
        await scanAndCaptureWorkspace({
          cwd: input.cwd,
          wsDir,
          ref: String(input.checkpointRef),
          excludes,
          nowMs,
        });
        await runWorkspaceGarbageCollection({
          wsDir,
          quotaBytes,
          retentionMs,
          nowMs,
          protectedManifestKeys: new Set([manifestKeyForRef(String(input.checkpointRef))]),
        });
      },
      catch: (cause) => toVcsError("captureCheckpoint", input.cwd, cause),
    });

  const resolveCleanHead = (_cwd: string): Effect.Effect<string | null, VcsError> =>
    Effect.succeed(null);

  const captureHeadCheckpoint = (
    input: VcsCaptureHeadCheckpointInput,
  ): Effect.Effect<void, VcsError> =>
    captureCheckpoint({
      cwd: input.cwd,
      checkpointRef: input.checkpointRef,
    });

  const hasCheckpointRef = (
    input: Omit<VcsRestoreCheckpointInput, "fallbackToHead">,
  ): Effect.Effect<boolean, VcsError> =>
    Effect.tryPromise({
      try: async () => {
        const wsDir = workspaceStorageDir(storageRoot, input.cwd);
        const manifest = await readManifest(wsDir, String(input.checkpointRef));
        return manifest !== undefined;
      },
      catch: (cause) => toVcsError("hasCheckpointRef", input.cwd, cause),
    });

  const restoreCheckpoint = (input: VcsRestoreCheckpointInput): Effect.Effect<boolean, VcsError> =>
    Effect.tryPromise({
      try: async () => {
        const wsDir = workspaceStorageDir(storageRoot, input.cwd);
        const targetRef = String(input.checkpointRef);
        const targetManifest = await readManifest(wsDir, targetRef);
        if (targetManifest === undefined) {
          return false;
        }
        const excludes = normalizeExcludePaths(input.excludePaths);
        const nowMs = now();

        // Always take an automatic `pre-rewind` safety snapshot before modifying any workspace files.
        const safetyRef = `pre-rewind:${nowMs}:${Math.random().toString(16).slice(2, 8)}`;
        await scanAndCaptureWorkspace({
          cwd: input.cwd,
          wsDir,
          ref: safetyRef,
          excludes,
          nowMs,
        });

        const currentFiles = await collectCurrentManagedPaths(input.cwd, excludes);
        const statCache = await loadStatCache(wsDir);

        // 1. Restore missing or modified files from target manifest.
        for (const [relPath, entry] of Object.entries(targetManifest.files)) {
          if (isExcludedPath(relPath, excludes)) continue;
          const absTarget = NodePath.join(input.cwd, ...relPath.split("/"));
          const current = currentFiles.get(relPath);
          let matchesCurrent = false;
          if (current !== undefined && current.size === entry.size) {
            const cached = statCache.get(relPath);
            if (
              cached !== undefined &&
              cached.mtimeMs === current.mtimeMs &&
              cached.size === current.size &&
              cached.sha256 === entry.sha256
            ) {
              matchesCurrent = true;
            } else {
              try {
                const diskBytes = await NodeFSP.readFile(absTarget);
                const diskHash = NodeCrypto.createHash("sha256").update(diskBytes).digest("hex");
                if (diskHash === entry.sha256) {
                  matchesCurrent = true;
                }
              } catch {
                matchesCurrent = false;
              }
            }
          }
          if (matchesCurrent) continue;

          const blobPath = blobPathForHash(wsDir, entry.sha256);
          const content = await NodeFSP.readFile(blobPath);
          await NodeFSP.mkdir(NodePath.dirname(absTarget), { recursive: true });
          const tempPath = `${absTarget}.pmx-restore-${process.pid}-${Math.random().toString(16).slice(2)}.tmp`;
          await NodeFSP.writeFile(tempPath, content);
          try {
            if (process.platform !== "win32" && Number.isFinite(entry.mode)) {
              await NodeFSP.chmod(tempPath, entry.mode & 0o777).catch(() => undefined);
            }
            await NodeFSP.rename(tempPath, absTarget);
          } catch (renameErr) {
            await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
            throw renameErr;
          }
        }

        // 2. Remove managed files created after the target checkpoint (never touching ignored dirs/excludes).
        for (const [relPath, current] of currentFiles) {
          if (Object.prototype.hasOwnProperty.call(targetManifest.files, relPath)) continue;
          if (isExcludedPath(relPath, excludes)) continue;
          await NodeFSP.rm(current.absPath, { force: true });
          await pruneEmptyParents(input.cwd, NodePath.dirname(current.absPath));
        }

        return true;
      },
      catch: (cause) => toVcsError("restoreCheckpoint", input.cwd, cause),
    });

  const diffCheckpoints = (input: VcsDiffCheckpointsInput): Effect.Effect<string, VcsError> =>
    Effect.tryPromise({
      try: async () => {
        if (input.filePaths !== undefined && input.filePaths.length === 0) {
          return "";
        }
        const wsDir = workspaceStorageDir(storageRoot, input.cwd);
        const fromManifest = await readManifest(wsDir, String(input.fromCheckpointRef));
        const toManifest = await readManifest(wsDir, String(input.toCheckpointRef));
        if (fromManifest === undefined && toManifest === undefined) {
          return "";
        }
        const fromFiles = fromManifest?.files ?? {};
        const toFiles = toManifest?.files ?? {};
        const excludes = normalizeExcludePaths(input.excludePaths);
        const fileFilter =
          input.filePaths === undefined
            ? null
            : new Set(input.filePaths.map((p) => normalizeRelPath(p)));

        const allPaths = Array.from(
          new Set([...Object.keys(fromFiles), ...Object.keys(toFiles)]),
        ).sort();
        const maxBytes = input.maxOutputBytes ?? CHECKPOINT_DIFF_MAX_OUTPUT_BYTES;
        const format = input.format ?? "patch";
        const chunks: Array<string> = [];
        let totalBytes = 0;

        for (const relPath of allPaths) {
          if (isExcludedPath(relPath, excludes)) continue;
          if (fileFilter !== null && !fileFilter.has(relPath)) continue;
          const fromEntry = fromFiles[relPath];
          const toEntry = toFiles[relPath];
          if (fromEntry?.sha256 === toEntry?.sha256) continue;

          const fromBuf =
            fromEntry === undefined
              ? null
              : await NodeFSP.readFile(blobPathForHash(wsDir, fromEntry.sha256)).catch(() => null);
          const toBuf =
            toEntry === undefined
              ? null
              : await NodeFSP.readFile(blobPathForHash(wsDir, toEntry.sha256)).catch(() => null);

          const isBinary =
            isBinaryFilename(relPath) ||
            (fromBuf !== null && isLikelyBinaryBuffer(fromBuf)) ||
            (toBuf !== null && isLikelyBinaryBuffer(toBuf));

          let chunk = "";
          if (isBinary) {
            chunk =
              format === "numstat"
                ? `-\t-\t${relPath}\n`
                : `diff --git a/${relPath} b/${relPath}\nBinary files ${fromBuf ? `a/${relPath}` : "/dev/null"} and ${toBuf ? `b/${relPath}` : "/dev/null"} differ\n`;
          } else {
            const diff = buildUnifiedDiffForText({
              relPath,
              oldText: fromBuf === null ? null : fromBuf.toString("utf8"),
              newText: toBuf === null ? null : toBuf.toString("utf8"),
              ignoreWhitespace: input.ignoreWhitespace,
            });
            if (diff.added === 0 && diff.deleted === 0) continue;
            chunk =
              format === "numstat" ? `${diff.added}\t${diff.deleted}\t${relPath}\n` : diff.patch;
          }

          const chunkBytes = Buffer.byteLength(chunk, "utf8");
          if (totalBytes + chunkBytes > maxBytes) {
            break;
          }
          chunks.push(chunk);
          totalBytes += chunkBytes;
        }
        return chunks.join("");
      },
      catch: (cause) => toVcsError("diffCheckpoints", input.cwd, cause),
    });

  const listAuthoredPaths = (
    input: VcsListAuthoredPathsInput,
  ): Effect.Effect<ReadonlySet<string> | null, VcsError> =>
    Effect.tryPromise({
      try: async () => {
        const wsDir = workspaceStorageDir(storageRoot, input.cwd);
        const fromManifest = await readManifest(wsDir, String(input.fromCheckpointRef));
        const toManifest = await readManifest(wsDir, String(input.toCheckpointRef));
        if (fromManifest === undefined || toManifest === undefined) {
          return null;
        }
        const changed = new Set<string>();
        const allPaths = new Set([
          ...Object.keys(fromManifest.files),
          ...Object.keys(toManifest.files),
        ]);
        for (const relPath of allPaths) {
          if (fromManifest.files[relPath]?.sha256 !== toManifest.files[relPath]?.sha256) {
            changed.add(relPath);
          }
        }
        return changed;
      },
      catch: (cause) => toVcsError("listAuthoredPaths", input.cwd, cause),
    });

  const deleteCheckpointRefs = (
    input: VcsDeleteCheckpointRefsInput,
  ): Effect.Effect<void, VcsError> =>
    Effect.tryPromise({
      try: async () => {
        const wsDir = workspaceStorageDir(storageRoot, input.cwd);
        for (const ref of input.checkpointRefs) {
          await NodeFSP.rm(manifestPathForRef(wsDir, String(ref)), { force: true }).catch(
            () => undefined,
          );
        }
        await runWorkspaceGarbageCollection({
          wsDir,
          quotaBytes,
          retentionMs,
          nowMs: now(),
        });
      },
      catch: (cause) => toVcsError("deleteCheckpointRefs", input.cwd, cause),
    });

  return {
    captureCheckpoint,
    resolveCleanHead,
    captureHeadCheckpoint,
    hasCheckpointRef,
    restoreCheckpoint,
    diffCheckpoints,
    listAuthoredPaths,
    deleteCheckpointRefs,
  };
}
