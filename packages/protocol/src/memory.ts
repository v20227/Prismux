export const MEMORY_KINDS = [
  "episodic",
  "fact",
  "preference",
  "member_profile",
  "handoff_note",
] as const;

export type MemoryKind = (typeof MEMORY_KINDS)[number];

export type MemoryNamespace = "private/chief" | `workspace/${string}` | `social/qq-group-${string}`;

export type CallerScope = "owner_chief" | `qq_group:${string}` | `plugin:${string}`;

/** Shared small-and-precise storage & recall budget constants across memory-core, daemon, server, and web. */
export const MEMORY_LIMITS = {
  maxTitleChars: 80,
  maxAtomicContentChars: 1600,
  maxTagsPerEntry: 8,
  maxTagChars: 24,
  minRecallChars: 400,
  defaultRecallChars: 1000,
  maxRecallChars: 2000,
  defaultRecallLimit: 4,
  recallPreviewChars: 220,
  recallDeltaPreviewChars: 160,
  mcpSearchDefaultLimit: 5,
  mcpSearchMaxLimit: 15,
  mcpSearchSnippetChars: 260,
  mcpContextDefaultLimit: 4,
  mcpContextMaxLimit: 10,
} as const;

export interface MemoryEntry {
  id: string;
  namespace: MemoryNamespace;
  kind: MemoryKind;
  title: string;
  content: string;
  tags?: string[];
  sourceRef?: string | null;
  importance: number;
  machineId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface MemoryUpsertInput {
  /** Explicit entry ID to update in place. Omit to create a new memory with a fresh ULID. */
  id?: string;
  namespace: MemoryNamespace;
  kind: MemoryKind;
  title: string;
  content: string;
  tags?: string[];
  /** Provenance metadata (e.g. `thread:<id>`, `manual-ui`). Never causes overwrite unless `dedupeBySourceRef: true`. */
  sourceRef?: string | null;
  /** Explicit opt-in for 1:1 idempotent pipelines (e.g. session archive distillation) to update by `(namespace, sourceRef)`. Default `false`. */
  dedupeBySourceRef?: boolean;
  importance?: number;
  machineId: string;
}

export interface MemoryQueryRequest {
  callerScope: CallerScope;
  query: string;
  namespaces?: MemoryNamespace[];
  kinds?: MemoryKind[];
  limit?: number;
  mode?: "hybrid" | "fts" | "vector";
}

export interface MemoryQueryHit {
  entry: MemoryEntry;
  score: number;
  matchSource: "fts" | "vector" | "rrf";
}

export interface MemoryQueryResponse {
  hits: MemoryQueryHit[];
  totalCandidates: number;
  degradedToFtsOnly: boolean;
}

export const MEMORY_PRIVATE_CHIEF_NAMESPACE = "private/chief" as const;
export const QQ_GROUP_SCOPE_PREFIX = "qq_group:" as const;
export const QQ_GROUP_NAMESPACE_PREFIX = "social/qq-group-" as const;
export const QQ_GROUP_SCOPE_RE = /^qq_group:[a-zA-Z0-9_-]+$/;

/**
 * Parses a verified `qq_group:<gid>` caller scope and returns the group ID,
 * or `null` when the scope is not a valid QQ group scope.
 */
export function parseQqGroupScope(scope: string): string | null {
  if (!scope.startsWith(QQ_GROUP_SCOPE_PREFIX)) {
    return null;
  }
  const groupId = scope.slice(QQ_GROUP_SCOPE_PREFIX.length);
  if (groupId.length === 0 || /[\s/\\\0]/.test(groupId) || groupId.includes("..")) {
    return null;
  }
  return groupId;
}

export function isStrictQqGroupScope(scope: string): scope is `qq_group:${string}` {
  return QQ_GROUP_SCOPE_RE.test(scope);
}

export function formatQqGroupScope(groupId: string): `qq_group:${string}` {
  return `${QQ_GROUP_SCOPE_PREFIX}${groupId}`;
}

export function formatQqGroupNamespace(groupId: string): `social/qq-group-${string}` {
  return `${QQ_GROUP_NAMESPACE_PREFIX}${groupId}`;
}

export const PLUGIN_SCOPE_PREFIX = "plugin:" as const;
export const PLUGIN_SCOPE_RE = /^plugin:[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

/** Parses a verified `plugin:<pluginId>` caller scope, or `null` when invalid. */
export function parsePluginScope(scope: string): string | null {
  if (!PLUGIN_SCOPE_RE.test(scope)) {
    return null;
  }
  return scope.slice(PLUGIN_SCOPE_PREFIX.length);
}

export function isPluginScope(scope: string): scope is `plugin:${string}` {
  return PLUGIN_SCOPE_RE.test(scope);
}

export function formatPluginScope(pluginId: string): `plugin:${string}` {
  return `${PLUGIN_SCOPE_PREFIX}${pluginId}`;
}

/**
 * Slices a JS string by UTF-16 code unit bounds without tearing Unicode surrogate
 * pairs (Emoji / CJK Extension B-F), guaranteeing `result.isWellFormed() === true`.
 */
export function sliceUnicodeSafeRange(text: string, start: number, end?: number): string {
  const len = text.length;
  let s = start < 0 ? Math.max(0, len + Math.trunc(start)) : Math.min(len, Math.trunc(start));
  let e =
    end === undefined
      ? len
      : end < 0
        ? Math.max(0, len + Math.trunc(end))
        : Math.min(len, Math.trunc(end));
  if (s >= e) {
    return "";
  }
  if (s > 0 && s < len) {
    const codeAtStart = text.charCodeAt(s);
    const codeBeforeStart = text.charCodeAt(s - 1);
    if (
      codeAtStart >= 0xdc00 &&
      codeAtStart <= 0xdfff &&
      codeBeforeStart >= 0xd800 &&
      codeBeforeStart <= 0xdbff
    ) {
      s += 1;
    }
  }
  if (e > s && e < len) {
    const codeBeforeEnd = text.charCodeAt(e - 1);
    const codeAtEnd = text.charCodeAt(e);
    if (
      codeBeforeEnd >= 0xd800 &&
      codeBeforeEnd <= 0xdbff &&
      codeAtEnd >= 0xdc00 &&
      codeAtEnd <= 0xdfff
    ) {
      e -= 1;
    }
  }
  if (s >= e) {
    return "";
  }
  const sliced = text.slice(s, e);
  return sliced.isWellFormed() ? sliced : sliced.toWellFormed();
}

export function sliceUnicodeSafe(text: string, maxCodeUnits: number): string {
  if (!Number.isFinite(maxCodeUnits) || maxCodeUnits <= 0) {
    return "";
  }
  const limit = Math.trunc(maxCodeUnits);
  if (text.length <= limit) {
    return text.isWellFormed() ? text : text.toWellFormed();
  }
  return sliceUnicodeSafeRange(text, 0, limit);
}

export function isValidMemoryNamespace(value: string): value is MemoryNamespace {
  if (value === MEMORY_PRIVATE_CHIEF_NAMESPACE) {
    return true;
  }
  if (value.startsWith("workspace/") && value.length > "workspace/".length) {
    return true;
  }
  if (
    value.startsWith(QQ_GROUP_NAMESPACE_PREFIX) &&
    value.length > QQ_GROUP_NAMESPACE_PREFIX.length
  ) {
    return true;
  }
  return false;
}

/**
 * Enforces physical query-level isolation: a `qq_group:<gid>` caller can ONLY
 * access its own `social/qq-group-<gid>` namespace and never `private/chief` or `workspace/*`.
 */
export function isScopeAllowedForNamespace(
  callerScope: CallerScope,
  namespace: MemoryNamespace,
): boolean {
  if (callerScope === "owner_chief") {
    return true;
  }
  const groupId = parseQqGroupScope(callerScope);
  if (groupId !== null) {
    return namespace === formatQqGroupNamespace(groupId);
  }
  if (parsePluginScope(callerScope) !== null) {
    // Plugin scopes may read shared (workspace/group) memory, never private chief memory.
    return namespace.startsWith("workspace/") || namespace.startsWith(QQ_GROUP_NAMESPACE_PREFIX);
  }
  return false;
}
