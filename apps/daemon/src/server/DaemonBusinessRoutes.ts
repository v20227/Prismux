import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeJsonAtomic } from "../utils/atomicWrite.js";
import {
  ChecksumMismatchError,
  CordisPluginHost,
  CordisStreamingInstaller,
  EncryptedPluginCredentialStore,
  EngineIncompatibleError,
  PermissionAuditRequiredError,
  PluginDeprecatedError,
  RegistryHttpError,
  RegistryNetworkError,
  type CordisPluginModule,
  type InstalledPluginDetails,
} from "@prismux/cordis-kernel";
import type { SqliteMemoryStore } from "@prismux/memory-core";
import {
  CHIEF_PROVIDER_KINDS,
  DEFAULT_CHIEF_SECRETARY_NAME,
  DIAL_MODES,
  MEMORY_KINDS,
  PLUGIN_INSTALL_METADATA_FILENAME,
  RETIRED_OFFICIAL_PLUGIN_IDS,
  isAntigravityProvider,
  isAntigravityThirdPartyModel,
  isRetiredChiefProviderKind,
  isValidMemoryNamespace,
  normalizeChiefProviderKind,
  normalizeChiefReasoningEffort,
  normalizeChiefSecretaryName,
  type CallerScope,
  type ChiefAgentsMdResponse,
  type ChiefProviderKind,
  type DialMode,
  type InstalledPluginRecord,
  type MemoryKind,
  type MemoryNamespace,
  type MemoryQueryRequest,
  type MemoryQueryResponse,
  type NetworkRoutePreference,
  type OfficialPluginCatalog,
  type OfficialPluginCatalogEntry,
  type PrismuxPluginModule,
  type RetiredOfficialPluginEntry,
  type SyncChannelOperationResult,
  type SyncNowResponse,
  type SyncOperationChannel,
  type SyncTestResponse,
} from "@prismux/protocol";
import type {
  GitHubSyncConfig,
  MergeableMemoryRecord,
  S3SyncConfig,
  SyncChannelKind,
  SyncDomainMatrix,
  SyncVaultEngine,
  SyncVaultPayload,
  WebDavSyncConfig,
} from "@prismux/sync-vault";
import type { ChiefSessionManager } from "../chief/ChiefSessionManager.js";
import type { ChiefThreadManager } from "../chief/ChiefThreadManager.js";
import type { HandoffEngine } from "../handoff/HandoffEngine.js";
import type { AntigravityPolicyGuard } from "../security/AntigravityPolicyGuard.js";
import {
  normalizeHostMetricsReport,
  type HostMetricsIngestResult,
  type ResourceMonitorService,
} from "../system/ResourceMonitorService.js";
import type { CoreRpcClient } from "../core/CoreRpcClient.js";
import type { AppUpdater } from "../updater/AppUpdater.js";
import type { PluginVersionAutoUpdaterStatus } from "../plugins/PluginVersionAutoUpdater.js";
import { isPathStrictlyInsideDir } from "../wallpapers/WallpaperMediaService.js";
import {
  downloadOfficialPluginReleaseArchive,
  fetchRemoteOfficialPluginCatalog,
  getOfficialNpmFallbackSpecs,
  mergeOfficialPluginCatalogs,
  type OfficialPluginSourceConfig,
} from "./OfficialPluginDownloader.js";

const SYNC_CREDENTIAL_BUCKET = "sync-vault" as const;
const SYNC_INSTALL_META_FILENAME = PLUGIN_INSTALL_METADATA_FILENAME;
const MAX_PLUGIN_LOG_BUCKETS = 128;

const TRUSTED_PLUGIN_REGISTRY_HOSTS = new Set<string>([
  "registry.npmjs.org",
  "registry.npmmirror.com",
  "cdn.npmmirror.com",
  "npm.pkg.github.com",
]);

function validateTrustedPluginRegistryUrl(rawUrl: unknown, fieldName: string): string | undefined {
  if (rawUrl === undefined || rawUrl === null) {
    return undefined;
  }
  if (typeof rawUrl !== "string") {
    throw new BusinessRouteError(
      400,
      "INVALID_REGISTRY_URL",
      `${fieldName} 必须是合法的 HTTPS 镜像源 URL 字符串。`,
    );
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BusinessRouteError(400, "INVALID_REGISTRY_URL", `${fieldName} 格式无效：${trimmed}`);
  }
  if (parsed.protocol !== "https:") {
    throw new BusinessRouteError(
      400,
      "INVALID_REGISTRY_URL",
      `${fieldName} 仅允许使用 HTTPS 协议，禁止明文 HTTP 或其他协议：${trimmed}`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new BusinessRouteError(
      400,
      "INVALID_REGISTRY_URL",
      `${fieldName} 禁止在 URL 中内嵌凭据。`,
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (!TRUSTED_PLUGIN_REGISTRY_HOSTS.has(host)) {
    throw new BusinessRouteError(
      400,
      "INVALID_REGISTRY_URL",
      `${fieldName} 主机 "${host}" 不在受信任的插件镜像白名单内（仅允许 registry.npmjs.org / registry.npmmirror.com / cdn.npmmirror.com / npm.pkg.github.com）。`,
    );
  }
  return trimmed;
}

export class BusinessRouteError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "BusinessRouteError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface PersistedSanitizedSyncConfig {
  schemaVersion: 1;
  updatedAt: number;
  channels: {
    webdav?: {
      enabled: boolean;
      endpointUrl: string;
      username: string;
      remotePath?: string;
      allowSelfSignedTls?: boolean;
      stallTimeoutMs?: number;
      metadataTimeoutMs?: number;
      passwordRef?: string;
    };
    s3?: {
      enabled: boolean;
      endpointUrl: string;
      region: string;
      bucket: string;
      forcePathStyle: boolean;
      allowSelfSignedTls: boolean;
      accessKeyId: string;
      keyPrefix?: string;
      remoteKey?: string;
      stallTimeoutMs?: number;
      metadataTimeoutMs?: number;
      secretKeyRef?: string;
    };
    github?: {
      enabled: boolean;
      owner: string;
      repo: string;
      branch: string;
      apiBaseUrl?: string;
      filePath?: string;
      stallTimeoutMs?: number;
      metadataTimeoutMs?: number;
      tokenRef?: string;
    };
  };
  syncMatrix: SyncDomainMatrix;
}

export interface DaemonBusinessContext {
  dataDir: string;
  hostVersion: string;
  machineId?: string;
  officialCatalogPath?: string;
  chiefManager?: ChiefThreadManager;
  chiefSessionManager?: ChiefSessionManager;
  handoffEngine?: HandoffEngine;
  policyGuard?: AntigravityPolicyGuard;
  coreRpcClient?: CoreRpcClient;
  /** @deprecated Use coreRpcClient */
  t3RpcClient?: CoreRpcClient;
  memoryStore?: SqliteMemoryStore;
  memoryDbPath?: string;
  syncVault?: SyncVaultEngine;
  pluginHost?: CordisPluginHost;
  pluginInstaller?: CordisStreamingInstaller;
  pluginCredentialStore?: EncryptedPluginCredentialStore;
  appUpdater?: AppUpdater;
  officialPluginSources?: OfficialPluginSourceConfig;
  resourceMonitorService?: ResourceMonitorService;
  onMountPlugin?: (
    record: InstalledPluginRecord,
    module: PrismuxPluginModule | CordisPluginModule,
  ) => Promise<void>;
  onMountPluginFromEntry?: (record: InstalledPluginRecord, entryUrl: string) => Promise<void>;
  onTogglePlugin?: (
    pluginId: string,
    enabled: boolean,
  ) => Promise<{ pluginId: string; enabled: boolean }>;
  onUninstallPlugin?: (pluginId: string, options?: { purgeData?: boolean }) => Promise<void>;
  getPluginAutoUpgradeStatus?: () => PluginVersionAutoUpdaterStatus;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveDefaultOfficialCatalogPath(explicitPath?: string): string | null {
  if (explicitPath && existsSync(explicitPath)) {
    return resolve(explicitPath);
  }
  const envPath = process.env["PRISMUX_CATALOG_PATH"]?.trim();
  if (envPath && existsSync(envPath)) {
    return resolve(envPath);
  }

  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const cliRelativeCandidates = [
    resolve(moduleDir, "catalog", "official.json"),
    resolve(moduleDir, "..", "catalog", "official.json"),
    resolve(moduleDir, "..", "..", "catalog", "official.json"),
    resolve(process.cwd(), "catalog", "official.json"),
  ];
  for (const candidate of cliRelativeCandidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  const searchRoots = [moduleDir, process.cwd()];
  for (const startDir of searchRoots) {
    let cur = resolve(startDir);
    for (let depth = 0; depth < 8; depth += 1) {
      const candidate = join(cur, "plugins-official", "catalog", "official.json");
      if (existsSync(candidate)) {
        return candidate;
      }
      const parent = dirname(cur);
      if (parent === cur) {
        break;
      }
      cur = parent;
    }
  }
  return null;
}

function assertOwnerChief(trustedCallerScope: CallerScope, resourceName: string): void {
  if (trustedCallerScope !== "owner_chief") {
    throw new BusinessRouteError(
      403,
      "FORBIDDEN_SCOPE",
      `Scope "${trustedCallerScope}" is not permitted to access ${resourceName}.`,
    );
  }
}

function parseProvider(value: unknown): ChiefProviderKind {
  if (isRetiredChiefProviderKind(value)) {
    throw new BusinessRouteError(
      400,
      "INVALID_PROVIDER",
      `provider "${String(value)}" is retired and no longer supported. Expected a valid non-retired agent identifier (builtin: ${CHIEF_PROVIDER_KINDS.join(", ")}, or a configured ACP/custom provider ID).`,
    );
  }
  const normalized = normalizeChiefProviderKind(value);
  if (normalized !== null) {
    return normalized;
  }
  throw new BusinessRouteError(
    400,
    "INVALID_PROVIDER",
    `Invalid provider "${String(value)}". Expected a valid non-retired agent identifier (builtin: ${CHIEF_PROVIDER_KINDS.join(", ")}, or a configured ACP/custom provider ID).`,
  );
}

function parseReasoningEffort(value: unknown): string | undefined {
  const normalized = normalizeChiefReasoningEffort(value);
  if (normalized === null) {
    throw new BusinessRouteError(
      400,
      "INVALID_REASONING_EFFORT",
      "reasoningEffort must be a valid effort token or empty.",
    );
  }
  return normalized;
}

function parseSecretaryName(value: unknown): string | undefined {
  const normalized = normalizeChiefSecretaryName(value);
  if (normalized === null) {
    throw new BusinessRouteError(
      400,
      "INVALID_SECRETARY_NAME",
      "secretaryName must be a string up to 32 characters.",
    );
  }
  return normalized;
}

function parseDialMode(value: unknown): DialMode {
  if (typeof value === "string" && (DIAL_MODES as readonly string[]).includes(value)) {
    return value as DialMode;
  }
  throw new BusinessRouteError(
    400,
    "INVALID_DIAL_MODE",
    `dialMode must be one of: ${DIAL_MODES.join(", ")}.`,
  );
}

function sanitizeWebDavConfig(
  cfg: WebDavSyncConfig | undefined,
): PersistedSanitizedSyncConfig["channels"]["webdav"] | undefined {
  if (!cfg) {
    return undefined;
  }
  return {
    enabled: cfg.enabled,
    endpointUrl: cfg.endpointUrl,
    username: cfg.username,
    ...(cfg.remotePath !== undefined ? { remotePath: cfg.remotePath } : {}),
    ...(cfg.allowSelfSignedTls !== undefined ? { allowSelfSignedTls: cfg.allowSelfSignedTls } : {}),
    ...(cfg.stallTimeoutMs !== undefined ? { stallTimeoutMs: cfg.stallTimeoutMs } : {}),
    ...(cfg.metadataTimeoutMs !== undefined ? { metadataTimeoutMs: cfg.metadataTimeoutMs } : {}),
    ...(cfg.passwordRef !== undefined ? { passwordRef: cfg.passwordRef } : {}),
  };
}

function sanitizeS3Config(
  cfg: S3SyncConfig | undefined,
): PersistedSanitizedSyncConfig["channels"]["s3"] | undefined {
  if (!cfg) {
    return undefined;
  }
  return {
    enabled: cfg.enabled,
    endpointUrl: cfg.endpointUrl,
    region: cfg.region,
    bucket: cfg.bucket,
    forcePathStyle: cfg.forcePathStyle,
    allowSelfSignedTls: cfg.allowSelfSignedTls,
    accessKeyId: cfg.accessKeyId,
    ...(cfg.keyPrefix !== undefined ? { keyPrefix: cfg.keyPrefix } : {}),
    ...(cfg.remoteKey !== undefined ? { remoteKey: cfg.remoteKey } : {}),
    ...(cfg.stallTimeoutMs !== undefined ? { stallTimeoutMs: cfg.stallTimeoutMs } : {}),
    ...(cfg.metadataTimeoutMs !== undefined ? { metadataTimeoutMs: cfg.metadataTimeoutMs } : {}),
    ...(cfg.secretKeyRef !== undefined ? { secretKeyRef: cfg.secretKeyRef } : {}),
  };
}

function sanitizeGitHubConfig(
  cfg: GitHubSyncConfig | undefined,
): PersistedSanitizedSyncConfig["channels"]["github"] | undefined {
  if (!cfg) {
    return undefined;
  }
  return {
    enabled: cfg.enabled,
    owner: cfg.owner,
    repo: cfg.repo,
    branch: cfg.branch,
    ...(cfg.apiBaseUrl !== undefined ? { apiBaseUrl: cfg.apiBaseUrl } : {}),
    ...(cfg.filePath !== undefined ? { filePath: cfg.filePath } : {}),
    ...(cfg.stallTimeoutMs !== undefined ? { stallTimeoutMs: cfg.stallTimeoutMs } : {}),
    ...(cfg.metadataTimeoutMs !== undefined ? { metadataTimeoutMs: cfg.metadataTimeoutMs } : {}),
    ...(cfg.tokenRef !== undefined ? { tokenRef: cfg.tokenRef } : {}),
  };
}

function isSyncDomainKey(value: string): value is keyof SyncDomainMatrix {
  return (
    value === "privateMemory" ||
    value === "workspaceMemory" ||
    value === "socialMemory" ||
    value === "commandsAndMcp" ||
    value === "plugins" ||
    value === "appearancePresets" ||
    value === "usageLedger"
  );
}

export function getOfficialPluginArchiveCandidateFilenames(
  pluginId: string,
  version: string,
): string[] {
  const canonicalName = pluginId.startsWith("prismux-plugin-")
    ? `${pluginId}-${version}.wb-plugin`
    : `prismux-plugin-${pluginId}-${version}.wb-plugin`;
  const legacyName = `${pluginId}-${version}.wb-plugin`;
  return canonicalName === legacyName ? [canonicalName] : [canonicalName, legacyName];
}

function findOfficialArchiveInSearchDirs(
  entry: OfficialPluginCatalogEntry,
  searchRoots: readonly string[],
  extraDirs: readonly string[] = [],
): { bytes: Buffer; filePath: string } | null {
  const filenames = getOfficialPluginArchiveCandidateFilenames(entry.id, entry.version);
  const expectedSha = entry.sha256?.trim().toLowerCase() ?? "";
  if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
    return null;
  }

  const candidateDirs: string[] = [];
  for (const dir of extraDirs) {
    if (dir.trim().length > 0) {
      candidateDirs.push(dir);
    }
  }
  for (const root of searchRoots) {
    candidateDirs.push(join(root, "plugins-official", "dist"), join(root, ".work", "plugin-dist"));
  }

  for (const dir of candidateDirs) {
    for (const filename of filenames) {
      const candidate = join(dir, filename);
      if (!existsSync(candidate)) {
        continue;
      }
      try {
        const bytes = readFileSync(candidate);
        if (bytes.byteLength === 0) {
          continue;
        }
        const actualSha = createHash("sha256").update(bytes).digest("hex");
        if (actualSha !== expectedSha) {
          continue;
        }
        return { bytes, filePath: candidate };
      } catch {
        continue;
      }
    }
  }
  return null;
}

function updateInstallMetadataEnabledFlag(
  installDir: string,
  enabled: boolean,
): InstalledPluginRecord | null {
  const metaPath = join(installDir, SYNC_INSTALL_META_FILENAME);
  if (!existsSync(metaPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as unknown;
    if (!isPlainRecord(parsed)) {
      return null;
    }
    parsed["enabled"] = enabled;
    writeJsonAtomic(metaPath, parsed);
    return parsed as unknown as InstalledPluginRecord;
  } catch {
    return null;
  }
}

const PLUGIN_ESM_GEN_QUERY_KEY = "pmx_plug_gen";
let pluginEsmCacheBustHookInstalled = false;

/**
 * Propagates the per-load generation query parameter (`?pmx_plug_gen=...`)
 * transitively across every relative ESM import inside a dynamically loaded
 * plugin tree. Without this hook, hot-upgrading a multi-file plugin in-place
 * reloads only the entry file while its static relative submodules (`./runtime/...`)
 * still resolve to Node's stale pre-upgrade ESM module cache.
 */
function ensurePluginEsmCacheBustHook(): void {
  if (pluginEsmCacheBustHookInstalled) {
    return;
  }
  pluginEsmCacheBustHookInstalled = true;
  if (typeof registerHooks !== "function") {
    return;
  }
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const parentUrl = context.parentURL;
      if (!parentUrl || !parentUrl.includes(`${PLUGIN_ESM_GEN_QUERY_KEY}=`)) {
        return nextResolve(specifier, context);
      }
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        return nextResolve(specifier, context);
      }
      const resolved = nextResolve(specifier, context);
      if (!resolved.url.startsWith("file:")) {
        return resolved;
      }
      try {
        const parentParsed = new URL(parentUrl);
        const gen = parentParsed.searchParams.get(PLUGIN_ESM_GEN_QUERY_KEY);
        if (!gen) {
          return resolved;
        }
        const resolvedParsed = new URL(resolved.url);
        if (!resolvedParsed.searchParams.has(PLUGIN_ESM_GEN_QUERY_KEY)) {
          resolvedParsed.searchParams.set(PLUGIN_ESM_GEN_QUERY_KEY, gen);
          return {
            ...resolved,
            url: resolvedParsed.href,
          };
        }
      } catch {
        // Ignore malformed URLs and keep default Node resolution.
      }
      return resolved;
    },
  });
}

