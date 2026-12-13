import { mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import {
  DatabaseSync,
  type SQLInputValue,
  type SQLOutputValue,
  type StatementSync,
} from "node:sqlite";
import {
  MEMORY_KINDS,
  MEMORY_LIMITS,
  formatQqGroupNamespace,
  isScopeAllowedForNamespace,
  isValidMemoryNamespace,
  parsePluginScope,
  parseQqGroupScope,
  type CallerScope,
  type MemoryEntry,
  type MemoryKind,
  type MemoryNamespace,
  type MemoryQueryHit,
  type MemoryQueryRequest,
  type MemoryQueryResponse,
  type MemoryUpsertInput,
} from "@prismux/protocol";
import { validateTrustedCallerScope } from "./CollectorAndGuard.js";
import {
  loadSqliteVecExtension,
  type SqliteVecCandidateSource,
  type SqliteVecLoadStatus,
} from "./sqliteVecResolver.js";
import type { EmbeddingProvider } from "./embeddingProvider.js";
import {
  ScopedMemoryQueryCache,
  type ScopedQueryCacheOptions,
  type ScopedQueryCacheStats,
} from "./SessionMemoryRecallCache.js";
import type { ListEntriesOptions, MemoryStore, MemoryStoreConfig } from "./types.js";
import { generateUlid } from "./ulid.js";

const RRF_K = 60;
const SQLITE_VEC_MAX_K = 4096;
const SQLITE_IN_BATCH_SIZE = 900;
const MAX_PREPARED_STATEMENT_CACHE = 128;
export const MEMORY_DB_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024; // 64 MiB
export const DEFAULT_TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const DEFAULT_MAX_RECALL_SNAPSHOTS = 500;
export const DEFAULT_RECALL_SNAPSHOT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const DEFAULT_INCREMENTAL_VACUUM_PAGES = 1024;
export const DEFAULT_DAILY_MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24h

export interface MemoryCompactOptions {
  /** Soft-deleted `memory_entries` older than this threshold are hard-purged (default: 30d). */
  tombstoneMaxAgeMs?: number;
  /** Maximum rows retained in `memory_recall_snapshots` (default: 500). */
  maxRecallSnapshots?: number;
  /** Age threshold for pruning `memory_recall_snapshots` (default: 30d). */
  recallSnapshotMaxAgeMs?: number;
  /** Max pages reclaimed per `PRAGMA incremental_vacuum(N)` call (default: 1024). */
  incrementalVacuumPages?: number;
  /** Injectable clock for deterministic tests. */
  nowMs?: number;
}

export interface MemoryCompactResult {
  purgedTombstones: number;
  trimmedRecallSnapshots: number;
  walCheckpointed: boolean;
  incrementalVacuumRan: boolean;
  bytesBefore: number;
  bytesAfter: number;
  freedBytes: number;
  durationMs: number;
}

export interface SqliteMemoryStoreConfig extends MemoryStoreConfig {
  /** Optional built-in embedding generator; when absent, recall stays FTS-only. */
  embeddingProvider?: EmbeddingProvider;
  /**
   * Scope-isolated short-TTL query result cache (default: enabled, 256 slots / 300s).
   * Only transport-verified queries (explicit trustedCallerScope) are cached;
   * every mutation invalidates the whole cache. Pass false to disable.
   */
  queryCache?: ScopedMemoryQueryCache<MemoryQueryResponse> | ScopedQueryCacheOptions | false;
  /** Whether to attempt loading the `sqlite-vec` extension (default: true). */
  loadVectorExtension?: boolean;
  /** Optional explicit extension shared-library path override (for testing/packaging). */
  vectorExtensionPath?: string;
  /** Optional Electron `resourcesPath` override for packaged resource discovery & tests. */
  resourcesPath?: string | null;
  /** Whether to allow fallback `import("sqlite-vec")` lookup (default: true). */
  allowPackageImport?: boolean;
  /** Interval for daily unref'd background maintenance (default: 24h; 0 disables). */
  maintenanceIntervalMs?: number;
}

function measureSqliteFootprintBytes(dbPath: string): number {
  if (dbPath === ":memory:") return 0;
  let total = 0;
  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      const st = statSync(candidate);
      if (st.isFile()) total += st.size;
    } catch {
      // Sidecar files may not exist yet
    }
  }
  return total;
}

type DbRow = Record<string, SQLOutputValue>;

type ScopeClause =
  | {
      kind: "qq_group";
      groupId: string;
      sql: string;
      params: SQLInputValue[];
    }
  | {
      kind: "plugin";
      pluginId: string;
      sql: string;
      params: SQLInputValue[];
    }
  | {
      kind: "owner_chief";
      sql: string;
      params: SQLInputValue[];
    };

export function normalizeMemoryTags(raw?: readonly string[] | null): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item
      .replace(/[\r\n\t\u0000-\u001f\u007f]+/g, " ")
      .trim()
      .replace(/^#+/, "")
      .replace(/\s+/g, "-")
      .slice(0, MEMORY_LIMITS.maxTagChars);
    if (cleaned.length === 0) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MEMORY_LIMITS.maxTagsPerEntry) {
      break;
    }
  }
  return out;
}

function parseTagsJson(raw: SQLOutputValue | undefined): string[] {
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? normalizeMemoryTags(parsed as string[]) : [];
  } catch {
    return [];
  }
}

function buildFtsContent(content: string, tags: readonly string[]): string {
  if (tags.length === 0) {
    return content;
  }
  return `${content}\n${tags.join(" ")}`;
}

function mapRowToMemoryEntry(row: DbRow): MemoryEntry {
  return {
    id: String(row.id),
    namespace: String(row.namespace) as MemoryNamespace,
    kind: String(row.kind) as MemoryKind,
    title: String(row.title),
    content: String(row.content),
    tags: parseTagsJson(row.tags_json),
    sourceRef:
      row.source_ref === null || row.source_ref === undefined ? null : String(row.source_ref),
    importance: Number(row.importance),
    machineId: String(row.machine_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    deletedAt:
      row.deleted_at === null || row.deleted_at === undefined ? null : Number(row.deleted_at),
  };
}

function toEmbeddingFloat32(
  embedding: Float32Array | number[],
  expectedDims: number,
): Float32Array {
  const vec =
    embedding instanceof Float32Array ? new Float32Array(embedding) : Float32Array.from(embedding);

  if (vec.length !== expectedDims) {
    throw new RangeError(
      `Embedding dimension mismatch: expected ${expectedDims}, received ${vec.length}.`,
    );
  }

  for (let i = 0; i < vec.length; i += 1) {
    if (!Number.isFinite(vec[i])) {
      throw new RangeError(`Embedding contains non-finite value at index ${i}.`);
    }
  }
  return vec;
}

function escapeLikePattern(term: string): string {
  return term.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function quoteFts5Term(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

function bm25ToPositiveScore(bm25Rank: number): number {
  if (!Number.isFinite(bm25Rank)) {
    return 0.5;
  }
  // FTS5 bm25() returns negative scores where more negative = stronger match.
  // Logistic transform maps (-inf, +inf) monotonically into (0, 1) with stronger matches -> closer to 1.
  const clamped = Math.max(-50, Math.min(50, bm25Rank));
  return 1 / (1 + Math.exp(clamped));
}

const ENGLISH_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "for",
  "with",
  "from",
  "into",
  "about",
  "this",
  "that",
  "these",
  "those",
  "what",
  "which",
  "who",
  "whom",
  "where",
  "when",
  "why",
  "how",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "shall",
  "should",
  "can",
  "could",
  "may",
  "might",
  "must",
  "please",
  "help",
  "tell",
  "show",
  "give",
  "check",
  "our",
  "your",
  "their",
  "you",
  "we",
  "they",
  "it",
  "its",
  "of",
  "in",
  "on",
  "at",
  "to",
  "by",
  "as",
  "of",
  "work",
  "works",
]);

const CJK_FILLER_SPLIT_RE =
  /(?:帮我|请问|请帮我|麻烦|一下|看看|查一下|看一下|怎么|怎么样|什么|为什么|为何|如何|能不能|可以吗|可以|现在|目前|当前|今天|昨天|明天|这个|那个|这些|那些|以及|并且|还有|而且|如果|因为|所以|需要|想要|我想|我要|告诉我|说一下|聊一下|[的了呢吗吧啊呀哦嗯把被在是有和与对给要也都就很太还再又才])/gu;

const QUERY_PUNCT_SPLIT_RE = /[\s,，。！？!?;；：:()（）【】[\]「」『』《》"“”'‘’|、\r\n\t]+/u;
const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/u;
const MAX_PRECISION_QUERY_TERMS = 8;

function splitMixedScriptSegment(segment: string): string[] {
  if (!CJK_CHAR_RE.test(segment)) {
    return [segment];
  }
  const pieces = segment.match(/[\u3400-\u9fff\uf900-\ufaff]+|[^\u3400-\u9fff\uf900-\ufaff]+/gu);
  return pieces ? pieces.filter((p) => p.length > 0) : [segment];
}

/**
 * Extracts concise, high-signal query terms from both explicit keyword searches
 * (e.g. `C++`, `100%`, `AI`, `混合记忆引擎`) and natural-language Chinese/English prompts
 * so recall stays small and precise without falling back to noisy filler-word matches.
 */
export function extractPrecisionQueryTerms(cleanedQuery: string): string[] {
  const rawSegments = cleanedQuery
    .split(QUERY_PUNCT_SPLIT_RE)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (rawSegments.length === 0) {
    return [];
  }

  const expanded: string[] = [];
  for (const segment of rawSegments) {
    for (const part of splitMixedScriptSegment(segment)) {
      if (CJK_CHAR_RE.test(part)) {
        if ([...part].length <= 4) {
          expanded.push(part);
        } else {
          const stripped = part
            .split(CJK_FILLER_SPLIT_RE)
            .map((s) => s.trim())
            .filter((s) => [...s].length >= 2);
          if (stripped.length > 0) {
            expanded.push(...stripped);
          } else {
            expanded.push(part);
          }
        }
      } else {
        expanded.push(part);
      }
    }
  }

  const filtered = expanded.filter((term) => {
    const lower = term.toLowerCase();
    if (ENGLISH_STOP_WORDS.has(lower)) {
      return false;
    }
    if (!CJK_CHAR_RE.test(term) && term.length === 1 && /^[a-z0-9]$/i.test(term)) {
      return false;
    }
    return true;
  });

  const pool = filtered.length > 0 ? filtered : rawSegments;
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const term of pool) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(term);
  }

  if (unique.length <= MAX_PRECISION_QUERY_TERMS) {
    return unique;
  }

  // Keep the highest-signal longest terms in original order for long conversational prompts.
  const ranked = unique
    .map((term, index) => ({ term, index, len: [...term].length }))
    .sort((a, b) => b.len - a.len || a.index - b.index)
    .slice(0, MAX_PRECISION_QUERY_TERMS)
    .sort((a, b) => a.index - b.index);
  return ranked.map((item) => item.term);
}

function scorePrecisionHit(
  entry: MemoryEntry,
  baseScore: number,
  terms: readonly string[],
  nowMs: number,
): { score: number; matchedCount: number; hasSpecificTitleHit: boolean } {
  const titleLower = entry.title.toLowerCase();
  const contentLower = entry.content.toLowerCase();
  const tagsLower = (entry.tags ?? []).join(" ").toLowerCase();
  let matchedCount = 0;
  let titleHits = 0;
  let hasSpecificTitleHit = false;

  for (const term of terms) {
    const needle = term.toLowerCase();
    const inTitle = titleLower.includes(needle);
    const inTags = tagsLower.length > 0 && tagsLower.includes(needle);
    const inContent = contentLower.includes(needle);
    if (inTitle || inTags || inContent) {
      matchedCount += 1;
      if (inTitle || inTags) {
        titleHits += 1;
        const codepoints = [...needle].length;
        if (codepoints >= 3 || (CJK_CHAR_RE.test(needle) && codepoints >= 2)) {
          hasSpecificTitleHit = true;
        }
      }
    }
  }

  const coverage = terms.length > 0 ? matchedCount / terms.length : 1;
  const titleBonus = terms.length > 0 ? (titleHits / terms.length) * 0.12 : 0;
  const importanceBoost = Math.max(0, Math.min(1, entry.importance)) * 0.12;
  const ageDays = Math.max(0, (nowMs - entry.updatedAt) / (24 * 60 * 60 * 1000));
  const recencyBoost = (1 / (1 + ageDays / 30)) * 0.06;
  const blended = Math.min(
    1,
    baseScore * 0.45 + coverage * 0.35 + titleBonus + importanceBoost + recencyBoost,
  );
  return { score: blended, matchedCount, hasSpecificTitleHit };
}

function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      if (db.isTransaction) {
        db.exec("ROLLBACK");
      }
    } catch {
      // Preserve the original failure.
    }
    throw error;
  }
}

/**
 * Single-file SQLite WAL + FTS5 (trigram) + sqlite-vec hybrid memory engine
 * with hardcoded SQL-level physical scope isolation.
 */
export class SqliteMemoryStore implements MemoryStore {
  readonly config: SqliteMemoryStoreConfig;
  private db: DatabaseSync | undefined;
  private readonly stmtCache = new Map<string, StatementSync>();
  private vecEnabled = false;
  private vecRowCountCache: number | null = null;
  private vecVersion: string | null = null;
  private vecExtensionPath: string | null = null;
  private vecSource: SqliteVecCandidateSource | null = null;
  private vecLoadError: string | null = null;
  private maintenanceTimer: ReturnType<typeof setInterval> | undefined;
  private readonly queryCache: ScopedMemoryQueryCache<MemoryQueryResponse> | null;

  constructor(config: SqliteMemoryStoreConfig) {
    if (!Number.isInteger(config.embeddingDimensions) || config.embeddingDimensions <= 0) {
      throw new RangeError(
        `Invalid embeddingDimensions: ${config.embeddingDimensions}; expected positive integer.`,
      );
    }
    this.config = config;
    this.queryCache =
      config.queryCache === false
        ? null
        : config.queryCache instanceof ScopedMemoryQueryCache
          ? config.queryCache
          : new ScopedMemoryQueryCache<MemoryQueryResponse>(config.queryCache ?? {});
  }

  getQueryCacheStats(): ScopedQueryCacheStats | null {
    return this.queryCache?.stats() ?? null;
  }

  private invalidateQueryCache(): void {
    this.queryCache?.invalidateAll();
  }

  isVectorSearchEnabled(): boolean {
    return this.vecEnabled;
  }

  getRetrievalMode(): "fts5+sqlite-vec" | "fts5-only" {
    return this.vecEnabled ? "fts5+sqlite-vec" : "fts5-only";
  }

  getVectorExtensionVersion(): string | null {
    return this.vecVersion;
  }

  getVectorExtensionPath(): string | null {
    return this.vecExtensionPath;
  }

  getVectorExtensionStatus(): SqliteVecLoadStatus {
    return {
      loaded: this.vecEnabled,
      mode: this.getRetrievalMode(),
      version: this.vecVersion,
      extensionPath: this.vecExtensionPath,
      source: this.vecSource,
      error: this.vecLoadError,
    };
  }