function resolvePluginEntryUrl(
  pluginsDir: string,
  record: InstalledPluginRecord,
  onError?: (reason: string) => void,
): string | null {
  const pluginDir = join(pluginsDir, record.manifest.id);
  if (!existsSync(pluginDir)) {
    onError?.(`插件目录不存在：${pluginDir}`);
    return null;
  }
  const pkgJsonPath = join(pluginDir, "package.json");
  if (!existsSync(pkgJsonPath)) {
    onError?.(`缺少 package.json：${pkgJsonPath}`);
    return null;
  }
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as unknown;
    if (!isPlainRecord(pkg)) {
      onError?.("package.json 不是合法 JSON 对象。");
      return null;
    }
    let relEntry: string | null = null;
    if (isPlainRecord(pkg["exports"])) {
      const daemonExp = pkg["exports"]["./daemon"] ?? pkg["exports"]["."];
      if (typeof daemonExp === "string") {
        relEntry = daemonExp;
      } else if (isPlainRecord(daemonExp) && typeof daemonExp["import"] === "string") {
        relEntry = daemonExp["import"];
      }
    }
    if (!relEntry && typeof pkg["main"] === "string") {
      relEntry = pkg["main"];
    }
    if (!relEntry) {
      return null;
    }
    const candidate = resolve(pluginDir, relEntry);
    if (!isPathStrictlyInsideDir(candidate, pluginDir) || !existsSync(candidate)) {
      onError?.(`插件入口文件不存在或越界：${relEntry}`);
      return null;
    }
    ensurePluginEsmCacheBustHook();
    const cacheTag = `${record.manifest.version}-${record.installedAt || Date.now()}-${randomUUID()}`;
    const entryUrl = pathToFileURL(candidate);
    entryUrl.searchParams.set(PLUGIN_ESM_GEN_QUERY_KEY, cacheTag);
    return entryUrl.href;
  } catch (err) {
    onError?.(`加载插件模块失败：${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function tryLoadDaemonPluginModule(
  pluginsDir: string,
  record: InstalledPluginRecord,
  onError?: (reason: string) => void,
): Promise<PrismuxPluginModule | CordisPluginModule | null> {
  const entryUrl = resolvePluginEntryUrl(pluginsDir, record, onError);
  if (!entryUrl) {
    return null;
  }
  try {
    const loaded = (await import(entryUrl)) as Record<string, unknown>;
    const modCandidate =
      isPlainRecord(loaded["default"]) && typeof loaded["default"]["apply"] === "function"
        ? loaded["default"]
        : typeof loaded["apply"] === "function"
          ? loaded
          : null;
    if (!modCandidate) {
      onError?.(`插件入口 ${entryUrl} 未导出 apply(ctx) 函数。`);
      return null;
    }
    const modManifest = isPlainRecord(modCandidate["manifest"])
      ? modCandidate["manifest"]
      : record.manifest;
    return {
      manifest: modManifest as PrismuxPluginModule["manifest"],
      apply: modCandidate["apply"] as CordisPluginModule["apply"],
    };
  } catch (err) {
    onError?.(`加载插件模块失败：${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

export interface PluginRuntimeLogRecord {
  id: string;
  pluginId: string;
  timestamp: number;
  level: "info" | "warn" | "error";
  source: string;
  message: string;
}

const MAX_PLUGIN_LOGS_PER_PLUGIN = 200;
const DEFAULT_PLUGIN_LOGS_LIMIT = 50;

/**
 * Coordinates real-data HTTP endpoints for Chief Supervisor, Memory Engine,
 * Sync Vault, and Cordis Plugin marketplace/runtime inside `apps/daemon`.
 */
export class DaemonBusinessService {
  readonly syncConfigPath: string;
  private readonly ctx: DaemonBusinessContext;
  private readonly pluginLogsById = new Map<string, PluginRuntimeLogRecord[]>();
  private pluginLogSeq = 0;
  private remoteCatalogCache: {
    readonly fetchedAt: number;
    readonly catalog: OfficialPluginCatalog | null;
    readonly sourceUsed?: string;
  } | null = null;

  constructor(ctx: DaemonBusinessContext) {
    this.ctx = ctx;
    this.syncConfigPath = join(resolve(ctx.dataDir), "sync-config.json");
  }

  /**
   * Appends a bounded runtime log entry for a plugin (newest-first on read).
   */
  recordPluginLog(
    pluginId: string,
    level: PluginRuntimeLogRecord["level"],
    source: string,
    message: string,
  ): PluginRuntimeLogRecord {
    const normalizedId = pluginId.trim();
    this.pluginLogSeq += 1;
    const entry: PluginRuntimeLogRecord = {
      id: `daemon-plugin-log-${this.pluginLogSeq}`,
      pluginId: normalizedId,
      timestamp: Date.now(),
      level,
      source,
      message,
    };
    const bucket = this.pluginLogsById.get(normalizedId) ?? [];
    bucket.push(entry);
    if (bucket.length > MAX_PLUGIN_LOGS_PER_PLUGIN) {
      bucket.splice(0, bucket.length - MAX_PLUGIN_LOGS_PER_PLUGIN);
    }
    this.pluginLogsById.delete(normalizedId);
    this.pluginLogsById.set(normalizedId, bucket);
    if (this.pluginLogsById.size > MAX_PLUGIN_LOG_BUCKETS) {
      const oldestKey = this.pluginLogsById.keys().next().value;
      if (oldestKey !== undefined) {
        this.pluginLogsById.delete(oldestKey);
      }
    }
    return entry;
  }

  /**
   * Restores non-sensitive sync configuration from `<dataDir>/sync-config.json`
   * into `SyncVaultEngine` on daemon startup without touching plaintext secrets.
   */
  restorePersistedSyncConfig(): void {
    const syncVault = this.ctx.syncVault;
    if (!syncVault || !existsSync(this.syncConfigPath)) {
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.syncConfigPath, "utf8")) as unknown;
      if (!isPlainRecord(raw)) {
        return;
      }
      if (isPlainRecord(raw["syncMatrix"])) {
        const partial: Partial<SyncDomainMatrix> = {};
        for (const [key, val] of Object.entries(raw["syncMatrix"])) {
          if (isSyncDomainKey(key) && isPlainRecord(val)) {
            partial[key] = {
              upload: Boolean(val["upload"]),
              download: Boolean(val["download"]),
            };
          }
        }
        syncVault.setSyncMatrix(partial);
      }

      if (isPlainRecord(raw["channels"])) {
        const webdav = raw["channels"]["webdav"];
        if (isPlainRecord(webdav) && typeof webdav["endpointUrl"] === "string") {
          syncVault.setChannelConfig("webdav", {
            enabled: Boolean(webdav["enabled"]),
            endpointUrl: webdav["endpointUrl"],
            username: typeof webdav["username"] === "string" ? webdav["username"] : "",
            ...(typeof webdav["remotePath"] === "string"
              ? { remotePath: webdav["remotePath"] }
              : {}),
            ...(typeof webdav["allowSelfSignedTls"] === "boolean"
              ? { allowSelfSignedTls: webdav["allowSelfSignedTls"] }
              : {}),
            ...(typeof webdav["passwordRef"] === "string"
              ? { passwordRef: webdav["passwordRef"] }
              : {}),
          });
        }

        const s3 = raw["channels"]["s3"];
        if (isPlainRecord(s3) && typeof s3["endpointUrl"] === "string") {
          syncVault.setChannelConfig("s3", {
            enabled: Boolean(s3["enabled"]),
            endpointUrl: s3["endpointUrl"],
            region: typeof s3["region"] === "string" ? s3["region"] : "us-east-1",
            bucket: typeof s3["bucket"] === "string" ? s3["bucket"] : "",
            forcePathStyle: s3["forcePathStyle"] !== false,
            allowSelfSignedTls: Boolean(s3["allowSelfSignedTls"]),
            accessKeyId: typeof s3["accessKeyId"] === "string" ? s3["accessKeyId"] : "",
            ...(typeof s3["keyPrefix"] === "string" ? { keyPrefix: s3["keyPrefix"] } : {}),
            ...(typeof s3["remoteKey"] === "string" ? { remoteKey: s3["remoteKey"] } : {}),
            ...(typeof s3["secretKeyRef"] === "string" ? { secretKeyRef: s3["secretKeyRef"] } : {}),
          });
        }

        const github = raw["channels"]["github"];
        if (isPlainRecord(github) && typeof github["owner"] === "string") {
          syncVault.setChannelConfig("github", {
            enabled: Boolean(github["enabled"]),
            owner: github["owner"],
            repo: typeof github["repo"] === "string" ? github["repo"] : "",
            branch: typeof github["branch"] === "string" ? github["branch"] : "main",
            ...(typeof github["apiBaseUrl"] === "string"
              ? { apiBaseUrl: github["apiBaseUrl"] }
              : {}),
            ...(typeof github["filePath"] === "string" ? { filePath: github["filePath"] } : {}),
            ...(typeof github["tokenRef"] === "string" ? { tokenRef: github["tokenRef"] } : {}),
          });
        }
      }
    } catch {
      // Ignore corrupt sync-config.json on startup rather than crashing daemon
    }
  }

  getChiefStatus(trustedCallerScope: CallerScope): Record<string, unknown> {
    assertOwnerChief(trustedCallerScope, "/v1/chief");
    if (!this.ctx.chiefManager) {
      throw new BusinessRouteError(
        503,
        "CHIEF_UNAVAILABLE",
        "ChiefThreadManager is not initialized.",
      );
    }
    const slot = this.ctx.chiefManager.getSlot();
    const dialMode = this.ctx.chiefManager.getDialMode();
    return {
      ok: true,
      enabled: slot.enabled !== false,
      slot: {
        ...slot,
        enabled: slot.enabled !== false,
        provider: slot.activeProvider,
        secretaryName: slot.secretaryName ?? DEFAULT_CHIEF_SECRETARY_NAME,
        ...(slot.avatarRevision !== undefined ? { avatarRevision: slot.avatarRevision } : {}),
        agentsMdPath: slot.agentsMdPath,
        ...(slot.reasoningEffort !== undefined ? { defaultEffort: slot.reasoningEffort } : {}),
      },
      secretaryName: slot.secretaryName ?? DEFAULT_CHIEF_SECRETARY_NAME,
      avatarRevision: slot.avatarRevision ?? null,
      agentsMdPath: slot.agentsMdPath,
      dialMode,
      availableProviders: (CHIEF_PROVIDER_KINDS as readonly string[]).includes(slot.activeProvider)
        ? [...CHIEF_PROVIDER_KINDS]
        : [...CHIEF_PROVIDER_KINDS, slot.activeProvider],
      availableDialModes: [...DIAL_MODES],
      t3Connected: (this.ctx.coreRpcClient ?? this.ctx.t3RpcClient)?.isConnected() ?? false,
    };
  }

  async switchChief(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/chief/switch");
    if (!this.ctx.chiefManager) {
      throw new BusinessRouteError(
        503,
        "CHIEF_UNAVAILABLE",
        "ChiefThreadManager is not initialized.",
      );
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }

    const provider = parseProvider(rawBody["provider"]);
    const model =
      typeof rawBody["model"] === "string" && rawBody["model"].trim().length > 0
        ? rawBody["model"].trim()
        : undefined;
    const dialMode =
      rawBody["dialMode"] !== undefined ? parseDialMode(rawBody["dialMode"]) : undefined;
    const reasoningEffort = parseReasoningEffort(
      rawBody["reasoningEffort"] !== undefined
        ? rawBody["reasoningEffort"]
        : rawBody["defaultEffort"],
    );
    const secretaryName = parseSecretaryName(rawBody["secretaryName"]);
    let qqGroupFallbackProvider: ChiefProviderKind | null | undefined;
    if ("qqGroupFallbackProvider" in rawBody) {
      const rawFallback = rawBody["qqGroupFallbackProvider"];
      if (rawFallback === null || (typeof rawFallback === "string" && rawFallback.trim() === "")) {
        qqGroupFallbackProvider = null;
      } else {
        const parsedFallback = parseProvider(rawFallback);
        if (isAntigravityProvider(parsedFallback)) {
          throw new BusinessRouteError(
            403,
            "AGY_MULTI_USER_FORBIDDEN",
            "QQ 授权群聊独立回退引擎禁止设置为个人版 Antigravity（AGY），请选择 DSH / GEMINI_API_KEY / API-Key 等合规引擎。",
          );
        }
        if (this.ctx.policyGuard) {
          const decision = this.ctx.policyGuard.evaluateDispatch({
            callerKind: "secretary_qq",
            callerScope: "qq_group:config",
            targetProvider: parsedFallback,
            ownerVerified: false,
          });
          if (!decision.allowed) {
            throw new BusinessRouteError(
              403,
              decision.reasonCode ?? "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED",
              decision.reason,
            );
          }
        }
        qqGroupFallbackProvider = parsedFallback;
      }
    }
    const qqGroupFallbackModel: string | null | undefined =
      "qqGroupFallbackModel" in rawBody
        ? typeof rawBody["qqGroupFallbackModel"] === "string" &&
          rawBody["qqGroupFallbackModel"].trim().length > 0
          ? rawBody["qqGroupFallbackModel"].trim()
          : null
        : undefined;

    if (isAntigravityProvider(provider) && isAntigravityThirdPartyModel(model)) {
      const waiver = this.ctx.policyGuard?.getWaiver();
      if (!(waiver?.signed && waiver.allowAntigravityAsControlledAgent)) {
        throw new BusinessRouteError(
          403,
          "AGY_THIRD_PARTY_MODEL_LOCKED",
          `Antigravity 内置第三方模型（${model}）按 2026-12-01 条款限指定合作编辑器调用，默认不开放。请改用 Gemini 系列模型（免签直通），或在「设置 → 智能体配置 → 个人订阅风险免责」签署并开启高风险解锁。`,
        );
      }
    }

    const switchOptions = {
      ...(secretaryName !== undefined ? { secretaryName } : {}),
      ...(dialMode !== undefined ? { dialMode } : {}),
      ...(qqGroupFallbackProvider !== undefined ? { qqGroupFallbackProvider } : {}),
      ...(qqGroupFallbackModel !== undefined ? { qqGroupFallbackModel } : {}),
    };
    const slot = await this.ctx.chiefManager.switchProvider(
      provider,
      model,
      reasoningEffort,
      Object.keys(switchOptions).length > 0 ? switchOptions : undefined,
    );
    const effectiveDialMode = this.ctx.chiefManager.getDialMode();
    if (this.ctx.handoffEngine) {
      this.ctx.handoffEngine.setDialMode(slot.threadId, effectiveDialMode);
    }

    return {
      ok: true,
      enabled: slot.enabled !== false,
      slot: {
        ...slot,
        enabled: slot.enabled !== false,
        provider: slot.activeProvider,
        secretaryName: slot.secretaryName ?? DEFAULT_CHIEF_SECRETARY_NAME,
        ...(slot.avatarRevision !== undefined ? { avatarRevision: slot.avatarRevision } : {}),
        agentsMdPath: slot.agentsMdPath,
        ...(slot.reasoningEffort !== undefined ? { defaultEffort: slot.reasoningEffort } : {}),
      },
      secretaryName: slot.secretaryName ?? DEFAULT_CHIEF_SECRETARY_NAME,
      avatarRevision: slot.avatarRevision ?? null,
      agentsMdPath: slot.agentsMdPath,
      dialMode: effectiveDialMode,
    };
  }

  updateChiefProfile(rawBody: unknown, trustedCallerScope: CallerScope): Record<string, unknown> {
    assertOwnerChief(trustedCallerScope, "/v1/chief/profile");
    if (!this.ctx.chiefManager) {
      throw new BusinessRouteError(
        503,
        "CHIEF_UNAVAILABLE",
        "ChiefThreadManager is not initialized.",
      );
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }
    const secretaryName = parseSecretaryName(rawBody["secretaryName"]);
    let qqGroupFallbackProvider: ChiefProviderKind | null | undefined;
    if ("qqGroupFallbackProvider" in rawBody) {
      const rawFallback = rawBody["qqGroupFallbackProvider"];
      if (rawFallback === null || (typeof rawFallback === "string" && rawFallback.trim() === "")) {
        qqGroupFallbackProvider = null;
      } else {
        const parsedFallback = parseProvider(rawFallback);
        if (isAntigravityProvider(parsedFallback)) {
          throw new BusinessRouteError(
            403,
            "AGY_MULTI_USER_FORBIDDEN",
            "QQ 授权群聊独立回退引擎禁止设置为个人版 Antigravity（AGY），请选择 DSH / GEMINI_API_KEY / API-Key 等合规引擎。",
          );
        }
        if (this.ctx.policyGuard) {
          const decision = this.ctx.policyGuard.evaluateDispatch({
            callerKind: "secretary_qq",
            callerScope: "qq_group:config",
            targetProvider: parsedFallback,
            ownerVerified: false,
          });
          if (!decision.allowed) {
            throw new BusinessRouteError(
              403,
              decision.reasonCode ?? "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED",
              decision.reason,
            );
          }
        }
        qqGroupFallbackProvider = parsedFallback;
      }
    }
    const qqGroupFallbackModel: string | null | undefined =
      "qqGroupFallbackModel" in rawBody
        ? typeof rawBody["qqGroupFallbackModel"] === "string" &&
          rawBody["qqGroupFallbackModel"].trim().length > 0
          ? rawBody["qqGroupFallbackModel"].trim()
          : null
        : undefined;
    const slot = this.ctx.chiefManager.updateProfile({
      ...(secretaryName !== undefined ? { secretaryName } : {}),
      ...(qqGroupFallbackProvider !== undefined ? { qqGroupFallbackProvider } : {}),
      ...(qqGroupFallbackModel !== undefined ? { qqGroupFallbackModel } : {}),
    });
    return {
      ok: true,
      enabled: slot.enabled !== false,
      slot: {
        ...slot,
        enabled: slot.enabled !== false,
        provider: slot.activeProvider,
        secretaryName: slot.secretaryName ?? DEFAULT_CHIEF_SECRETARY_NAME,
        ...(slot.avatarRevision !== undefined ? { avatarRevision: slot.avatarRevision } : {}),
        agentsMdPath: slot.agentsMdPath,
        ...(slot.reasoningEffort !== undefined ? { defaultEffort: slot.reasoningEffort } : {}),
      },
      secretaryName: slot.secretaryName ?? DEFAULT_CHIEF_SECRETARY_NAME,
      avatarRevision: slot.avatarRevision ?? null,
      agentsMdPath: slot.agentsMdPath,
      dialMode: this.ctx.chiefManager.getDialMode(),
    };
  }

  getChiefAgentsMd(trustedCallerScope: CallerScope): ChiefAgentsMdResponse {
    assertOwnerChief(trustedCallerScope, "/v1/chief/agents-md");
    if (!this.ctx.chiefManager) {
      throw new BusinessRouteError(
        503,
        "CHIEF_UNAVAILABLE",
        "ChiefThreadManager is not initialized.",
      );
    }
    return this.ctx.chiefManager.getAgentsMd();
  }

  saveChiefAgentsMd(rawBody: unknown, trustedCallerScope: CallerScope): ChiefAgentsMdResponse {
    assertOwnerChief(trustedCallerScope, "/v1/chief/agents-md");
    if (!this.ctx.chiefManager) {
      throw new BusinessRouteError(
        503,
        "CHIEF_UNAVAILABLE",
        "ChiefThreadManager is not initialized.",
      );
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }
    const reset = rawBody["reset"] === true;
    const content = typeof rawBody["content"] === "string" ? rawBody["content"] : undefined;
    if (!reset && content === undefined) {
      throw new BusinessRouteError(
        400,
        "INVALID_PARAMS",
        "Request body must include string 'content' or 'reset: true'.",
      );
    }
    return this.ctx.chiefManager.saveAgentsMd({
      ...(content !== undefined ? { content } : {}),
      ...(reset ? { reset: true } : {}),
    });
  }

  async getMemoryStats(trustedCallerScope: CallerScope): Promise<Record<string, unknown>> {
    if (!this.ctx.memoryStore) {
      throw new BusinessRouteError(
        503,
        "MEMORY_UNAVAILABLE",
        "SqliteMemoryStore is not configured.",
      );
    }

    const { totalEntries, byNamespace, byKind, latestUpdatedAt } =
      await this.ctx.memoryStore.getStats(trustedCallerScope);

    let dbSizeBytes: number | undefined;
    if (this.ctx.memoryDbPath !== undefined && this.ctx.memoryDbPath.length > 0) {
      let totalBytes = 0;
      let foundAny = false;
      for (const candidatePath of [
        this.ctx.memoryDbPath,
        `${this.ctx.memoryDbPath}-wal`,
        `${this.ctx.memoryDbPath}-shm`,
      ]) {
        try {
          if (existsSync(candidatePath)) {
            totalBytes += statSync(candidatePath).size;
            foundAny = true;
          }
        } catch {
          // Ignore transient stat race on SQLite WAL/SHM sidecar files.
        }
      }
      if (foundAny) {
        dbSizeBytes = totalBytes;
      }
    }

    const sqliteVecLoaded = this.ctx.memoryStore.isVectorSearchEnabled();
    const retrievalMode = this.ctx.memoryStore.getRetrievalMode();
    return {
      ok: true,
      callerScope: trustedCallerScope,
      totalEntries,
      vectorSearchEnabled: sqliteVecLoaded,
      sqliteVecLoaded,
      retrievalMode,
      byNamespace,
      byKind,
      latestUpdatedAt,
      ...(this.ctx.memoryDbPath !== undefined ? { dbPath: this.ctx.memoryDbPath } : {}),
      ...(dbSizeBytes !== undefined ? { dbSizeBytes } : {}),
    };
  }

  async searchMemory(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<MemoryQueryResponse> {
    if (!this.ctx.memoryStore) {
      throw new BusinessRouteError(
        503,
        "MEMORY_UNAVAILABLE",
        "SqliteMemoryStore is not configured.",
      );
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }

    const queryText = typeof rawBody["query"] === "string" ? rawBody["query"].trim() : "";

    let namespaces: MemoryNamespace[] | undefined;
    if (Array.isArray(rawBody["namespaces"])) {
      const valid = rawBody["namespaces"].filter(
        (ns): ns is MemoryNamespace => typeof ns === "string" && isValidMemoryNamespace(ns),
      );
      if (valid.length === 0 && rawBody["namespaces"].length > 0) {
        return {
          hits: [],
          totalCandidates: 0,
          degradedToFtsOnly: !this.ctx.memoryStore.isVectorSearchEnabled(),
        };
      }
      namespaces = valid;
    } else if (typeof rawBody["namespace"] === "string" && rawBody["namespace"].trim().length > 0) {
      const singleNamespace = rawBody["namespace"].trim();
      if (!isValidMemoryNamespace(singleNamespace)) {
        return {
          hits: [],
          totalCandidates: 0,
          degradedToFtsOnly: !this.ctx.memoryStore.isVectorSearchEnabled(),
        };
      }
      namespaces = [singleNamespace];
    }

    let kinds: MemoryKind[] | undefined;
    if (Array.isArray(rawBody["kinds"])) {
      const validKinds = rawBody["kinds"].filter(
        (k): k is MemoryKind =>
          typeof k === "string" && (MEMORY_KINDS as readonly string[]).includes(k),
      );
      kinds = validKinds;
    }

    const limit =
      typeof rawBody["limit"] === "number" && Number.isFinite(rawBody["limit"])
        ? Math.max(1, Math.min(200, Math.floor(rawBody["limit"])))
        : 20;

    if (queryText.length === 0) {
      const entries = await this.ctx.memoryStore.listEntries(trustedCallerScope, {
        ...(namespaces !== undefined ? { namespaces } : {}),
        ...(kinds !== undefined ? { kinds } : {}),
        limit,
      });
      return {
        hits: entries.map((entry) => ({
          entry,
          score: 1,
          matchSource: "fts" as const,
        })),
        totalCandidates: entries.length,
        degradedToFtsOnly: !this.ctx.memoryStore.isVectorSearchEnabled(),
      };
    }

    const mode: MemoryQueryRequest["mode"] =
      rawBody["mode"] === "hybrid" || rawBody["mode"] === "fts" || rawBody["mode"] === "vector"
        ? rawBody["mode"]
        : undefined;

    const queryEmbedding = Array.isArray(rawBody["queryEmbedding"])
      ? rawBody["queryEmbedding"].filter(
          (n): n is number => typeof n === "number" && Number.isFinite(n),
        )
      : undefined;

    return this.ctx.memoryStore.query(
      {
        callerScope: trustedCallerScope,
        query: queryText,
        ...(namespaces !== undefined ? { namespaces } : {}),
        ...(kinds !== undefined ? { kinds } : {}),
        limit,
        ...(mode !== undefined ? { mode } : {}),
      },
      trustedCallerScope,
      queryEmbedding,
    );
  }

  async deleteMemoryEntry(
    rawId: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<{ ok: true; id: string; deleted: true; deletedAt: number }> {
    assertOwnerChief(trustedCallerScope, "/v1/memory/entries");
    if (!this.ctx.memoryStore) {
      throw new BusinessRouteError(
        503,
        "MEMORY_UNAVAILABLE",
        "SqliteMemoryStore is not configured.",
      );
    }
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (id.length === 0) {
      throw new BusinessRouteError(
        400,
        "INVALID_PARAMS",
        "Memory entry id must be a non-empty string.",
      );
    }
    const existing = await this.ctx.memoryStore.getById(id, trustedCallerScope);
    if (existing === null || existing.deletedAt != null) {
      throw new BusinessRouteError(
        404,
        "MEMORY_NOT_FOUND",
        `Memory entry "${id}" was not found or has already been deleted.`,
      );
    }
    const deletedAt = Date.now();
    const deleted = await this.ctx.memoryStore.softDelete(id, deletedAt);
    if (!deleted) {
      throw new BusinessRouteError(
        404,
        "MEMORY_NOT_FOUND",
        `Memory entry "${id}" was not found or has already been deleted.`,
      );
    }
    return {
      ok: true,
      id,
      deleted: true,
      deletedAt,
    };
  }

  async getSyncStatus(trustedCallerScope: CallerScope): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/sync/status");
    if (!this.ctx.syncVault) {
      throw new BusinessRouteError(503, "SYNC_UNAVAILABLE", "SyncVaultEngine is not initialized.");
    }

    const credHandle = this.ctx.pluginCredentialStore?.openForPlugin(SYNC_CREDENTIAL_BUCKET);
    const hasWebdavSecret = credHandle
      ? (await credHandle.get("webdav.password")) !== undefined
      : false;
    const hasS3Secret = credHandle
      ? (await credHandle.get("s3.secretAccessKey")) !== undefined
      : false;
    const hasGithubSecret = credHandle
      ? (await credHandle.get("github.token")) !== undefined
      : false;
    const hasPassphrase = credHandle
      ? (await credHandle.get("vault.passphrase")) !== undefined
      : false;

    const webdavCfg = sanitizeWebDavConfig(this.ctx.syncVault.getChannelConfig("webdav"));
    const s3Cfg = sanitizeS3Config(this.ctx.syncVault.getChannelConfig("s3"));
    const githubCfg = sanitizeGitHubConfig(this.ctx.syncVault.getChannelConfig("github"));

    return {
      ok: true,
      status: this.ctx.syncVault.getStatus(),
      syncMatrix: this.ctx.syncVault.getSyncMatrix(),
      vaultPaths: this.ctx.syncVault.getVaultPaths(),
      channels: {
        webdav: webdavCfg ? { ...webdavCfg, hasSecret: hasWebdavSecret } : null,
        s3: s3Cfg ? { ...s3Cfg, hasSecret: hasS3Secret } : null,
        github: githubCfg ? { ...githubCfg, hasSecret: hasGithubSecret } : null,
      },
      hasPassphrase,
      configPath: this.syncConfigPath,
    };
  }

  async updateSyncConfig(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/sync/config");
    if (!this.ctx.syncVault) {
      throw new BusinessRouteError(503, "SYNC_UNAVAILABLE", "SyncVaultEngine is not initialized.");
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }

    const credHandle = this.ctx.pluginCredentialStore?.openForPlugin(SYNC_CREDENTIAL_BUCKET);

    const channelsRaw = isPlainRecord(rawBody["channels"]) ? rawBody["channels"] : null;

    // Validate all enabled channel payloads upfront so invalid configs return 400
    // cleanly without partially mutating stored credentials or channel configs.
    const webdavRaw =
      channelsRaw && isPlainRecord(channelsRaw["webdav"]) ? channelsRaw["webdav"] : null;
    const s3Raw = channelsRaw && isPlainRecord(channelsRaw["s3"]) ? channelsRaw["s3"] : null;
    const githubRaw =
      channelsRaw && isPlainRecord(channelsRaw["github"]) ? channelsRaw["github"] : null;

    const assertValidHttpUrl = (rawUrl: string, label: string): void => {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("invalid protocol");
        }
      } catch {
        throw new BusinessRouteError(
          400,
          "INVALID_SYNC_CHANNEL",
          `${label} 的 Endpoint URL 格式无效，请以 http:// 或 https:// 开头。`,
        );
      }
    };

    const existingWebdav = webdavRaw ? this.ctx.syncVault.getChannelConfig("webdav") : undefined;
    const webdavEnabled = webdavRaw
      ? typeof webdavRaw["enabled"] === "boolean"
        ? webdavRaw["enabled"]
        : (existingWebdav?.enabled ?? false)
      : false;
    const webdavEndpointUrl = webdavRaw
      ? typeof webdavRaw["endpointUrl"] === "string"
        ? webdavRaw["endpointUrl"].trim()
        : (existingWebdav?.endpointUrl ?? "")
      : "";
    if (webdavRaw && webdavEnabled) {
      if (webdavEndpointUrl.length === 0) {
        throw new BusinessRouteError(
          400,
          "INVALID_SYNC_CHANNEL",
          "启用 WebDAV 通道时必须填写 Endpoint URL。",
        );
      }
      assertValidHttpUrl(webdavEndpointUrl, "WebDAV 通道");
    }

    const existingS3 = s3Raw ? this.ctx.syncVault.getChannelConfig("s3") : undefined;
    const s3Enabled = s3Raw
      ? typeof s3Raw["enabled"] === "boolean"
        ? s3Raw["enabled"]
        : (existingS3?.enabled ?? false)
      : false;
    const s3EndpointUrl = s3Raw
      ? typeof s3Raw["endpointUrl"] === "string"
        ? s3Raw["endpointUrl"].trim()
        : (existingS3?.endpointUrl ?? "")
      : "";
    const s3Bucket = s3Raw
      ? typeof s3Raw["bucket"] === "string"
        ? s3Raw["bucket"].trim()
        : (existingS3?.bucket ?? "")
      : "";
    if (s3Raw && s3Enabled) {
      const missing: string[] = [];
      if (s3EndpointUrl.length === 0) missing.push("Endpoint URL");
      if (s3Bucket.length === 0) missing.push("Bucket 名称");
      if (missing.length > 0) {
        throw new BusinessRouteError(
          400,
          "INVALID_SYNC_CHANNEL",
          `启用 S3 对象存储通道时必须填写：${missing.join("、")}。`,
        );
      }
      assertValidHttpUrl(s3EndpointUrl, "S3 对象存储通道");
    }

    const existingGithub = githubRaw ? this.ctx.syncVault.getChannelConfig("github") : undefined;
    const githubEnabled = githubRaw
      ? typeof githubRaw["enabled"] === "boolean"
        ? githubRaw["enabled"]
        : (existingGithub?.enabled ?? false)
      : false;
    const githubOwner = githubRaw
      ? typeof githubRaw["owner"] === "string"
        ? githubRaw["owner"].trim()
        : (existingGithub?.owner ?? "")
      : "";
    const githubRepo = githubRaw
      ? typeof githubRaw["repo"] === "string"
        ? githubRaw["repo"].trim()
        : (existingGithub?.repo ?? "")
      : "";
    if (githubRaw && githubEnabled) {
      const missing: string[] = [];
      if (githubOwner.length === 0) missing.push("Owner（GitHub 用户名或组织）");
      if (githubRepo.length === 0) missing.push("私有仓库名（Repo）");
      if (missing.length > 0) {
        throw new BusinessRouteError(
          400,
          "INVALID_SYNC_CHANNEL",
          `启用 GitHub 私有仓库通道时必须填写：${missing.join("、")}。`,
        );
      }
    }

    if (
      typeof rawBody["passphrase"] === "string" &&
      rawBody["passphrase"].length > 0 &&
      credHandle
    ) {
      await credHandle.set("vault.passphrase", rawBody["passphrase"]);
    }

    if (isPlainRecord(rawBody["syncMatrix"])) {
      const partial: Partial<SyncDomainMatrix> = {};
      for (const [key, entry] of Object.entries(rawBody["syncMatrix"])) {
        if (isSyncDomainKey(key) && isPlainRecord(entry)) {
          partial[key] = {
            upload:
              typeof entry["upload"] === "boolean"
                ? entry["upload"]
                : this.ctx.syncVault.getSyncMatrix()[key].upload,
            download:
              typeof entry["download"] === "boolean"
                ? entry["download"]
                : this.ctx.syncVault.getSyncMatrix()[key].download,
          };
        }
      }
      this.ctx.syncVault.setSyncMatrix(partial);
    }

    if (channelsRaw) {
      if (webdavRaw) {
        if (
          typeof webdavRaw["password"] === "string" &&
          webdavRaw["password"].length > 0 &&
          credHandle
        ) {
          await credHandle.set("webdav.password", webdavRaw["password"]);
        }
        if (webdavEndpointUrl.length > 0) {
          const hasStoredWebdavSecret =
            (typeof webdavRaw["password"] === "string" && webdavRaw["password"].length > 0) ||
            (credHandle ? (await credHandle.get("webdav.password")) !== undefined : false);
          const passwordRef =
            typeof webdavRaw["passwordRef"] === "string"
              ? webdavRaw["passwordRef"]
              : (existingWebdav?.passwordRef ??
                (hasStoredWebdavSecret ? `${SYNC_CREDENTIAL_BUCKET}:webdav.password` : undefined));
          const remotePath =
            typeof webdavRaw["remotePath"] === "string"
              ? webdavRaw["remotePath"].trim()
              : undefined;
          this.ctx.syncVault.setChannelConfig("webdav", {
            enabled: webdavEnabled,
            endpointUrl: webdavEndpointUrl,
            username:
              typeof webdavRaw["username"] === "string"
                ? webdavRaw["username"].trim()
                : (existingWebdav?.username ?? ""),
            ...(remotePath && remotePath.length > 0
              ? { remotePath }
              : existingWebdav?.remotePath !== undefined
                ? { remotePath: existingWebdav.remotePath }
                : {}),
            ...(typeof webdavRaw["allowSelfSignedTls"] === "boolean"
              ? { allowSelfSignedTls: webdavRaw["allowSelfSignedTls"] }
              : existingWebdav?.allowSelfSignedTls !== undefined
                ? { allowSelfSignedTls: existingWebdav.allowSelfSignedTls }
                : {}),
            ...(passwordRef !== undefined ? { passwordRef } : {}),
          });
        } else if (typeof webdavRaw["enabled"] === "boolean" && existingWebdav) {
          this.ctx.syncVault.setChannelEnabled("webdav", webdavRaw["enabled"]);
        }
      }

      if (s3Raw) {
        if (
          typeof s3Raw["secretAccessKey"] === "string" &&
          s3Raw["secretAccessKey"].length > 0 &&
          credHandle
        ) {
          await credHandle.set("s3.secretAccessKey", s3Raw["secretAccessKey"]);
        }
        if (s3EndpointUrl.length > 0 && s3Bucket.length > 0) {
          const hasStoredS3Secret =
            (typeof s3Raw["secretAccessKey"] === "string" && s3Raw["secretAccessKey"].length > 0) ||
            (credHandle ? (await credHandle.get("s3.secretAccessKey")) !== undefined : false);
          const secretKeyRef =
            typeof s3Raw["secretKeyRef"] === "string"
              ? s3Raw["secretKeyRef"]
              : (existingS3?.secretKeyRef ??
                (hasStoredS3Secret ? `${SYNC_CREDENTIAL_BUCKET}:s3.secretAccessKey` : undefined));
          const regionRaw = typeof s3Raw["region"] === "string" ? s3Raw["region"].trim() : "";
          this.ctx.syncVault.setChannelConfig("s3", {
            enabled: s3Enabled,
            endpointUrl: s3EndpointUrl,
            region: regionRaw.length > 0 ? regionRaw : (existingS3?.region ?? "us-east-1"),
            bucket: s3Bucket,
            forcePathStyle:
              typeof s3Raw["forcePathStyle"] === "boolean"
                ? s3Raw["forcePathStyle"]
                : (existingS3?.forcePathStyle ?? true),
            allowSelfSignedTls:
              typeof s3Raw["allowSelfSignedTls"] === "boolean"
                ? s3Raw["allowSelfSignedTls"]
                : (existingS3?.allowSelfSignedTls ?? false),
            accessKeyId:
              typeof s3Raw["accessKeyId"] === "string"
                ? s3Raw["accessKeyId"].trim()
                : (existingS3?.accessKeyId ?? ""),
            ...(typeof s3Raw["keyPrefix"] === "string"
              ? { keyPrefix: s3Raw["keyPrefix"] }
              : existingS3?.keyPrefix !== undefined
                ? { keyPrefix: existingS3.keyPrefix }
                : {}),
            ...(typeof s3Raw["remoteKey"] === "string"
              ? { remoteKey: s3Raw["remoteKey"] }
              : existingS3?.remoteKey !== undefined
                ? { remoteKey: existingS3.remoteKey }
                : {}),
            ...(secretKeyRef !== undefined ? { secretKeyRef } : {}),
          });
        } else if (typeof s3Raw["enabled"] === "boolean" && existingS3) {
          this.ctx.syncVault.setChannelEnabled("s3", s3Raw["enabled"]);
        }
      }

      if (githubRaw) {
        if (typeof githubRaw["token"] === "string" && githubRaw["token"].length > 0 && credHandle) {
          await credHandle.set("github.token", githubRaw["token"]);
        }
        if (githubOwner.length > 0 && githubRepo.length > 0) {
          const hasStoredGithubSecret =
            (typeof githubRaw["token"] === "string" && githubRaw["token"].length > 0) ||
            (credHandle ? (await credHandle.get("github.token")) !== undefined : false);
          const tokenRef =
            typeof githubRaw["tokenRef"] === "string"
              ? githubRaw["tokenRef"]
              : (existingGithub?.tokenRef ??
                (hasStoredGithubSecret ? `${SYNC_CREDENTIAL_BUCKET}:github.token` : undefined));
          const branchRaw =
            typeof githubRaw["branch"] === "string" ? githubRaw["branch"].trim() : "";
          const filePathRaw =
            typeof githubRaw["filePath"] === "string" ? githubRaw["filePath"].trim() : "";
          this.ctx.syncVault.setChannelConfig("github", {
            enabled: githubEnabled,
            owner: githubOwner,
            repo: githubRepo,
            branch: branchRaw.length > 0 ? branchRaw : (existingGithub?.branch ?? "main"),
            ...(typeof githubRaw["apiBaseUrl"] === "string"
              ? { apiBaseUrl: githubRaw["apiBaseUrl"] }
              : existingGithub?.apiBaseUrl !== undefined
                ? { apiBaseUrl: existingGithub.apiBaseUrl }
                : {}),
            ...(filePathRaw.length > 0
              ? { filePath: filePathRaw }
              : existingGithub?.filePath !== undefined
                ? { filePath: existingGithub.filePath }
                : {}),
            ...(tokenRef !== undefined ? { tokenRef } : {}),
          });
        } else if (typeof githubRaw["enabled"] === "boolean" && existingGithub) {
          this.ctx.syncVault.setChannelEnabled("github", githubRaw["enabled"]);
        }
      }
    }

    const sanitizedPersist: PersistedSanitizedSyncConfig = {
      schemaVersion: 1,
      updatedAt: Date.now(),
      channels: {
        ...(this.ctx.syncVault.getChannelConfig("webdav")
          ? {
              webdav: sanitizeWebDavConfig(this.ctx.syncVault.getChannelConfig("webdav")),
            }
          : {}),
        ...(this.ctx.syncVault.getChannelConfig("s3")
          ? {
              s3: sanitizeS3Config(this.ctx.syncVault.getChannelConfig("s3")),
            }
          : {}),
        ...(this.ctx.syncVault.getChannelConfig("github")
          ? {
              github: sanitizeGitHubConfig(this.ctx.syncVault.getChannelConfig("github")),
            }
          : {}),
      },
      syncMatrix: this.ctx.syncVault.getSyncMatrix(),
    };

    writeJsonAtomic(this.syncConfigPath, sanitizedPersist);
    return this.getSyncStatus(trustedCallerScope);
  }

  private async scrubSyncErrorMessage(rawMessage: string): Promise<string> {
    let message = rawMessage;
    const secretsToScrub: string[] = [];
    if (this.ctx.syncVault) {
      try {
        secretsToScrub.push(...(await this.ctx.syncVault.collectConfiguredRemoteSecrets()));
      } catch {
        // ignore
      }
    }
    const credHandle = this.ctx.pluginCredentialStore?.openForPlugin(SYNC_CREDENTIAL_BUCKET);
    if (credHandle) {
      for (const key of [
        "vault.passphrase",
        "webdav.password",
        "s3.secretAccessKey",
        "github.token",
      ]) {
        try {
          const val = await credHandle.get(key);
          if (val && val.length > 0) {
            secretsToScrub.push(val);
          }
        } catch {
          // ignore
        }
      }
    }
    for (const secret of secretsToScrub) {
      if (secret.length >= 3) {
        message = message.replaceAll(secret, "[REDACTED]");
      }
    }
    // Redact common Authorization / token patterns in error text
    message = message.replace(
      /(authorization\s*[:=]\s*(?:basic|bearer|token)\s+)[^\s,;"']+/gi,
      "$1[REDACTED]",
    );
    message = message.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]+\b/g, "[REDACTED]");
    message = message.replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, "[REDACTED]");
    return message;
  }

  private parseRequestedSyncChannels(
    rawBody: unknown,
    fallback: SyncOperationChannel[],
  ): SyncOperationChannel[] {
    if (isPlainRecord(rawBody) && Array.isArray(rawBody["channels"])) {
      const parsed = rawBody["channels"].filter(
        (c): c is SyncOperationChannel => c === "webdav" || c === "s3" || c === "github",
      );
      if (parsed.length > 0) {
        return [...new Set(parsed)];
      }
    }
    return fallback;
  }

  private async buildLocalSyncPayload(): Promise<{
    payload: SyncVaultPayload;
    entryCount: number;
  }> {
    const privateMemory: MergeableMemoryRecord[] = [];
    const workspaceMemory: MergeableMemoryRecord[] = [];
    const socialMemory: MergeableMemoryRecord[] = [];

    if (this.ctx.memoryStore) {
      let offset = 0;
      const pageSize = 1000;
      while (true) {
        const batch = await this.ctx.memoryStore.listEntries("owner_chief", {
          limit: pageSize,
          offset,
          includeDeleted: true,
        });
        for (const entry of batch) {
          const record: MergeableMemoryRecord = {
            id: entry.id,
            namespace: entry.namespace,
            kind: entry.kind,
            title: entry.title,
            content: entry.content,
            ...(entry.tags && entry.tags.length > 0 ? { tags: entry.tags } : {}),
            sourceRef: entry.sourceRef ?? null,
            importance: entry.importance,
            machineId: entry.machineId,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
            deletedAt: entry.deletedAt ?? null,
          };
          if (entry.namespace === "private/chief") {
            privateMemory.push(record);
          } else if (entry.namespace.startsWith("workspace/")) {
            workspaceMemory.push(record);
          } else if (entry.namespace.startsWith("social/qq-group-")) {
            socialMemory.push(record);
          }
        }
        if (batch.length < pageSize) {
          break;
        }
        offset += batch.length;
      }
    }

    const total = privateMemory.length + workspaceMemory.length + socialMemory.length;
    return {
      payload: {
        schemaVersion: 1,
        sourceMachineId: this.ctx.machineId ?? "local",
        exportedAt: Date.now(),
        privateMemory,
        workspaceMemory,
        socialMemory,
      },
      entryCount: total,
    };
  }

  /**
   * Tests connectivity of configured SyncVault channels (`POST /v1/sync/test`)
   * without ever exposing plaintext credentials or passphrases.
   */
  async testSyncConnection(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<SyncTestResponse> {
    assertOwnerChief(trustedCallerScope, "/v1/sync/test");
    if (!this.ctx.syncVault) {
      throw new BusinessRouteError(503, "SYNC_UNAVAILABLE", "SyncVaultEngine is not initialized.");
    }

    const getSyncChannelCfg = (kind: SyncOperationChannel) =>
      kind === "webdav"
        ? this.ctx.syncVault!.getChannelConfig("webdav")
        : kind === "s3"
          ? this.ctx.syncVault!.getChannelConfig("s3")
          : this.ctx.syncVault!.getChannelConfig("github");

    const allKinds: SyncOperationChannel[] = ["webdav", "s3", "github"];
    const configuredKinds = allKinds.filter((kind) => getSyncChannelCfg(kind) !== undefined);
    const enabledKinds = configuredKinds.filter(
      (kind) => getSyncChannelCfg(kind)?.enabled === true,
    );
    const defaultTargetKinds =
      enabledKinds.length > 0
        ? enabledKinds
        : configuredKinds.length > 0
          ? configuredKinds
          : allKinds;
    const targetChannels = this.parseRequestedSyncChannels(rawBody, defaultTargetKinds);

    const results: SyncChannelOperationResult[] = [];
    for (const kind of targetChannels) {
      const cfg = getSyncChannelCfg(kind);
      if (!cfg) {
        results.push({
          channel: kind,
          ok: false,
          enabled: false,
          configured: false,
          reachable: false,
          latencyMs: 0,
          error: `同步通道「${kind}」尚未配置。`,
        });
        continue;
      }

      const started = performance.now();
      try {
        if (kind === "github") {
          const ghCfg = this.ctx.syncVault.getChannelConfig("github");
          const client = this.ctx.syncVault.getChannelClient("github");
          const probe = await client.verifyAccess();
          const latencyMs = Math.max(0, Math.round(performance.now() - started));
          const repoLabel =
            probe.repoFullName ?? (ghCfg ? `${ghCfg.owner}/${ghCfg.repo}` : "github");
          const readOnlyHint =
            probe.canPush === false
              ? "（注意：当前 Token 仅有只读权限，无法上传）"
              : !probe.hasToken
                ? "（注意：未配置 PAT，仅可读取公开仓库）"
                : "";
          results.push({
            channel: kind,
            ok: true,
            enabled: cfg.enabled,
            configured: true,
            reachable: true,
            exists: probe.exists,
            etag: probe.etag,
            latencyMs,
            message: probe.exists
              ? `连接成功（仓库 ${repoLabel} 已存在加密快照）${readOnlyHint}`
              : probe.emptyRepo
                ? `连接成功（仓库 ${repoLabel} 当前为空仓库，首次同步将自动创建快照）${readOnlyHint}`
                : `连接成功（仓库 ${repoLabel} 可访问，远端尚未上传首次快照）${readOnlyHint}`,
          });
        } else {
          const client =
            kind === "webdav"
              ? this.ctx.syncVault.getChannelClient("webdav")
              : this.ctx.syncVault.getChannelClient("s3");
          const headResult = await client.head();
          const latencyMs = Math.max(0, Math.round(performance.now() - started));
          results.push({
            channel: kind,
            ok: true,
            enabled: cfg.enabled,
            configured: true,
            reachable: true,
            exists: headResult.exists,
            etag: headResult.etag,
            latencyMs,
            message: headResult.exists
              ? "连接成功（远端已存在加密快照）"
              : "连接成功（远端尚未上传首次快照）",
          });
        }
      } catch (err) {
        const latencyMs = Math.max(0, Math.round(performance.now() - started));
        const safeErr = await this.scrubSyncErrorMessage(
          err instanceof Error ? err.message : String(err),
        );
        results.push({
          channel: kind,
          ok: false,
          enabled: cfg.enabled,
          configured: true,
          reachable: false,
          latencyMs,
          error: safeErr,
        });
      }
    }

    const now = Date.now();
    const configuredResults = results.filter((r) => r.configured);
    const overallOk = configuredResults.length > 0 && configuredResults.every((r) => r.ok);
    const firstError = configuredResults.find((r) => !r.ok)?.error;

    return {
      ok: overallOk,
      testedAt: now,
      timestamp: now,
      channels: results,
      results,
      ...(configuredResults.length === 0
        ? {
            error: "尚未配置任何同步通道（WebDAV / S3 / GitHub）。",
            message: "尚未配置任何同步通道。",
          }
        : overallOk
          ? {
              message:
                enabledKinds.length > 0
                  ? `全部 ${configuredResults.length} 个已启用同步通道连通性测试通过。`
                  : `已检测 ${configuredResults.length} 个已配置同步通道（当前未启用），连通性测试通过。`,
            }
          : {
              ...(firstError !== undefined ? { error: firstError } : {}),
              message:
                configuredResults.length === 1 && firstError
                  ? firstError
                  : "部分同步通道连通性测试失败，请检查端点地址与认证凭据。",
            }),
    };
  }

  /**
   * Triggers an immediate end-to-end encrypted sync (`POST /v1/sync/now`).
   */
  async triggerSyncNow(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<SyncNowResponse> {
    assertOwnerChief(trustedCallerScope, "/v1/sync/now");
    if (!this.ctx.syncVault) {
      throw new BusinessRouteError(503, "SYNC_UNAVAILABLE", "SyncVaultEngine is not initialized.");
    }

    const enabledChannels = this.ctx.syncVault.getEnabledChannels();
    const targetChannels = this.parseRequestedSyncChannels(rawBody, enabledChannels);
    const now = Date.now();

    if (targetChannels.length === 0) {
      return {
        ok: false,
        syncedAt: now,
        timestamp: now,
        uploaded: 0,
        downloaded: 0,
        etag: null,
        conflictDetected: false,
        channels: [],
        results: [],
        error: "当前未启用任何同步通道，请先启用 WebDAV / S3 / GitHub 通道。",
        message: "当前未启用任何同步通道。",
      };
    }

    const credHandle = this.ctx.pluginCredentialStore?.openForPlugin(SYNC_CREDENTIAL_BUCKET);
    let passphrase =
      isPlainRecord(rawBody) &&
      typeof rawBody["passphrase"] === "string" &&
      rawBody["passphrase"].length > 0
        ? rawBody["passphrase"]
        : undefined;
    if (!passphrase && credHandle) {
      const storedPass = await credHandle.get("vault.passphrase");
      passphrase = storedPass ?? undefined;
    }

    if (!passphrase) {
      throw new BusinessRouteError(
        400,
        "SYNC_PASSPHRASE_REQUIRED",
        "未配置端到端加密口令（Passphrase），请先在「记忆与同步」设置加密口令后再执行同步。",
      );
    }

    const { payload: localPayload, entryCount } = await this.buildLocalSyncPayload();

    const channelResults: SyncChannelOperationResult[] = [];
    let primaryEtag: string | null = null;
    let anyConflict = false;
    let totalUploaded = 0;
    let totalDownloaded = 0;

    for (const kind of targetChannels) {
      const cfg =
        kind === "webdav"
          ? this.ctx.syncVault.getChannelConfig("webdav")
          : kind === "s3"
            ? this.ctx.syncVault.getChannelConfig("s3")
            : this.ctx.syncVault.getChannelConfig("github");
      const started = performance.now();
      if (!cfg || !cfg.enabled) {
        channelResults.push({
          channel: kind,
          ok: false,
          enabled: Boolean(cfg?.enabled),
          configured: Boolean(cfg),
          latencyMs: 0,
          error: `同步通道「${kind}」未配置或未启用。`,
        });
        continue;
      }

      try {
        // Fetch current remote ETag (if present) for safe optimistic locking.
        let expectedEtag: string | null = null;
        try {
          const client =
            kind === "webdav"
              ? this.ctx.syncVault.getChannelClient("webdav")
              : kind === "s3"
                ? this.ctx.syncVault.getChannelClient("s3")
                : this.ctx.syncVault.getChannelClient("github");
          const head = await client.head();
          expectedEtag = head.exists ? head.etag : null;
        } catch {
          expectedEtag = null;
        }

        const outcome = await this.ctx.syncVault.syncNow({
          channel: kind,
          passphrase,
          localPayload,
          expectedEtag,
          autoMergeOnConflict: true,
          retryOnCleanMerge: true,
        });
        const latencyMs = Math.max(0, Math.round(performance.now() - started));
        const single = outcome.channelResults[0];
        if (primaryEtag === null && outcome.etag !== null) {
          primaryEtag = outcome.etag;
        }
        if (outcome.conflictDetected) {
          anyConflict = true;
        }
        totalUploaded += entryCount;

        // Apply any merged inbound records back into SQLite store cleanly.
        let mergedInboundCount = 0;
        if (outcome.mergedPayload && this.ctx.memoryStore) {
          const mergedAll = [
            ...(outcome.mergedPayload.privateMemory ?? []),
            ...(outcome.mergedPayload.workspaceMemory ?? []),
            ...(outcome.mergedPayload.socialMemory ?? []),
          ];
          for (const rec of mergedAll) {
            if (
              typeof rec.id === "string" &&
              typeof rec.namespace === "string" &&
              isValidMemoryNamespace(rec.namespace) &&
              typeof rec["title"] === "string" &&
              typeof rec["content"] === "string" &&
              typeof rec["kind"] === "string" &&
              (MEMORY_KINDS as readonly string[]).includes(rec["kind"])
            ) {
              if (rec.deletedAt != null) {
                await this.ctx.memoryStore.softDelete(rec.id, rec.deletedAt);
              } else {
                const rawTags = Array.isArray(rec["tags"])
                  ? rec["tags"].filter((t): t is string => typeof t === "string")
                  : undefined;
                await this.ctx.memoryStore.upsert({
                  id: rec.id,
                  namespace: rec.namespace,
                  kind: rec["kind"] as MemoryKind,
                  title: rec["title"],
                  content: rec["content"],
                  ...(rawTags !== undefined ? { tags: rawTags } : {}),
                  sourceRef: typeof rec["sourceRef"] === "string" ? rec["sourceRef"] : null,
                  importance: typeof rec["importance"] === "number" ? rec["importance"] : 0.5,
                  machineId:
                    typeof rec["machineId"] === "string"
                      ? rec["machineId"]
                      : (this.ctx.machineId ?? "local"),
                });
              }
              mergedInboundCount += 1;
            }
          }
          totalDownloaded += mergedInboundCount;
        }

        channelResults.push({
          channel: kind,
          ok: !outcome.conflictDetected,
          enabled: true,
          configured: true,
          reachable: true,
          etag: single?.etag ?? outcome.etag,
          conflictDetected: outcome.conflictDetected,
          degradedToHead: single?.degradedToHead,
          commitSha: single?.commitSha,
          latencyMs,
          uploaded: entryCount,
          downloaded: mergedInboundCount,
          message: outcome.conflictDetected
            ? "检测到远端并发写入冲突，请复核合并状态"
            : "加密快照同步成功",
        });
      } catch (err) {
        const latencyMs = Math.max(0, Math.round(performance.now() - started));
        const safeErr = await this.scrubSyncErrorMessage(
          err instanceof Error ? err.message : String(err),
        );
        channelResults.push({
          channel: kind,
          ok: false,
          enabled: true,
          configured: true,
          reachable: false,
          latencyMs,
          error: safeErr,
        });
      }
    }

    const finishedAt = Date.now();
    const overallOk = channelResults.length > 0 && channelResults.every((r) => r.ok);
    const firstError = channelResults.find((r) => !r.ok)?.error;

    return {
      ok: overallOk,
      syncedAt: finishedAt,
      timestamp: finishedAt,
      uploaded: totalUploaded,
      downloaded: totalDownloaded,
      etag: primaryEtag,
      conflictDetected: anyConflict,
      channels: channelResults,
      results: channelResults,
      ...(firstError !== undefined ? { error: firstError } : {}),
      message: overallOk
        ? `同步完成（共 ${channelResults.length} 个通道，上传 ${totalUploaded} 条记录）。`
        : (firstError ?? "部分同步通道执行失败。"),
    };
  }

  private async loadMergedOfficialCatalog(
    catalogPath: string,
    options?: { readonly refresh?: boolean },
  ): Promise<{
    readonly catalog: OfficialPluginCatalog;
    readonly remoteCatalogSource?: string;
    readonly remoteCatalogCheckedAt?: number;
  }> {
    const localCatalog = await this.ctx.pluginInstaller!.loadOfficialCatalog(catalogPath);
    const now = Date.now();
    const CACHE_TTL_MS = 5 * 60 * 1000;
    const shouldFetchRemote =
      options?.refresh === true ||
      this.remoteCatalogCache === null ||
      now - this.remoteCatalogCache.fetchedAt >= CACHE_TTL_MS;

    if (shouldFetchRemote) {
      const updaterSnapshot = this.ctx.appUpdater?.getStatus();
      const mergedSourceConfig: OfficialPluginSourceConfig = {
        ...(updaterSnapshot?.policy.customGhProxyPrefix
          ? { customGhProxyPrefix: updaterSnapshot.policy.customGhProxyPrefix }
          : {}),
        ...this.ctx.officialPluginSources,
      };
      const remoteRes = await fetchRemoteOfficialPluginCatalog({
        preference: updaterSnapshot?.policy.routePreference ?? "auto",
        config: mergedSourceConfig,
        recommendedSource: updaterSnapshot?.lastProbe?.recommendedSource,
        ...(updaterSnapshot?.lastCheck?.latestVersion
          ? { latestReleaseTag: updaterSnapshot.lastCheck.latestVersion }
          : {}),
      });
      this.remoteCatalogCache = {
        fetchedAt: Date.now(),
        catalog: remoteRes.ok ? (remoteRes.catalog ?? null) : null,
        ...(remoteRes.sourceUsed ? { sourceUsed: remoteRes.sourceUsed } : {}),
      };
    }

    const merged = mergeOfficialPluginCatalogs(
      localCatalog,
      this.remoteCatalogCache?.catalog ?? null,
    );
    return {
      catalog: merged,
      ...(this.remoteCatalogCache?.sourceUsed
        ? { remoteCatalogSource: this.remoteCatalogCache.sourceUsed }
        : {}),
      ...(this.remoteCatalogCache?.fetchedAt
        ? { remoteCatalogCheckedAt: this.remoteCatalogCache.fetchedAt }
        : {}),
    };
  }

  async getPluginsCatalog(
    trustedCallerScope: CallerScope,
    options?: { readonly refresh?: boolean },
  ): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/catalog");
    if (!this.ctx.pluginInstaller) {
      throw new BusinessRouteError(
        503,
        "PLUGIN_INSTALLER_UNAVAILABLE",
        "CordisStreamingInstaller is not initialized.",
      );
    }

    const catalogPath = resolveDefaultOfficialCatalogPath(this.ctx.officialCatalogPath);
    if (!catalogPath) {
      throw new BusinessRouteError(
        404,
        "OFFICIAL_CATALOG_NOT_FOUND",
        "Official plugin catalog file plugins-official/catalog/official.json not found.",
      );
    }

    const { catalog, remoteCatalogSource, remoteCatalogCheckedAt } =
      await this.loadMergedOfficialCatalog(catalogPath, options);
    const installedList = await this.getMergedInstalledPlugins();
    const installedById = new Map(installedList.map((entry) => [entry.manifest.id, entry]));

    const activeCatalogEntries = catalog.plugins.filter((entry) => entry.status !== "deprecated");
    const entries = activeCatalogEntries.map((entry) => {
      const installedRecord = installedById.get(entry.id);
      const prevVersionRaw =
        installedRecord !== undefined
          ? (installedRecord as { previousVersion?: unknown }).previousVersion
          : undefined;
      return {
        ...entry,
        installed: installedRecord !== undefined,
        enabled: installedRecord?.enabled ?? false,
        mounted: installedRecord?.mounted ?? false,
        ...(installedRecord !== undefined
          ? {
              installedVersion: installedRecord.manifest.version,
              distribution: installedRecord.distribution,
              ...(installedRecord.iconUrl ? { iconUrl: installedRecord.iconUrl } : {}),
              ...(typeof prevVersionRaw === "string" && prevVersionRaw.length > 0
                ? { previousVersion: prevVersionRaw }
                : {}),
            }
          : {}),
      };
    });

    const retiredPlugins: RetiredOfficialPluginEntry[] = Array.isArray(catalog.retiredPlugins)
      ? catalog.retiredPlugins
      : [];

    return {
      ok: true,
      schemaVersion: catalog.schemaVersion,
      generatedAt: catalog.generatedAt,
      officialCatalogPath: catalogPath,
      ...(remoteCatalogSource ? { remoteCatalogSource } : {}),
      ...(remoteCatalogCheckedAt ? { remoteCatalogCheckedAt } : {}),
      plugins: entries,
      retiredPlugins,
      installedCount: installedList.length,
    };
  }

  async getPluginsInstalled(trustedCallerScope: CallerScope): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/installed");
    const plugins = await this.getMergedInstalledPlugins();
    return {
      ok: true,
      plugins,
      totalCount: plugins.length,
    };
  }

  /**
   * Hydrates already-installed plugins with `enabled: true` from `dataDir/plugins`
   * during daemon startup. No-op on a fresh dataDir (strictly zero preinstalled plugins).
   */
  private async mountPluginFromDisk(
    record: InstalledPluginRecord,
    onError?: (reason: string) => void,
  ): Promise<boolean> {
    if (!this.ctx.pluginInstaller || !this.ctx.pluginHost) {
      return false;
    }
    const pluginsDir = this.ctx.pluginInstaller.getPluginsDir();
    const host = this.ctx.pluginHost;
    const workerIsolated =
      typeof host.isWorkerIsolationEnabled === "function" &&
      host.isWorkerIsolationEnabled() &&
      this.ctx.onMountPluginFromEntry !== undefined;
    if (workerIsolated) {
      const entryUrl = resolvePluginEntryUrl(pluginsDir, record, onError);
      if (!entryUrl) {
        return false;
      }
      await this.ctx.onMountPluginFromEntry!(record, entryUrl);
      return true;
    }
    const mod = await tryLoadDaemonPluginModule(pluginsDir, record, onError);
    if (!mod || !this.ctx.onMountPlugin) {
      return false;
    }
    await this.ctx.onMountPlugin(record, mod);
    return true;
  }

  async hydrateInstalledPlugins(): Promise<number> {
    if (!this.ctx.pluginInstaller || !this.ctx.pluginHost || !this.ctx.onMountPlugin) {
      return 0;
    }

    let hydrated = 0;
    const diskRecords = await this.ctx.pluginInstaller.listInstalled();
    for (const rec of diskRecords) {
      if (!rec.enabled || this.ctx.pluginHost.isMounted(rec.manifest.id)) {
        continue;
      }
      try {
        const mounted = await this.mountPluginFromDisk(rec, (reason) => {
          this.recordPluginLog(rec.manifest.id, "warn", "daemon", reason);
        });
        if (mounted) {
          hydrated += 1;
        }
      } catch (err) {
        this.recordPluginLog(
          rec.manifest.id,
          "error",
          "daemon",
          `启动加载已安装插件失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return hydrated;
  }

  async installPlugin(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/install");
    if (!this.ctx.pluginInstaller || !this.ctx.pluginHost) {
      throw new BusinessRouteError(
        503,
        "PLUGIN_SUBSYSTEM_UNAVAILABLE",
        "Plugin installer or host is not initialized.",
      );
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }

    if (
      rawBody["archivePath"] !== undefined &&
      rawBody["archivePath"] !== null &&
      (typeof rawBody["archivePath"] !== "string" || rawBody["archivePath"].trim().length > 0)
    ) {
      throw new BusinessRouteError(
        400,
        "ARCHIVE_PATH_FORBIDDEN",
        "安全策略禁止通过宿主机任意路径 archivePath 安装插件，请仅使用 archiveBase64 提交归档内容。",
      );
    }

    const confirmedAudit = rawBody["confirmedAudit"] === true;
    const rawSource = rawBody["source"];
    const hasArchiveInput =
      typeof rawBody["archiveBase64"] === "string" && rawBody["archiveBase64"].trim().length > 0;
    const requestedSource: "official" | "npm" | "local-archive" =
      rawSource === "official" || rawSource === "npm" || rawSource === "local-archive"
        ? rawSource
        : rawSource === "local"
          ? "local-archive"
          : typeof rawBody["pluginId"] === "string" &&
              typeof rawBody["packageNameOrTarball"] !== "string"
            ? "official"
            : hasArchiveInput && typeof rawBody["packageNameOrTarball"] !== "string"
              ? "local-archive"
              : "npm";

    const rawNetworkPref: NetworkRoutePreference | undefined =
      rawBody["networkPreference"] === "auto" ||
      rawBody["networkPreference"] === "domestic" ||
      rawBody["networkPreference"] === "global"
        ? rawBody["networkPreference"]
        : undefined;
    const updaterSnapshot = this.ctx.appUpdater?.getStatus();
    const effectiveNetworkPref: NetworkRoutePreference =
      rawNetworkPref ?? updaterSnapshot?.policy.routePreference ?? "auto";

    let details: InstalledPluginDetails;
    try {
      if (requestedSource === "local-archive") {
        let archiveBytes: Buffer | null = null;
        let fileName =
          typeof rawBody["fileName"] === "string" && rawBody["fileName"].trim().length > 0
            ? rawBody["fileName"].trim()
            : "local-plugin.wb-plugin";

        if (
          typeof rawBody["archiveBase64"] === "string" &&
          rawBody["archiveBase64"].trim().length > 0
        ) {
          archiveBytes = Buffer.from(rawBody["archiveBase64"].trim(), "base64");
        }

        if (!archiveBytes || archiveBytes.byteLength === 0) {
          throw new BusinessRouteError(
            400,
            "ARCHIVE_REQUIRED",
            "导入本地插件需要提供非空的 archiveBase64（.wb-plugin 或 .tgz 归档内容）。",
          );
        }

        details = await this.ctx.pluginInstaller.installLocalArchive(archiveBytes, {
          fileName,
          ...(typeof rawBody["expectedSha256"] === "string" &&
          rawBody["expectedSha256"].trim().length > 0
            ? { expectedSha256: rawBody["expectedSha256"].trim() }
            : {}),
          confirmedAudit,
          hostVersion: this.ctx.hostVersion,
        });
      } else if (requestedSource === "official") {
        const pluginId = typeof rawBody["pluginId"] === "string" ? rawBody["pluginId"].trim() : "";
        if (pluginId.length === 0) {
          throw new BusinessRouteError(
            400,
            "INVALID_PARAMS",
            "官方插件安装需要提供非空 pluginId。",
          );
        }
        const catalogPath = resolveDefaultOfficialCatalogPath(this.ctx.officialCatalogPath);
        if (!catalogPath) {
          throw new BusinessRouteError(
            404,
            "OFFICIAL_CATALOG_NOT_FOUND",
            "未找到官方插件目录文件 plugins-official/catalog/official.json。",
          );
        }
        const { catalog } = await this.loadMergedOfficialCatalog(catalogPath);

        const retiredEntry = catalog.retiredPlugins?.find((item) => item.id === pluginId);
        const rawEntry = catalog.plugins.find((p) => p.id === pluginId);
        if (
          retiredEntry !== undefined ||
          rawEntry?.status === "deprecated" ||
          (RETIRED_OFFICIAL_PLUGIN_IDS as readonly string[]).includes(pluginId)
        ) {
          throw new BusinessRouteError(
            410,
            "PLUGIN_RETIRED",
            retiredEntry?.noticeZh ??
              `官方插件 "${pluginId}" 已停用：已被 Prismux 内置功能取代，不再支持安装。`,
            retiredEntry,
          );
        }

        if (!rawEntry) {
          throw new BusinessRouteError(
            404,
            "OFFICIAL_PLUGIN_NOT_FOUND",
            `官方插件目录中不存在 "${pluginId}"。`,
          );
        }
        const entry = rawEntry;

        if (
          typeof rawBody["archiveBase64"] === "string" &&
          rawBody["archiveBase64"].trim().length > 0
        ) {
          const archiveBytes = Buffer.from(rawBody["archiveBase64"].trim(), "base64");
          details = await this.ctx.pluginInstaller.installOfficialEntry(entry, archiveBytes, {
            confirmedAudit,
            hostVersion: this.ctx.hostVersion,
            sourceUsed: "inline-base64",
          });
        } else {
          // Multi-source resolution:
          // 1) Verified local cache (plugins-official/dist, .work/plugin-dist, <dataDir>/plugins-cache)
          // 2) GitHub / Gitee Release `.wb-plugin` mirrors with strict SHA-256 verification
          // 3) Automatic npm Registry fallback (`prismux-plugin-<id>`) with nested `.wb-plugin` unwrap
          const catalogRepoRoot = resolve(dirname(catalogPath), "..", "..");
          const localCached = findOfficialArchiveInSearchDirs(
            entry,
            [catalogRepoRoot, process.cwd()],
            [join(this.ctx.dataDir, "plugins-cache"), join(dirname(catalogPath), "..", "dist")],
          );

          if (localCached !== null) {
            details = await this.ctx.pluginInstaller.installOfficialEntry(
              entry,
              localCached.bytes,
              {
                confirmedAudit,
                hostVersion: this.ctx.hostVersion,
                sourceUsed: `local-cache:${localCached.filePath}`,
              },
            );
          } else {
            const mergedSourceConfig: OfficialPluginSourceConfig = {
              ...(updaterSnapshot?.policy.customGhProxyPrefix
                ? { customGhProxyPrefix: updaterSnapshot.policy.customGhProxyPrefix }
                : {}),
              ...this.ctx.officialPluginSources,
            };

            let activeEntry = entry;
            let releaseDl = await downloadOfficialPluginReleaseArchive(activeEntry, {
              preference: effectiveNetworkPref,
              config: mergedSourceConfig,
              recommendedSource: updaterSnapshot?.lastProbe?.recommendedSource,
            });

            if (
              !releaseDl.ok &&
              releaseDl.tamperError !== undefined &&
              mergedSourceConfig.disableRemoteFallback !== true
            ) {
              // If the locally cached/bundled catalog carried a stale SHA-256 for this release,
              // force a single live remote catalog refresh before failing closed on ChecksumMismatchError.
              const refreshed = await this.loadMergedOfficialCatalog(catalogPath, {
                refresh: true,
              });
              const refreshedEntry = refreshed.catalog.plugins.find(
                (item) => item.id === pluginId && item.status !== "deprecated",
              );
              const refreshedSha = (refreshedEntry?.sha256 ?? "").trim().toLowerCase();
              const activeSha = (activeEntry.sha256 ?? "").trim().toLowerCase();
              if (
                refreshedEntry &&
                ((refreshedSha.length > 0 && refreshedSha !== activeSha) ||
                  refreshedEntry.version !== activeEntry.version)
              ) {
                activeEntry = refreshedEntry;
                releaseDl = await downloadOfficialPluginReleaseArchive(activeEntry, {
                  preference: effectiveNetworkPref,
                  config: mergedSourceConfig,
                  recommendedSource: updaterSnapshot?.lastProbe?.recommendedSource,
                });
              }
            }

            if (releaseDl.ok) {
              details = await this.ctx.pluginInstaller.installOfficialEntry(
                activeEntry,
                releaseDl.bytes,
                {
                  confirmedAudit,
                  hostVersion: this.ctx.hostVersion,
                  sourceUsed: releaseDl.sourceUsed,
                },
              );
            } else if (releaseDl.tamperError !== undefined) {
              throw releaseDl.tamperError;
            } else if (mergedSourceConfig.disableRemoteFallback === true) {
              const summary = releaseDl.attempts
                .map((a) => `${a.source}(${a.reason ?? "failed"})`)
                .join("; ");
              throw new BusinessRouteError(
                502,
                "PLUGIN_DOWNLOAD_FAILED",
                `无法下载官方插件 "${entry.id}"：${summary || "所有发布源均不可用"}。`,
              );
            } else {
              // Release tag may not yet be published (e.g. preview build) or blocked;
              // gracefully fall back to npm Registry (`prismux-plugin-<id>`) across npmmirror <-> npmjs.
              const npmFallbackErrors: string[] = [];
              let npmDetails: InstalledPluginDetails | null = null;
              for (const spec of getOfficialNpmFallbackSpecs(entry)) {
                try {
                  const installed = await this.ctx.pluginInstaller.installFromNpm({
                    packageNameOrTarball: spec,
                    expectedPluginId: entry.id,
                    networkPreference: effectiveNetworkPref,
                    ...(mergedSourceConfig.npmRegistryUrl
                      ? { registryUrl: mergedSourceConfig.npmRegistryUrl }
                      : {}),
                    ...(mergedSourceConfig.npmMirrorRegistryUrl
                      ? {
                          fallbackRegistryUrl: mergedSourceConfig.npmMirrorRegistryUrl,
                        }
                      : {}),
                    ignoreScripts: true,
                    confirmedAudit,
                    hostVersion: this.ctx.hostVersion,
                  });
                  npmDetails = {
                    ...installed,
                    sourceUsed: `npm-fallback:${spec}`,
                  };
                  break;
                } catch (npmErr) {
                  if (
                    npmErr instanceof PermissionAuditRequiredError ||
                    npmErr instanceof EngineIncompatibleError ||
                    npmErr instanceof ChecksumMismatchError
                  ) {
                    throw npmErr;
                  }
                  npmFallbackErrors.push(
                    `${spec}: ${npmErr instanceof Error ? npmErr.message : String(npmErr)}`,
                  );
                }
              }

              if (npmDetails === null) {
                const releaseSummary = releaseDl.attempts
                  .slice(0, 4)
                  .map((a) => `${a.source}(${a.reason ?? "failed"})`)
                  .join("；");
                throw new BusinessRouteError(
                  502,
                  "PLUGIN_DOWNLOAD_FAILED",
                  `无法从 GitHub / Gitee Release 或 npm 镜像下载官方插件 "${entry.id}"（已尝试：${releaseSummary || "Release 不可达"}；npm 回退：${npmFallbackErrors[0] ?? "不可达"}）。请检查网络/镜像设置，或点击「导入本地 .wb-plugin」离线安装。`,
                  {
                    releaseAttempts: releaseDl.attempts,
                    npmFallbackErrors,
                  },
                );
              }
              details = npmDetails;
            }
          }
        }
      } else {
        const packageNameOrTarball =
          typeof rawBody["packageNameOrTarball"] === "string"
            ? rawBody["packageNameOrTarball"].trim()
            : "";
        if (packageNameOrTarball.length === 0) {
          throw new BusinessRouteError(
            400,
            "INVALID_PARAMS",
            "社区 npm 安装需要提供非空包名或归档 URL（packageNameOrTarball）。",
          );
        }

        const validatedRegistryUrl = validateTrustedPluginRegistryUrl(
          rawBody["registryUrl"],
          "registryUrl",
        );
        const validatedFallbackRegistryUrl = validateTrustedPluginRegistryUrl(
          rawBody["fallbackRegistryUrl"],
          "fallbackRegistryUrl",
        );

        details = await this.ctx.pluginInstaller.installFromNpm({
          packageNameOrTarball,
          ...(validatedRegistryUrl !== undefined
            ? { registryUrl: validatedRegistryUrl }
            : this.ctx.officialPluginSources?.npmRegistryUrl
              ? { registryUrl: this.ctx.officialPluginSources.npmRegistryUrl }
              : {}),
          ...(validatedFallbackRegistryUrl !== undefined
            ? { fallbackRegistryUrl: validatedFallbackRegistryUrl }
            : this.ctx.officialPluginSources?.npmMirrorRegistryUrl
              ? {
                  fallbackRegistryUrl: this.ctx.officialPluginSources.npmMirrorRegistryUrl,
                }
              : {}),
          networkPreference: effectiveNetworkPref,
          ...(typeof rawBody["expectedSha256"] === "string"
            ? { expectedSha256: rawBody["expectedSha256"].trim() }
            : {}),
          ignoreScripts: true,
          confirmedAudit,
          hostVersion: this.ctx.hostVersion,
        });
      }
    } catch (err) {
      if (err instanceof BusinessRouteError) {
        throw err;
      }
      if (err instanceof PluginDeprecatedError) {
        throw new BusinessRouteError(410, "PLUGIN_RETIRED", err.message);
      }
      if (err instanceof PermissionAuditRequiredError) {
        throw new BusinessRouteError(409, "AUDIT_CONFIRMATION_REQUIRED", err.message, err.audit);
      }
      if (err instanceof EngineIncompatibleError) {
        throw new BusinessRouteError(422, "ENGINE_INCOMPATIBLE", err.message, err.result);
      }
      if (err instanceof ChecksumMismatchError) {
        throw new BusinessRouteError(422, "CHECKSUM_MISMATCH", err.message);
      }
      if (err instanceof RegistryHttpError || err instanceof RegistryNetworkError) {
        throw new BusinessRouteError(502, "REGISTRY_ERROR", err.message);
      }
      throw new BusinessRouteError(
        400,
        "PLUGIN_INSTALL_FAILED",
        err instanceof Error ? err.message : String(err),
      );
    }

    if (this.ctx.pluginHost.isMounted(details.manifest.id)) {
      await this.ctx.pluginHost.unmountPlugin(details.manifest.id, { reason: "upgrade" });
    }

    let mounted = false;
    const mountAttempted = await this.mountPluginFromDisk(details, (reason) => {
      this.recordPluginLog(details.manifest.id, "warn", "daemon", reason);
    });
    if (mountAttempted) {
      mounted = this.ctx.pluginHost.isMounted(details.manifest.id);
    }

    this.recordPluginLog(
      details.manifest.id,
      "info",
      "daemon",
      `已安装插件 ${details.manifest.id}@${details.manifest.version}（source=${details.sourceUsed ?? details.registryUsed ?? requestedSource}，mounted=${String(mounted)}）。`,
    );

    return {
      ok: true,
      plugin: details,
      mounted,
      ...(details.sourceUsed !== undefined
        ? { sourceUsed: details.sourceUsed }
        : details.registryUsed !== undefined
          ? { sourceUsed: details.registryUsed }
          : {}),
    };
  }

  async rollbackPlugin(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/rollback");
    if (!this.ctx.pluginInstaller || !this.ctx.pluginHost) {
      throw new BusinessRouteError(
        503,
        "PLUGIN_SUBSYSTEM_UNAVAILABLE",
        "Plugin installer or host is not initialized.",
      );
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }
    const pluginId = typeof rawBody["pluginId"] === "string" ? rawBody["pluginId"].trim() : "";
    if (pluginId.length === 0) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "回滚插件需要提供非空 pluginId。");
    }
    const targetVersion =
      typeof rawBody["targetVersion"] === "string" && rawBody["targetVersion"].trim().length > 0
        ? rawBody["targetVersion"].trim()
        : undefined;

    if (this.ctx.pluginHost.isMounted(pluginId)) {
      await this.ctx.pluginHost.unmountPlugin(pluginId, { reason: "upgrade" });
    }

    let restored: InstalledPluginDetails;
    try {
      restored = await this.ctx.pluginInstaller.rollback(pluginId, targetVersion);
    } catch (err) {
      throw new BusinessRouteError(
        404,
        "PLUGIN_ROLLBACK_FAILED",
        err instanceof Error ? err.message : String(err),
      );
    }

    let mounted = false;
    if (restored.enabled) {
      const mountAttempted = await this.mountPluginFromDisk(restored, (reason) => {
        this.recordPluginLog(pluginId, "warn", "daemon", reason);
      });
      if (mountAttempted) {
        mounted = this.ctx.pluginHost.isMounted(pluginId);
      }
    }

    this.recordPluginLog(
      pluginId,
      "info",
      "daemon",
      `已回滚插件 ${pluginId} 至 v${restored.manifest.version}（mounted=${String(mounted)}）。`,
    );

    return {
      ok: true,
      pluginId,
      version: restored.manifest.version,
      plugin: restored,
      mounted,
    };
  }

  async togglePlugin(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/toggle");
    if (!this.ctx.pluginHost) {
      throw new BusinessRouteError(
        503,
        "PLUGIN_HOST_UNAVAILABLE",
        "CordisPluginHost is not initialized.",
      );
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }
    const pluginId = typeof rawBody["pluginId"] === "string" ? rawBody["pluginId"].trim() : "";
    if (pluginId.length === 0 || typeof rawBody["enabled"] !== "boolean") {
      throw new BusinessRouteError(
        400,
        "INVALID_PARAMS",
        "Request must include non-empty pluginId and boolean enabled.",
      );
    }

    const enabled = rawBody["enabled"];
    const diskRecord = this.ctx.pluginInstaller
      ? await this.ctx.pluginInstaller.getInstalledRecord(pluginId)
      : null;
    const hostRecord = this.ctx.pluginHost.getRecord(pluginId);

    if (!diskRecord && !hostRecord) {
      throw new BusinessRouteError(
        404,
        "PLUGIN_NOT_FOUND",
        `Plugin "${pluginId}" is not installed.`,
      );
    }

    let mountedFreshFromDisk = false;
    if (
      diskRecord &&
      !hostRecord &&
      enabled &&
      (this.ctx.onMountPlugin || this.ctx.onMountPluginFromEntry) &&
      this.ctx.pluginInstaller
    ) {
      mountedFreshFromDisk = await this.mountPluginFromDisk(
        { ...diskRecord, enabled: true },
        (reason) => {
          this.recordPluginLog(pluginId, "warn", "daemon", reason);
        },
      );
    }

    if (
      !mountedFreshFromDisk &&
      this.ctx.pluginHost.getRecord(pluginId) &&
      this.ctx.onTogglePlugin
    ) {
      await this.ctx.onTogglePlugin(pluginId, enabled);
    }
    const mounted = this.ctx.pluginHost.isMounted(pluginId);

    let updatedRecord = this.ctx.pluginHost.getRecord(pluginId) ?? diskRecord;
    if (diskRecord && this.ctx.pluginInstaller) {
      const pluginInstallDir = join(
        this.ctx.pluginInstaller.getPluginsDir(),
        diskRecord.manifest.id,
      );
      updatedRecord = updateInstallMetadataEnabledFlag(pluginInstallDir, enabled) ?? updatedRecord;
    }

    this.recordPluginLog(
      pluginId,
      "info",
      "daemon",
      enabled
        ? `已启用插件 ${pluginId}（mounted=${String(mounted)}）。`
        : `已停用插件 ${pluginId}（mounted=${String(mounted)}）。`,
    );

    return {
      ok: true,
      pluginId,
      enabled,
      mounted,
      record: updatedRecord,
    };
  }

  async uninstallPlugin(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/uninstall");
    if (!this.ctx.pluginHost) {
      throw new BusinessRouteError(
        503,
        "PLUGIN_HOST_UNAVAILABLE",
        "CordisPluginHost is not initialized.",
      );
    }
    if (!isPlainRecord(rawBody)) {
      throw new BusinessRouteError(400, "INVALID_PARAMS", "Request body must be a JSON object.");
    }
    const pluginId = typeof rawBody["pluginId"] === "string" ? rawBody["pluginId"].trim() : "";
    if (pluginId.length === 0) {
      throw new BusinessRouteError(
        400,
        "INVALID_PARAMS",
        "Request must include non-empty pluginId.",
      );
    }

    const diskRecord = this.ctx.pluginInstaller
      ? await this.ctx.pluginInstaller.getInstalledRecord(pluginId)
      : null;
    const hostRecord = this.ctx.pluginHost.getRecord(pluginId);
    if (!diskRecord && !hostRecord) {
      throw new BusinessRouteError(
        404,
        "PLUGIN_NOT_FOUND",
        `Plugin "${pluginId}" is not installed.`,
      );
    }

    const purgeData = rawBody["purgeData"] === true;

    if (this.ctx.onUninstallPlugin) {
      await this.ctx.onUninstallPlugin(pluginId, { purgeData });
    } else {
      await this.ctx.pluginHost.uninstallPlugin(pluginId);
      if (this.ctx.pluginInstaller) {
        await this.ctx.pluginInstaller.uninstall(pluginId, { purgeData });
      }
    }

    this.recordPluginLog(
      pluginId,
      "info",
      "daemon",
      purgeData
        ? `已卸载插件 ${pluginId} 并清理持久化数据目录。`
        : `已卸载插件 ${pluginId}（历史配置已保留在 plugin-data/${pluginId}）。`,
    );

    return {
      ok: true,
      pluginId,
      uninstalled: true,
      dataPurged: purgeData,
    };
  }

  /**
   * Returns recent plugin runtime logs (always HTTP 200; returns empty `logs: []`
   * when the plugin is uninstalled or has no recorded runtime entries yet).
   */
  async getPluginLogs(
    rawPluginId: string | null,
    rawLimit: number | null,
    trustedCallerScope: CallerScope,
  ): Promise<{
    ok: true;
    pluginId: string | null;
    logs: PluginRuntimeLogRecord[];
  }> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/logs");
    const limit =
      typeof rawLimit === "number" && Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_PLUGIN_LOGS_PER_PLUGIN)
        : DEFAULT_PLUGIN_LOGS_LIMIT;

    const normalizedId =
      typeof rawPluginId === "string" && rawPluginId.trim().length > 0 ? rawPluginId.trim() : null;

    if (normalizedId !== null) {
      const bucket = this.pluginLogsById.get(normalizedId);
      if (!bucket || bucket.length === 0) {
        return {
          ok: true,
          pluginId: normalizedId,
          logs: [],
        };
      }
      const recent = bucket.slice(-limit).reverse();
      return {
        ok: true,
        pluginId: normalizedId,
        logs: recent,
      };
    }

    const allLogs: PluginRuntimeLogRecord[] = [];
    for (const bucket of this.pluginLogsById.values()) {
      allLogs.push(...bucket);
    }
    allLogs.sort((a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id));
    return {
      ok: true,
      pluginId: null,
      logs: allLogs.slice(0, limit),
    };
  }

  ingestHostResourceMetrics(
    rawBody: unknown,
    trustedCallerScope: CallerScope,
  ): HostMetricsIngestResult {
    assertOwnerChief(trustedCallerScope, "/v1/resources/host-metrics");
    if (!this.ctx.resourceMonitorService) {
      throw new BusinessRouteError(
        503,
        "RESOURCE_MONITOR_UNAVAILABLE",
        "ResourceMonitorService is not configured.",
      );
    }
    const normalized = normalizeHostMetricsReport(rawBody);
    if (!normalized) {
      throw new BusinessRouteError(
        400,
        "INVALID_HOST_METRICS",
        "Request body must contain valid mainPid, electronProcesses, or coreServer metrics.",
      );
    }
    return this.ctx.resourceMonitorService.ingestHostMetrics(normalized);
  }

  async getPluginAutoUpgradeStatus(
    trustedCallerScope: CallerScope,
  ): Promise<Record<string, unknown>> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/auto-upgrade/status");
    const status = this.ctx.getPluginAutoUpgradeStatus?.() ?? null;
    return {
      ok: true,
      status,
    };
  }

  async loadOfficialCatalogForAutoUpgrade(): Promise<OfficialPluginCatalog | null> {
    if (!this.ctx.pluginInstaller) {
      return null;
    }
    const catalogPath = resolveDefaultOfficialCatalogPath(this.ctx.officialCatalogPath);
    if (!catalogPath) {
      return null;
    }
    const { catalog } = await this.loadMergedOfficialCatalog(catalogPath, { refresh: true });
    return catalog;
  }

  async silentUpgradeOfficialPlugin(
    pluginId: string,
    options: { readonly preserveDisabled: boolean },
  ): Promise<{ readonly version: string }> {
    const installedRes = await this.installPlugin(
      {
        source: "official",
        pluginId,
        confirmedAudit: true,
      },
      "owner_chief",
    );
    const pluginDetails = installedRes["plugin"] as InstalledPluginDetails | undefined;
    const upgradedVersion = pluginDetails?.manifest.version ?? "unknown";
    if (options.preserveDisabled) {
      await this.togglePlugin({ pluginId, enabled: false }, "owner_chief");
    }
    return { version: upgradedVersion };
  }

  recordAutoUpgradeLog(
    pluginId: string,
    level: "info" | "warn" | "error",
    source: string,
    message: string,
  ): void {
    this.recordPluginLog(pluginId, level, source, message);
  }

  async getInstalledPluginIcon(
    rawPluginId: string,
    trustedCallerScope: CallerScope,
  ): Promise<{ readonly bytes: Buffer; readonly contentType: string; readonly version: string }> {
    assertOwnerChief(trustedCallerScope, "/v1/plugins/icon");
    const pluginId = rawPluginId.trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(pluginId)) {
      throw new BusinessRouteError(400, "INVALID_PLUGIN_ID", `Invalid plugin id "${pluginId}".`);
    }
    const installedList = await this.getMergedInstalledPlugins();
    const record = installedList.find((item) => item.manifest.id === pluginId);
    const iconRel = record?.manifest.icon?.trim();
    if (!record || !iconRel) {
      throw new BusinessRouteError(
        404,
        "PLUGIN_ICON_NOT_FOUND",
        `Plugin "${pluginId}" does not declare a bundled icon.`,
      );
    }
    if (
      iconRel.startsWith("/") ||
      iconRel.includes("\\") ||
      iconRel.includes("\0") ||
      iconRel.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
    ) {
      throw new BusinessRouteError(400, "INVALID_PLUGIN_ICON_PATH", "Unsafe plugin icon path.");
    }

    const installRoot = resolve(record.installPath);
    if (!existsSync(installRoot)) {
      throw new BusinessRouteError(404, "PLUGIN_ICON_NOT_FOUND", "Plugin directory not found.");
    }
    const realRoot = realpathSync(installRoot);
    const candidatePath = resolve(realRoot, iconRel);
    if (!existsSync(candidatePath)) {
      throw new BusinessRouteError(404, "PLUGIN_ICON_NOT_FOUND", "Plugin icon file not found.");
    }
    const realIconPath = realpathSync(candidatePath);
    const rel = relative(realRoot, realIconPath);
    if (!rel || rel.startsWith("..") || rel.includes("..\\") || rel.includes("../")) {
      throw new BusinessRouteError(
        403,
        "PLUGIN_ICON_OUT_OF_BOUNDS",
        "Plugin icon resolves outside plugin directory.",
      );
    }

    const ext = extname(realIconPath).toLowerCase();
    const contentType =
      ext === ".png"
        ? "image/png"
        : ext === ".webp"
          ? "image/webp"
          : ext === ".svg"
            ? "image/svg+xml"
            : ext === ".jpg" || ext === ".jpeg"
              ? "image/jpeg"
              : null;
    if (!contentType) {
      throw new BusinessRouteError(
        415,
        "UNSUPPORTED_PLUGIN_ICON_TYPE",
        `Unsupported plugin icon extension "${ext}".`,
      );
    }

    const stats = statSync(realIconPath);
    if (!stats.isFile() || stats.size <= 0 || stats.size > 2 * 1024 * 1024) {
      throw new BusinessRouteError(
        413,
        "INVALID_PLUGIN_ICON_SIZE",
        "Plugin icon must be a non-empty file <= 2 MB.",
      );
    }

    return {
      bytes: readFileSync(realIconPath),
      contentType,
      version: record.manifest.version,
    };
  }

  private buildPluginIconUrl(record: InstalledPluginRecord): string | undefined {
    const iconRel = record.manifest.icon?.trim();
    if (!iconRel) return undefined;
    const versionParam = encodeURIComponent(record.manifest.version || "0");
    return `/v1/plugins/icon/${encodeURIComponent(record.manifest.id)}?v=${versionParam}`;
  }

  private async getMergedInstalledPlugins(): Promise<
    Array<InstalledPluginRecord & { mounted: boolean; iconUrl?: string }>
  > {
    const merged = new Map<
      string,
      InstalledPluginRecord & { mounted: boolean; iconUrl?: string }
    >();

    if (this.ctx.pluginInstaller) {
      const diskRecords = await this.ctx.pluginInstaller.listInstalled();
      for (const rec of diskRecords) {
        const mounted = this.ctx.pluginHost?.isMounted(rec.manifest.id) ?? false;
        const hostRec = this.ctx.pluginHost?.getRecord(rec.manifest.id);
        const iconUrl = this.buildPluginIconUrl(rec);
        merged.set(rec.manifest.id, {
          ...rec,
          enabled: hostRec ? hostRec.enabled : rec.enabled,
          mounted,
          ...(iconUrl ? { iconUrl } : {}),
        });
      }
    }

    if (this.ctx.pluginHost) {
      for (const hostRec of this.ctx.pluginHost.listInstalled()) {
        if (!merged.has(hostRec.manifest.id)) {
          const iconUrl = this.buildPluginIconUrl(hostRec);
          merged.set(hostRec.manifest.id, {
            ...hostRec,
            mounted: this.ctx.pluginHost.isMounted(hostRec.manifest.id),
            ...(iconUrl ? { iconUrl } : {}),
          });
        }
      }
    }

    return [...merged.values()].sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  }
}