  async initialize(): Promise<void> {
    if (this.db !== undefined) {
      return;
    }

    if (this.config.dbPath !== ":memory:") {
      mkdirSync(dirname(this.config.dbPath), { recursive: true });
    }

    const db = new DatabaseSync(this.config.dbPath, { allowExtension: true });
    try {
      db.exec("PRAGMA auto_vacuum = INCREMENTAL;");
      if (this.config.enableWal) {
        db.exec("PRAGMA journal_mode = WAL;");
      }
      db.exec(
        `PRAGMA journal_size_limit = ${MEMORY_DB_JOURNAL_SIZE_LIMIT_BYTES}; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000;`,
      );

      db.exec(`
        CREATE TABLE IF NOT EXISTS memory_entries (
          id TEXT PRIMARY KEY,
          namespace TEXT NOT NULL CHECK (
            namespace = 'private/chief'
            OR namespace LIKE 'workspace/%'
            OR namespace LIKE 'social/qq-group-%'
          ),
          kind TEXT NOT NULL CHECK (
            kind IN ('episodic', 'fact', 'preference', 'member_profile', 'handoff_note')
          ),
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          tags_json TEXT NOT NULL DEFAULT '[]',
          source_ref TEXT,
          importance REAL NOT NULL DEFAULT 0.5,
          machine_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          deleted_at INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_memory_ns_updated
          ON memory_entries(namespace, updated_at DESC);

        CREATE INDEX IF NOT EXISTS idx_memory_ns_active_updated
          ON memory_entries(namespace, updated_at DESC)
          WHERE deleted_at IS NULL;

        CREATE INDEX IF NOT EXISTS idx_memory_active_updated
          ON memory_entries(updated_at DESC, id DESC)
          WHERE deleted_at IS NULL;

        CREATE INDEX IF NOT EXISTS idx_memory_ns_active_updated_id
          ON memory_entries(namespace, updated_at DESC, id DESC)
          WHERE deleted_at IS NULL;

        CREATE INDEX IF NOT EXISTS idx_memory_deleted_at
          ON memory_entries(deleted_at)
          WHERE deleted_at IS NOT NULL;

        CREATE INDEX IF NOT EXISTS idx_memory_ns_source_ref
          ON memory_entries(namespace, source_ref);

        CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
          id UNINDEXED,
          namespace UNINDEXED,
          title,
          content,
          tokenize = 'trigram'
        );

        CREATE TABLE IF NOT EXISTS memory_recall_snapshots (
          session_id TEXT NOT NULL,
          caller_scope TEXT NOT NULL,
          query_text TEXT NOT NULL,
          frozen_block TEXT NOT NULL,
          entries_json TEXT NOT NULL,
          revisions_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (session_id, caller_scope)
        );

        CREATE INDEX IF NOT EXISTS idx_memory_recall_updated
          ON memory_recall_snapshots(updated_at DESC);
      `);

      // Zero-loss automatic schema migration for existing memory.db files created before `tags_json`.
      const columns = db.prepare("PRAGMA table_info(memory_entries)").all() as Array<{
        name?: unknown;
      }>;
      const hasTagsColumn = columns.some((col) => col.name === "tags_json");
      if (!hasTagsColumn) {
        db.exec("ALTER TABLE memory_entries ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
      }

      this.vecEnabled = false;
      this.vecVersion = null;
      this.vecExtensionPath = null;
      this.vecSource = null;
      this.vecLoadError = null;
      if (this.config.loadVectorExtension !== false) {
        const vecLoad = await loadSqliteVecExtension(db, {
          ...(this.config.vectorExtensionPath !== undefined
            ? { explicitPath: this.config.vectorExtensionPath }
            : {}),
          ...(this.config.resourcesPath !== undefined
            ? { resourcesPath: this.config.resourcesPath }
            : {}),
          ...(this.config.allowPackageImport !== undefined
            ? { allowPackageImport: this.config.allowPackageImport }
            : {}),
        });
        if (vecLoad.loaded) {
          try {
            db.exec(
              `CREATE VIRTUAL TABLE IF NOT EXISTS memory_vec USING vec0(id TEXT PRIMARY KEY, embedding FLOAT[${this.config.embeddingDimensions}] distance_metric=cosine)`,
            );
            this.vecEnabled = true;
            this.vecVersion = vecLoad.version;
            this.vecExtensionPath = vecLoad.extensionPath;
            this.vecSource = vecLoad.source;
            this.vecLoadError = null;
          } catch (error) {
            this.vecEnabled = false;
            this.vecVersion = null;
            this.vecExtensionPath = null;
            this.vecSource = null;
            this.vecLoadError = `创建 memory_vec 虚拟表失败：${
              error instanceof Error ? error.message : String(error)
            }`;
          }
        } else {
          this.vecLoadError = vecLoad.error;
        }
      } else {
        this.vecLoadError = "已显式禁用 sqlite-vec 扩展加载（loadVectorExtension=false）。";
      }

      this.stmtCache.clear();
      this.vecRowCountCache = null;
      this.db = db;
      this.scheduleDailyMaintenance();
    } catch (error) {
      this.stmtCache.clear();
      this.vecRowCountCache = null;
      try {
        if (db.isOpen) {
          db.close();
        }
      } catch {
        // Ignore close error on failed initialization.
      }
      throw error;
    }
  }

  private prepareCached(db: DatabaseSync, sql: string): StatementSync {
    const cached = this.stmtCache.get(sql);
    if (cached !== undefined) {
      return cached;
    }
    if (this.stmtCache.size >= MAX_PREPARED_STATEMENT_CACHE) {
      const oldestKey = this.stmtCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.stmtCache.delete(oldestKey);
      }
    }
    const stmt = db.prepare(sql);
    this.stmtCache.set(sql, stmt);
    return stmt;
  }

  private deleteFtsEntry(
    db: DatabaseSync,
    id: string,
    entryRowid: SQLOutputValue | undefined,
    fallbackScanIfUnaligned: boolean,
  ): void {
    if (typeof entryRowid === "number" || typeof entryRowid === "bigint") {
      const aligned = this.prepareCached(
        db,
        "DELETE FROM memory_fts WHERE rowid = ? AND id = ?",
      ).run(entryRowid, id);
      if (Number(aligned.changes) > 0) {
        return;
      }
    }
    if (fallbackScanIfUnaligned) {
      this.prepareCached(db, "DELETE FROM memory_fts WHERE id = ?").run(id);
    }
  }

  private insertFtsEntry(
    db: DatabaseSync,
    entryRowid: SQLOutputValue | undefined,
    id: string,
    namespace: string,
    title: string,
    content: string,
  ): void {
    if (typeof entryRowid === "number" || typeof entryRowid === "bigint") {
      try {
        this.prepareCached(
          db,
          "INSERT INTO memory_fts (rowid, id, namespace, title, content) VALUES (?, ?, ?, ?, ?)",
        ).run(entryRowid, id, namespace, title, content);
        return;
      } catch {
        // Legacy unaligned memory.db may already hold a different row at this FTS rowid;
        // fall back cleanly to auto-assigned FTS rowid with zero schema migration.
      }
    }
    this.prepareCached(
      db,
      "INSERT INTO memory_fts (id, namespace, title, content) VALUES (?, ?, ?, ?)",
    ).run(id, namespace, title, content);
  }

  // Best-effort vector generation: provider absence/failure/dimension mismatch
  // degrades that entry (or query) to FTS-only instead of failing the write.
  private async generateEmbeddings(
    texts: readonly string[],
  ): Promise<Array<Float32Array | undefined>> {
    const provider = this.config.embeddingProvider;
    if (provider === undefined || !this.vecEnabled) {
      return texts.map(() => undefined);
    }
    try {
      const vectors = await provider.embed(texts);
      return texts.map((_, index) => {
        const vector = vectors[index];
        return vector !== undefined &&
          vector.length === this.config.embeddingDimensions &&
          vector.every((value) => Number.isFinite(value))
          ? vector
          : undefined;
      });
    } catch {
      return texts.map(() => undefined);
    }
  }

  private validateAndNormalizeUpsert(
    input: MemoryUpsertInput,
    embedding?: Float32Array | number[],
  ): {
    input: MemoryUpsertInput;
    cleanTitle: string;
    cleanContent: string;
    tags: string[] | undefined;
    importance: number;
    sourceRef: string | null;
    dedupeBySourceRef: boolean;
    normalizedEmbedding: Float32Array | undefined;
  } {
    if (!isValidMemoryNamespace(input.namespace)) {
      throw new Error(`Invalid memory namespace: "${input.namespace}"`);
    }
    if (!MEMORY_KINDS.includes(input.kind)) {
      throw new Error(`Invalid memory kind: "${input.kind}"`);
    }

    const rawImportance = input.importance ?? 0.5;
    if (!Number.isFinite(rawImportance)) {
      throw new RangeError(`Invalid memory importance: ${String(rawImportance)}`);
    }
    const importance = Math.max(0, Math.min(1, rawImportance));

    const cleanContent = input.content.replace(/\0/g, "").trim();
    const rawTitle = input.title.replace(/[\r\n\t\0]+/g, " ").trim();
    const cleanTitle =
      rawTitle.length > 0 ? rawTitle : cleanContent.replace(/\s+/g, " ").slice(0, 48) || "(无标题)";

    const tags = input.tags !== undefined ? normalizeMemoryTags(input.tags) : undefined;

    const normalizedEmbedding =
      this.vecEnabled && embedding !== undefined
        ? toEmbeddingFloat32(embedding, this.config.embeddingDimensions)
        : undefined;

    const sourceRef =
      input.sourceRef === undefined ||
      input.sourceRef === null ||
      input.sourceRef.trim().length === 0
        ? null
        : input.sourceRef.trim();

    return {
      input,
      cleanTitle,
      cleanContent,
      tags,
      importance,
      sourceRef,
      dedupeBySourceRef: input.dedupeBySourceRef === true,
      normalizedEmbedding,
    };
  }

  private upsertSingleInTransaction(
    db: DatabaseSync,
    prepared: {
      input: MemoryUpsertInput;
      cleanTitle: string;
      cleanContent: string;
      tags: string[] | undefined;
      importance: number;
      sourceRef: string | null;
      dedupeBySourceRef: boolean;
      normalizedEmbedding: Float32Array | undefined;
    },
    now: number,
  ): MemoryEntry {
    const {
      input,
      cleanTitle,
      cleanContent,
      tags,
      importance,
      sourceRef,
      dedupeBySourceRef,
      normalizedEmbedding,
    } = prepared;
    let existingRow: DbRow | undefined;
    let matchedExactDuplicate = false;

    if (input.id !== undefined && input.id.trim().length > 0) {
      existingRow = this.prepareCached(
        db,
        "SELECT rowid, id, created_at, updated_at, deleted_at, tags_json, importance FROM memory_entries WHERE id = ? LIMIT 1",
      ).get(input.id.trim());
    } else if (dedupeBySourceRef && sourceRef !== null) {
      existingRow = this.prepareCached(
        db,
        "SELECT rowid, id, created_at, updated_at, deleted_at, tags_json, importance FROM memory_entries WHERE namespace = ? AND source_ref = ? AND deleted_at IS NULL LIMIT 1",
      ).get(input.namespace, sourceRef);
    } else {
      // Never reuse an existing ID merely because two distinct memories share a provenance
      // `sourceRef` (e.g. `thread:<id>` or `manual-ui`). Only deduplicate exact active copies.
      existingRow = this.prepareCached(
        db,
        "SELECT rowid, id, created_at, updated_at, deleted_at, tags_json, importance FROM memory_entries WHERE namespace = ? AND kind = ? AND title = ? AND content = ? AND deleted_at IS NULL LIMIT 1",
      ).get(input.namespace, input.kind, cleanTitle, cleanContent);
      matchedExactDuplicate = existingRow !== undefined;
    }

    const explicitId = input.id?.trim();
    const id = existingRow
      ? String(existingRow.id)
      : explicitId && explicitId.length > 0
        ? explicitId
        : generateUlid(now);
    const createdAt = existingRow ? Number(existingRow.created_at) : now;
    const updatedAt = existingRow
      ? Math.max(now, Number(existingRow.updated_at ?? existingRow.created_at))
      : now;

    const existingTags = existingRow ? parseTagsJson(existingRow.tags_json) : [];
    const resolvedTags = matchedExactDuplicate
      ? normalizeMemoryTags([...existingTags, ...(tags ?? [])])
      : tags !== undefined
        ? tags
        : existingTags;
    const resolvedImportance = matchedExactDuplicate
      ? Math.max(importance, Number(existingRow?.importance ?? importance))
      : importance;
    const tagsJson = JSON.stringify(resolvedTags);

    const upsertedRow = this.prepareCached(
      db,
      `INSERT INTO memory_entries (
          id, namespace, kind, title, content, tags_json, source_ref, importance, machine_id, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(id) DO UPDATE SET
          namespace = excluded.namespace,
          kind = excluded.kind,
          title = excluded.title,
          content = excluded.content,
          tags_json = excluded.tags_json,
          source_ref = excluded.source_ref,
          importance = excluded.importance,
          machine_id = excluded.machine_id,
          updated_at = excluded.updated_at,
          deleted_at = NULL
        RETURNING rowid`,
    ).get(
      id,
      input.namespace,
      input.kind,
      cleanTitle,
      cleanContent,
      tagsJson,
      sourceRef,
      resolvedImportance,
      input.machineId,
      createdAt,
      updatedAt,
    );

    const entryRowid = upsertedRow?.rowid ?? existingRow?.rowid;

    if (existingRow !== undefined) {
      this.deleteFtsEntry(db, id, entryRowid, existingRow.deleted_at === null);
    }
    this.insertFtsEntry(
      db,
      entryRowid,
      id,
      input.namespace,
      cleanTitle,
      buildFtsContent(cleanContent, resolvedTags),
    );

    if (this.vecEnabled) {
      if (existingRow !== undefined) {
        const delVec = this.prepareCached(db, "DELETE FROM memory_vec WHERE id = ?").run(id);
        if (this.vecRowCountCache !== null && Number(delVec.changes) > 0) {
          this.vecRowCountCache = Math.max(0, this.vecRowCountCache - Number(delVec.changes));
        }
      }
      if (normalizedEmbedding !== undefined) {
        this.prepareCached(db, "INSERT INTO memory_vec (id, embedding) VALUES (?, ?)").run(
          id,
          normalizedEmbedding,
        );
        if (this.vecRowCountCache !== null) {
          this.vecRowCountCache += 1;
        }
      }
    }

    return {
      id,
      namespace: input.namespace,
      kind: input.kind,
      title: cleanTitle,
      content: cleanContent,
      tags: resolvedTags,
      sourceRef,
      importance: resolvedImportance,
      machineId: input.machineId,
      createdAt,
      updatedAt,
      deletedAt: null,
    };
  }

  async upsert(
    input: MemoryUpsertInput,
    embedding?: Float32Array | number[],
  ): Promise<MemoryEntry> {
    const db = this.requireDb();
    const effectiveEmbedding =
      embedding ?? (await this.generateEmbeddings([`${input.title}\n${input.content}`]))[0];
    const prepared = this.validateAndNormalizeUpsert(input, effectiveEmbedding);
    const now = Date.now();
    const result = runInTransaction(db, () => this.upsertSingleInTransaction(db, prepared, now));
    this.invalidateQueryCache();
    return result;
  }

  /**
   * Atomically upserts a batch of memory entries inside a single SQLite transaction.
   * Avoids per-row WAL fsync overhead during bulk restores and sync merges.
   */
  async upsertBatch(
    items: ReadonlyArray<{
      input: MemoryUpsertInput;
      embedding?: Float32Array | number[];
    }>,
  ): Promise<MemoryEntry[]> {
    const db = this.requireDb();
    if (items.length === 0) {
      return [];
    }
    const missingIndexes = items.flatMap((item, index) =>
      item.embedding === undefined ? [index] : [],
    );
    const generatedByIndex = new Map<number, Float32Array>();
    if (missingIndexes.length > 0) {
      const generated = await this.generateEmbeddings(
        missingIndexes.map((index) => {
          const input = items[index]!.input;
          return `${input.title}\n${input.content}`;
        }),
      );
      missingIndexes.forEach((itemIndex, position) => {
        const vector = generated[position];
        if (vector !== undefined) generatedByIndex.set(itemIndex, vector);
      });
    }
    const preparedItems = items.map((item, index) =>
      this.validateAndNormalizeUpsert(item.input, item.embedding ?? generatedByIndex.get(index)),
    );
    const now = Date.now();
    const results = runInTransaction(db, () => {
      const entries: MemoryEntry[] = new Array(preparedItems.length);
      for (let i = 0; i < preparedItems.length; i += 1) {
        entries[i] = this.upsertSingleInTransaction(db, preparedItems[i]!, now);
      }
      return entries;
    });
    this.invalidateQueryCache();
    return results;
  }

  async softDelete(id: string, deletedAt?: number): Promise<boolean> {
    const db = this.requireDb();
    const ts = deletedAt ?? Date.now();
    if (!Number.isFinite(ts)) {
      throw new RangeError(`Invalid deletedAt timestamp: ${String(deletedAt)}`);
    }

    const deleted = runInTransaction(db, () => {
      const existingRow = this.prepareCached(
        db,
        "SELECT rowid, deleted_at FROM memory_entries WHERE id = ? LIMIT 1",
      ).get(id);
      if (!existingRow || existingRow.deleted_at !== null) {
        return false;
      }

      const result = this.prepareCached(
        db,
        "UPDATE memory_entries SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
      ).run(ts, ts, id);

      if (Number(result.changes) <= 0) {
        return false;
      }

      this.deleteFtsEntry(db, id, existingRow.rowid, true);
      if (this.vecEnabled) {
        const delVec = this.prepareCached(db, "DELETE FROM memory_vec WHERE id = ?").run(id);
        if (this.vecRowCountCache !== null && Number(delVec.changes) > 0) {
          this.vecRowCountCache = Math.max(0, this.vecRowCountCache - Number(delVec.changes));
        }
      }

      return true;
    });
    if (deleted) {
      this.invalidateQueryCache();
    }
    return deleted;
  }

  async getById(id: string, trustedCallerScope: CallerScope): Promise<MemoryEntry | null> {
    const db = this.requireDb();
    const scopeClause = this.buildScopeClause(trustedCallerScope);
    if (scopeClause === null) {
      return null;
    }

    const row = this.prepareCached(
      db,
      `SELECT id, namespace, kind, title, content, tags_json, source_ref, importance, machine_id, created_at, updated_at, deleted_at
       FROM memory_entries m
       WHERE m.id = ? AND ${scopeClause.sql}
       LIMIT 1`,
    ).get(id, ...scopeClause.params);

    if (!row) {
      return null;
    }
    const entry = mapRowToMemoryEntry(row);
    if (
      scopeClause.kind === "qq_group" &&
      entry.namespace !== formatQqGroupNamespace(scopeClause.groupId)
    ) {
      return null;
    }
    return entry;
  }

  /**
   * Batch-fetches active memory entries by ID under strict physical scope isolation.
   * Slices large ID arrays into batches of 900 to stay well below SQLite's 32,766 parameter limit.
   * For `qq_group:<gid>`, SQL unconditionally binds `namespace = 'social/qq-group-' || ? AND deleted_at IS NULL`.
   */
  async getEntriesByIds(
    ids: readonly string[],
    trustedCallerScope: CallerScope,
  ): Promise<MemoryEntry[]> {
    const db = this.requireDb();
    const uniqueIds = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
    if (uniqueIds.length === 0) {
      return [];
    }

    const scopeClause = this.buildScopeClause(trustedCallerScope, undefined, false);
    if (scopeClause === null) {
      return [];
    }

    const entries: MemoryEntry[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += SQLITE_IN_BATCH_SIZE) {
      const batch = uniqueIds.slice(offset, offset + SQLITE_IN_BATCH_SIZE);
      const placeholders = batch.map(() => "?").join(", ");
      const sql = `SELECT id, namespace, kind, title, content, tags_json, source_ref, importance, machine_id, created_at, updated_at, deleted_at
         FROM memory_entries m
         WHERE m.id IN (${placeholders})
           AND ${scopeClause.sql}`;
      const stmt =
        batch.length === SQLITE_IN_BATCH_SIZE || batch.length <= 16
          ? this.prepareCached(db, sql)
          : db.prepare(sql);
      const rows = stmt.all(...batch, ...scopeClause.params);
      for (const row of rows) {
        entries.push(mapRowToMemoryEntry(row));
      }
    }

    if (scopeClause.kind === "qq_group") {
      const expectedNamespace = formatQqGroupNamespace(scopeClause.groupId);
      return entries.filter((entry) => entry.namespace === expectedNamespace);
    }
    return entries;
  }

  /**
   * Persists a session-level frozen prompt-cache recall snapshot keyed strictly by `(sessionId, callerScope)`.
   */
  saveRecallSnapshotRecord(record: {
    sessionId: string;
    callerScope: CallerScope;
    queryText: string;
    frozenBlock: string;
    entriesJson: string;
    revisionsJson: string;
    createdAt: number;
    updatedAt: number;
  }): void {
    const db = this.requireDb();
    const verifiedScope = validateTrustedCallerScope(record.callerScope);
    this.prepareCached(
      db,
      `INSERT INTO memory_recall_snapshots (
        session_id, caller_scope, query_text, frozen_block, entries_json, revisions_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id, caller_scope) DO UPDATE SET
        query_text = excluded.query_text,
        frozen_block = excluded.frozen_block,
        entries_json = excluded.entries_json,
        revisions_json = excluded.revisions_json,
        updated_at = excluded.updated_at`,
    ).run(
      record.sessionId,
      verifiedScope,
      record.queryText,
      record.frozenBlock,
      record.entriesJson,
      record.revisionsJson,
      record.createdAt,
      record.updatedAt,
    );
  }

  /**
   * Loads a persisted recall snapshot strictly bound to `(sessionId, trustedCallerScope)`.
   */
  loadRecallSnapshotRecord(
    sessionId: string,
    trustedCallerScope: CallerScope,
  ): {
    sessionId: string;
    callerScope: CallerScope;
    queryText: string;
    frozenBlock: string;
    entriesJson: string;
    revisionsJson: string;
    createdAt: number;
    updatedAt: number;
  } | null {
    const db = this.requireDb();
    const verifiedScope = validateTrustedCallerScope(trustedCallerScope);
    const row = this.prepareCached(
      db,
      `SELECT session_id, caller_scope, query_text, frozen_block, entries_json, revisions_json, created_at, updated_at
       FROM memory_recall_snapshots
       WHERE session_id = ? AND caller_scope = ?
       LIMIT 1`,
    ).get(sessionId, verifiedScope);
    if (!row) {
      return null;
    }
    return {
      sessionId: String(row.session_id),
      callerScope: validateTrustedCallerScope(String(row.caller_scope)),
      queryText: String(row.query_text),
      frozenBlock: String(row.frozen_block),
      entriesJson: String(row.entries_json),
      revisionsJson: String(row.revisions_json),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  deleteRecallSnapshotRecord(sessionId: string, trustedCallerScope: CallerScope): boolean {
    const db = this.requireDb();
    const verifiedScope = validateTrustedCallerScope(trustedCallerScope);
    const res = this.prepareCached(
      db,
      "DELETE FROM memory_recall_snapshots WHERE session_id = ? AND caller_scope = ?",
    ).run(sessionId, verifiedScope);
    return Number(res.changes) > 0;
  }

  async listEntries(
    trustedCallerScope: CallerScope,
    options?: ListEntriesOptions,
  ): Promise<MemoryEntry[]> {
    const db = this.requireDb();
    const scopeClause = this.buildScopeClause(
      trustedCallerScope,
      options?.namespaces,
      options?.includeDeleted ?? false,
    );
    if (scopeClause === null) {
      return [];
    }

    const kindClause = this.buildKindClause(options?.kinds);
    if (kindClause === null) {
      return [];
    }

    const limit = Math.max(1, Math.min(1000, Math.floor(options?.limit ?? 100)));
    const offset = Math.max(0, Math.floor(options?.offset ?? 0));

    const rows = this.prepareCached(
      db,
      `SELECT id, namespace, kind, title, content, tags_json, source_ref, importance, machine_id, created_at, updated_at, deleted_at
       FROM memory_entries m
       WHERE ${scopeClause.sql}
         ${kindClause.sql}
       ORDER BY m.updated_at DESC, m.id DESC
       LIMIT ? OFFSET ?`,
    ).all(...scopeClause.params, ...kindClause.params, limit, offset);

    const entries = rows.map(mapRowToMemoryEntry);
    if (scopeClause.kind === "qq_group") {
      const expectedNamespace = formatQqGroupNamespace(scopeClause.groupId);
      return entries.filter((entry) => entry.namespace === expectedNamespace);
    }
    return entries;
  }

  /**
   * Computes namespace & kind distribution counts and latest updated timestamp directly
   * in SQL (GROUP BY) instead of paginating full entry payloads in JavaScript.
   */
  async getStats(trustedCallerScope: CallerScope): Promise<{
    totalEntries: number;
    byNamespace: Record<string, number>;
    byKind: Record<string, number>;
    latestUpdatedAt: number | null;
  }> {
    const db = this.requireDb();
    const scopeClause = this.buildScopeClause(trustedCallerScope, undefined, false);
    if (scopeClause === null) {
      return {
        totalEntries: 0,
        byNamespace: {},
        byKind: {},
        latestUpdatedAt: null,
      };
    }

    const nsRows = this.prepareCached(
      db,
      `SELECT m.namespace AS namespace, COUNT(*) AS cnt, MAX(m.updated_at) AS latest_updated_at
       FROM memory_entries m
       WHERE ${scopeClause.sql}
       GROUP BY m.namespace`,
    ).all(...scopeClause.params) as Array<{
      namespace?: unknown;
      cnt?: unknown;
      latest_updated_at?: unknown;
    }>;

    const kindRows = this.prepareCached(
      db,
      `SELECT m.kind AS kind, COUNT(*) AS cnt
       FROM memory_entries m
       WHERE ${scopeClause.sql}
       GROUP BY m.kind`,
    ).all(...scopeClause.params) as Array<{ kind?: unknown; cnt?: unknown }>;

    const byNamespace: Record<string, number> = {};
    let totalEntries = 0;
    let latestUpdatedAt: number | null = null;
    const expectedQqNs =
      scopeClause.kind === "qq_group" ? formatQqGroupNamespace(scopeClause.groupId) : null;

    for (const row of nsRows) {
      if (typeof row.namespace !== "string") continue;
      if (expectedQqNs !== null && row.namespace !== expectedQqNs) continue;
      const count = Number(row.cnt ?? 0);
      if (count <= 0) continue;
      byNamespace[row.namespace] = count;
      totalEntries += count;
      const updated = Number(row.latest_updated_at ?? 0);
      if (Number.isFinite(updated) && (latestUpdatedAt === null || updated > latestUpdatedAt)) {
        latestUpdatedAt = updated;
      }
    }

    const byKind: Record<string, number> = {};
    for (const row of kindRows) {
      if (typeof row.kind !== "string") continue;
      const count = Number(row.cnt ?? 0);
      if (count > 0) {
        byKind[row.kind] = count;
      }
    }

    return { totalEntries, byNamespace, byKind, latestUpdatedAt };
  }

  async query(
    request: MemoryQueryRequest,
    trustedCallerScope?: CallerScope,
    queryEmbedding?: Float32Array | number[],
  ): Promise<MemoryQueryResponse> {
    const db = this.requireDb();

    // Transport-injected trustedCallerScope always overrides payload-level fields.
    const rawScope =
      trustedCallerScope ??
      (request as { _callerScope?: CallerScope })._callerScope ??
      request.callerScope;
    const scopeClause = this.buildScopeClause(rawScope, request.namespaces);
    const mode = request.mode ?? "hybrid";
    const canRunVector = this.vecEnabled && queryEmbedding !== undefined && mode !== "fts";

    if (scopeClause === null) {
      return {
        hits: [],
        totalCandidates: 0,
        degradedToFtsOnly: !canRunVector,
      };
    }

    const kindClause = this.buildKindClause(request.kinds);
    if (kindClause === null) {
      return {
        hits: [],
        totalCandidates: 0,
        degradedToFtsOnly: !canRunVector,
      };
    }

    const limit = Math.max(1, Math.min(200, Math.floor(request.limit ?? 10)));
    const candidateLimit = Math.min(SQLITE_VEC_MAX_K, Math.max(limit * 10, 100));
    const cleanedQuery = request.query.replace(/\0/g, "").trim();

    // Only transport-verified queries (explicit trustedCallerScope) may use the
    // result cache; payload-derived scopes are never keyed into it.
    const cacheOptionScope = `ns=${[...(request.namespaces ?? [])].sort().join(",")}|kinds=${[...(request.kinds ?? [])].sort().join(",")}|limit=${limit}|mode=${mode}`;
    const cacheLookup = (embedding: readonly number[] | null): MemoryQueryResponse | null => {
      if (this.queryCache === null || trustedCallerScope === undefined) {
        return null;
      }
      try {
        const hit = this.queryCache.get(cleanedQuery, trustedCallerScope, {
          optionScope: cacheOptionScope,
          embedding,
        });
        return hit?.[0] !== undefined ? structuredClone(hit[0]) : null;
      } catch {
        return null;
      }
    };
    const cachedBeforeEmbedding = cacheLookup(
      queryEmbedding !== undefined ? Array.from(queryEmbedding) : null,
    );
    if (cachedBeforeEmbedding !== null) {
      return cachedBeforeEmbedding;
    }

    let effectiveQueryEmbedding = queryEmbedding;
    if (
      effectiveQueryEmbedding === undefined &&
      this.vecEnabled &&
      mode !== "fts" &&
      cleanedQuery.length > 0
    ) {
      effectiveQueryEmbedding = (await this.generateEmbeddings([cleanedQuery]))[0];
    }

    let validatedQueryVec: Float32Array | undefined;
    if (this.vecEnabled && effectiveQueryEmbedding !== undefined && mode !== "fts") {
      validatedQueryVec = toEmbeddingFloat32(
        effectiveQueryEmbedding,
        this.config.embeddingDimensions,
      );
    }

    if (validatedQueryVec !== undefined && mode !== "fts") {
      const cachedWithEmbedding = cacheLookup(Array.from(validatedQueryVec));
      if (cachedWithEmbedding !== null) {
        return cachedWithEmbedding;
      }
    }

    let response: MemoryQueryResponse | undefined;
    if (validatedQueryVec !== undefined && mode !== "fts") {
      const vecHits = this.executeVectorQuery(
        db,
        validatedQueryVec,
        scopeClause,
        kindClause,
        candidateLimit,
      );

      if (mode === "vector" || cleanedQuery.length === 0) {
        const sliced = this.enforceScopeFilter(vecHits, scopeClause).slice(0, limit);
        response = {
          hits: sliced,
          totalCandidates: vecHits.length,
          degradedToFtsOnly: false,
        };
      } else {
        const ftsHits = this.executeLexicalQuery(
          db,
          cleanedQuery,
          scopeClause,
          kindClause,
          candidateLimit,
        );

        const fused = this.fuseRrf(ftsHits, vecHits);
        const safeFused = this.enforceScopeFilter(fused, scopeClause);
        response = {
          hits: safeFused.slice(0, limit),
          totalCandidates: safeFused.length,
          degradedToFtsOnly: false,
        };
      }
    }

    if (response === undefined) {
      const lexicalHits =
        cleanedQuery.length > 0
          ? this.executeLexicalQuery(db, cleanedQuery, scopeClause, kindClause, candidateLimit)
          : [];
      const safeLexical = this.enforceScopeFilter(lexicalHits, scopeClause);

      response = {
        hits: safeLexical.slice(0, limit),
        totalCandidates: safeLexical.length,
        degradedToFtsOnly: true,
      };
    }

    if (this.queryCache !== null && trustedCallerScope !== undefined) {
      try {
        this.queryCache.put(cleanedQuery, [structuredClone(response)], trustedCallerScope, {
          optionScope: cacheOptionScope,
          embedding:
            validatedQueryVec !== undefined
              ? Array.from(validatedQueryVec)
              : queryEmbedding !== undefined
                ? Array.from(queryEmbedding)
                : null,
        });
      } catch {
        // Cache failures must never break recall.
      }
    }
    return response;
  }

  private scheduleDailyMaintenance(): void {
    this.clearMaintenanceTimer();
    if (this.config.dbPath === ":memory:") {
      return;
    }
    const intervalMs = this.config.maintenanceIntervalMs ?? DEFAULT_DAILY_MAINTENANCE_INTERVAL_MS;
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      return;
    }
    this.maintenanceTimer = setInterval(() => {
      void this.compact().catch(() => {
        // Non-fatal background maintenance failure.
      });
    }, intervalMs);
    this.maintenanceTimer.unref?.();
  }

  private clearMaintenanceTimer(): void {
    if (this.maintenanceTimer !== undefined) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = undefined;
    }
  }

  /**
   * Performs safe, non-destructive SQLite maintenance on `memory.db`:
   * 1. Hard-purges soft-deleted `memory_entries` tombstones older than 30 days
   * 2. Trims `memory_recall_snapshots` to newest 500 rows & within 30 days
   * 3. Runs `PRAGMA wal_checkpoint(TRUNCATE)` and `PRAGMA incremental_vacuum(1024)`
   */
  async compact(options: MemoryCompactOptions = {}): Promise<MemoryCompactResult> {
    const db = this.requireDb();
    const startedAt = performance.now();
    const nowMs = options.nowMs ?? Date.now();
    const tombstoneMaxAgeMs = Math.max(
      0,
      options.tombstoneMaxAgeMs ?? DEFAULT_TOMBSTONE_MAX_AGE_MS,
    );
    const maxRecallSnapshots = Math.max(
      0,
      Math.floor(options.maxRecallSnapshots ?? DEFAULT_MAX_RECALL_SNAPSHOTS),
    );
    const recallSnapshotMaxAgeMs = Math.max(
      0,
      options.recallSnapshotMaxAgeMs ?? DEFAULT_RECALL_SNAPSHOT_MAX_AGE_MS,
    );
    const incrementalVacuumPages = Math.max(
      0,
      Math.floor(options.incrementalVacuumPages ?? DEFAULT_INCREMENTAL_VACUUM_PAGES),
    );

    const bytesBefore = measureSqliteFootprintBytes(this.config.dbPath);

    const { purgedTombstones, trimmedRecallSnapshots } = runInTransaction(db, () => {
      const tombstoneCutoff = nowMs - tombstoneMaxAgeMs;
      const expiredRows = this.prepareCached(
        db,
        "SELECT rowid, id FROM memory_entries WHERE deleted_at IS NOT NULL AND deleted_at < ?",
      ).all(tombstoneCutoff) as Array<{ rowid?: SQLOutputValue; id?: unknown }>;

      if (expiredRows.length > 0) {
        const deleteVecStatement = this.vecEnabled
          ? this.prepareCached(db, "DELETE FROM memory_vec WHERE id = ?")
          : null;
        for (const row of expiredRows) {
          if (typeof row.id !== "string" || row.id.length === 0) continue;
          this.deleteFtsEntry(db, row.id, row.rowid, false);
          deleteVecStatement?.run(row.id);
        }
        this.vecRowCountCache = null;
      }

      const purgedRes = this.prepareCached(
        db,
        "DELETE FROM memory_entries WHERE deleted_at IS NOT NULL AND deleted_at < ?",
      ).run(tombstoneCutoff);

      const snapshotCutoff = nowMs - recallSnapshotMaxAgeMs;
      const oldSnapshotsRes = this.prepareCached(
        db,
        "DELETE FROM memory_recall_snapshots WHERE updated_at < ?",
      ).run(snapshotCutoff);

      const overflowSnapshotsRes = this.prepareCached(
        db,
        `DELETE FROM memory_recall_snapshots
         WHERE rowid NOT IN (
           SELECT rowid FROM memory_recall_snapshots
           ORDER BY updated_at DESC, rowid DESC
           LIMIT ?
         )`,
      ).run(maxRecallSnapshots);

      return {
        purgedTombstones: Number(purgedRes.changes ?? 0),
        trimmedRecallSnapshots:
          Number(oldSnapshotsRes.changes ?? 0) + Number(overflowSnapshotsRes.changes ?? 0),
      };
    });

    if (purgedTombstones > 0) {
      this.invalidateQueryCache();
    }

    let walCheckpointed = false;
    let incrementalVacuumRan = false;
    if (this.config.dbPath !== ":memory:") {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        walCheckpointed = true;
      } catch {
        walCheckpointed = false;
      }
      if (incrementalVacuumPages > 0) {
        try {
          db.exec(`PRAGMA incremental_vacuum(${incrementalVacuumPages});`);
          incrementalVacuumRan = true;
        } catch {
          incrementalVacuumRan = false;
        }
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch {
          // Ignore secondary checkpoint error
        }
      }
    } else if (incrementalVacuumPages > 0) {
      try {
        db.exec(`PRAGMA incremental_vacuum(${incrementalVacuumPages});`);
        incrementalVacuumRan = true;
      } catch {
        incrementalVacuumRan = false;
      }
    }

    const bytesAfter = measureSqliteFootprintBytes(this.config.dbPath);
    return {
      purgedTombstones,
      trimmedRecallSnapshots,
      walCheckpointed,
      incrementalVacuumRan,
      bytesBefore,
      bytesAfter,
      freedBytes: Math.max(0, bytesBefore - bytesAfter),
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  async close(): Promise<void> {
    this.clearMaintenanceTimer();
    this.stmtCache.clear();
    this.vecRowCountCache = null;
    if (this.db !== undefined) {
      if (this.db.isOpen) {
        this.db.close();
      }
      this.db = undefined;
      this.vecEnabled = false;
      this.vecVersion = null;
      this.vecExtensionPath = null;
      this.vecSource = null;
      this.vecLoadError = null;
    }
  }

  private requireDb(): DatabaseSync {
    if (this.db === undefined || !this.db.isOpen) {
      throw new Error(
        "SqliteMemoryStore is not initialized. Call initialize() before querying or writing.",
      );
    }
    return this.db;
  }

  private buildScopeClause(
    callerScope: CallerScope,
    requestedNamespaces?: MemoryNamespace[],
    includeDeleted = false,
  ): ScopeClause | null {
    const verifiedScope = validateTrustedCallerScope(callerScope);
    const deletedFilter = includeDeleted ? "" : " AND m.deleted_at IS NULL";

    const groupId = parseQqGroupScope(verifiedScope);
    if (groupId !== null) {
      // Hardcoded physical SQL isolation: qq_group callers can NEVER query
      // private/chief, workspace/*, or other groups regardless of request.namespaces.
      return {
        kind: "qq_group",
        groupId,
        sql: `m.namespace = 'social/qq-group-' || ?${deletedFilter}`,
        params: [groupId],
      };
    }

    const pluginId = parsePluginScope(verifiedScope);
    if (pluginId !== null) {
      // Plugin scopes are namespace-allowlisted (workspace/* + social groups only);
      // private/chief is unreachable. No explicit namespaces => pattern allowlist.
      if (requestedNamespaces === undefined || requestedNamespaces.length === 0) {
        return {
          kind: "plugin",
          pluginId,
          sql: `(m.namespace LIKE 'workspace/%' OR m.namespace LIKE 'social/qq-group-%')${deletedFilter}`,
          params: [],
        };
      }
      const validNamespaces = [
        ...new Set(
          requestedNamespaces.filter(
            (ns) => isValidMemoryNamespace(ns) && isScopeAllowedForNamespace(verifiedScope, ns),
          ),
        ),
      ];
      if (validNamespaces.length === 0) {
        return null;
      }
      const placeholders = validNamespaces.map(() => "?").join(", ");
      return {
        kind: "plugin",
        pluginId,
        sql: `m.namespace IN (${placeholders})${deletedFilter}`,
        params: validNamespaces,
      };
    }

    if (requestedNamespaces !== undefined && requestedNamespaces.length > 0) {
      const validNamespaces = [
        ...new Set(requestedNamespaces.filter((ns) => isValidMemoryNamespace(ns))),
      ];
      if (validNamespaces.length === 0) {
        return null;
      }
      const placeholders = validNamespaces.map(() => "?").join(", ");
      return {
        kind: "owner_chief",
        sql: `m.namespace IN (${placeholders})${deletedFilter}`,
        params: validNamespaces,
      };
    }

    return {
      kind: "owner_chief",
      sql: includeDeleted ? "1 = 1" : "m.deleted_at IS NULL",
      params: [],
    };
  }

  private buildKindClause(kinds?: MemoryKind[]): { sql: string; params: SQLInputValue[] } | null {
    if (kinds === undefined || kinds.length === 0) {
      return { sql: "", params: [] };
    }
    const validKinds = [...new Set(kinds.filter((k) => MEMORY_KINDS.includes(k)))];
    if (validKinds.length === 0) {
      return null;
    }
    const placeholders = validKinds.map(() => "?").join(", ");
    return {
      sql: `AND m.kind IN (${placeholders})`,
      params: validKinds,
    };
  }

  private executeLexicalQuery(
    db: DatabaseSync,
    cleanedQuery: string,
    scopeClause: ScopeClause,
    kindClause: { sql: string; params: SQLInputValue[] },
    candidateLimit: number,
  ): MemoryQueryHit[] {
    const terms = extractPrecisionQueryTerms(cleanedQuery);
    if (terms.length === 0) {
      return [];
    }

    const nowMs = Date.now();
    const trigramTerms: string[] = [];
    const shortTerms: string[] = [];
    for (const term of terms) {
      if ([...term].length >= 3) {
        trigramTerms.push(term);
      } else {
        shortTerms.push(term);
      }
    }

    const rankAndFilterFallback = (
      rawHits: Array<{ entry: MemoryEntry; baseScore: number }>,
      usedOrFallback: boolean,
    ): MemoryQueryHit[] => {
      const scored: MemoryQueryHit[] = [];
      for (const item of rawHits) {
        const res = scorePrecisionHit(item.entry, item.baseScore, terms, nowMs);
        // Relevance gate for OR-fallback on multi-term prompts: drop noisy 1-term hits
        // unless that term is a specific match in the entry's title or tags.
        if (
          usedOrFallback &&
          terms.length >= 3 &&
          res.matchedCount < 2 &&
          !res.hasSpecificTitleHit
        ) {
          continue;
        }
        scored.push({
          entry: item.entry,
          score: res.score,
          matchSource: "fts",
        });
      }
      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.entry.importance !== a.entry.importance) {
          return b.entry.importance - a.entry.importance;
        }
        return b.entry.updatedAt - a.entry.updatedAt;
      });
      return scored;
    };

    if (shortTerms.length === 0) {
      const quoted = trigramTerms.map(quoteFts5Term);
      const ftsSql = `SELECT
         m.id, m.namespace, m.kind, m.title, m.content, m.tags_json, m.source_ref,
         m.importance, m.machine_id, m.created_at, m.updated_at, m.deleted_at,
         bm25(memory_fts) AS bm25_rank
       FROM memory_fts
       INNER JOIN memory_entries m ON m.id = memory_fts.id
       WHERE memory_fts MATCH ?
         AND ${scopeClause.sql}
         ${kindClause.sql}
       ORDER BY bm25_rank ASC, m.importance DESC, m.updated_at DESC
       LIMIT ?`;
      const ftsStmt = this.prepareCached(db, ftsSql);
      const runFts = (matchExpr: string): DbRow[] =>
        ftsStmt.all(matchExpr, ...scopeClause.params, ...kindClause.params, candidateLimit);

      let usedOrFallback = false;
      let rows = runFts(quoted.join(" AND "));
      if (rows.length === 0 && quoted.length > 1) {
        usedOrFallback = true;
        rows = runFts(quoted.join(" OR "));
      }

      return rankAndFilterFallback(
        rows.map((row) => ({
          entry: mapRowToMemoryEntry(row),
          baseScore: bm25ToPositiveScore(Number(row.bm25_rank)),
        })),
        usedOrFallback,
      );
    }

    // Hybrid mixed-length query (e.g. "AI 记忆检索", "Go 并发编程"):
    // narrow via FTS5 trigram index on >=3-codepoint terms and post-filter short terms via LIKE,
    // avoiding a full-table scan whenever any trigram term is present.
    if (trigramTerms.length > 0) {
      const quotedLong = trigramTerms.map(quoteFts5Term);
      const shortPredicates = shortTerms.map(
        () =>
          "(m.title LIKE ? ESCAPE '\\' OR m.content LIKE ? ESCAPE '\\' OR m.tags_json LIKE ? ESCAPE '\\')",
      );
      const shortParams: SQLInputValue[] = [];
      for (const shortTerm of shortTerms) {
        const pattern = `%${escapeLikePattern(shortTerm)}%`;
        shortParams.push(pattern, pattern, pattern);
      }

      const mixedRows = this.prepareCached(
        db,
        `SELECT
           m.id, m.namespace, m.kind, m.title, m.content, m.tags_json, m.source_ref,
           m.importance, m.machine_id, m.created_at, m.updated_at, m.deleted_at,
           bm25(memory_fts) AS bm25_rank
         FROM memory_fts
         INNER JOIN memory_entries m ON m.id = memory_fts.id
         WHERE memory_fts MATCH ?
           AND (${shortPredicates.join(" AND ")})
           AND ${scopeClause.sql}
           ${kindClause.sql}
         ORDER BY bm25_rank ASC, m.importance DESC, m.updated_at DESC
         LIMIT ?`,
      ).all(
        quotedLong.join(" AND "),
        ...shortParams,
        ...scopeClause.params,
        ...kindClause.params,
        candidateLimit,
      );

      if (mixedRows.length > 0) {
        return rankAndFilterFallback(
          mixedRows.map((row) => ({
            entry: mapRowToMemoryEntry(row),
            baseScore: bm25ToPositiveScore(Number(row.bm25_rank)),
          })),
          false,
        );
      }
    }

    // Short-term fallback (< 3 Unicode codepoints): parameterized LIKE with ESCAPE '\'.
    const termPredicates = terms.map(
      () =>
        "(m.title LIKE ? ESCAPE '\\' OR m.content LIKE ? ESCAPE '\\' OR m.tags_json LIKE ? ESCAPE '\\')",
    );
    const termParams: SQLInputValue[] = [];
    for (const term of terms) {
      const pattern = `%${escapeLikePattern(term)}%`;
      termParams.push(pattern, pattern, pattern);
    }

    const runLike = (joiner: "AND" | "OR"): DbRow[] => {
      if (joiner === "OR") {
        // Compute LIKE match count once in a CTE so SQLite never evaluates every LIKE predicate twice
        // (once in SELECT and again in WHERE), halving CPU for short 2-char CJK multi-term queries.
        const matchCountExpr = `(${termPredicates.map((p) => `CASE WHEN ${p} THEN 1 ELSE 0 END`).join(" + ")})`;
        return this.prepareCached(
          db,
          `WITH scored AS (
             SELECT
               m.id, m.namespace, m.kind, m.title, m.content, m.tags_json, m.source_ref,
               m.importance, m.machine_id, m.created_at, m.updated_at, m.deleted_at,
               ${matchCountExpr} AS matched_terms
             FROM memory_entries m
             WHERE ${scopeClause.sql}
               ${kindClause.sql}
           )
           SELECT *
           FROM scored
           WHERE matched_terms > 0
           ORDER BY matched_terms DESC, importance DESC, updated_at DESC
           LIMIT ?`,
        ).all(...termParams, ...scopeClause.params, ...kindClause.params, candidateLimit);
      }

      return this.prepareCached(
        db,
        `SELECT
           m.id, m.namespace, m.kind, m.title, m.content, m.tags_json, m.source_ref,
           m.importance, m.machine_id, m.created_at, m.updated_at, m.deleted_at,
           ${terms.length} AS matched_terms
         FROM memory_entries m
         WHERE (${termPredicates.join(" AND ")})
           AND ${scopeClause.sql}
           ${kindClause.sql}
         ORDER BY m.importance DESC, m.updated_at DESC
         LIMIT ?`,
      ).all(...termParams, ...scopeClause.params, ...kindClause.params, candidateLimit);
    };

    let usedOrFallback = false;
    let rows = runLike("AND");
    if (rows.length === 0 && terms.length > 1) {
      usedOrFallback = true;
      rows = runLike("OR");
    }

    return rankAndFilterFallback(
      rows.map((row) => {
        const entry = mapRowToMemoryEntry(row);
        const matched = Number(row.matched_terms ?? 1);
        return {
          entry,
          baseScore: matched / terms.length,
        };
      }),
      usedOrFallback,
    );
  }

  private getVecRowCount(db: DatabaseSync): number {
    if (this.vecRowCountCache !== null) {
      return this.vecRowCountCache;
    }
    const countRow = this.prepareCached(db, "SELECT COUNT(*) AS cnt FROM memory_vec").get();
    const total = Number(countRow?.cnt ?? 0);
    this.vecRowCountCache = total;
    return total;
  }

  private executeVectorQuery(
    db: DatabaseSync,
    queryVec: Float32Array,
    scopeClause: ScopeClause,
    kindClause: { sql: string; params: SQLInputValue[] },
    candidateLimit: number,
  ): MemoryQueryHit[] {
    const totalVecRows = this.getVecRowCount(db);
    if (totalVecRows === 0) {
      return [];
    }

    const maxKnnK = Math.min(SQLITE_VEC_MAX_K, totalVecRows);
    const isUnfilteredOwner =
      scopeClause.kind === "owner_chief" &&
      scopeClause.params.length === 0 &&
      kindClause.params.length === 0;
    const initialKnnK = isUnfilteredOwner
      ? Math.min(maxKnnK, candidateLimit)
      : Math.min(maxKnnK, Math.max(candidateLimit * 4, 256));

    const knnStmt = this.prepareCached(
      db,
      `SELECT
         m.id, m.namespace, m.kind, m.title, m.content, m.tags_json, m.source_ref,
         m.importance, m.machine_id, m.created_at, m.updated_at, m.deleted_at,
         v.distance AS vec_distance
       FROM memory_vec v
       INNER JOIN memory_entries m ON m.id = v.id
       WHERE v.embedding MATCH ? AND v.k = ?
         AND ${scopeClause.sql}
         ${kindClause.sql}
       ORDER BY COALESCE(v.distance, 2.0) ASC, m.importance DESC, m.updated_at DESC
       LIMIT ?`,
    );

    let rows = knnStmt.all(
      queryVec,
      initialKnnK,
      ...scopeClause.params,
      ...kindClause.params,
      candidateLimit,
    );

    if (rows.length < candidateLimit && initialKnnK < maxKnnK) {
      rows = knnStmt.all(
        queryVec,
        maxKnnK,
        ...scopeClause.params,
        ...kindClause.params,
        candidateLimit,
      );
    }

    // If the global vector index has >4096 rows (sqlite-vec k cap) and a tightly scoped
    // namespace filter left fewer rows than exist in that scope, scan ONLY the scoped subset.
    if (totalVecRows > SQLITE_VEC_MAX_K && rows.length < candidateLimit) {
      const scopedCountRow = this.prepareCached(
        db,
        `SELECT COUNT(*) AS cnt FROM memory_entries m WHERE ${scopeClause.sql} ${kindClause.sql}`,
      ).get(...scopeClause.params, ...kindClause.params);
      const scopedActiveCount = Number(scopedCountRow?.cnt ?? 0);

      if (rows.length < Math.min(candidateLimit, scopedActiveCount)) {
        rows = this.prepareCached(
          db,
          `SELECT
             m.id, m.namespace, m.kind, m.title, m.content, m.tags_json, m.source_ref,
             m.importance, m.machine_id, m.created_at, m.updated_at, m.deleted_at,
             vec_distance_cosine(v.embedding, ?) AS vec_distance
           FROM memory_vec v
           INNER JOIN memory_entries m ON m.id = v.id
           WHERE ${scopeClause.sql}
             ${kindClause.sql}
           ORDER BY COALESCE(vec_distance, 2.0) ASC, m.importance DESC, m.updated_at DESC
           LIMIT ?`,
        ).all(queryVec, ...scopeClause.params, ...kindClause.params, candidateLimit);
      }
    }

    return rows.map((row) => {
      const distance =
        row.vec_distance === null || row.vec_distance === undefined
          ? 2.0
          : Number(row.vec_distance);
      return {
        entry: mapRowToMemoryEntry(row),
        score: 1 / (1 + Math.max(0, distance)),
        matchSource: "vector",
      };
    });
  }

  private fuseRrf(ftsHits: MemoryQueryHit[], vecHits: MemoryQueryHit[]): MemoryQueryHit[] {
    const fused = new Map<string, { entry: MemoryEntry; score: number }>();

    for (let i = 0; i < ftsHits.length; i += 1) {
      const hit = ftsHits[i]!;
      const rrfDelta = 1 / (RRF_K + (i + 1));
      const prev = fused.get(hit.entry.id);
      if (prev) {
        prev.score += rrfDelta;
      } else {
        fused.set(hit.entry.id, { entry: hit.entry, score: rrfDelta });
      }
    }

    for (let i = 0; i < vecHits.length; i += 1) {
      const hit = vecHits[i]!;
      const rrfDelta = 1 / (RRF_K + (i + 1));
      const prev = fused.get(hit.entry.id);
      if (prev) {
        prev.score += rrfDelta;
      } else {
        fused.set(hit.entry.id, { entry: hit.entry, score: rrfDelta });
      }
    }

    return [...fused.values()]
      .sort((a, b) => {
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        if (b.entry.importance !== a.entry.importance) {
          return b.entry.importance - a.entry.importance;
        }
        if (b.entry.updatedAt !== a.entry.updatedAt) {
          return b.entry.updatedAt - a.entry.updatedAt;
        }
        return a.entry.id.localeCompare(b.entry.id);
      })
      .map((item) => ({
        entry: item.entry,
        score: item.score,
        matchSource: "rrf",
      }));
  }

  private enforceScopeFilter(hits: MemoryQueryHit[], scopeClause: ScopeClause): MemoryQueryHit[] {
    if (scopeClause.kind === "qq_group") {
      const expectedNamespace = formatQqGroupNamespace(scopeClause.groupId);
      return hits.filter((hit) => hit.entry.namespace === expectedNamespace);
    }
    if (scopeClause.kind === "plugin") {
      return hits.filter((hit) =>
        isScopeAllowedForNamespace(`plugin:${scopeClause.pluginId}`, hit.entry.namespace),
      );
    }
    return hits;
  }
}
