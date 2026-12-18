import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { lstat as lstatAsync, readdir as readdirAsync, rm as rmAsync } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { compareSemver, parseSemver } from "@prismux/cordis-kernel";
import {
  DEFAULT_APP_VERSION,
  DEFAULT_UPDATE_POLICY,
  NETWORK_ROUTE_PREFERENCES,
  PLUGIN_REGISTRY_IDS,
  UPDATE_ENDPOINTS,
  UPDATE_POLICY_SCHEMA_VERSION,
  type NetworkRoutePreference,
  type SourceEndpointProbe,
  type SourceProbeReport,
  type UpdateAssetInfo,
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateDownloadProgress,
  type UpdateDownloadResult,
  type UpdateInstallState,
  type UpdatePackageKind,
  type UpdatePolicyConfig,
  type UpdatePolicyPatch,
  type UpdaterSseEventPayload,
  type UpdaterSseEventType,
  type UpdaterStatusSnapshot,
  type UpdateSourceId,
  type UpdateSplitArchivePart,
} from "@prismux/protocol";
import { stripSensitiveRedirectHeaders } from "../utils/httpHeaders.js";

const execFileAsync = promisify(execFile);

const POLICY_FILENAME = "updater-policy.json";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SOFTWARE_SHA256SUMS_RE = /^prismux-(?!plugins?-)(?:.+?-)?sha256sums(?:\.txt)?$/i;
const GITEE_SUBDOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.gitee\.com$/i;
const WINDOWS_RESERVED_FILENAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const FORBIDDEN_FILENAME_CHARS_RE = /[:*?"<>|]/;
const TRAILING_DOT_OR_SPACE_RE = /[. ]$/;

export const UPDATER_ALLOWED_EXACT_HOSTS: ReadonlySet<string> = new Set([
  "api.github.com",
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
  "gitee.com",
]);

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "[::1]" || lower === "::1";
}

export interface UpdaterHttpSecurityOptions {
  extraAllowedHosts?: ReadonlySet<string>;
  allowInsecureLoopbackForTesting?: boolean;
}

export function isAllowedUpdaterHost(
  hostname: string,
  security: UpdaterHttpSecurityOptions = {},
): boolean {
  const host = hostname.trim().toLowerCase();
  if (
    UPDATER_ALLOWED_EXACT_HOSTS.has(host) ||
    GITEE_SUBDOMAIN_RE.test(host) ||
    security.extraAllowedHosts?.has(host) === true
  ) {
    return true;
  }
  return security.allowInsecureLoopbackForTesting === true && isLoopbackHostname(host);
}

export function validateUpdaterHttpUrl(
  rawUrl: string,
  security: UpdaterHttpSecurityOptions = {},
  previousProtocol?: string,
): URL {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid updater URL: "${rawUrl}".`);
  }

  if (previousProtocol === "https:" && parsedUrl.protocol !== "https:") {
    throw new Error(`HTTPS-to-${parsedUrl.protocol} redirect downgrade is forbidden (${rawUrl}).`);
  }

  const allowLoopback = security.allowInsecureLoopbackForTesting === true;
  const host = parsedUrl.hostname.toLowerCase();
  const isLoopback = isLoopbackHostname(host);

  if (parsedUrl.protocol !== "https:") {
    if (!(parsedUrl.protocol === "http:" && allowLoopback && isLoopback)) {
      throw new Error(
        `Insecure or unsupported updater URL protocol "${parsedUrl.protocol}" (HTTPS required): "${rawUrl}".`,
      );
    }
  }

  if (!isAllowedUpdaterHost(host, security)) {
    throw new Error(`Blocked disallowed updater host "${host}" for URL "${rawUrl}".`);
  }

  return parsedUrl;
}

/**
 * Selects the software-dedicated checksum manifest from a release's assets:
 * 1. Exact versioned `Prismux-<ver>-SHA256SUMS.txt`
 * 2. Generic `Prismux-*-SHA256SUMS.txt` / `Prismux-SHA256SUMS.txt` (strictly excluding `prismux-plugin(s)-*`)
 * 3. Legacy `SHA256SUMS.txt` / `SHA256SUMS`
 */
export function selectSoftwareChecksumAsset<T extends { name: string }>(
  rawAssets: readonly T[],
  version?: string,
): T | undefined {
  if (version && version.trim().length > 0) {
    const exactVersioned = `prismux-${version.trim().toLowerCase()}-sha256sums.txt`;
    const exactMatch = rawAssets.find((item) => item.name.toLowerCase() === exactVersioned);
    if (exactMatch !== undefined) {
      return exactMatch;
    }
  }

  const dedicatedMatch = rawAssets.find((item) => SOFTWARE_SHA256SUMS_RE.test(item.name.trim()));
  if (dedicatedMatch !== undefined) {
    return dedicatedMatch;
  }

  return rawAssets.find((item) => {
    const lower = item.name.trim().toLowerCase();
    return lower === "sha256sums.txt" || lower === "sha256sums";
  });
}
const SPLIT_7Z_EXE_RE = /^(.+\.exe)\.7z\.(\d{3})$/i;
const DEFAULT_MAX_REDIRECTS = 6;
const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
const DEFAULT_STREAM_STALL_TIMEOUT_MS = 30_000;
const SPLIT_PART_CONCURRENCY = 3;
const SINGLE_ASSET_RANGE_CONCURRENCY = 8;
const DYNAMIC_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
const SINGLE_ASSET_RANGE_MIN_BYTES = 16 * 1024 * 1024;
const FILE_WRITE_HIGH_WATER_MARK = 256 * 1024;
const THROUGHPUT_PROBE_MAX_BYTES = 512 * 1024;
const THROUGHPUT_PROBE_MIN_BYTES = 32 * 1024;
const THROUGHPUT_PROBE_TIMEOUT_MS = 2_500;
const DEFAULT_EXTRACT_TIMEOUT_MS = 180_000;

/**
 * Computes a weighted 0..100 source selection score combining measured download throughput (75%)
 * and handshake latency (25%). Higher is better.
 * When `throughputBps` is unavailable (null/0), returns the latency-only sub-score so callers
 * can still rank sources deterministically.
 */
export function computeWeightedSourceScore(
  latencyMs: number | null | undefined,
  throughputBps: number | null | undefined,
): number | null {
  const validLatency =
    typeof latencyMs === "number" && Number.isFinite(latencyMs) && latencyMs >= 0
      ? latencyMs
      : null;
  const validBps =
    typeof throughputBps === "number" && Number.isFinite(throughputBps) && throughputBps > 0
      ? throughputBps
      : null;

  if (validLatency === null && validBps === null) {
    return null;
  }

  // Latency sub-score (0..100): 0ms -> 100, 200ms -> 50, 800ms -> 20
  const latencyScore = validLatency !== null ? 100 / (1 + validLatency / 200) : 50;
  if (validBps === null) {
    return Math.round(latencyScore * 100) / 100;
  }

  // Throughput sub-score (0..100): scales smoothly up to 10 MiB/s = 100
  const throughputScore = Math.min(100, (validBps / (10 * 1024 * 1024)) * 100);
  return Math.round((throughputScore * 0.75 + latencyScore * 0.25) * 100) / 100;
}
const DOWNLOAD_PROGRESS_MAX_PERCENT = 90;
const SPLIT_EXTRACT_END_PERCENT = 95;
const VERIFY_MAX_PERCENT = 99.9;
const HEAD_SIZE_PROBE_TIMEOUT_MS = 5_000;
const PROGRESS_SSE_THROTTLE_MS = 100;
const PROGRESS_SSE_MIN_PERCENT_DELTA = 1;

export const DEFAULT_AUTO_CHECK_INITIAL_DELAY_MS = 15_000;
export const DEFAULT_AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const MAX_RELEASE_NOTES_CHARS = 24 * 1024;
export const DEFAULT_UPDATE_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_UPDATE_CACHE_MAX_BYTES = 512 * 1024 * 1024;
export const DEFAULT_MAX_RETAINED_NEWER_INSTALLERS = 1;
export const MAX_UPDATER_PROGRESS_LOGS = 200;

export type UpdaterProgressLogLevel = "info" | "warn" | "error" | "success";

export interface UpdaterProgressLogEntry {
  seq: number;
  ts: number;
  level: UpdaterProgressLogLevel;
  stage: string;
  message: string;
}

export type AppUpdaterStatusSnapshot = UpdaterStatusSnapshot & {
  logs: UpdaterProgressLogEntry[];
};

export type AppUpdaterSseEventPayload = UpdaterSseEventPayload & {
  status: AppUpdaterStatusSnapshot;
  log?: UpdaterProgressLogEntry;
};

const PROCESS_ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const PROCESS_CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * 安全解码外部子进程（如 `7za.exe`）输出的原始字节流：
 * 1. 先尝试严格 UTF-8 (`TextDecoder("utf-8", { fatal: true })`)；
 * 2. 若包含 Windows 中文代码页（CP936 / GBK）字节导致 UTF-8 解码失败，自动回退 `TextDecoder("gb18030")`；
 * 3. 清洗 ANSI 转义序列与不可见控制字符，保留换行与制表符，彻底杜绝中文路径/状态乱码。
 */
export function decodeProcessOutputSafely(
  raw: Buffer | Uint8Array | string | null | undefined,
): string {
  if (raw === null || raw === undefined) {
    return "";
  }
  let text: string;
  if (typeof raw === "string") {
    text = raw;
  } else {
    let bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      bytes = bytes.subarray(3);
    }
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      try {
        text = new TextDecoder("gb18030", { fatal: false }).decode(bytes);
      } catch {
        text = Buffer.from(bytes).toString("utf8");
      }
    }
  }
  return text
    .replace(PROCESS_ANSI_ESCAPE_RE, "")
    .replace(/\r\n?/g, "\n")
    .replace(PROCESS_CONTROL_CHAR_RE, "");
}

function formatLogBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "未知大小";
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatLogSpeed(bytesPerSec: number | null | undefined): string | null {
  if (typeof bytesPerSec !== "number" || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return null;
  }
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

export interface UpdateCacheCleanupOptions {
  nowMs?: number;
  maxStaleTempAgeMs?: number;
  maxTotalBytes?: number;
  maxNewerInstallers?: number;
}

export interface UpdateCacheCleanupResult {
  scannedDir: string;
  removedFiles: string[];
  freedBytes: number;
  keptFiles: string[];
  errors: string[];
}

const INSTALLER_ARTIFACT_EXT_RE = /\.(?:exe|zip|msi|dmg|appimage|deb|rpm|7z|7z\.\d{3}|sha256)$/i;

export function extractInstallerVersionFromFilename(fileName: string): string | null {
  const trimmed = fileName.trim();
  if (!INSTALLER_ARTIFACT_EXT_RE.test(trimmed)) {
    return null;
  }
  let stem = trimmed
    .replace(/\.sha256$/i, "")
    .replace(/\.7z\.\d{3}$/i, "")
    .replace(/\.(?:exe|zip|msi|dmg|appimage|deb|rpm|7z)$/i, "");
  stem = stem.replace(
    /-(?:win|windows|linux|mac|macos|darwin)(?:-(?:x64|arm64|ia32|universal))?$/i,
    "",
  );
  stem = stem.replace(/-(?:x64|arm64|ia32|universal)$/i, "");
  const match = /(?:^|[-_])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/i.exec(stem);
  const candidate = match?.[1]?.trim();
  if (!candidate) {
    return null;
  }
  return parseSemver(candidate) !== null ? candidate : null;
}

async function computePathSizeSafe(targetPath: string, depth = 0): Promise<number> {
  if (depth > 8) return 0;
  try {
    const st = await lstatAsync(targetPath);
    if (st.isSymbolicLink()) return 0;
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    const children = await readdirAsync(targetPath);
    let total = 0;
    for (const child of children) {
      total += await computePathSizeSafe(join(targetPath, child), depth + 1);
    }
    return total;
  } catch {
    return 0;
  }
}

export type { UpdateDownloadProgress };

export interface AppUpdaterTimerApi {
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
}

export interface AppUpdaterEndpoints {
  githubOwner: string;
  githubRepo: string;
  githubApiBase: string;
  githubWebBase: string;
  giteeOwner: string;
  giteeRepo: string;
  giteeApiBase: string;
  giteeWebBase: string;
}

export interface AppUpdaterOptions {
  currentVersion?: string;
  dataDir: string;
  portableMode?: boolean;
  downloadsDir?: string;
  initialPolicy?: UpdatePolicyPatch;
  endpoints?: Partial<AppUpdaterEndpoints>;
  githubApiBase?: string;
  giteeApiBase?: string;
  githubWebBase?: string;
  giteeWebBase?: string;
  maxRedirects?: number;
  maxRetries?: number;
  retryDelaysMs?: number[];
  /** Optional explicit 7za/7z executable path (also reads `PRISMUX_7ZA_PATH`). */
  sevenZipPath?: string;
  /** Initial delay before first background auto-check (default 15s). */
  autoCheckInitialDelayMs?: number;
  /** Interval between background auto-checks (default 4h). */
  autoCheckIntervalMs?: number;
  /** Injectable timers for deterministic tests. */
  timers?: AppUpdaterTimerApi;
  /** Optional target OS override for cross-platform tests (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Optional target CPU arch override for cross-platform tests (defaults to `process.arch`). */
  arch?: string;
  /**
   * Test-only opt-in allowing `http://127.0.0.1` / `http://localhost` updater endpoints
   * and loopback `customGhProxyPrefix`. Must NEVER be enabled in production.
   */
  allowInsecureLoopbackForTesting?: boolean;
}

export interface CheckForUpdatesOptions {
  channel?: UpdateChannel;
  sourceOverride?: UpdateSourceId;
}

export interface DownloadUpdateOptions {
  checkResult?: UpdateCheckResult;
  asset?: UpdateAssetInfo;
  kind?: UpdatePackageKind;
  assetName?: string;
  sourceOverride?: UpdateSourceId;
  destDir?: string;
  onProgress?: (progress: UpdateDownloadProgress) => void;
  maxRetries?: number;
  retryDelaysMs?: number[];
}

export class UpdateHttpError extends Error {
  readonly statusCode: number;
  readonly url: string;

  constructor(statusCode: number, url: string, message?: string) {
    super(`Updater HTTP ${statusCode} for ${url}${message ? `: ${message}` : ""}`);
    this.name = "UpdateHttpError";
    this.statusCode = statusCode;
    this.url = url;
  }
}

export class UpdateIntegrityError extends Error {
  readonly assetName: string;
  readonly expectedSha256: string;
  readonly actualSha256: string;

  constructor(assetName: string, expectedSha256: string, actualSha256: string) {
    super(
      `SHA-256 checksum mismatch for "${assetName}": expected ${expectedSha256}, got ${actualSha256}.`,
    );
    this.name = "UpdateIntegrityError";
    this.assetName = assetName;
    this.expectedSha256 = expectedSha256;
    this.actualSha256 = actualSha256;
  }
}

class RetryableTransferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableTransferError";
  }
}

interface RawReleaseAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface RawReleaseRecord {
  tag_name?: unknown;
  name?: unknown;
  body?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  published_at?: unknown;
  created_at?: unknown;
  html_url?: unknown;
  assets?: unknown;
}

interface ParsedReleaseCandidate {
  version: string;
  tagName: string;
  prerelease: boolean;
  releaseName: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  htmlUrl: string | null;
  rawAssets: Array<{
    name: string;
    downloadUrl: string;
    sizeBytes: number | null;
  }>;
}

interface HttpOpenedResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
  finalUrl: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function normalizeTagToVersion(tagName: string): string {
  return tagName.trim().replace(/^v/i, "");
}

function isValidSha256Hex(value: string | null | undefined): value is string {
  return typeof value === "string" && SHA256_HEX_RE.test(value.trim().toLowerCase());
}

function sanitizeAssetFileName(name: string): string {
  const trimmed = name.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed.includes("\0")
  ) {
    throw new Error(`Unsafe update asset file name: "${name}".`);
  }
  return trimmed;
}

function roundPercent1(value: number, min = 0, max = 100): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.round(value * 10) / 10));
}

function computeWeightedDownloadPercent(
  bytesDownloaded: number,
  totalBytes: number | null,
  maxWeight = DOWNLOAD_PROGRESS_MAX_PERCENT,
): number | null {
  if (totalBytes === null || totalBytes <= 0) {
    return null;
  }
  const pct = (bytesDownloaded / totalBytes) * maxWeight;
  return roundPercent1(pct, 0, maxWeight);
}

function computeSplitPartWeightedPercent(
  partIndex: number,
  totalParts: number,
  partBytes: number,
  partTotal: number | null,
): number {
  const safeTotalParts = Math.max(1, totalParts);
  const safeIndex = Math.max(0, Math.min(safeTotalParts - 1, partIndex));
  const partFrac =
    partTotal !== null && partTotal > 0
      ? Math.max(0, Math.min(1, partBytes / partTotal))
      : partBytes > 0
        ? Math.min(0.95, 1 - 1 / (1 + partBytes / (32 * 1024 * 1024)))
        : 0;
  const raw = ((safeIndex + partFrac) / safeTotalParts) * DOWNLOAD_PROGRESS_MAX_PERCENT;
  return roundPercent1(raw, 0, DOWNLOAD_PROGRESS_MAX_PERCENT);
}

function parsePositiveIntegerHeader(rawHeader: string | string[] | undefined): number | null {
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function applyGhProxyPrefix(rawUrl: string, prefix: string): string {
  const trimmed = prefix.trim();
  if (trimmed.length === 0) {
    return rawUrl;
  }
  if (rawUrl.startsWith(trimmed)) {
    return rawUrl;
  }
  if (trimmed.endsWith("/") || trimmed.endsWith("=") || trimmed.endsWith("?")) {
    return `${trimmed}${rawUrl}`;
  }
  return `${trimmed}/${rawUrl}`;
}

function isSafeSevenZipExecutablePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || trimmed.includes("\0") || !isAbsolute(trimmed)) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    return false;
  }
  if (process.platform === "win32" && !lower.endsWith(".exe")) {
    return false;
  }
  return true;
}

/**
 * Resolves the trusted `7za.exe` binary for extracting Gitee split `.7z.001..N`
 * installer archives.
 *
 * Strictly trusts ONLY:
 * 1. An explicitly configured absolute path (`explicitPath` or `PRISMUX_7ZA_PATH`),
 *    validated non-`.cmd`/non-`.bat` (and `.exe` on Windows).
 * 2. Bundled `resources/tools/7za.exe` (Electron `process.resourcesPath`, adjacent to
 *    `process.execPath`, or repo-bundled `resources/tools/7za.exe`).
 *
 * Never scans `PATH` and never falls back to `.cmd`/`.bat` shims.
 */
export function resolve7zaBinary(explicitPath?: string): string | null {
  if (explicitPath !== undefined && explicitPath.trim().length > 0) {
    const trimmed = explicitPath.trim();
    if (!isSafeSevenZipExecutablePath(trimmed)) {
      return null;
    }
    const resolvedExplicit = resolve(trimmed);
    try {
      if (existsSync(resolvedExplicit) && statSync(resolvedExplicit).isFile()) {
        return resolvedExplicit;
      }
    } catch {
      return null;
    }
    return null;
  }

  const envPath = process.env["PRISMUX_7ZA_PATH"]?.trim();
  if (envPath && envPath.length > 0) {
    if (!isSafeSevenZipExecutablePath(envPath)) {
      return null;
    }
    const resolvedEnv = resolve(envPath);
    try {
      if (existsSync(resolvedEnv) && statSync(resolvedEnv).isFile()) {
        return resolvedEnv;
      }
    } catch {
      return null;
    }
    return null;
  }

  const candidates: string[] = [];
  const procResourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const exeName = process.platform === "win32" ? "7za.exe" : "7za";
  if (typeof procResourcesPath === "string" && procResourcesPath.trim().length > 0) {
    candidates.push(join(procResourcesPath, "tools", exeName));
  }

  const execDir = dirname(process.execPath);
  candidates.push(join(execDir, "resources", "tools", exeName));

  let cursor = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    candidates.push(join(cursor, "resources", "tools", exeName));
    const parent = dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }

  for (const candidate of candidates) {
    if (!isSafeSevenZipExecutablePath(candidate)) {
      continue;
    }
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore inaccessible candidate
    }
  }

  return null;
}

/**
 * Parses and strictly validates the output of `7za l -slt <archive>`.
 * Ensures the archive contains ONLY a single flat `.exe` regular file with no `..`,
 * no absolute paths, no subdirectories/multiple files, no symlinks/hardlinks/reparse points,
 * and no Windows reserved names or NTFS ADS colons.
 */
export function parseAndValidate7zSltListing(stdout: string): { entryPath: string } {
  const normalized = stdout.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const sepIdx = lines.findIndex((line) => line.trim() === "----------");
  if (sepIdx === -1) {
    throw new Error("7-Zip -slt listing output is missing the entry separator (----------).");
  }

  const entries: Array<Map<string, string>> = [];
  let current = new Map<string, string>();
  const flushCurrent = () => {
    if (current.size > 0) {
      entries.push(current);
      current = new Map<string, string>();
    }
  };

  for (let i = sepIdx + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.trim().length === 0) {
      flushCurrent();
      continue;
    }
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const value = line.slice(eqIdx + 1).trim();
    if (key === "path" && current.has("path")) {
      flushCurrent();
    }
    current.set(key, value);
  }
  flushCurrent();

  const pathEntries = entries.filter((entry) => entry.has("path"));
  if (pathEntries.length !== 1) {
    throw new Error(
      `Split 7z archive must contain exactly 1 flat .exe entry, found ${pathEntries.length}.`,
    );
  }

  const entry = pathEntries[0]!;
  const entryPath = entry.get("path") ?? "";
  if (entryPath.length === 0) {
    throw new Error("Split 7z archive entry has an empty Path.");
  }

  if (entry.get("folder") === "+") {
    throw new Error(`Split 7z archive entry "${entryPath}" must not be a directory.`);
  }
  if (entry.get("encrypted") === "+") {
    throw new Error(`Split 7z archive entry "${entryPath}" must not be encrypted.`);
  }
  if (
    (entry.get("symbolic link") ?? "").length > 0 ||
    (entry.get("hard link") ?? "").length > 0 ||
    (entry.get("alternate streams") ?? "").length > 0
  ) {
    throw new Error(
      `Split 7z archive entry "${entryPath}" contains forbidden symlink, hardlink, or alternate stream.`,
    );
  }

  const attrs = entry.get("attributes") ?? "";
  const mode = entry.get("mode") ?? "";
  const attrTokens = attrs.split(/\s+/).filter(Boolean);
  for (const token of attrTokens) {
    if (
      token.startsWith("-") ||
      token.startsWith("d") ||
      token.startsWith("l") ||
      token.startsWith("b") ||
      token.startsWith("c") ||
      token.startsWith("p")
    ) {
      // POSIX mode token (e.g. -rwxr-xr-x, drwxr-xr-x, lrwxrwxrwx)
      if (/^[dlbcp]/i.test(token)) {
        throw new Error(
          `Split 7z archive entry "${entryPath}" has forbidden POSIX file type attributes "${attrs}".`,
        );
      }
    } else if (/[DL]/i.test(token)) {
      // Windows attribute flags: D = Directory, L = Reparse Point / Symlink
      throw new Error(
        `Split 7z archive entry "${entryPath}" has forbidden Windows attributes "${attrs}".`,
      );
    }
  }
  if (mode.length > 0 && /^[dlbcp]/i.test(mode)) {
    throw new Error(`Split 7z archive entry "${entryPath}" has forbidden mode "${mode}".`);
  }

  if (
    entryPath.includes("/") ||
    entryPath.includes("\\") ||
    entryPath.includes("..") ||
    entryPath.includes("\0") ||
    isAbsolute(entryPath) ||
    FORBIDDEN_FILENAME_CHARS_RE.test(entryPath) ||
    TRAILING_DOT_OR_SPACE_RE.test(entryPath) ||
    WINDOWS_RESERVED_FILENAME_RE.test(entryPath)
  ) {
    throw new Error(
      `Split 7z archive entry path "${entryPath}" is unsafe (must be a single flat filename).`,
    );
  }

  if (!entryPath.toLowerCase().endsWith(".exe")) {
    throw new Error(`Split 7z archive entry "${entryPath}" must be a .exe installer file.`);
  }

  return { entryPath };
}

function extractAssetName(asset: RawReleaseAsset, downloadUrl: string): string {
  if (typeof asset.name === "string" && asset.name.trim().length > 0) {
    return asset.name.trim();
  }
  try {
    const parsed = new URL(downloadUrl);
    const segment = parsed.pathname.split("/").filter(Boolean).pop();
    if (segment && segment.length > 0) {
      return decodeURIComponent(segment);
    }
  } catch {
    // Fall back to empty string
  }
  return "";
}

function assetMatchesTargetArch(lowerName: string, targetArch: string): boolean {
  const normalizedArch = targetArch.trim().toLowerCase();
  const isArm64 = normalizedArch === "arm64" || normalizedArch === "aarch64";
  const isX64 =
    normalizedArch === "x64" || normalizedArch === "amd64" || normalizedArch === "x86_64";
  if (lowerName.includes("universal")) {
    return true;
  }
  const hasArmTag = /(?:^|[-_.])(arm64|aarch64)(?:[-_.]|$)/.test(lowerName);
  const hasX64Tag = /(?:^|[-_.])(x64|amd64|x86_64)(?:[-_.]|$)/.test(lowerName);
  if (!hasArmTag && !hasX64Tag) {
    return true;
  }
  if (isArm64) return hasArmTag;
  if (isX64) return hasX64Tag;
  return true;
}

export function classifyPackageAssetKind(
  assetName: string,
  version: string,
  targetPlatform: NodeJS.Platform = process.platform,
  targetArch: string = process.arch,
): Exclude<UpdatePackageKind, "split-7z-exe"> | null {
  const lower = assetName.toLowerCase();
  if (
    lower.endsWith(".sha256") ||
    lower.endsWith(".sig") ||
    lower.endsWith(".asc") ||
    lower.endsWith(".blockmap") ||
    lower.endsWith(".wb-plugin") ||
    SPLIT_7Z_EXE_RE.test(assetName)
  ) {
    return null;
  }

  if (targetPlatform === "darwin") {
    if (lower.includes("-win-") || lower.includes("-linux-")) {
      return null;
    }
    if (lower.endsWith(".dmg") && assetMatchesTargetArch(lower, targetArch)) {
      return "mac-dmg";
    }
    if (
      lower.endsWith(".zip") &&
      (lower.includes("mac") ||
        lower.includes("darwin") ||
        lower.includes("arm64") ||
        lower.includes("universal")) &&
      !lower.includes("portable") &&
      assetMatchesTargetArch(lower, targetArch)
    ) {
      return "mac-zip";
    }
    return null;
  }

  if (targetPlatform === "linux") {
    if (lower.includes("-win-") || lower.includes("-mac-") || lower.includes("-darwin-")) {
      return null;
    }
    if (lower.endsWith(".appimage") && assetMatchesTargetArch(lower, targetArch)) {
      return "linux-appimage";
    }
    if (lower.endsWith(".deb") && assetMatchesTargetArch(lower, targetArch)) {
      return "linux-deb";
    }
    return null;
  }

  if (lower.includes("-mac-") || lower.includes("-darwin-") || lower.includes("-linux-")) {
    return null;
  }

  const lowerVersion = version.toLowerCase();
  const portableExact = `prismux-portable-${lowerVersion}-win-x64.zip`;
  const unifiedWinPrefix = `prismux-${lowerVersion}-win-`;
  const legacySetupExact = `prismux-setup-${lowerVersion}.exe`;

  if (
    lower === portableExact ||
    (lower.startsWith("prismux-portable-") && lower.endsWith("-win-x64.zip")) ||
    (lower.includes("portable") && lower.endsWith(".zip"))
  ) {
    return assetMatchesTargetArch(lower, targetArch) ? "portable-zip" : null;
  }

  if (
    lower.endsWith(".exe") &&
    assetMatchesTargetArch(lower, targetArch) &&
    (lower.startsWith(unifiedWinPrefix) ||
      (lower.startsWith("prismux-") && lower.includes("-win-")) ||
      lower === legacySetupExact ||
      lower.startsWith("prismux-setup-") ||
      lower.includes("setup"))
  ) {
    return "setup-exe";
  }

  return null;
}

function parseSha256SumsText(text: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (match !== null) {
      const digest = match[1]!.toLowerCase();
      const fileToken = basename(match[2]!.trim()).toLowerCase();
      if (fileToken.length > 0) {
        map.set(fileToken, digest);
      }
    }
  }
  return map;
}

function parseSingleAssetSha256Text(text: string, expectedAssetName: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  const expectedLower = basename(expectedAssetName).toLowerCase();

  for (const line of lines) {
    const bareMatch = /^([0-9a-fA-F]{64})$/.exec(line);
    if (bareMatch !== null) {
      return bareMatch[1]!.toLowerCase();
    }
    const pairMatch = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (pairMatch !== null) {
      const digest = pairMatch[1]!.toLowerCase();
      const fileToken = basename(pairMatch[2]!.trim()).toLowerCase();
      if (fileToken === expectedLower) {
        return digest;
      }
    }
  }
  return null;
}

function isStrictlyInsideDir(candidatePath: string, rootDir: string): boolean {
  const realRoot = realpathSync(rootDir);
  const realCandidate = realpathSync(candidatePath);
  const rel = relative(realRoot, realCandidate);
  return (
    rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(/[\\/]/).includes("..")
  );
}

function findExtractedExeFile(extractDir: string, expectedExeName: string): string | null {
  const direct = join(extractDir, expectedExeName);
  if (existsSync(direct) && statSync(direct).isFile()) {
    if (!isStrictlyInsideDir(direct, extractDir)) {
      throw new Error(`Extracted update path escaped isolation directory: ${direct}`);
    }
    return direct;
  }

  const expectedLower = expectedExeName.toLowerCase();
  const queue: Array<{ dir: string; depth: number }> = [{ dir: extractDir, depth: 0 }];
  let fallbackExe: string | null = null;

  while (queue.length > 0) {
    const current = queue.shift()!;
    const entries = readdirSync(current.dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current.dir, entry.name);
      if (entry.isDirectory() && current.depth < 2) {
        queue.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (!isStrictlyInsideDir(full, extractDir)) {
        continue;
      }
      const lower = entry.name.toLowerCase();
      if (lower === expectedLower) {
        return full;
      }
      if (lower.endsWith(".exe") && fallbackExe === null) {
        fallbackExe = full;
      }
    }
  }

  return fallbackExe;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(raw: string): string {
  if (!raw.includes("&")) {
    return raw;
  }
  return raw.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos|nbsp));/gi,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16);
        if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10);
        if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (named !== undefined) {
        return NAMED_HTML_ENTITIES[named.toLowerCase()] ?? match;
      }
      return match;
    },
  );
}

/**
 * Normalizes a release notes Markdown body from GitHub/Gitee APIs or Gitee Web HTML:
 * strips UTF-8 BOM, normalizes CRLF/CR to LF, trims outer whitespace, and preserves
 * full content up to `MAX_RELEASE_NOTES_CHARS` (24 KB) without arbitrary short truncation.
 */
export function normalizeReleaseNotesBody(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (normalized.length === 0) {
    return null;
  }
  if (normalized.length <= MAX_RELEASE_NOTES_CHARS) {
    return normalized;
  }
  let end = MAX_RELEASE_NOTES_CHARS;
  const lastCode = normalized.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return normalized.slice(0, end).trimEnd();
}

export function extractGiteeReleaseBodyFromHtml(blockHtml: string): string | null {
  const richRendererMatch =
    /<rich-markdown-renderer\b[^>]*>[\s\S]*?<textarea\b[^>]*>([\s\S]*?)<\/textarea>/i.exec(
      blockHtml,
    );
  const textareaMatch =
    richRendererMatch ??
    /<textarea\b[^>]*class=["'][^"']*\bcontent\b[^"']*["'][^>]*>([\s\S]*?)<\/textarea>/i.exec(
      blockHtml,
    );
  if (textareaMatch === null) {
    return null;
  }
  return normalizeReleaseNotesBody(decodeHtmlEntities(textareaMatch[1] ?? ""));
}

function parseGiteeReleaseTimestamp(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  // Example: "2026-11-24 18:05:24 +0800"
  const withOffset = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)\s*([+-]\d{2}):?(\d{2})$/.exec(
    trimmed,
  );
  if (withOffset !== null) {
    const timePart = withOffset[2]!.length === 5 ? `${withOffset[2]!}:00` : withOffset[2]!;
    const isoCandidate = `${withOffset[1]!}T${timePart}${withOffset[3]!}:${withOffset[4]!}`;
    const parsed = new Date(isoCandidate);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  // Example: "2026-11-24 18:11" (Gitee CN web UI local display time)
  const dateTimeLocal = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)$/.exec(trimmed);
  if (dateTimeLocal !== null) {
    const timePart = dateTimeLocal[2]!.length === 5 ? `${dateTimeLocal[2]!}:00` : dateTimeLocal[2]!;
    const parsed = new Date(`${dateTimeLocal[1]!}T${timePart}+08:00`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? null : fallback.toISOString();
}

export interface GiteeWebParsedRelease {
  tag_name: string;
  name: string;
  body: string | null;
  published_at: string | null;
  prerelease: boolean;
  draft: false;
  html_url: string;
  assets: Array<{ name: string; browser_download_url: string }>;
}

/**
 * Fallback parser for Gitee's public Web Releases HTML page
 * (`https://gitee.com/<owner>/<repo>/releases`) when Gitee OpenAPI v5 returns
 * HTTP 403/429 anonymous rate-limit responses from WAF (`ADAS`).
 */
export function parseGiteeWebReleasesHtml(
  html: string,
  webBase: string,
  owner: string,
  repo: string,
): GiteeWebParsedRelease[] {
  const normalizedBase = normalizeBaseUrl(webBase);
  const ownerEsc = escapeRegExp(owner);
  const repoEsc = escapeRegExp(repo);
  const downloadRe = new RegExp(
    `href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/download\\/([^"'/?#]+)\\/([^"'?#]+)["']`,
    "gi",
  );
  const tagRe = new RegExp(
    `href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/tag\\/([^"'/?#]+)["']`,
    "gi",
  );

  const tags = new Map<string, string>();
  const assetsByTag = new Map<
    string,
    Map<string, { name: string; browser_download_url: string }>
  >();
  const metaByTag = new Map<
    string,
    {
      name: string | null;
      body: string | null;
      publishedAt: string | null;
    }
  >();

  const registerTag = (rawTag: string): string | null => {
    const decoded = safeDecodeUriComponent(rawTag).trim();
    if (decoded.length === 0 || /[\s`<>]/.test(decoded)) {
      return null;
    }
    const parsed = parseSemver(normalizeTagToVersion(decoded));
    if (parsed === null) {
      return null;
    }
    const key = decoded.toLowerCase();
    if (!tags.has(key)) {
      tags.set(key, decoded);
    }
    return tags.get(key)!;
  };

  // Extract structured release cards (`<div class='release-tag-item' data-tag='...'>`)
  // including full Markdown release body, title, and commit/release timestamp.
  const cardStarts = [
    ...html.matchAll(/<div\b[^>]*class=["'][^"']*\brelease-tag-item\b[^"']*["'][^>]*>/gi),
  ];
  for (let i = 0; i < cardStarts.length; i += 1) {
    const startMatch = cardStarts[i]!;
    const startIdx = startMatch.index ?? 0;
    const endIdx =
      i + 1 < cardStarts.length ? (cardStarts[i + 1]!.index ?? html.length) : html.length;
    const cardHtml = html.slice(startIdx, endIdx);
    const openingTag = startMatch[0];

    const rawCardTag =
      /\bdata-tag=["']([^"']+)["']/i.exec(openingTag)?.[1] ??
      /\bdata-tag-name=["']([^"']+)["']/i.exec(cardHtml)?.[1] ??
      new RegExp(
        `href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/tag\\/([^"'/?#]+)["']`,
        "i",
      ).exec(cardHtml)?.[1];
    if (!rawCardTag) {
      continue;
    }
    const canonicalTag = registerTag(rawCardTag);
    if (canonicalTag === null) {
      continue;
    }
    const tagKey = canonicalTag.toLowerCase();

    const titleMatch = /<a\b[^>]*class=["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(
      cardHtml,
    );
    const cleanedTitle = titleMatch
      ? decodeHtmlEntities(titleMatch[1]!.replace(/<[^>]+>/g, "")).trim()
      : "";

    const body = extractGiteeReleaseBodyFromHtml(cardHtml);

    const commitDateAttr = /\bdata-commit-date=["']([^"']+)["']/i.exec(cardHtml)?.[1];
    const releaseTimeText =
      /<span\b[^>]*class=["'][^"']*\brelease-time\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(
        cardHtml,
      )?.[1];
    const publishedAt =
      parseGiteeReleaseTimestamp(commitDateAttr) ??
      parseGiteeReleaseTimestamp(
        releaseTimeText ? decodeHtmlEntities(releaseTimeText.replace(/<[^>]+>/g, "")) : null,
      );

    const existing = metaByTag.get(tagKey);
    metaByTag.set(tagKey, {
      name: existing?.name ?? (cleanedTitle.length > 0 ? cleanedTitle : null),
      body: existing?.body ?? body,
      publishedAt: existing?.publishedAt ?? publishedAt,
    });
  }

  for (const match of html.matchAll(tagRe)) {
    registerTag(match[1]!);
  }

  for (const match of html.matchAll(downloadRe)) {
    const canonicalTag = registerTag(match[1]!);
    if (canonicalTag === null) {
      continue;
    }
    const fileName = safeDecodeUriComponent(match[2]!).trim();
    if (
      fileName.length === 0 ||
      fileName.includes("/") ||
      fileName.includes("\\") ||
      fileName.includes("..")
    ) {
      continue;
    }
    const tagKey = canonicalTag.toLowerCase();
    let assetMap = assetsByTag.get(tagKey);
    if (assetMap === undefined) {
      assetMap = new Map<string, { name: string; browser_download_url: string }>();
      assetsByTag.set(tagKey, assetMap);
    }
    const fileKey = fileName.toLowerCase();
    if (!assetMap.has(fileKey)) {
      assetMap.set(fileKey, {
        name: fileName,
        browser_download_url: `${normalizedBase}/${owner}/${repo}/releases/download/${encodeURIComponent(canonicalTag)}/${encodeURIComponent(fileName)}`,
      });
    }
  }

  const records: GiteeWebParsedRelease[] = [];
  for (const [tagKey, tagName] of tags.entries()) {
    const parsed = parseSemver(normalizeTagToVersion(tagName));
    if (parsed === null) {
      continue;
    }
    const assetMap = assetsByTag.get(tagKey);
    const meta = metaByTag.get(tagKey);
    records.push({
      tag_name: tagName,
      name: meta?.name ?? tagName,
      body: meta?.body ?? null,
      published_at: meta?.publishedAt ?? null,
      prerelease: parsed.prerelease.length > 0,
      draft: false,
      html_url: `${normalizedBase}/${owner}/${repo}/releases/tag/${encodeURIComponent(tagName)}`,
      assets: assetMap ? [...assetMap.values()] : [],
    });
  }

  return records;
}

export interface GitHubWebParsedAsset {
  name: string;
  browser_download_url: string;
  size: number | null;
}

export interface GitHubWebParsedRelease {
  tag_name: string;
  name: string;
  body: string | null;
  published_at: string | null;
  prerelease: boolean;
  draft: false;
  html_url: string;
  assets: GitHubWebParsedAsset[];
}

export interface GitHubWebReleasesFallbackInput {
  releasesHtml?: string | null;
  atomXml?: string | null;
  expandedAssetsByTag?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  webBase: string;
  owner: string;
  repo: string;
}

/**
 * 解析 GitHub 页面中的人类可读文件体积（如 `218 MB`、`72.4 KB`、`540 Bytes`、`1.2 GB`）。
 */
export function parseHumanReadableByteSize(raw: string | null | undefined): number | null {
  if (typeof raw !== "string") {
    return null;
  }
  const match = /\b(\d+(?:\.\d+)?)\s*(Bytes?|B|Ki?B|Mi?B|Gi?B)\b/i.exec(raw);
  if (match === null) {
    return null;
  }
  const value = Number.parseFloat(match[1]!);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  const unit = match[2]!.toLowerCase();
  if (unit === "b" || unit === "byte" || unit === "bytes") {
    return Math.round(value);
  }
  if (unit === "kb" || unit === "kib") {
    return Math.round(value * 1024);
  }
  if (unit === "mb" || unit === "mib") {
    return Math.round(value * 1024 * 1024);
  }
  if (unit === "gb" || unit === "gib") {
    return Math.round(value * 1024 * 1024 * 1024);
  }
  return null;
}

function htmlFragmentToPlainReleaseNotes(rawHtml: string): string | null {
  const withBreaks = rawHtml
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|pre)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "");
  const decoded = decodeHtmlEntities(withBreaks)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return normalizeReleaseNotesBody(decoded);
}

function extractBalancedDivInnerHtmlByClass(html: string, classToken: string): string | null {
  const openRe = new RegExp(
    `<div\\b[^>]*class=["'][^"']*\\b${escapeRegExp(classToken)}\\b[^"']*["'][^>]*>`,
    "i",
  );
  const openMatch = openRe.exec(html);
  if (openMatch === null) {
    return null;
  }
  const startInner = openMatch.index + openMatch[0].length;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = startInner;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    if (match[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(startInner, match.index);
      }
    } else if (!match[0].endsWith("/>")) {
      depth += 1;
    }
  }
  return html.slice(startInner);
}

/**
 * 解析 `https://github.com/<owner>/<repo>/releases/expanded_assets/<tag>` HTML 片段，
 * 精准提取全部资产下载直链与文件体积。
 */
export function parseGitHubExpandedAssetsHtml(
  html: string,
  webBase: string,
  owner: string,
  repo: string,
  fallbackTag?: string,
): GitHubWebParsedAsset[] {
  const normalizedBase = normalizeBaseUrl(webBase);
  const ownerEsc = escapeRegExp(owner);
  const repoEsc = escapeRegExp(repo);
  const downloadRe = new RegExp(
    `href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/download\\/([^"'/?#]+)\\/([^"'?#]+)["']`,
    "i",
  );
  const globalDownloadRe = new RegExp(downloadRe.source, "gi");

  const assetsByKey = new Map<string, GitHubWebParsedAsset>();
  const registerAsset = (rawTag: string, rawFileName: string, sizeBytes: number | null): void => {
    const tag = safeDecodeUriComponent(rawTag || fallbackTag || "").trim();
    const fileName = safeDecodeUriComponent(rawFileName).trim();
    if (
      tag.length === 0 ||
      fileName.length === 0 ||
      fileName.includes("/") ||
      fileName.includes("\\") ||
      fileName.includes("..") ||
      fileName.includes("\0")
    ) {
      return;
    }
    const key = fileName.toLowerCase();
    const existing = assetsByKey.get(key);
    if (existing !== undefined) {
      if (existing.size === null && sizeBytes !== null) {
        existing.size = sizeBytes;
      }
      return;
    }
    assetsByKey.set(key, {
      name: fileName,
      browser_download_url: `${normalizedBase}/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`,
      size: sizeBytes,
    });
  };

  for (const liMatch of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const liBody = liMatch[1] ?? "";
    const dlMatch = downloadRe.exec(liBody);
    if (dlMatch === null) {
      continue;
    }
    const withoutAnchors = liBody
      .replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, " ")
      .replace(/<[^>]+>/g, " ");
    const sizeBytes = parseHumanReadableByteSize(decodeHtmlEntities(withoutAnchors));
    registerAsset(dlMatch[1]!, dlMatch[2]!, sizeBytes);
  }

  for (const dlMatch of html.matchAll(globalDownloadRe)) {
    registerAsset(dlMatch[1]!, dlMatch[2]!, null);
  }

  return [...assetsByKey.values()];
}

/**
 * 解析 `https://github.com/<owner>/<repo>/releases` 公开 Web HTML 页面，
 * 提取 tag、标题、发布时间、prerelease 标志、发行说明与内联资产链接。
 */
export function parseGitHubWebReleasesHtml(
  html: string,
  webBase: string,
  owner: string,
  repo: string,
): GitHubWebParsedRelease[] {
  const normalizedBase = normalizeBaseUrl(webBase);
  const ownerEsc = escapeRegExp(owner);
  const repoEsc = escapeRegExp(repo);
  const tagLinkRe = new RegExp(
    `href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/tag\\/([^"'/?#]+)["']`,
    "gi",
  );
  const expandedSrcRe = new RegExp(
    `(?:src|href)=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/expanded_assets\\/([^"'/?#]+)["']`,
    "gi",
  );

  const tags = new Map<string, string>();
  const metaByTag = new Map<
    string,
    {
      name: string | null;
      body: string | null;
      publishedAt: string | null;
      prerelease: boolean;
    }
  >();
  const assetsByTag = new Map<string, Map<string, GitHubWebParsedAsset>>();

  const registerTag = (rawTag: string): string | null => {
    const decoded = safeDecodeUriComponent(rawTag).trim();
    if (decoded.length === 0 || /[\s`<>]/.test(decoded)) {
      return null;
    }
    if (parseSemver(normalizeTagToVersion(decoded)) === null) {
      return null;
    }
    const key = decoded.toLowerCase();
    if (!tags.has(key)) {
      tags.set(key, decoded);
    }
    return tags.get(key)!;
  };

  const sectionBlocks: string[] = [];
  for (const m of html.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/gi)) {
    sectionBlocks.push(m[0]);
  }
  if (sectionBlocks.length === 0) {
    const cardStarts = [...html.matchAll(/<div\b[^>]*data-testid=["']release-card["'][^>]*>/gi)];
    for (let i = 0; i < cardStarts.length; i += 1) {
      const startIdx = cardStarts[i]!.index ?? 0;
      const endIdx =
        i + 1 < cardStarts.length ? (cardStarts[i + 1]!.index ?? html.length) : html.length;
      sectionBlocks.push(html.slice(startIdx, endIdx));
    }
  }

  for (const block of sectionBlocks) {
    const tagMatch =
      new RegExp(
        `href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/tag\\/([^"'/?#]+)["']`,
        "i",
      ).exec(block) ??
      new RegExp(
        `(?:src|href)=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/expanded_assets\\/([^"'/?#]+)["']`,
        "i",
      ).exec(block);
    if (tagMatch === null) {
      continue;
    }
    const canonicalTag = registerTag(tagMatch[1]!);
    if (canonicalTag === null) {
      continue;
    }
    const tagKey = canonicalTag.toLowerCase();
    const parsedSemver = parseSemver(normalizeTagToVersion(canonicalTag))!;

    const titleAnchorRe = new RegExp(
      `<a\\b[^>]*href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/tag\\/${escapeRegExp(tagMatch[1]!)}["'][^>]*>([\\s\\S]*?)<\\/a>`,
      "i",
    );
    const titleAnchorMatch = titleAnchorRe.exec(block);
    const headingMatch = /<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i.exec(block);
    const rawTitleHtml = titleAnchorMatch?.[1] ?? headingMatch?.[1] ?? "";
    const cleanedTitle = decodeHtmlEntities(rawTitleHtml.replace(/<[^>]+>/g, ""))
      .replace(/\s+/g, " ")
      .trim();

    const timeAttr =
      /<(?:relative-time|time)\b[^>]*\bdatetime=["']([^"']+)["']/i.exec(block)?.[1] ?? null;
    let publishedAt: string | null = null;
    if (timeAttr !== null) {
      const dt = new Date(timeAttr.trim());
      if (!Number.isNaN(dt.getTime())) {
        publishedAt = dt.toISOString();
      }
    }

    const prereleaseBadge = />\s*Pre-release\s*</i.test(block) || /\bPre-release\b/.test(block);
    const bodyInner = extractBalancedDivInnerHtmlByClass(block, "markdown-body");
    const body = bodyInner !== null ? htmlFragmentToPlainReleaseNotes(bodyInner) : null;

    const existingMeta = metaByTag.get(tagKey);
    metaByTag.set(tagKey, {
      name: existingMeta?.name ?? (cleanedTitle.length > 0 ? cleanedTitle : null),
      body: existingMeta?.body ?? body,
      publishedAt: existingMeta?.publishedAt ?? publishedAt,
      prerelease:
        existingMeta?.prerelease === true || prereleaseBadge || parsedSemver.prerelease.length > 0,
    });

    const inlineAssets = parseGitHubExpandedAssetsHtml(block, webBase, owner, repo, canonicalTag);
    if (inlineAssets.length > 0) {
      let assetMap = assetsByTag.get(tagKey);
      if (assetMap === undefined) {
        assetMap = new Map<string, GitHubWebParsedAsset>();
        assetsByTag.set(tagKey, assetMap);
      }
      for (const asset of inlineAssets) {
        const assetKey = asset.name.toLowerCase();
        if (!assetMap.has(assetKey)) {
          assetMap.set(assetKey, asset);
        }
      }
    }
  }

  for (const m of html.matchAll(tagLinkRe)) {
    registerTag(m[1]!);
  }
  for (const m of html.matchAll(expandedSrcRe)) {
    registerTag(m[1]!);
  }

  const allInlineAssets = new RegExp(
    `href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/download\\/([^"'/?#]+)\\/([^"'?#]+)["']`,
    "gi",
  );
  for (const m of html.matchAll(allInlineAssets)) {
    const canonicalTag = registerTag(m[1]!);
    if (canonicalTag === null) continue;
    const fileName = safeDecodeUriComponent(m[2]!).trim();
    if (
      fileName.length === 0 ||
      fileName.includes("/") ||
      fileName.includes("\\") ||
      fileName.includes("..")
    ) {
      continue;
    }
    const tagKey = canonicalTag.toLowerCase();
    let assetMap = assetsByTag.get(tagKey);
    if (assetMap === undefined) {
      assetMap = new Map<string, GitHubWebParsedAsset>();
      assetsByTag.set(tagKey, assetMap);
    }
    const fileKey = fileName.toLowerCase();
    if (!assetMap.has(fileKey)) {
      assetMap.set(fileKey, {
        name: fileName,
        browser_download_url: `${normalizedBase}/${owner}/${repo}/releases/download/${encodeURIComponent(canonicalTag)}/${encodeURIComponent(fileName)}`,
        size: null,
      });
    }
  }

  const records: GitHubWebParsedRelease[] = [];
  for (const [tagKey, tagName] of tags.entries()) {
    const parsed = parseSemver(normalizeTagToVersion(tagName));
    if (parsed === null) {
      continue;
    }
    const meta = metaByTag.get(tagKey);
    const assetMap = assetsByTag.get(tagKey);
    records.push({
      tag_name: tagName,
      name: meta?.name ?? tagName,
      body: meta?.body ?? null,
      published_at: meta?.publishedAt ?? null,
      prerelease: meta?.prerelease ?? parsed.prerelease.length > 0,
      draft: false,
      html_url: `${normalizedBase}/${owner}/${repo}/releases/tag/${encodeURIComponent(tagName)}`,
      assets: assetMap ? [...assetMap.values()] : [],
    });
  }

  return records;
}

function unwrapXmlText(raw: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/i.exec(raw);
  return cdata !== null ? cdata[1]! : decodeHtmlEntities(raw);
}

/**
 * 解析 `https://github.com/<owner>/<repo>/releases.atom` Atom Feed，
 * 当 HTML 列表页受限时作为二级无令牌回退提取版本标签、标题、时间与发行说明。
 */
export function parseGitHubReleasesAtomXml(
  xml: string,
  webBase: string,
  owner: string,
  repo: string,
): GitHubWebParsedRelease[] {
  const normalizedBase = normalizeBaseUrl(webBase);
  const ownerEsc = escapeRegExp(owner);
  const repoEsc = escapeRegExp(repo);
  const linkTagRe = new RegExp(
    `<link\\b[^>]*href=["'](?:https?:\\/\\/[^"']+)?\\/${ownerEsc}\\/${repoEsc}\\/releases\\/tag\\/([^"'/?#]+)["']`,
    "i",
  );
  const seenTags = new Set<string>();
  const records: GitHubWebParsedRelease[] = [];

  for (const entryMatch of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const entryXml = entryMatch[1] ?? "";
    const rawTag =
      linkTagRe.exec(entryXml)?.[1] ??
      /<id\b[^>]*>[^<]*\/([^/<]+)<\/id>/i.exec(entryXml)?.[1] ??
      null;
    if (!rawTag) {
      continue;
    }
    const tagName = safeDecodeUriComponent(rawTag).trim();
    const parsedSemver = parseSemver(normalizeTagToVersion(tagName));
    if (parsedSemver === null) {
      continue;
    }
    const tagKey = tagName.toLowerCase();
    if (seenTags.has(tagKey)) {
      continue;
    }
    seenTags.add(tagKey);

    const rawTitle = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(entryXml)?.[1];
    const name = rawTitle ? unwrapXmlText(rawTitle).replace(/\s+/g, " ").trim() : tagName;

    const rawTime =
      /<updated\b[^>]*>([\s\S]*?)<\/updated>/i.exec(entryXml)?.[1] ??
      /<published\b[^>]*>([\s\S]*?)<\/published>/i.exec(entryXml)?.[1] ??
      null;
    let publishedAt: string | null = null;
    if (rawTime !== null) {
      const dt = new Date(unwrapXmlText(rawTime).trim());
      if (!Number.isNaN(dt.getTime())) {
        publishedAt = dt.toISOString();
      }
    }

    const rawContent = /<content\b[^>]*>([\s\S]*?)<\/content>/i.exec(entryXml)?.[1];
    const body = rawContent ? htmlFragmentToPlainReleaseNotes(unwrapXmlText(rawContent)) : null;

    records.push({
      tag_name: tagName,
      name: name.length > 0 ? name : tagName,
      body,
      published_at: publishedAt,
      prerelease: parsedSemver.prerelease.length > 0,
      draft: false,
      html_url: `${normalizedBase}/${owner}/${repo}/releases/tag/${encodeURIComponent(tagName)}`,
      assets: [],
    });
  }

  return records;
}

/**
 * 组合 GitHub Web HTML / Atom Feed 与 `expanded_assets/<tag>` HTML 的纯解析函数，
 * 用于在 GitHub API 触发 HTTP 403/429 匿名限流时无令牌精准还原 Releases 及资产列表。
 */
export function parseGitHubWebReleasesFallback(
  input: GitHubWebReleasesFallbackInput,
): GitHubWebParsedRelease[] {
  const fromHtml =
    typeof input.releasesHtml === "string" && input.releasesHtml.trim().length > 0
      ? parseGitHubWebReleasesHtml(input.releasesHtml, input.webBase, input.owner, input.repo)
      : [];
  const baseReleases =
    fromHtml.length > 0
      ? fromHtml
      : typeof input.atomXml === "string" && input.atomXml.trim().length > 0
        ? parseGitHubReleasesAtomXml(input.atomXml, input.webBase, input.owner, input.repo)
        : [];

  if (baseReleases.length === 0) {
    return [];
  }

  const lookupExpandedHtml = (tagName: string): string | undefined => {
    const source = input.expandedAssetsByTag;
    if (source === undefined) {
      return undefined;
    }
    if (source instanceof Map) {
      const direct = source.get(tagName);
      if (direct !== undefined) return direct;
      const lower = tagName.toLowerCase();
      for (const [k, v] of source.entries()) {
        if (k.toLowerCase() === lower) return v;
      }
      return undefined;
    }
    const record = source as Readonly<Record<string, string>>;
    if (Object.hasOwn(record, tagName)) {
      return record[tagName];
    }
    const lower = tagName.toLowerCase();
    for (const [k, v] of Object.entries(record)) {
      if (k.toLowerCase() === lower) return v;
    }
    return undefined;
  };

  return baseReleases.map((release) => {
    const expandedHtml = lookupExpandedHtml(release.tag_name);
    if (!expandedHtml) {
      return release;
    }
    const parsedExpanded = parseGitHubExpandedAssetsHtml(
      expandedHtml,
      input.webBase,
      input.owner,
      input.repo,
      release.tag_name,
    );
    if (parsedExpanded.length === 0) {
      return release;
    }
    const merged = new Map<string, GitHubWebParsedAsset>();
    for (const asset of release.assets) {
      merged.set(asset.name.toLowerCase(), { ...asset });
    }
    for (const asset of parsedExpanded) {
      const key = asset.name.toLowerCase();
      const existing = merged.get(key);
      if (existing === undefined) {
        merged.set(key, asset);
      } else {
        merged.set(key, {
          name: asset.name,
          browser_download_url: asset.browser_download_url,
          size: asset.size ?? existing.size,
        });
      }
    }
    return {
      ...release,
      assets: [...merged.values()],
    };
  });
}

export function openHttpWithRedirects(
  rawUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxRedirects: number,
  method: "GET" | "HEAD" = "GET",
  followRedirects = true,
  security: UpdaterHttpSecurityOptions = {},
  customAgent?: http.Agent | https.Agent | false,
): Promise<HttpOpenedResponse> {
  const attemptOpen = (
    targetUrl: string,
    currentHeaders: Record<string, string>,
    redirectsLeft: number,
    previousProtocol?: string,
  ): Promise<HttpOpenedResponse> =>
    new Promise((resolvePromise, rejectPromise) => {
      let parsedUrl: URL;
      try {
        parsedUrl = validateUpdaterHttpUrl(targetUrl, security, previousProtocol);
      } catch (err) {
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      const transport = parsedUrl.protocol === "https:" ? https : http;
      const effectiveAgent =
        customAgent !== undefined && customAgent !== false
          ? parsedUrl.protocol === "https:"
            ? customAgent instanceof https.Agent
              ? customAgent
              : false
            : customAgent instanceof http.Agent && !(customAgent instanceof https.Agent)
              ? customAgent
              : false
          : false;
      const req = transport.request(
        parsedUrl,
        {
          method,
          agent: effectiveAgent,
          headers: {
            "user-agent": `Mozilla/5.0 (compatible; Prismux-Updater/${DEFAULT_APP_VERSION})`,
            "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
            ...(effectiveAgent === false ? { connection: "close" } : {}),
            ...currentHeaders,
          },
        },
        (res) => {
          const statusCode = res.statusCode ?? 0;
          const location = res.headers.location;
          if (
            followRedirects &&
            (statusCode === 301 ||
              statusCode === 302 ||
              statusCode === 303 ||
              statusCode === 307 ||
              statusCode === 308)
          ) {
            if (typeof location !== "string" || location.trim().length === 0) {
              res.resume();
              rejectPromise(
                new UpdateHttpError(
                  statusCode,
                  parsedUrl.toString(),
                  "Redirect response missing Location header.",
                ),
              );
              return;
            }
            if (redirectsLeft <= 0) {
              res.resume();
              rejectPromise(
                new Error(
                  `Too many redirects (exceeded ${maxRedirects} hops) while requesting ${rawUrl}.`,
                ),
              );
              return;
            }
            res.resume();
            let nextParsed: URL;
            try {
              nextParsed = new URL(location, parsedUrl);
            } catch {
              rejectPromise(
                new Error(`Invalid redirect Location "${location}" from ${parsedUrl.toString()}.`),
              );
              return;
            }
            const nextHeaders =
              nextParsed.origin === parsedUrl.origin
                ? currentHeaders
                : stripSensitiveRedirectHeaders(currentHeaders);
            attemptOpen(
              nextParsed.toString(),
              nextHeaders,
              redirectsLeft - 1,
              parsedUrl.protocol,
            ).then(resolvePromise, rejectPromise);
            return;
          }

          // Clear handshake timeout once response headers arrive; active body streams use a per-chunk stall watchdog.
          req.setTimeout(0);
          resolvePromise({
            statusCode,
            headers: res.headers,
            stream: res,
            finalUrl: parsedUrl.toString(),
          });
        },
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy(
          new RetryableTransferError(
            `Updater request timed out after ${timeoutMs}ms (${targetUrl}).`,
          ),
        );
      });

      req.on("error", (err) => {
        rejectPromise(err);
      });

      req.end();
    });

  return attemptOpen(rawUrl, headers, maxRedirects);
}

async function fetchText(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxRedirects: number,
  maxBytes = 8 * 1024 * 1024,
  security: UpdaterHttpSecurityOptions = {},
): Promise<string> {
  const response = await openHttpWithRedirects(
    url,
    headers,
    timeoutMs,
    maxRedirects,
    "GET",
    true,
    security,
  );
  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.stream.resume();
    throw new UpdateHttpError(response.statusCode, url);
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response.stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    bytes += buf.length;
    if (bytes > maxBytes) {
      response.stream.destroy();
      throw new Error(`Updater payload exceeded ${maxBytes} bytes (${url}).`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function computeFileSha256(
  filePath: string,
  onProgress?: (hashedBytes: number, totalBytes: number) => void,
): Promise<{ sha256: string; bytes: number }> {
  const totalBytes = existsSync(filePath) ? statSync(filePath).size : 0;
  onProgress?.(0, totalBytes);
  const hash = createHash("sha256");
  let bytes = 0;
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    bytes += buf.length;
    hash.update(buf);
    onProgress?.(bytes, totalBytes > 0 ? totalBytes : bytes);
  }
  if (bytes === 0) {
    onProgress?.(0, totalBytes);
  }
  return {
    sha256: hash.digest("hex"),
    bytes,
  };
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function closeWriteStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolvePromise) => {
    if (stream.closed) {
      resolvePromise();
      return;
    }
    stream.once("close", () => resolvePromise());
    stream.close();
  });
}

function endWriteStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (stream.closed) {
      resolvePromise();
      return;
    }
    const onError = (err: Error) => {
      stream.off("close", onClose);
      rejectPromise(err);
    };
    const onClose = () => {
      stream.off("error", onError);
      resolvePromise();
    };
    stream.once("error", onError);
    stream.once("close", onClose);
    stream.end();
  });
}

function writeChunkToStream(
  stream: ReturnType<typeof createWriteStream>,
  chunk: Buffer,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const cleanup = () => {
      stream.off("error", onError);
      stream.off("drain", onDrain);
    };
    const finishOk = () => {
      if (!settled) {
        settled = true;
        cleanup();
        resolvePromise();
      }
    };
    const finishErr = (err: Error) => {
      if (!settled) {
        settled = true;
        cleanup();
        rejectPromise(err);
      }
    };
    const onError = (err: Error) => finishErr(err);
    const onDrain = () => finishOk();

    stream.once("error", onError);
    const ok = stream.write(chunk, (err) => {
      if (err) {
        finishErr(err);
      } else if (ok) {
        finishOk();
      }
    });

    if (!ok) {
      stream.once("drain", onDrain);
    }
  });
}

function isRetryableDownloadError(error: unknown): boolean {
  if (error instanceof UpdateIntegrityError) {
    return false;
  }
  if (error instanceof RetryableTransferError) {
    return true;
  }
  if (error instanceof UpdateHttpError) {
    return error.statusCode >= 500 || error.statusCode === 408 || error.statusCode === 429;
  }
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (
      code === "ECONNRESET" ||
      code === "ECONNREFUSED" ||
      code === "ECONNABORTED" ||
      code === "ENETRESET" ||
      code === "ETIMEDOUT" ||
      code === "EPIPE" ||
      code === "EAI_AGAIN" ||
      code === "ENOTFOUND" ||
      code === "ERR_STREAM_PREMATURE_CLOSE" ||
      code.startsWith("ERR_SSL_") ||
      /aborted|premature|socket hang up|timed out|unexpected eof|socket disconnected|tls/i.test(
        error.message,
      )
    ) {
      return true;
    }
  }
  return false;
}

function parseContentRangeHeader(
  rawHeader: string | string[] | undefined,
): { start: number; end: number | null; total: number | null } | null {
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof value !== "string") {
    return null;
  }
  const match = /^bytes\s+(\d+)-(\d+|\*)\/(\d+|\*)$/i.exec(value.trim());
  if (match === null) {
    return null;
  }
  const start = Number.parseInt(match[1]!, 10);
  const end = match[2] === "*" ? null : Number.parseInt(match[2]!, 10);
  const total = match[3] === "*" ? null : Number.parseInt(match[3]!, 10);
  if (!Number.isSafeInteger(start) || start < 0) {
    return null;
  }
  return { start, end, total };
}

function unrefTimerHandle(handle: unknown): void {
  if (
    typeof handle === "object" &&
    handle !== null &&
    "unref" in handle &&
    typeof (handle as { unref?: unknown }).unref === "function"
  ) {
    (handle as { unref: () => void }).unref();
  }
}

export class AppUpdater {
  private readonly currentVersion: string;
  private readonly dataDir: string;
  private readonly portableMode: boolean;
  private readonly downloadsDir: string;
  private readonly endpoints: AppUpdaterEndpoints;
  private readonly maxRedirects: number;
  private readonly maxRetries: number;
  private readonly retryDelaysMs: number[];
  private readonly sevenZipPathOverride: string | undefined;
  private readonly autoCheckInitialDelayMs: number;
  private readonly autoCheckIntervalMs: number;
  private readonly timers: AppUpdaterTimerApi;
  private readonly allowInsecureLoopbackForTesting: boolean;
  private readonly targetPlatform: NodeJS.Platform;
  private readonly targetArch: string;

  private policy: UpdatePolicyConfig;
  private checking = false;
  private downloading = false;
  private activeDownloadPromise: Promise<UpdateDownloadResult> | null = null;
  private readonly activeDownloadProgressListeners = new Set<
    (progress: UpdateDownloadProgress) => void
  >();
  private installState: UpdateInstallState = "idle";
  private progress: UpdateDownloadProgress | null = null;
  private lastCheck: UpdateCheckResult | null = null;
  private lastDownload: UpdateDownloadResult | null = null;
  private lastProbe: SourceProbeReport | null = null;
  private lastError: string | null = null;
  private readonly progressLogs: UpdaterProgressLogEntry[] = [];
  private nextProgressLogSeq = 1;

  private readonly eventListeners = new Set<(event: AppUpdaterSseEventPayload) => void>();
  private autoCheckLifecycleEnabled = false;
  private autoCheckStarted = false;
  private autoCheckInitialTimer: ReturnType<typeof setTimeout> | undefined;
  private autoCheckIntervalTimer: ReturnType<typeof setInterval> | undefined;
  private nextAutoCheckAt: number | null = null;

  constructor(options: AppUpdaterOptions) {
    const currentVersion = (options.currentVersion ?? DEFAULT_APP_VERSION).trim();
    if (parseSemver(currentVersion) === null) {
      throw new Error(`Invalid AppUpdater currentVersion SemVer: "${currentVersion}".`);
    }

    this.currentVersion = currentVersion;
    this.dataDir = resolve(options.dataDir);
    this.portableMode = Boolean(options.portableMode);
    this.downloadsDir = resolve(options.downloadsDir ?? join(this.dataDir, "updates"));
    this.maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.sevenZipPathOverride = options.sevenZipPath;
    this.autoCheckInitialDelayMs = Math.max(
      0,
      options.autoCheckInitialDelayMs ?? DEFAULT_AUTO_CHECK_INITIAL_DELAY_MS,
    );
    this.autoCheckIntervalMs = Math.max(
      1_000,
      options.autoCheckIntervalMs ?? DEFAULT_AUTO_CHECK_INTERVAL_MS,
    );
    this.timers = options.timers ?? {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    };
    this.allowInsecureLoopbackForTesting = options.allowInsecureLoopbackForTesting === true;
    this.targetPlatform = options.platform ?? process.platform;
    this.targetArch = options.arch ?? process.arch;

    this.endpoints = {
      githubOwner: options.endpoints?.githubOwner ?? UPDATE_ENDPOINTS.githubOwner,
      githubRepo: options.endpoints?.githubRepo ?? UPDATE_ENDPOINTS.githubRepo,
      githubApiBase: normalizeBaseUrl(
        options.githubApiBase ?? options.endpoints?.githubApiBase ?? UPDATE_ENDPOINTS.githubApiBase,
      ),
      githubWebBase: normalizeBaseUrl(
        options.githubWebBase ?? options.endpoints?.githubWebBase ?? UPDATE_ENDPOINTS.githubWebBase,
      ),
      giteeOwner: options.endpoints?.giteeOwner ?? UPDATE_ENDPOINTS.giteeOwner,
      giteeRepo: options.endpoints?.giteeRepo ?? UPDATE_ENDPOINTS.giteeRepo,
      giteeApiBase: normalizeBaseUrl(
        options.giteeApiBase ?? options.endpoints?.giteeApiBase ?? UPDATE_ENDPOINTS.giteeApiBase,
      ),
      giteeWebBase: normalizeBaseUrl(
        options.giteeWebBase ?? options.endpoints?.giteeWebBase ?? UPDATE_ENDPOINTS.giteeWebBase,
      ),
    };

    const persisted = this.loadPersistedPolicy();
    const shouldMigrateLegacyPrereleaseDefault =
      persisted !== null &&
      (typeof persisted.policySchemaVersion !== "number" ||
        persisted.policySchemaVersion < UPDATE_POLICY_SCHEMA_VERSION);
    const migratedPersisted: UpdatePolicyPatch =
      persisted === null
        ? {}
        : shouldMigrateLegacyPrereleaseDefault
          ? {
              ...persisted,
              includePrerelease: false,
              policySchemaVersion: UPDATE_POLICY_SCHEMA_VERSION,
            }
          : persisted;
    this.policy = this.validatePolicy({
      ...DEFAULT_UPDATE_POLICY,
      ...migratedPersisted,
      ...(options.initialPolicy ?? {}),
      policySchemaVersion: UPDATE_POLICY_SCHEMA_VERSION,
    });
    if (
      shouldMigrateLegacyPrereleaseDefault &&
      options.initialPolicy?.includePrerelease === undefined
    ) {
      this.savePersistedPolicy(this.policy);
    }
  }

  getDownloadsDir(): string {
    return this.downloadsDir;
  }

  /**
   * Cleans `~/.prismux/updates/`:
   * - Deletes downloaded installers matching `<= currentVersion`
   * - Purges stale `.split-work-*` directories & `*.part` leftovers older than 24h
   * - Keeps at most 1 newer installer (`> currentVersion`) within a 512 MiB cap
   */
  async cleanupUpdateCache(
    options: UpdateCacheCleanupOptions = {},
  ): Promise<UpdateCacheCleanupResult> {
    const nowMs = options.nowMs ?? Date.now();
    const maxStaleTempAgeMs = Math.max(
      0,
      options.maxStaleTempAgeMs ?? DEFAULT_UPDATE_TEMP_MAX_AGE_MS,
    );
    const maxTotalBytes = Math.max(0, options.maxTotalBytes ?? DEFAULT_UPDATE_CACHE_MAX_BYTES);
    const maxNewerInstallers = Math.max(
      0,
      Math.floor(options.maxNewerInstallers ?? DEFAULT_MAX_RETAINED_NEWER_INSTALLERS),
    );

    const removedFiles: string[] = [];
    const keptFiles: string[] = [];
    const errors: string[] = [];
    let freedBytes = 0;

    if (this.downloading) {
      return {
        scannedDir: this.downloadsDir,
        removedFiles,
        freedBytes,
        keptFiles,
        errors,
      };
    }

    let entries: string[];
    try {
      entries = await readdirAsync(this.downloadsDir);
    } catch {
      return {
        scannedDir: this.downloadsDir,
        removedFiles,
        freedBytes,
        keptFiles,
        errors,
      };
    }

    interface CandidateArtifact {
      name: string;
      fullPath: string;
      version: string | null;
      size: number;
      mtimeMs: number;
    }
    const newerCandidates: CandidateArtifact[] = [];

    for (const name of entries) {
      const fullPath = join(this.downloadsDir, name);
      let st;
      try {
        st = await lstatAsync(fullPath);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        continue;
      }

      const isTempArtifact =
        name.startsWith(".split-work-") || name.toLowerCase().endsWith(".part");
      if (isTempArtifact) {
        if (nowMs - st.mtimeMs >= maxStaleTempAgeMs) {
          const bytes = st.isDirectory() ? await computePathSizeSafe(fullPath) : st.size;
          try {
            await rmAsync(fullPath, { recursive: true, force: true });
            removedFiles.push(name);
            freedBytes += bytes;
          } catch (err) {
            errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        } else {
          keptFiles.push(name);
        }
        continue;
      }

      if (!st.isFile() || !INSTALLER_ARTIFACT_EXT_RE.test(name)) {
        keptFiles.push(name);
        continue;
      }

      const parsedVer = extractInstallerVersionFromFilename(name);
      if (parsedVer !== null && compareSemver(parsedVer, this.currentVersion) <= 0) {
        try {
          await rmAsync(fullPath, { force: true });
          removedFiles.push(name);
          freedBytes += st.size;
          if (this.lastDownload && resolve(this.lastDownload.filePath) === resolve(fullPath)) {
            this.lastDownload = null;
          }
        } catch (err) {
          errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
        }
        continue;
      }

      newerCandidates.push({
        name,
        fullPath,
        version: parsedVer,
        size: st.size,
        mtimeMs: st.mtimeMs,
      });
    }

    // Sort newer installers: highest SemVer first, then newest mtimeMs descending.
    newerCandidates.sort((a, b) => {
      if (a.version !== null && b.version !== null) {
        const cmp = compareSemver(b.version, a.version);
        if (cmp !== 0) return cmp;
      } else if (a.version !== null) {
        return -1;
      } else if (b.version !== null) {
        return 1;
      }
      return b.mtimeMs - a.mtimeMs;
    });

    let retainedCount = 0;
    let retainedBytes = 0;
    for (const candidate of newerCandidates) {
      const fitsCount = retainedCount < maxNewerInstallers;
      const fitsSize = retainedBytes + candidate.size <= maxTotalBytes;
      if (fitsCount && fitsSize) {
        retainedCount += 1;
        retainedBytes += candidate.size;
        keptFiles.push(candidate.name);
      } else {
        try {
          await rmAsync(candidate.fullPath, { force: true });
          removedFiles.push(candidate.name);
          freedBytes += candidate.size;
          if (
            this.lastDownload &&
            resolve(this.lastDownload.filePath) === resolve(candidate.fullPath)
          ) {
            this.lastDownload = null;
          }
        } catch (err) {
          errors.push(`${candidate.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    return {
      scannedDir: this.downloadsDir,
      removedFiles,
      freedBytes,
      keptFiles,
      errors,
    };
  }

  resolve7zaPath(): string | null {
    return resolve7zaBinary(this.sevenZipPathOverride);
  }

  getProgressLogs(): UpdaterProgressLogEntry[] {
    return this.progressLogs.map((entry) => ({ ...entry }));
  }

  private appendProgressLog(
    level: UpdaterProgressLogLevel,
    stage: string,
    rawMessage: string,
    options: { emit?: boolean } = {},
  ): UpdaterProgressLogEntry | null {
    const cleaned = decodeProcessOutputSafely(rawMessage).replace(/\s+/g, " ").trim();
    if (cleaned.length === 0) {
      return null;
    }
    const now = Date.now();
    const prev = this.progressLogs[this.progressLogs.length - 1];
    if (
      prev !== undefined &&
      prev.stage === stage &&
      prev.message === cleaned &&
      now - prev.ts < 250
    ) {
      return prev;
    }
    const entry: UpdaterProgressLogEntry = {
      seq: this.nextProgressLogSeq++,
      ts: now,
      level,
      stage,
      message: cleaned,
    };
    this.progressLogs.push(entry);
    while (this.progressLogs.length > MAX_UPDATER_PROGRESS_LOGS) {
      this.progressLogs.shift();
    }
    if (options.emit === true) {
      this.emitEvent("status", undefined, entry);
    }
    return entry;
  }

  getStatus(): AppUpdaterStatusSnapshot {
    return {
      ok: true,
      currentVersion: this.currentVersion,
      portableMode: this.portableMode,
      policy: { ...this.policy },
      checking: this.checking,
      downloading: this.downloading,
      installState: this.installState,
      progress: this.progress ? { ...this.progress } : null,
      downloadedFilePath: this.lastDownload?.filePath ?? null,
      downloadedSha256: this.lastDownload?.sha256 ?? null,
      lastCheck: this.lastCheck,
      lastDownload: this.lastDownload,
      lastProbe: this.lastProbe,
      lastError: this.lastError,
      autoCheckEnabled: this.policy.autoCheckEnabled === true,
      nextAutoCheckAt: this.nextAutoCheckAt,
      logs: this.getProgressLogs(),
    };
  }

  subscribeEvents(listener: (event: AppUpdaterSseEventPayload) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private emitEvent(
    type: UpdaterSseEventType,
    error?: string | null,
    log?: UpdaterProgressLogEntry,
  ): void {
    if (this.eventListeners.size === 0) {
      return;
    }
    const status = this.getStatus();
    const payload: AppUpdaterSseEventPayload = {
      type,
      timestamp: Date.now(),
      installState: status.installState,
      progress: status.progress,
      downloadedFilePath: status.downloadedFilePath,
      downloadedSha256: status.downloadedSha256,
      portableMode: status.portableMode,
      ...(error !== undefined ? { error } : {}),
      ...(log !== undefined ? { log } : {}),
      status,
    };
    for (const listener of Array.from(this.eventListeners)) {
      try {
        listener(payload);
      } catch {
        // Isolate subscriber errors so one broken SSE client never stalls updater.
      }
    }
  }

  /**
   * Starts silent background update巡检: initial check 15s after start, then every 4h.
   * Respects `policy.autoCheckEnabled` and can be safely stopped via `stopAutoCheck()`.
   */
  startAutoCheck(): void {
    this.autoCheckLifecycleEnabled = true;
    this.stopAutoCheck();
    if (this.policy.autoCheckEnabled !== true) {
      return;
    }

    this.autoCheckStarted = true;
    const runSilentCheck = () => {
      if (this.checking || this.downloading) {
        return;
      }
      void this.checkForUpdates().catch(() => {
        // Background check failures are recorded on `lastError` without unhandled rejections.
      });
    };

    const schedulePeriodic = () => {
      this.nextAutoCheckAt = Date.now() + this.autoCheckIntervalMs;
      this.autoCheckIntervalTimer = this.timers.setInterval(() => {
        this.nextAutoCheckAt = Date.now() + this.autoCheckIntervalMs;
        runSilentCheck();
      }, this.autoCheckIntervalMs);
      unrefTimerHandle(this.autoCheckIntervalTimer);
    };

    this.nextAutoCheckAt = Date.now() + this.autoCheckInitialDelayMs;
    this.autoCheckInitialTimer = this.timers.setTimeout(() => {
      this.autoCheckInitialTimer = undefined;
      if (!this.autoCheckStarted) {
        return;
      }
      runSilentCheck();
      schedulePeriodic();
    }, this.autoCheckInitialDelayMs);
    unrefTimerHandle(this.autoCheckInitialTimer);
  }

  stopAutoCheck(): void {
    this.autoCheckStarted = false;
    this.nextAutoCheckAt = null;
    if (this.autoCheckInitialTimer !== undefined) {
      this.timers.clearTimeout(this.autoCheckInitialTimer);
      this.autoCheckInitialTimer = undefined;
    }
    if (this.autoCheckIntervalTimer !== undefined) {
      this.timers.clearInterval(this.autoCheckIntervalTimer);
      this.autoCheckIntervalTimer = undefined;
    }
  }

  dispose(): void {
    this.autoCheckLifecycleEnabled = false;
    this.stopAutoCheck();
    this.eventListeners.clear();
  }

  getPolicy(): UpdatePolicyConfig {
    return { ...this.policy };
  }

  setPolicy(patch: UpdatePolicyPatch): UpdatePolicyConfig {
    const merged: UpdatePolicyConfig = {
      ...this.policy,
      ...(patch.routePreference !== undefined ? { routePreference: patch.routePreference } : {}),
      ...(patch.includePrerelease !== undefined
        ? { includePrerelease: patch.includePrerelease }
        : {}),
      ...(patch.customGhProxyPrefix !== undefined
        ? { customGhProxyPrefix: patch.customGhProxyPrefix }
        : {}),
      ...(patch.pluginRegistryOverride !== undefined
        ? { pluginRegistryOverride: patch.pluginRegistryOverride }
        : {}),
      ...(patch.timeoutMs !== undefined ? { timeoutMs: patch.timeoutMs } : {}),
      ...(patch.autoCheckEnabled !== undefined ? { autoCheckEnabled: patch.autoCheckEnabled } : {}),
      ...(patch.pluginAutoUpgradeEnabled !== undefined
        ? { pluginAutoUpgradeEnabled: patch.pluginAutoUpgradeEnabled }
        : {}),
    };
    const validated = this.validatePolicy(merged);
    const shouldResumeAutoCheck = this.autoCheckLifecycleEnabled || this.autoCheckStarted;
    this.policy = validated;
    this.savePersistedPolicy(validated);

    if (validated.autoCheckEnabled !== true) {
      this.stopAutoCheck();
    } else if (
      shouldResumeAutoCheck &&
      this.autoCheckInitialTimer === undefined &&
      this.autoCheckIntervalTimer === undefined
    ) {
      this.startAutoCheck();
    }
    this.emitEvent("status");
    return { ...this.policy };
  }

  async probeSources(): Promise<SourceProbeReport> {
    this.appendProgressLog("info", "probe", "开始并发测速 GitHub / Gitee 双源线路…", {
      emit: true,
    });
    const timeoutMs = Math.min(this.policy.timeoutMs, 8_000);
    const githubApiUrl = `${this.endpoints.githubApiBase}/repos/${this.endpoints.githubOwner}/${this.endpoints.githubRepo}/releases?per_page=1`;
    const githubWebLatestUrl = `${this.endpoints.githubWebBase}/${this.endpoints.githubOwner}/${this.endpoints.githubRepo}/releases/latest`;
    const giteeApiUrl = `${this.endpoints.giteeApiBase}/repos/${this.endpoints.giteeOwner}/${this.endpoints.giteeRepo}/releases?page=1&per_page=1`;
    const giteeWebLatestUrl = `${this.endpoints.giteeWebBase}/${this.endpoints.giteeOwner}/${this.endpoints.giteeRepo}/releases/latest`;
    const giteeWebReleasesUrl = `${this.endpoints.giteeWebBase}/${this.endpoints.giteeOwner}/${this.endpoints.giteeRepo}/releases`;

    const probeGithub = async (): Promise<SourceEndpointProbe> => {
      const apiProbe = await this.probeSingleSource(
        "github",
        githubApiUrl,
        { accept: "application/vnd.github+json" },
        timeoutMs,
      );
      if (!apiProbe.reachable && (apiProbe.statusCode === 403 || apiProbe.statusCode === 429)) {
        const webProbe = await this.probeSingleSource(
          "github",
          githubWebLatestUrl,
          { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
          timeoutMs,
          "HEAD",
          false,
        );
        if (webProbe.reachable) {
          return webProbe;
        }
      }
      return apiProbe;
    };

    const probeGitee = async (): Promise<SourceEndpointProbe> => {
      const apiProbe = await this.probeSingleSource(
        "gitee",
        giteeApiUrl,
        { accept: "application/json" },
        timeoutMs,
      );
      if (!apiProbe.reachable && (apiProbe.statusCode === 403 || apiProbe.statusCode === 429)) {
        const latestProbe = await this.probeSingleSource(
          "gitee",
          giteeWebLatestUrl,
          { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
          timeoutMs,
          "HEAD",
          false,
        );
        if (latestProbe.reachable) {
          return latestProbe;
        }
        const webProbe = await this.probeSingleSource(
          "gitee",
          giteeWebReleasesUrl,
          { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
          timeoutMs,
          "HEAD",
          false,
        );
        if (webProbe.reachable) {
          return webProbe;
        }
      }
      return apiProbe;
    };

    const [githubProbe, giteeProbe] = await Promise.all([probeGithub(), probeGitee()]);

    const ghScore = computeWeightedSourceScore(githubProbe.latencyMs, githubProbe.throughputBps);
    const giteeScore = computeWeightedSourceScore(giteeProbe.latencyMs, giteeProbe.throughputBps);
    githubProbe.weightedScore = ghScore;
    giteeProbe.weightedScore = giteeScore;

    let recommendedSource: UpdateSourceId = "github";
    if (githubProbe.reachable && giteeProbe.reachable) {
      const bothHaveThroughput =
        typeof githubProbe.throughputBps === "number" &&
        githubProbe.throughputBps > 0 &&
        typeof giteeProbe.throughputBps === "number" &&
        giteeProbe.throughputBps > 0;
      if (bothHaveThroughput && ghScore !== null && giteeScore !== null) {
        recommendedSource = giteeScore > ghScore ? "gitee" : "github";
      } else {
        const ghLatency = githubProbe.latencyMs ?? Number.POSITIVE_INFINITY;
        const giteeLatency = giteeProbe.latencyMs ?? Number.POSITIVE_INFINITY;
        recommendedSource = giteeLatency < ghLatency ? "gitee" : "github";
      }
    } else if (giteeProbe.reachable && !githubProbe.reachable) {
      recommendedSource = "gitee";
    } else if (githubProbe.reachable && !giteeProbe.reachable) {
      recommendedSource = "github";
    }

    const report: SourceProbeReport = {
      probedAt: Date.now(),
      recommendedSource,
      recommendedRoute: recommendedSource === "gitee" ? "domestic" : "global",
      sources: [githubProbe, giteeProbe],
    };
    this.lastProbe = report;
    const ghDesc = githubProbe.reachable
      ? `${githubProbe.latencyMs ?? 0}ms${githubProbe.throughputBps ? ` · ${formatLogSpeed(githubProbe.throughputBps)}` : ""}`
      : `不可达 (${githubProbe.error ?? "network"})`;
    const giteeDesc = giteeProbe.reachable
      ? `${giteeProbe.latencyMs ?? 0}ms${giteeProbe.throughputBps ? ` · ${formatLogSpeed(giteeProbe.throughputBps)}` : ""}`
      : `不可达 (${giteeProbe.error ?? "network"})`;
    this.appendProgressLog(
      "success",
      "probe",
      `源站测速完成：GitHub [${ghDesc}] | Gitee [${giteeDesc}] -> 优先路线 ${recommendedSource === "gitee" ? "Gitee（国内）" : "GitHub（国际）"}`,
      { emit: true },
    );
    return report;
  }

  async checkForUpdates(options?: CheckForUpdatesOptions): Promise<UpdateCheckResult> {
    this.checking = true;
    const prevInstallState = this.installState;
    if (!this.downloading) {
      this.installState = "checking";
    }
    this.emitEvent("checking");

    try {
      const includePrerelease =
        options?.channel === "stable"
          ? false
          : options?.channel === "prerelease"
            ? true
            : this.policy.includePrerelease;

      let probeReport: SourceProbeReport | undefined;
      let candidateOrder: UpdateSourceId[];
      if (options?.sourceOverride !== undefined) {
        candidateOrder = [options.sourceOverride];
      } else if (this.policy.routePreference === "domestic") {
        candidateOrder = ["gitee", "github"];
      } else if (this.policy.routePreference === "global") {
        candidateOrder = ["github", "gitee"];
      } else {
        probeReport = await this.probeSources();
        candidateOrder =
          probeReport.recommendedSource === "gitee" ? ["gitee", "github"] : ["github", "gitee"];
      }

      const finalizeCheckResult = (result: UpdateCheckResult): UpdateCheckResult => {
        this.lastCheck = result;
        this.lastError = null;
        if (!this.downloading) {
          if (
            prevInstallState === "ready" &&
            this.lastDownload !== null &&
            result.latestVersion === this.lastDownload.version &&
            existsSync(this.lastDownload.filePath)
          ) {
            this.installState = "ready";
          } else {
            this.installState = result.hasUpdate ? "available" : "up-to-date";
          }
        }
        this.emitEvent(result.hasUpdate ? "available" : "up-to-date");
        void this.cleanupUpdateCache().catch(() => {
          // Non-fatal background cache pruning after update check.
        });
        return result;
      };

      const errors: Array<{ source: UpdateSourceId; message: string }> = [];
      let fallbackResultWithoutAsset: UpdateCheckResult | null = null;
      for (let i = 0; i < candidateOrder.length; i += 1) {
        const source = candidateOrder[i]!;
        try {
          const result = await this.checkSingleSource(
            source,
            includePrerelease,
            i > 0,
            probeReport,
            errors,
          );
          if (
            result.hasUpdate &&
            this.selectDownloadAsset(result) === null &&
            i < candidateOrder.length - 1
          ) {
            fallbackResultWithoutAsset ??= result;
            errors.push({
              source,
              message: `No matching Windows installer or portable asset available on ${source} for ${result.latestVersion}`,
            });
            continue;
          }
          return finalizeCheckResult(result);
        } catch (error) {
          errors.push({
            source,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (fallbackResultWithoutAsset !== null) {
        return finalizeCheckResult(fallbackResultWithoutAsset);
      }

      const summary = errors.map((item) => `${item.source}: ${item.message}`).join("; ");
      const errMessage = `Failed to check for updates from all sources (${summary}).`;
      this.lastError = errMessage;
      if (!this.downloading) {
        this.installState = "error";
      }
      this.emitEvent("error", errMessage);
      throw new Error(errMessage);
    } finally {
      this.checking = false;
    }
  }

  async downloadUpdate(options?: DownloadUpdateOptions): Promise<UpdateDownloadResult> {
    const progressListener = options?.onProgress;
    if (progressListener !== undefined) {
      this.activeDownloadProgressListeners.add(progressListener);
    }

    if (this.activeDownloadPromise !== null) {
      try {
        return await this.activeDownloadPromise;
      } finally {
        if (progressListener !== undefined) {
          this.activeDownloadProgressListeners.delete(progressListener);
        }
      }
    }

    const run = this.performDownloadUpdate(options).finally(() => {
      if (this.activeDownloadPromise === run) {
        this.activeDownloadPromise = null;
      }
      this.activeDownloadProgressListeners.clear();
    });
    this.activeDownloadPromise = run;
    try {
      return await run;
    } finally {
      if (progressListener !== undefined) {
        this.activeDownloadProgressListeners.delete(progressListener);
      }
    }
  }

  private notifyActiveDownloadProgress(progress: UpdateDownloadProgress): void {
    for (const listener of Array.from(this.activeDownloadProgressListeners)) {
      try {
        listener(progress);
      } catch {
        // Isolate subscriber exceptions so active download continues cleanly.
      }
    }
  }

  private async performDownloadUpdate(
    options?: DownloadUpdateOptions,
  ): Promise<UpdateDownloadResult> {
    this.downloading = true;
    this.installState = "downloading";
    this.lastError = null;
    try {
      let checkResult =
        options?.checkResult ??
        (options?.sourceOverride !== undefined &&
        this.lastCheck?.sourceUsed !== options.sourceOverride
          ? await this.checkForUpdates({ sourceOverride: options.sourceOverride })
          : (this.lastCheck ??
            (await this.checkForUpdates(
              options?.sourceOverride !== undefined
                ? { sourceOverride: options.sourceOverride }
                : undefined,
            ))));
      let primaryAsset = this.selectDownloadAsset(checkResult, options);
      let recoveredFromMissingPrimaryAsset = false;
      if (primaryAsset === null && options?.sourceOverride === undefined) {
        const altSource: UpdateSourceId = checkResult.sourceUsed === "gitee" ? "github" : "gitee";
        try {
          const altCheck = await this.checkForUpdates({
            sourceOverride: altSource,
          });
          const altAsset = this.selectDownloadAsset(altCheck, options);
          if (altCheck.hasUpdate && altAsset !== null) {
            checkResult = altCheck;
            primaryAsset = altAsset;
            recoveredFromMissingPrimaryAsset = true;
          }
        } catch {
          // Keep original error below when alternate source is unreachable.
        }
      }
      if (primaryAsset === null) {
        throw new Error(
          `No matching Windows installer or portable asset available for update check (current ${this.currentVersion}).`,
        );
      }

      const expectedSha = this.requireValidSha256(
        primaryAsset.expectedSha256 ?? primaryAsset.sha256,
        primaryAsset.expectedExeName ?? primaryAsset.name,
      );
      const targetAssetName =
        primaryAsset.kind === "split-7z-exe"
          ? (primaryAsset.expectedExeName ?? primaryAsset.name)
          : primaryAsset.name;
      const safeName = sanitizeAssetFileName(targetAssetName);
      const destDir = resolve(options?.destDir ?? this.downloadsDir);
      mkdirSync(destDir, { recursive: true });
      const targetPath = join(destDir, safeName);
      const partPath = `${targetPath}.part`;

      const maxRetries = options?.maxRetries ?? this.maxRetries;
      const retryDelaysMs = options?.retryDelaysMs ?? this.retryDelaysMs;

      let activeSource: UpdateSourceId = primaryAsset.source;
      let usedFallbackSource = recoveredFromMissingPrimaryAsset;
      let activeAsset = primaryAsset;
      let activeSha = expectedSha;

      let lastSseEmitAt = 0;
      let lastSseStage: UpdateDownloadProgress["stage"] | null = null;
      let lastSsePart: number | undefined = undefined;
      let lastSsePercent: number | null = null;
      let lastSseBytes = -1;

      const resetProgressThrottle = () => {
        lastSseEmitAt = 0;
        lastSseStage = null;
        lastSsePart = undefined;
        lastSsePercent = null;
        lastSseBytes = -1;
      };

      const emitProgress = (prog: UpdateDownloadProgress) => {
        this.progress = prog;
        let sseType: UpdaterSseEventType;
        let sseError: string | null | undefined;
        if (prog.stage === "extracting") {
          this.installState = "extracting";
          sseType = "extracting";
        } else if (prog.stage === "verifying") {
          this.installState = "verifying";
          sseType = "verifying";
        } else if (prog.stage === "ready") {
          this.installState = "ready";
          sseType = "ready";
        } else if (prog.stage === "error") {
          this.installState = "error";
          sseType = "error";
          sseError = prog.message ?? null;
        } else {
          this.installState = "downloading";
          sseType = "progress";
        }

        const now = prog.updatedAt > 0 ? prog.updatedAt : Date.now();
        const isTerminalOrDiscrete =
          prog.stage === "ready" ||
          prog.stage === "error" ||
          (prog.stage === "extracting" &&
            (lastSseStage !== "extracting" || lastSsePercent !== prog.percent));
        const stageChanged = prog.stage !== lastSseStage;
        const partChanged = prog.currentPart !== lastSsePart;

        if (stageChanged || partChanged || prog.stage === "error") {
          const level: UpdaterProgressLogLevel =
            prog.stage === "error" ? "error" : prog.stage === "ready" ? "success" : "info";
          const detail =
            prog.message ??
            (prog.stage === "downloading"
              ? `正在从 ${prog.source === "gitee" ? "Gitee" : "GitHub"} 下载…`
              : prog.stage);
          this.appendProgressLog(level, prog.stage, detail);
        }
        const hitPercentMilestone =
          prog.percent !== null &&
          prog.percent !== lastSsePercent &&
          (prog.percent >= 100 ||
            (prog.stage === "downloading" && prog.percent >= DOWNLOAD_PROGRESS_MAX_PERCENT) ||
            (prog.stage === "downloading" &&
              typeof prog.currentPart === "number" &&
              typeof prog.totalParts === "number" &&
              prog.totalParts > 1 &&
              prog.percent >=
                roundPercent1(
                  (prog.currentPart / prog.totalParts) * DOWNLOAD_PROGRESS_MAX_PERCENT,
                  0,
                  DOWNLOAD_PROGRESS_MAX_PERCENT,
                )) ||
            (prog.stage === "verifying" && prog.percent >= VERIFY_MAX_PERCENT));
        const hitEndOfBytes =
          prog.totalBytes !== null &&
          prog.totalBytes > 0 &&
          prog.bytesDownloaded >= prog.totalBytes &&
          prog.bytesDownloaded !== lastSseBytes;
        const hitPercentDelta =
          prog.percent !== null &&
          (lastSsePercent === null ||
            Math.abs(prog.percent - lastSsePercent) >= PROGRESS_SSE_MIN_PERCENT_DELTA);
        const hitTimeInterval =
          now - lastSseEmitAt >= PROGRESS_SSE_THROTTLE_MS &&
          (prog.bytesDownloaded !== lastSseBytes || prog.percent !== lastSsePercent);

        const shouldEmitSse =
          isTerminalOrDiscrete ||
          stageChanged ||
          partChanged ||
          hitPercentMilestone ||
          hitEndOfBytes ||
          hitPercentDelta ||
          hitTimeInterval;

        if (shouldEmitSse) {
          lastSseEmitAt = now;
          lastSseStage = prog.stage;
          lastSsePart = prog.currentPart;
          lastSsePercent = prog.percent;
          lastSseBytes = prog.bytesDownloaded;
          this.emitEvent(sseType, sseError);
        }

        this.notifyActiveDownloadProgress(prog);
      };

      const emitInitialHandshakeProgress = (asset: UpdateAssetInfo) => {
        const splitParts = asset.kind === "split-7z-exe" ? (asset.parts ?? []) : [];
        const initialTotalBytes = asset.totalBytes ?? asset.sizeBytes ?? null;
        emitProgress({
          stage: "downloading",
          phase: "downloading",
          bytesDownloaded: 0,
          totalBytes: initialTotalBytes,
          percent: 0,
          source: asset.source,
          ...(splitParts.length > 0
            ? {
                currentPart: 1,
                totalParts: splitParts.length,
                partName: splitParts[0]?.name,
              }
            : { partName: asset.name }),
          message: `正在连接 ${asset.source === "gitee" ? "Gitee" : "GitHub"} 下载源...`,
          updatedAt: Date.now(),
        });
      };

      emitInitialHandshakeProgress(activeAsset);

      try {
        const result = await this.executeAssetDownload({
          asset: activeAsset,
          expectedSha256: activeSha,
          version: checkResult.latestVersion ?? this.currentVersion,
          destDir,
          targetPath,
          partPath,
          usedFallbackSource,
          maxRetries,
          retryDelaysMs,
          onProgress: emitProgress,
        });
        this.downloading = false;
        this.lastDownload = result;
        this.lastError = null;
        this.installState = "ready";
        this.appendProgressLog(
          "success",
          "ready",
          `SHA-256 完整性强校验通过（${result.sha256.slice(0, 16)}…），已就绪：${result.filePath}`,
        );
        const readyProgress: UpdateDownloadProgress = {
          stage: "ready",
          phase: "ready",
          bytesDownloaded: result.bytesDownloaded,
          totalBytes: result.totalBytes ?? result.bytesDownloaded,
          percent: 100,
          source: result.sourceUsed,
          message: `校验完成，已就绪：${result.assetName}`,
          updatedAt: Date.now(),
        };
        this.progress = readyProgress;
        this.emitEvent("ready");
        this.notifyActiveDownloadProgress(readyProgress);
        return result;
      } catch (primaryError) {
        if (primaryError instanceof UpdateIntegrityError) {
          this.progress = {
            stage: "error",
            phase: "error",
            bytesDownloaded: this.progress?.bytesDownloaded ?? 0,
            totalBytes: this.progress?.totalBytes ?? null,
            percent: this.progress?.percent ?? null,
            source: activeSource,
            message: primaryError.message,
            updatedAt: Date.now(),
          };
          throw primaryError;
        }

        // Remove potentially partial bytes from primary source before switching mirrors.
        rmSync(partPath, { force: true });

        const fallbackSource: UpdateSourceId = activeSource === "github" ? "gitee" : "github";
        const fallbackIncludePrerelease =
          checkResult.channel === "stable"
            ? false
            : checkResult.channel === "prerelease"
              ? true
              : this.policy.includePrerelease;
        let fallbackCheck: UpdateCheckResult;
        try {
          fallbackCheck = await this.checkSingleSource(
            fallbackSource,
            fallbackIncludePrerelease,
            true,
            undefined,
            [
              {
                source: activeSource,
                message:
                  primaryError instanceof Error ? primaryError.message : String(primaryError),
              },
            ],
          );
        } catch (fallbackCheckError) {
          const combined = `Primary source ${activeSource} failed (${primaryError instanceof Error ? primaryError.message : String(primaryError)}); fallback source ${fallbackSource} check failed (${fallbackCheckError instanceof Error ? fallbackCheckError.message : String(fallbackCheckError)}).`;
          throw new Error(combined);
        }

        const fallbackAsset =
          fallbackCheck.assets.find((item) => item.name === targetAssetName) ??
          fallbackCheck.assets.find((item) => item.expectedExeName === targetAssetName) ??
          fallbackCheck.assets.find((item) => item.kind === primaryAsset.kind) ??
          fallbackCheck.assets.find(
            (item) =>
              (primaryAsset.kind === "setup-exe" && item.kind === "split-7z-exe") ||
              (primaryAsset.kind === "split-7z-exe" && item.kind === "setup-exe"),
          ) ??
          fallbackCheck.recommendedAsset;

        if (fallbackAsset === null || fallbackAsset === undefined) {
          const msg = `Primary source ${activeSource} failed (${primaryError instanceof Error ? primaryError.message : String(primaryError)}); fallback source ${fallbackSource} had no matching asset for "${targetAssetName}".`;
          throw new Error(msg);
        }

        const fallbackSha = this.requireValidSha256(
          fallbackAsset.expectedSha256 ?? fallbackAsset.sha256,
          fallbackAsset.expectedExeName ?? fallbackAsset.name,
        );
        const fallbackTargetName =
          fallbackAsset.kind === "split-7z-exe"
            ? (fallbackAsset.expectedExeName ?? fallbackAsset.name)
            : fallbackAsset.name;
        if (
          fallbackCheck.latestVersion === checkResult.latestVersion &&
          fallbackTargetName === targetAssetName &&
          fallbackSha !== expectedSha
        ) {
          const msg = `Fallback source ${fallbackSource} SHA-256 for "${fallbackTargetName}" disagrees with primary ${activeSource}.`;
          throw new Error(msg);
        }

        activeSource = fallbackSource;
        usedFallbackSource = true;
        activeAsset = fallbackAsset;
        activeSha = fallbackSha;

        const fallbackSafeName = sanitizeAssetFileName(fallbackTargetName);
        const fallbackTargetPath = join(destDir, fallbackSafeName);
        const fallbackPartPath = `${fallbackTargetPath}.part`;

        resetProgressThrottle();
        emitProgress({
          stage: "downloading",
          phase: "downloading",
          bytesDownloaded: 0,
          totalBytes: activeAsset.totalBytes ?? activeAsset.sizeBytes ?? null,
          percent: 0,
          source: activeAsset.source,
          partName: activeAsset.name,
          message: `主源 ${fallbackSource === "gitee" ? "GitHub" : "Gitee"} 连接多次中断，正在切换至备用源 ${fallbackSource === "gitee" ? "Gitee" : "GitHub"}...`,
          updatedAt: Date.now(),
        });

        const fallbackResult = await this.executeAssetDownload({
          asset: activeAsset,
          expectedSha256: activeSha,
          version: fallbackCheck.latestVersion ?? checkResult.latestVersion ?? this.currentVersion,
          destDir,
          targetPath: fallbackTargetPath,
          partPath: fallbackPartPath,
          usedFallbackSource,
          maxRetries,
          retryDelaysMs,
          onProgress: emitProgress,
        });
        this.downloading = false;
        this.lastDownload = fallbackResult;
        this.lastError = null;
        this.installState = "ready";
        this.appendProgressLog(
          "success",
          "ready",
          `备用源下载与 SHA-256 校验通过（${fallbackResult.sha256.slice(0, 16)}…），已就绪：${fallbackResult.filePath}`,
        );
        const readyProgress: UpdateDownloadProgress = {
          stage: "ready",
          phase: "ready",
          bytesDownloaded: fallbackResult.bytesDownloaded,
          totalBytes: fallbackResult.totalBytes ?? fallbackResult.bytesDownloaded,
          percent: 100,
          source: fallbackResult.sourceUsed,
          message: `校验完成，已就绪：${fallbackResult.assetName}`,
          updatedAt: Date.now(),
        };
        this.progress = readyProgress;
        this.emitEvent("ready");
        this.notifyActiveDownloadProgress(readyProgress);
        return fallbackResult;
      }
    } catch (err) {
      this.downloading = false;
      this.installState = "error";
      this.lastError = err instanceof Error ? err.message : String(err);
      this.appendProgressLog("error", "error", this.lastError);
      this.emitEvent("error", this.lastError);
      throw err;
    } finally {
      this.downloading = false;
    }
  }

  private async executeAssetDownload(params: {
    asset: UpdateAssetInfo;
    expectedSha256: string;
    version: string;
    destDir: string;
    targetPath: string;
    partPath: string;
    usedFallbackSource: boolean;
    maxRetries: number;
    retryDelaysMs: number[];
    onProgress: (progress: UpdateDownloadProgress) => void;
  }): Promise<UpdateDownloadResult> {
    if (params.asset.kind === "split-7z-exe") {
      return this.downloadAndExtractSplit7zAsset(params);
    }
    return this.downloadAndVerifySingleAsset(params);
  }

  private validatePolicy(raw: UpdatePolicyConfig): UpdatePolicyConfig {
    if (!(NETWORK_ROUTE_PREFERENCES as readonly string[]).includes(raw.routePreference)) {
      throw new Error(
        `Invalid routePreference "${String(raw.routePreference)}": expected one of ${NETWORK_ROUTE_PREFERENCES.join(", ")}.`,
      );
    }
    if (typeof raw.includePrerelease !== "boolean") {
      throw new Error("includePrerelease must be a boolean.");
    }
    if (typeof raw.customGhProxyPrefix !== "string") {
      throw new Error("customGhProxyPrefix must be a string.");
    }
    const cleanPrefix = raw.customGhProxyPrefix.trim();
    if (cleanPrefix.length > 0) {
      let parsedProxy: URL;
      try {
        parsedProxy = new URL(cleanPrefix);
      } catch {
        throw new Error(`customGhProxyPrefix must be a valid https:// URL, got "${cleanPrefix}".`);
      }
      const isLoopback = isLoopbackHostname(parsedProxy.hostname);
      if (
        parsedProxy.protocol !== "https:" &&
        !(this.allowInsecureLoopbackForTesting && parsedProxy.protocol === "http:" && isLoopback)
      ) {
        throw new Error(`customGhProxyPrefix must start with https://, got "${cleanPrefix}".`);
      }
    }
    if (
      raw.pluginRegistryOverride !== "auto" &&
      !(PLUGIN_REGISTRY_IDS as readonly string[]).includes(raw.pluginRegistryOverride)
    ) {
      throw new Error(`Invalid pluginRegistryOverride "${String(raw.pluginRegistryOverride)}".`);
    }
    if (
      typeof raw.timeoutMs !== "number" ||
      !Number.isFinite(raw.timeoutMs) ||
      raw.timeoutMs < 100 ||
      raw.timeoutMs > 300_000
    ) {
      throw new Error("timeoutMs must be a finite number between 100 and 300000.");
    }
    const autoCheckEnabled =
      raw.autoCheckEnabled === undefined
        ? Boolean(DEFAULT_UPDATE_POLICY.autoCheckEnabled)
        : Boolean(raw.autoCheckEnabled);
    const pluginAutoUpgradeEnabled =
      raw.pluginAutoUpgradeEnabled === undefined
        ? DEFAULT_UPDATE_POLICY.pluginAutoUpgradeEnabled !== false
        : Boolean(raw.pluginAutoUpgradeEnabled);

    return {
      routePreference: raw.routePreference as NetworkRoutePreference,
      includePrerelease: raw.includePrerelease,
      customGhProxyPrefix: cleanPrefix,
      pluginRegistryOverride: raw.pluginRegistryOverride,
      timeoutMs: Math.round(raw.timeoutMs),
      autoCheckEnabled,
      pluginAutoUpgradeEnabled,
      policySchemaVersion: UPDATE_POLICY_SCHEMA_VERSION,
    };
  }

  private getHttpSecurityOptions(): UpdaterHttpSecurityOptions {
    const extraAllowedHosts = new Set<string>();
    const registerHost = (rawUrl: string | undefined): void => {
      if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
        return;
      }
      try {
        const parsed = new URL(rawUrl.trim());
        const host = parsed.hostname.toLowerCase();
        if (
          parsed.protocol === "https:" ||
          (this.allowInsecureLoopbackForTesting &&
            parsed.protocol === "http:" &&
            isLoopbackHostname(host))
        ) {
          extraAllowedHosts.add(host);
        }
      } catch {
        // Invalid URLs are rejected when validating request URLs
      }
    };

    registerHost(this.policy.customGhProxyPrefix);
    registerHost(this.endpoints.githubApiBase);
    registerHost(this.endpoints.githubWebBase);
    registerHost(this.endpoints.giteeApiBase);
    registerHost(this.endpoints.giteeWebBase);

    return {
      extraAllowedHosts,
      allowInsecureLoopbackForTesting: this.allowInsecureLoopbackForTesting,
    };
  }

  private loadPersistedPolicy(): UpdatePolicyPatch | null {
    const filePath = join(this.dataDir, POLICY_FILENAME);
    if (!existsSync(filePath)) {
      return null;
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      return isRecord(parsed) ? (parsed as UpdatePolicyPatch) : null;
    } catch {
      return null;
    }
  }

  private savePersistedPolicy(policy: UpdatePolicyConfig): void {
    try {
      mkdirSync(this.dataDir, { recursive: true });
      writeFileSync(
        join(this.dataDir, POLICY_FILENAME),
        `${JSON.stringify(policy, null, 2)}\n`,
        "utf8",
      );
    } catch {
      // Best-effort policy persistence
    }
  }

  private extractSampleAssetUrlFromReleaseBody(
    bodyText: string,
    source: UpdateSourceId,
  ): string | null {
    const trimmed = bodyText.trim();
    if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) {
      return null;
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const rel of list) {
        if (!isRecord(rel) || !Array.isArray(rel.assets)) continue;
        let fallbackUrl: string | null = null;
        for (const rawAsset of rel.assets) {
          if (!isRecord(rawAsset)) continue;
          const rawUrl =
            typeof rawAsset.browser_download_url === "string"
              ? rawAsset.browser_download_url.trim()
              : "";
          const name = typeof rawAsset.name === "string" ? rawAsset.name.toLowerCase() : "";
          if (!rawUrl) continue;
          if (name.endsWith(".exe") || SPLIT_7Z_EXE_RE.test(name)) {
            return this.resolveSourceUrl(rawUrl, source);
          }
          if (!fallbackUrl && !name.endsWith(".txt") && !name.endsWith(".json")) {
            fallbackUrl = this.resolveSourceUrl(rawUrl, source);
          }
        }
        if (fallbackUrl) return fallbackUrl;
      }
    } catch {
      // Non-JSON body
    }
    return null;
  }

  private async probeAssetThroughputBps(
    sampleUrl: string,
    source: UpdateSourceId,
    timeoutMs: number,
  ): Promise<number | null> {
    const budgetMs = Math.min(timeoutMs, THROUGHPUT_PROBE_TIMEOUT_MS);
    try {
      const reqHeaders: Record<string, string> =
        source === "github" ? { range: `bytes=0-${THROUGHPUT_PROBE_MAX_BYTES - 1}` } : {};
      const response = await openHttpWithRedirects(
        sampleUrl,
        reqHeaders,
        budgetMs,
        this.maxRedirects,
        "GET",
        true,
        this.getHttpSecurityOptions(),
      );
      if (response.statusCode !== 200 && response.statusCode !== 206) {
        response.stream.resume();
        return null;
      }
      const startedAt = performance.now();
      let received = 0;
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        timer = this.timers.setTimeout(() => {
          response.stream.destroy();
        }, budgetMs);
        for await (const chunk of response.stream) {
          const len = Buffer.isBuffer(chunk) ? chunk.length : (chunk as Uint8Array).byteLength;
          received += len;
          if (received >= THROUGHPUT_PROBE_MAX_BYTES) {
            response.stream.destroy();
            break;
          }
        }
      } catch {
        // Intentional stream abort once sample cap or budget expires
      } finally {
        if (timer !== null) {
          this.timers.clearTimeout(timer);
        }
      }
      const elapsedSec = Math.max(0.005, (performance.now() - startedAt) / 1000);
      if (received < THROUGHPUT_PROBE_MIN_BYTES) {
        return null;
      }
      return Math.round(received / elapsedSec);
    } catch {
      return null;
    }
  }

  private async probeSingleSource(
    source: UpdateSourceId,
    url: string,
    headers: Record<string, string>,
    timeoutMs: number,
    method: "GET" | "HEAD" = "GET",
    followRedirects = true,
  ): Promise<SourceEndpointProbe> {
    const startedAt = performance.now();
    try {
      const response = await openHttpWithRedirects(
        url,
        headers,
        timeoutMs,
        this.maxRedirects,
        method,
        followRedirects,
        this.getHttpSecurityOptions(),
      );
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      const reachable = response.statusCode >= 200 && response.statusCode < 400;

      let throughputBps: number | null = null;
      if (reachable && method === "GET") {
        let bodyChunks: Buffer[] = [];
        let bodyBytes = 0;
        const maxBodyBytes = 256 * 1024;
        try {
          for await (const chunk of response.stream) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            if (bodyBytes + buf.length <= maxBodyBytes) {
              bodyChunks.push(buf);
              bodyBytes += buf.length;
            } else {
              response.stream.destroy();
              break;
            }
          }
        } catch {
          // Ignore body truncation
        }
        const bodyText = Buffer.concat(bodyChunks).toString("utf8");
        const sampleAssetUrl = this.extractSampleAssetUrlFromReleaseBody(bodyText, source);
        if (sampleAssetUrl !== null) {
          throughputBps = await this.probeAssetThroughputBps(sampleAssetUrl, source, timeoutMs);
        }
      } else {
        response.stream.resume();
      }

      return {
        source,
        url,
        reachable,
        statusCode: response.statusCode,
        latencyMs,
        throughputBps,
        ...(reachable ? {} : { error: `HTTP ${response.statusCode}` }),
      };
    } catch (error) {
      return {
        source,
        url,
        reachable: false,
        statusCode: null,
        latencyMs: null,
        throughputBps: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async checkSingleSource(
    source: UpdateSourceId,
    includePrerelease: boolean,
    usedFallbackSource: boolean,
    probeReport: SourceProbeReport | undefined,
    priorErrors: Array<{ source: UpdateSourceId; message: string }>,
  ): Promise<UpdateCheckResult> {
    const releasesUrl =
      source === "github"
        ? `${this.endpoints.githubApiBase}/repos/${this.endpoints.githubOwner}/${this.endpoints.githubRepo}/releases?per_page=20`
        : `${this.endpoints.giteeApiBase}/repos/${this.endpoints.giteeOwner}/${this.endpoints.giteeRepo}/releases?page=1&per_page=20&direction=desc`;

    const headers: Record<string, string> =
      source === "github"
        ? { accept: "application/vnd.github+json" }
        : { accept: "application/json" };

    let parsedJson: unknown;
    let usedGiteeWebFallback = false;
    this.appendProgressLog(
      "info",
      "check",
      `正在从 ${source === "gitee" ? "Gitee" : "GitHub"} 检查新版本（通道：${includePrerelease ? "先行版" : "正式版"}）…`,
      { emit: true },
    );
    try {
      const rawText = await fetchText(
        releasesUrl,
        headers,
        this.policy.timeoutMs,
        this.maxRedirects,
        8 * 1024 * 1024,
        this.getHttpSecurityOptions(),
      );
      parsedJson = JSON.parse(rawText) as unknown;
    } catch (error) {
      if (
        source === "gitee" &&
        error instanceof UpdateHttpError &&
        (error.statusCode === 403 || error.statusCode === 429)
      ) {
        usedGiteeWebFallback = true;
        this.appendProgressLog(
          "warn",
          "check",
          `Gitee API 返回 HTTP ${error.statusCode}，切换至无令牌 Web Releases HTML 回退解析…`,
          { emit: true },
        );
        const giteeWebUrl = `${this.endpoints.giteeWebBase}/${this.endpoints.giteeOwner}/${this.endpoints.giteeRepo}/releases`;
        const html = await fetchText(
          giteeWebUrl,
          { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
          this.policy.timeoutMs,
          this.maxRedirects,
          8 * 1024 * 1024,
          this.getHttpSecurityOptions(),
        );
        parsedJson = parseGiteeWebReleasesHtml(
          html,
          this.endpoints.giteeWebBase,
          this.endpoints.giteeOwner,
          this.endpoints.giteeRepo,
        );
      } else if (
        source === "github" &&
        error instanceof UpdateHttpError &&
        (error.statusCode === 403 || error.statusCode === 429)
      ) {
        this.appendProgressLog(
          "warn",
          "check",
          `GitHub API 触发匿名限流 (HTTP ${error.statusCode})，自动切换至无令牌 Web/Atom 回退通道…`,
          { emit: true },
        );
        parsedJson = await this.fetchGitHubWebReleasesFallback(includePrerelease);
      } else {
        throw error;
      }
    }
    if (!Array.isArray(parsedJson)) {
      throw new Error(`Expected JSON array of releases from ${source}.`);
    }

    const candidates: ParsedReleaseCandidate[] = [];
    for (const item of parsedJson) {
      if (!isRecord(item)) {
        continue;
      }
      const raw = item as RawReleaseRecord;
      if (raw.draft === true) {
        continue;
      }
      if (typeof raw.tag_name !== "string" || raw.tag_name.trim().length === 0) {
        continue;
      }
      const tagName = raw.tag_name.trim();
      const version = normalizeTagToVersion(tagName);
      const parsedSemver = parseSemver(version);
      if (parsedSemver === null) {
        continue;
      }
      const prerelease = raw.prerelease === true || parsedSemver.prerelease.length > 0;
      if (!includePrerelease && prerelease) {
        continue;
      }

      const rawAssetsList = Array.isArray(raw.assets) ? raw.assets : [];
      const rawAssets: ParsedReleaseCandidate["rawAssets"] = [];
      for (const rawAsset of rawAssetsList) {
        if (!isRecord(rawAsset)) {
          continue;
        }
        const typedAsset = rawAsset as RawReleaseAsset;
        if (
          typeof typedAsset.browser_download_url !== "string" ||
          typedAsset.browser_download_url.trim().length === 0
        ) {
          continue;
        }
        const downloadUrl = typedAsset.browser_download_url.trim();
        const name = extractAssetName(typedAsset, downloadUrl);
        if (name.length === 0) {
          continue;
        }
        const sizeBytes =
          typeof typedAsset.size === "number" && Number.isFinite(typedAsset.size)
            ? typedAsset.size
            : null;
        rawAssets.push({ name, downloadUrl, sizeBytes });
      }

      const fallbackHtmlUrl =
        source === "github"
          ? `${this.endpoints.githubWebBase}/${this.endpoints.githubOwner}/${this.endpoints.githubRepo}/releases/tag/${encodeURIComponent(tagName)}`
          : `${this.endpoints.giteeWebBase}/${this.endpoints.giteeOwner}/${this.endpoints.giteeRepo}/releases/tag/${encodeURIComponent(tagName)}`;

      candidates.push({
        version,
        tagName,
        prerelease,
        releaseName:
          typeof raw.name === "string" && raw.name.trim().length > 0 ? raw.name.trim() : tagName,
        releaseNotes: normalizeReleaseNotesBody(raw.body),
        publishedAt:
          typeof raw.published_at === "string" && raw.published_at.trim().length > 0
            ? raw.published_at.trim()
            : typeof raw.created_at === "string" && raw.created_at.trim().length > 0
              ? raw.created_at.trim()
              : null,
        htmlUrl:
          typeof raw.html_url === "string" && raw.html_url.trim().length > 0
            ? raw.html_url.trim()
            : fallbackHtmlUrl,
        rawAssets,
      });
    }

    candidates.sort((a, b) => compareSemver(b.version, a.version));
    const best = candidates[0];
    if (best === undefined) {
      return {
        checkedAt: Date.now(),
        currentVersion: this.currentVersion,
        hasUpdate: false,
        latestVersion: null,
        tagName: null,
        channel: null,
        prerelease: false,
        releaseName: null,
        releaseNotes: null,
        publishedAt: null,
        htmlUrl: null,
        sourceUsed: source,
        usedFallbackSource,
        recommendedAsset: null,
        assets: [],
        ...(probeReport !== undefined ? { probeReport } : {}),
        ...(priorErrors.length > 0 ? { errors: [...priorErrors] } : {}),
      };
    }

    // If Gitee index HTML omitted inline release body for the selected tag,
    // attempt a single best-effort fetch of its dedicated tag page.
    let resolvedReleaseNotes = best.releaseNotes;
    if (usedGiteeWebFallback && resolvedReleaseNotes === null && best.htmlUrl !== null) {
      try {
        const tagHtml = await fetchText(
          best.htmlUrl,
          { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
          Math.min(this.policy.timeoutMs, 8_000),
          this.maxRedirects,
          8 * 1024 * 1024,
          this.getHttpSecurityOptions(),
        );
        resolvedReleaseNotes = extractGiteeReleaseBodyFromHtml(tagHtml);
      } catch {
        // Best-effort only: never fail update check if tag detail page is unreachable.
      }
    }

    const hasUpdate = compareSemver(best.version, this.currentVersion) > 0;
    const assets = hasUpdate ? await this.resolveReleaseAssetsWithSha256(best, source) : [];
    const recommendedAsset = this.pickRecommendedAsset(assets);

    return {
      checkedAt: Date.now(),
      currentVersion: this.currentVersion,
      hasUpdate,
      latestVersion: best.version,
      tagName: best.tagName,
      channel: best.prerelease ? "prerelease" : "stable",
      prerelease: best.prerelease,
      releaseName: best.releaseName,
      releaseNotes: resolvedReleaseNotes,
      publishedAt: best.publishedAt,
      htmlUrl: best.htmlUrl,
      sourceUsed: source,
      usedFallbackSource,
      recommendedAsset,
      assets,
      ...(probeReport !== undefined ? { probeReport } : {}),
      ...(priorErrors.length > 0 ? { errors: [...priorErrors] } : {}),
    };
  }

  private async fetchGitHubWebReleasesFallback(
    includePrerelease: boolean,
  ): Promise<GitHubWebParsedRelease[]> {
    const webBase = this.endpoints.githubWebBase;
    const owner = this.endpoints.githubOwner;
    const repo = this.endpoints.githubRepo;
    const security = this.getHttpSecurityOptions();
    const htmlHeaders = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
    const atomHeaders = { accept: "application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.8" };

    let releasesHtml: string | null = null;
    let atomXml: string | null = null;
    let baseParsed: GitHubWebParsedRelease[] = [];

    const releasesPageUrl = `${webBase}/${owner}/${repo}/releases`;
    try {
      releasesHtml = await fetchText(
        releasesPageUrl,
        htmlHeaders,
        this.policy.timeoutMs,
        this.maxRedirects,
        8 * 1024 * 1024,
        security,
      );
      baseParsed = parseGitHubWebReleasesHtml(releasesHtml, webBase, owner, repo);
    } catch (htmlError) {
      const msg = htmlError instanceof Error ? htmlError.message : String(htmlError);
      this.appendProgressLog(
        "warn",
        "check",
        `GitHub Web Releases 页面获取受限 (${msg})，尝试 Atom Feed 回退…`,
        { emit: true },
      );
    }

    if (baseParsed.length === 0) {
      const atomUrl = `${webBase}/${owner}/${repo}/releases.atom`;
      atomXml = await fetchText(
        atomUrl,
        atomHeaders,
        this.policy.timeoutMs,
        this.maxRedirects,
        4 * 1024 * 1024,
        security,
      );
      baseParsed = parseGitHubReleasesAtomXml(atomXml, webBase, owner, repo);
    }

    if (baseParsed.length === 0) {
      return [];
    }

    // 筛选符合通道策略且 SemVer 最新的最多 4 个候选 tag 并发补拉 expanded_assets/<tag>
    const matchingTags = baseParsed
      .filter((rel) => includePrerelease || !rel.prerelease)
      .sort((a, b) =>
        compareSemver(normalizeTagToVersion(b.tag_name), normalizeTagToVersion(a.tag_name)),
      )
      .slice(0, 4)
      .map((rel) => rel.tag_name);

    const expandedAssetsByTag = new Map<string, string>();
    await Promise.all(
      matchingTags.map(async (tagName) => {
        const expandedUrl = `${webBase}/${owner}/${repo}/releases/expanded_assets/${encodeURIComponent(tagName)}`;
        try {
          const fragmentHtml = await fetchText(
            expandedUrl,
            htmlHeaders,
            Math.min(this.policy.timeoutMs, 10_000),
            this.maxRedirects,
            4 * 1024 * 1024,
            security,
          );
          expandedAssetsByTag.set(tagName, fragmentHtml);
        } catch {
          // 单个 tag 的 expanded_assets 失败时不阻塞其余候选
        }
      }),
    );

    const combined = parseGitHubWebReleasesFallback({
      releasesHtml,
      atomXml,
      expandedAssetsByTag,
      webBase,
      owner,
      repo,
    });
    const totalAssets = combined.reduce((sum, rel) => sum + rel.assets.length, 0);
    this.appendProgressLog(
      "success",
      "check",
      `GitHub 无令牌回退解析完成：发现 ${combined.length} 个发行版，提取 ${totalAssets} 个直链资产`,
      { emit: true },
    );
    return combined;
  }

  private async resolveSha256ForAssetName(
    assetName: string,
    release: ParsedReleaseCandidate,
    source: UpdateSourceId,
    sumsMap: Map<string, string>,
    sumsSourceUrl: string | undefined,
  ): Promise<{ sha256: string | null; sha256SourceUrl?: string }> {
    const companionName = `${assetName.toLowerCase()}.sha256`;
    const companion = release.rawAssets.find((item) => item.name.toLowerCase() === companionName);
    if (companion !== undefined) {
      const companionUrl = this.resolveSourceUrl(companion.downloadUrl, source);
      try {
        const companionText = await fetchText(
          companionUrl,
          {},
          this.policy.timeoutMs,
          this.maxRedirects,
          256 * 1024,
          this.getHttpSecurityOptions(),
        );
        const parsedDigest = parseSingleAssetSha256Text(companionText, assetName);
        if (isValidSha256Hex(parsedDigest)) {
          return { sha256: parsedDigest, sha256SourceUrl: companionUrl };
        }
      } catch {
        // Fall through to SHA256SUMS.txt
      }
    }

    const fromSums = sumsMap.get(assetName.toLowerCase());
    if (isValidSha256Hex(fromSums)) {
      return {
        sha256: fromSums,
        ...(sumsSourceUrl !== undefined ? { sha256SourceUrl: sumsSourceUrl } : {}),
      };
    }

    return { sha256: null };
  }

  private async resolveReleaseAssetsWithSha256(
    release: ParsedReleaseCandidate,
    source: UpdateSourceId,
  ): Promise<UpdateAssetInfo[]> {
    const checksumAsset = selectSoftwareChecksumAsset(release.rawAssets, release.version);

    let sumsMap = new Map<string, string>();
    let sumsSourceUrl: string | undefined;
    if (checksumAsset !== undefined) {
      sumsSourceUrl = this.resolveSourceUrl(checksumAsset.downloadUrl, source);
      try {
        const sumsText = await fetchText(
          sumsSourceUrl,
          {},
          this.policy.timeoutMs,
          this.maxRedirects,
          8 * 1024 * 1024,
          this.getHttpSecurityOptions(),
        );
        sumsMap = parseSha256SumsText(sumsText);
      } catch {
        // Leave sumsMap empty; per-asset .sha256 files can still verify
      }
    }

    const resolvedAssets: UpdateAssetInfo[] = [];

    // 1. Standard single-file assets (platform + arch matched)
    for (const rawAsset of release.rawAssets) {
      const kind = classifyPackageAssetKind(
        rawAsset.name,
        release.version,
        this.targetPlatform,
        this.targetArch,
      );
      if (kind === null) {
        continue;
      }

      const { sha256, sha256SourceUrl } = await this.resolveSha256ForAssetName(
        rawAsset.name,
        release,
        source,
        sumsMap,
        sumsSourceUrl,
      );

      const effectiveUrl = this.resolveSourceUrl(rawAsset.downloadUrl, source);
      resolvedAssets.push({
        name: rawAsset.name,
        kind,
        downloadUrl: rawAsset.downloadUrl,
        effectiveUrl,
        sizeBytes: rawAsset.sizeBytes,
        sha256,
        ...(sha256SourceUrl !== undefined ? { sha256SourceUrl, sha256Url: sha256SourceUrl } : {}),
        source,
      });
    }

    // 2. Gitee split-7z multi-volume archives: `<name>.exe.7z.001..N` (Windows only)
    const splitGroups = new Map<
      string,
      {
        expectedExeName: string;
        entries: Array<{
          index: number;
          name: string;
          downloadUrl: string;
          sizeBytes: number | null;
        }>;
      }
    >();

    if (this.targetPlatform === "win32") {
      for (const rawAsset of release.rawAssets) {
        const match = SPLIT_7Z_EXE_RE.exec(rawAsset.name);
        if (match === null) {
          continue;
        }
        const expectedExeName = match[1]!;
        const partIndex = Number.parseInt(match[2]!, 10);
        if (!Number.isInteger(partIndex) || partIndex < 1) {
          continue;
        }
        const key = expectedExeName.toLowerCase();
        let group = splitGroups.get(key);
        if (group === undefined) {
          group = { expectedExeName, entries: [] };
          splitGroups.set(key, group);
        }
        group.entries.push({
          index: partIndex,
          name: rawAsset.name,
          downloadUrl: rawAsset.downloadUrl,
          sizeBytes: rawAsset.sizeBytes,
        });
      }
    }

    for (const group of splitGroups.values()) {
      group.entries.sort((a, b) => a.index - b.index);
      // Verify contiguous 1..N part indices without gaps or duplicates.
      let contiguous = group.entries.length > 0;
      for (let i = 0; i < group.entries.length; i += 1) {
        if (group.entries[i]!.index !== i + 1) {
          contiguous = false;
          break;
        }
      }
      if (!contiguous) {
        continue;
      }

      const parts: UpdateSplitArchivePart[] = [];
      for (const entry of group.entries) {
        const { sha256: partSha } = await this.resolveSha256ForAssetName(
          entry.name,
          release,
          source,
          sumsMap,
          sumsSourceUrl,
        );
        parts.push({
          name: entry.name,
          url: entry.downloadUrl,
          effectiveUrl: this.resolveSourceUrl(entry.downloadUrl, source),
          ...(entry.sizeBytes !== null ? { size: entry.sizeBytes } : {}),
          sha256: partSha,
        });
      }

      const allHaveSize = group.entries.every((e) => e.sizeBytes !== null);
      const totalBytes = allHaveSize
        ? group.entries.reduce((acc, e) => acc + (e.sizeBytes ?? 0), 0)
        : null;

      const { sha256, sha256SourceUrl } = await this.resolveSha256ForAssetName(
        group.expectedExeName,
        release,
        source,
        sumsMap,
        sumsSourceUrl,
      );

      const firstPart = parts[0]!;
      resolvedAssets.push({
        name: group.expectedExeName,
        kind: "split-7z-exe",
        downloadUrl: firstPart.url,
        effectiveUrl: firstPart.effectiveUrl ?? firstPart.url,
        sizeBytes: totalBytes,
        totalBytes,
        sha256,
        expectedSha256: sha256,
        expectedExeName: group.expectedExeName,
        ...(sha256SourceUrl !== undefined ? { sha256SourceUrl, sha256Url: sha256SourceUrl } : {}),
        parts,
        source,
      });
    }

    return resolvedAssets;
  }

  private resolveSourceUrl(rawUrl: string, source: UpdateSourceId): string {
    if (source === "github") {
      return applyGhProxyPrefix(rawUrl, this.policy.customGhProxyPrefix);
    }
    return rawUrl;
  }

  private pickRecommendedAsset(assets: readonly UpdateAssetInfo[]): UpdateAssetInfo | null {
    if (assets.length === 0) {
      return null;
    }
    const order: UpdatePackageKind[] =
      this.targetPlatform === "darwin"
        ? ["mac-dmg", "mac-zip"]
        : this.targetPlatform === "linux"
          ? ["linux-appimage", "linux-deb"]
          : this.portableMode
            ? ["portable-zip", "setup-exe", "split-7z-exe"]
            : ["setup-exe", "split-7z-exe", "portable-zip"];

    for (const kind of order) {
      const matched = assets.find((item) => item.kind === kind);
      if (matched !== undefined) {
        return matched;
      }
    }
    return assets[0] ?? null;
  }

  private selectDownloadAsset(
    checkResult: UpdateCheckResult,
    options?: DownloadUpdateOptions,
  ): UpdateAssetInfo | null {
    if (options?.asset !== undefined) {
      return options.asset;
    }
    if (options?.assetName !== undefined && options.assetName.trim().length > 0) {
      const wanted = options.assetName.trim().toLowerCase();
      const byName = checkResult.assets.find(
        (item) =>
          item.name.toLowerCase() === wanted || item.expectedExeName?.toLowerCase() === wanted,
      );
      if (byName !== undefined) {
        return byName;
      }
    }
    if (options?.kind !== undefined) {
      const matched = checkResult.assets.find((item) => item.kind === options.kind);
      if (matched !== undefined) {
        return matched;
      }
      if (options.kind === "setup-exe") {
        const splitMatch = checkResult.assets.find((item) => item.kind === "split-7z-exe");
        if (splitMatch !== undefined) {
          return splitMatch;
        }
      }
    }
    if (!checkResult.hasUpdate) {
      return null;
    }
    return checkResult.recommendedAsset ?? this.pickRecommendedAsset(checkResult.assets);
  }

  private requireValidSha256(sha256: string | null | undefined, assetName: string): string {
    const normalized = typeof sha256 === "string" ? sha256.trim().toLowerCase() : "";
    if (!SHA256_HEX_RE.test(normalized)) {
      throw new Error(
        `Refusing to download or install update "${assetName}": missing valid 64-char SHA-256 checksum.`,
      );
    }
    return normalized;
  }

  private async streamDownloadFileWithResume(params: {
    url: string;
    partPath: string;
    expectedSizeHint: number | null;
    maxRetries: number;
    retryDelaysMs: number[];
    onChunkProgress: (bytesWrittenTotal: number, fileTotalHint: number | null) => void;
    checkCompleteDigest?: string;
  }): Promise<{ bytes: number; resumedFromBytes: number }> {
    let resumedFromBytes = 0;
    const maxProgressResumes = 24;
    let consecutiveNoProgressFailures = 0;
    let totalProgressResumes = 0;

    while (true) {
      let bytesWrittenThisAttempt = 0;
      try {
        const existingSize = existsSync(params.partPath) ? statSync(params.partPath).size : 0;
        const headers: Record<string, string> = {};
        if (existingSize > 0) {
          headers["range"] = `bytes=${existingSize}-`;
        }

        const response = await openHttpWithRedirects(
          params.url,
          headers,
          this.policy.timeoutMs,
          this.maxRedirects,
          "GET",
          true,
          this.getHttpSecurityOptions(),
        );

        if (response.statusCode === 416) {
          response.stream.resume();
          if (existsSync(params.partPath)) {
            if (params.checkCompleteDigest !== undefined) {
              const checkExisting = await computeFileSha256(params.partPath);
              if (checkExisting.sha256 === params.checkCompleteDigest) {
                params.onChunkProgress(checkExisting.bytes, checkExisting.bytes);
                return {
                  bytes: checkExisting.bytes,
                  resumedFromBytes: checkExisting.bytes,
                };
              }
            } else if (
              params.expectedSizeHint !== null &&
              existingSize === params.expectedSizeHint
            ) {
              params.onChunkProgress(existingSize, existingSize);
              return {
                bytes: existingSize,
                resumedFromBytes: existingSize,
              };
            }
            rmSync(params.partPath, { force: true });
          }
          throw new RetryableTransferError("Server returned 416; restarting from byte 0.");
        }

        if (response.statusCode !== 200 && response.statusCode !== 206) {
          response.stream.resume();
          throw new UpdateHttpError(response.statusCode, params.url);
        }

        const contentRange = parseContentRangeHeader(response.headers["content-range"]);
        let appendMode = false;
        let currentOffset = 0;
        if (response.statusCode === 206 && existingSize > 0) {
          if (contentRange !== null && contentRange.start !== existingSize) {
            response.stream.resume();
            rmSync(params.partPath, { force: true });
            throw new RetryableTransferError(
              `Content-Range start ${contentRange.start} mismatched offset ${existingSize}.`,
            );
          }
          appendMode = true;
          currentOffset = existingSize;
          if (resumedFromBytes === 0) {
            resumedFromBytes = existingSize;
          }
        }

        const parsedContentLength = parsePositiveIntegerHeader(response.headers["content-length"]);
        const parsedContentRangeTotal =
          contentRange !== null &&
          contentRange.total !== null &&
          Number.isSafeInteger(contentRange.total) &&
          contentRange.total > 0
            ? contentRange.total
            : null;
        const totalBytesForProgress =
          parsedContentLength !== null
            ? currentOffset + parsedContentLength
            : parsedContentRangeTotal !== null
              ? parsedContentRangeTotal
              : params.expectedSizeHint;

        // Emit immediate header-received progress so UI gets real total size right away.
        params.onChunkProgress(currentOffset, totalBytesForProgress);

        const writeStream = createWriteStream(params.partPath, {
          flags: appendMode ? "a" : "w",
          highWaterMark: FILE_WRITE_HIGH_WATER_MARK,
        });

        let streamError: unknown = null;
        const stallTimeoutMs =
          this.policy.timeoutMs < 5_000
            ? this.policy.timeoutMs
            : Math.max(this.policy.timeoutMs * 2, DEFAULT_STREAM_STALL_TIMEOUT_MS);
        let stallTimer: ReturnType<typeof setTimeout> | null = null;
        const armStallWatchdog = () => {
          if (stallTimer !== null) {
            this.timers.clearTimeout(stallTimer);
          }
          stallTimer = this.timers.setTimeout(() => {
            response.stream.destroy(
              new RetryableTransferError(
                `Download stream stalled for ${stallTimeoutMs}ms with 0 bytes (${params.url}).`,
              ),
            );
          }, stallTimeoutMs);
        };

        try {
          armStallWatchdog();
          for await (const chunk of response.stream) {
            armStallWatchdog();
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            if (buf.length === 0) {
              continue;
            }
            await writeChunkToStream(writeStream, buf);
            bytesWrittenThisAttempt += buf.length;
            params.onChunkProgress(currentOffset + bytesWrittenThisAttempt, totalBytesForProgress);
          }
        } catch (err) {
          streamError = err;
        } finally {
          if (stallTimer !== null) {
            this.timers.clearTimeout(stallTimer);
            stallTimer = null;
          }
        }

        if (streamError !== null) {
          await closeWriteStream(writeStream);
          throw streamError;
        }

        await endWriteStream(writeStream);

        if (!response.stream.complete) {
          throw new RetryableTransferError(
            `Download stream aborted prematurely (${bytesWrittenThisAttempt} bytes received).`,
          );
        }

        if (parsedContentLength !== null && bytesWrittenThisAttempt !== parsedContentLength) {
          throw new RetryableTransferError(
            `Truncated response body: expected ${parsedContentLength} bytes, got ${bytesWrittenThisAttempt}.`,
          );
        }

        const finalSize = existsSync(params.partPath)
          ? statSync(params.partPath).size
          : currentOffset + bytesWrittenThisAttempt;
        params.onChunkProgress(finalSize, totalBytesForProgress ?? finalSize);
        return { bytes: finalSize, resumedFromBytes };
      } catch (error) {
        if (isRetryableDownloadError(error)) {
          if (bytesWrittenThisAttempt > 0 && totalProgressResumes < maxProgressResumes) {
            // Made real byte progress before mirror dropped the socket (common on Gitee large files):
            // reset consecutive-failure counter and resume quickly from the new byte offset.
            consecutiveNoProgressFailures = 0;
            totalProgressResumes += 1;
            const resumeDelayMs = Math.min(800, params.retryDelaysMs[0] ?? 500);
            await sleepMs(resumeDelayMs);
            continue;
          }
          if (consecutiveNoProgressFailures < params.maxRetries) {
            const delayMs =
              params.retryDelaysMs[
                Math.min(consecutiveNoProgressFailures, params.retryDelaysMs.length - 1)
              ] ?? 200;
            consecutiveNoProgressFailures += 1;
            await sleepMs(delayMs);
            continue;
          }
        }
        throw error;
      }
    }
  }

  private async probeRemoteAssetCapabilities(url: string): Promise<{
    sizeBytes: number | null;
    acceptsRanges: boolean;
    finalUrl: string;
  }> {
    const headTimeoutMs = Math.min(this.policy.timeoutMs, HEAD_SIZE_PROBE_TIMEOUT_MS);
    try {
      const response = await openHttpWithRedirects(
        url,
        {},
        headTimeoutMs,
        this.maxRedirects,
        "HEAD",
        true,
        this.getHttpSecurityOptions(),
      );
      response.stream.resume();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        return { sizeBytes: null, acceptsRanges: false, finalUrl: url };
      }
      const acceptRangesHeader = response.headers["accept-ranges"];
      const acceptRangesStr = Array.isArray(acceptRangesHeader)
        ? acceptRangesHeader.join(",").toLowerCase()
        : String(acceptRangesHeader ?? "").toLowerCase();
      const acceptsRanges = acceptRangesStr.includes("bytes");
      const fromLength = parsePositiveIntegerHeader(response.headers["content-length"]);
      if (fromLength !== null) {
        return { sizeBytes: fromLength, acceptsRanges, finalUrl: response.finalUrl };
      }
      const contentRange = parseContentRangeHeader(response.headers["content-range"]);
      if (
        contentRange !== null &&
        contentRange.total !== null &&
        Number.isSafeInteger(contentRange.total) &&
        contentRange.total > 0
      ) {
        return { sizeBytes: contentRange.total, acceptsRanges: true, finalUrl: response.finalUrl };
      }
      return { sizeBytes: null, acceptsRanges, finalUrl: response.finalUrl };
    } catch {
      return { sizeBytes: null, acceptsRanges: false, finalUrl: url };
    }
  }

  private async probeRemoteAssetSize(url: string): Promise<number | null> {
    const info = await this.probeRemoteAssetCapabilities(url);
    return info.sizeBytes;
  }

  private async downloadRangeSegmentWithResume(params: {
    url: string;
    fallbackUrl?: string;
    segPath: string;
    rangeStart: number;
    rangeEnd: number;
    maxRetries: number;
    retryDelaysMs: number[];
    agent?: http.Agent | https.Agent;
    onProgress: (writtenBytes: number) => void;
  }): Promise<number> {
    const expectedSegBytes = params.rangeEnd - params.rangeStart + 1;
    let activeUrl = params.url;
    for (let attempt = 0; attempt <= params.maxRetries; attempt += 1) {
      try {
        const existing = existsSync(params.segPath) ? statSync(params.segPath).size : 0;
        if (existing === expectedSegBytes) {
          params.onProgress(expectedSegBytes);
          return expectedSegBytes;
        }
        const offsetInSeg = existing > 0 && existing < expectedSegBytes ? existing : 0;
        if (existing > expectedSegBytes) {
          rmSync(params.segPath, { force: true });
        }
        const reqStart = params.rangeStart + offsetInSeg;
        const response = await openHttpWithRedirects(
          activeUrl,
          { range: `bytes=${reqStart}-${params.rangeEnd}` },
          this.policy.timeoutMs,
          this.maxRedirects,
          "GET",
          true,
          this.getHttpSecurityOptions(),
          params.agent,
        );
        if (
          (response.statusCode === 403 || response.statusCode === 404) &&
          params.fallbackUrl &&
          activeUrl !== params.fallbackUrl
        ) {
          // Signed direct URL may have expired; fall back to original release URL to refresh signature.
          response.stream.resume();
          activeUrl = params.fallbackUrl;
          throw new RetryableTransferError(
            `Signed URL returned ${response.statusCode}; refreshing redirect.`,
          );
        }
        if (response.statusCode !== 206) {
          response.stream.resume();
          if (
            response.statusCode === 408 ||
            response.statusCode === 429 ||
            response.statusCode >= 500
          ) {
            throw new RetryableTransferError(
              `Range segment got transient HTTP ${response.statusCode}`,
            );
          }
          throw new Error(`Range segment expected HTTP 206, got ${response.statusCode}`);
        }
        const contentRange = parseContentRangeHeader(response.headers["content-range"]);
        if (contentRange !== null && contentRange.start !== reqStart) {
          response.stream.resume();
          throw new RetryableTransferError(
            `Segment Content-Range start ${contentRange.start} mismatched ${reqStart}.`,
          );
        }

        const writeStream = createWriteStream(params.segPath, {
          flags: offsetInSeg > 0 ? "a" : "w",
          highWaterMark: FILE_WRITE_HIGH_WATER_MARK,
        });
        let bytesWrittenThisAttempt = 0;
        let streamError: unknown = null;
        const stallTimeoutMs =
          this.policy.timeoutMs < 5_000
            ? this.policy.timeoutMs
            : Math.max(this.policy.timeoutMs * 2, DEFAULT_STREAM_STALL_TIMEOUT_MS);
        let stallTimer: ReturnType<typeof setTimeout> | null = null;
        const armStallWatchdog = () => {
          if (stallTimer !== null) {
            this.timers.clearTimeout(stallTimer);
          }
          stallTimer = this.timers.setTimeout(() => {
            response.stream.destroy(
              new RetryableTransferError(
                `Range segment stalled for ${stallTimeoutMs}ms (${activeUrl}).`,
              ),
            );
          }, stallTimeoutMs);
        };

        try {
          armStallWatchdog();
          for await (const chunk of response.stream) {
            armStallWatchdog();
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            if (buf.length === 0) continue;
            await writeChunkToStream(writeStream, buf);
            bytesWrittenThisAttempt += buf.length;
            params.onProgress(offsetInSeg + bytesWrittenThisAttempt);
          }
        } catch (err) {
          streamError = err;
        } finally {
          if (stallTimer !== null) {
            this.timers.clearTimeout(stallTimer);
            stallTimer = null;
          }
        }

        if (streamError !== null) {
          await closeWriteStream(writeStream);
          throw streamError;
        }
        await endWriteStream(writeStream);

        const totalSeg = offsetInSeg + bytesWrittenThisAttempt;
        if (!response.stream.complete || totalSeg !== expectedSegBytes) {
          throw new RetryableTransferError(
            `Truncated range segment: expected ${expectedSegBytes} bytes, got ${totalSeg}.`,
          );
        }
        params.onProgress(totalSeg);
        return totalSeg;
      } catch (error) {
        if (attempt < params.maxRetries && isRetryableDownloadError(error)) {
          const delayMs =
            params.retryDelaysMs[Math.min(attempt, params.retryDelaysMs.length - 1)] ?? 1_000;
          await sleepMs(delayMs);
          continue;
        }
        throw error;
      }
    }
    throw new Error(`Exhausted retries for range segment ${params.rangeStart}-${params.rangeEnd}`);
  }

  private async tryParallelRangeDownload(params: {
    url: string;
    partPath: string;
    expectedSizeHint: number | null;
    maxRetries: number;
    retryDelaysMs: number[];
    onChunkProgress: (bytesWrittenTotal: number, fileTotalHint: number | null) => void;
  }): Promise<{ bytes: number; resumedFromBytes: number } | null> {
    if (existsSync(params.partPath) && statSync(params.partPath).size > 0) {
      // Existing monolithic .part file present: continue resuming via single-stream path
      return null;
    }
    const hint = params.expectedSizeHint;
    if (hint !== null && hint < SINGLE_ASSET_RANGE_MIN_BYTES) {
      return null;
    }
    const probe = await this.probeRemoteAssetCapabilities(params.url);
    const totalBytes = probe.sizeBytes ?? hint;
    if (!probe.acceptsRanges || totalBytes === null || totalBytes < SINGLE_ASSET_RANGE_MIN_BYTES) {
      return null;
    }

    // Dynamic work-stealing 4 MiB chunks across 8 Keep-Alive workers on the resolved direct URL
    // (eliminates redundant 302 redirects and prevents single slow-slice tail latency).
    const chunkCount = Math.ceil(totalBytes / DYNAMIC_RANGE_CHUNK_BYTES);
    const segPaths: string[] = Array.from(
      { length: chunkCount },
      (_, idx) => `${params.partPath}.seg${idx}`,
    );
    const segProgress: number[] = Array.from({ length: chunkCount }, () => 0);
    const directUrlInitial = probe.finalUrl || params.url;
    let directUrl = directUrlInitial;
    const isHttps = directUrl.startsWith("https:");
    const poolAgent = isHttps
      ? new https.Agent({ keepAlive: true, maxSockets: SINGLE_ASSET_RANGE_CONCURRENCY + 4 })
      : new http.Agent({ keepAlive: true, maxSockets: SINGLE_ASSET_RANGE_CONCURRENCY + 4 });

    let maxReportedBytes = 0;
    const reportAggregate = () => {
      const sum = segProgress.reduce((a, b) => a + b, 0);
      if (sum > maxReportedBytes) {
        maxReportedBytes = sum;
      }
      params.onChunkProgress(maxReportedBytes, totalBytes);
    };

    const runQueuePass = async (
      queue: number[],
      concurrency: number,
      urlForPass: string,
    ): Promise<number[]> => {
      let cursor = 0;
      const failed: number[] = [];
      const workerCount = Math.min(concurrency, queue.length);
      const runChunkWorker = async () => {
        while (cursor < queue.length) {
          const idx = queue[cursor]!;
          cursor += 1;
          const rangeStart = idx * DYNAMIC_RANGE_CHUNK_BYTES;
          const rangeEnd = Math.min(totalBytes - 1, rangeStart + DYNAMIC_RANGE_CHUNK_BYTES - 1);
          try {
            await this.downloadRangeSegmentWithResume({
              url: urlForPass,
              fallbackUrl: params.url,
              segPath: segPaths[idx]!,
              rangeStart,
              rangeEnd,
              maxRetries: params.maxRetries,
              retryDelaysMs: params.retryDelaysMs,
              agent: poolAgent,
              onProgress: (written) => {
                segProgress[idx] = written;
                reportAggregate();
              },
            });
          } catch {
            // Preserve all already-downloaded sibling chunks; collect failed chunk for recovery pass.
            failed.push(idx);
          }
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => runChunkWorker()));
      return failed;
    };

    try {
      const allChunks = Array.from({ length: chunkCount }, (_, i) => i);
      let failedChunks = await runQueuePass(allChunks, SINGLE_ASSET_RANGE_CONCURRENCY, directUrl);

      // Up to 2 targeted recovery passes for failed chunks ONLY (refreshes signed URL, preserves 100% of completed .segN files).
      for (let round = 0; round < 2 && failedChunks.length > 0; round += 1) {
        await sleepMs(1_200 * (round + 1));
        const refreshed = await this.probeRemoteAssetCapabilities(params.url);
        directUrl = refreshed.finalUrl || params.url;
        failedChunks = await runQueuePass(failedChunks, 2, directUrl);
      }

      if (failedChunks.length > 0) {
        throw new Error(
          `Parallel range download still missing ${failedChunks.length}/${chunkCount} chunks after recovery.`,
        );
      }

      const merged = createWriteStream(params.partPath, {
        flags: "w",
        highWaterMark: FILE_WRITE_HIGH_WATER_MARK,
      });
      try {
        for (const segPath of segPaths) {
          await new Promise<void>((resolvePipe, rejectPipe) => {
            const reader = createReadStream(segPath, {
              highWaterMark: FILE_WRITE_HIGH_WATER_MARK,
            });
            reader.on("error", rejectPipe);
            reader.on("end", () => resolvePipe());
            reader.pipe(merged, { end: false });
          });
        }
        await endWriteStream(merged);
      } catch (mergeErr) {
        await closeWriteStream(merged);
        rmSync(params.partPath, { force: true });
        throw mergeErr;
      } finally {
        for (const segPath of segPaths) {
          rmSync(segPath, { force: true });
        }
      }

      const finalSize = statSync(params.partPath).size;
      params.onChunkProgress(finalSize, totalBytes);
      return { bytes: finalSize, resumedFromBytes: 0 };
    } catch {
      for (const segPath of segPaths) {
        rmSync(segPath, { force: true });
      }
      return null;
    } finally {
      poolAgent.destroy();
    }
  }

  private async downloadAndVerifySingleAsset(params: {
    asset: UpdateAssetInfo;
    expectedSha256: string;
    version: string;
    targetPath: string;
    partPath: string;
    usedFallbackSource: boolean;
    maxRetries: number;
    retryDelaysMs: number[];
    onProgress: (progress: UpdateDownloadProgress) => void;
  }): Promise<UpdateDownloadResult> {
    const effectiveDownloadUrl = this.resolveSourceUrl(
      params.asset.downloadUrl,
      params.asset.source,
    );

    let lastDownloadPercent = 0;
    let lastLoggedPercentBucket = -1;
    let lastLogSampleAt = Date.now();
    let lastLogSampleBytes = 0;
    this.appendProgressLog(
      "info",
      "downloading",
      `开始下载 ${params.asset.name}（来源：${params.asset.source === "gitee" ? "Gitee" : "GitHub"}${params.asset.sizeBytes ? `，大小 ${formatLogBytes(params.asset.sizeBytes)}` : ""}）`,
      { emit: true },
    );
    const handleChunkProgress = (bytesDownloaded: number, totalBytes: number | null) => {
      const rawPercent = computeWeightedDownloadPercent(
        bytesDownloaded,
        totalBytes,
        DOWNLOAD_PROGRESS_MAX_PERCENT,
      );
      const percent = rawPercent !== null ? Math.max(lastDownloadPercent, rawPercent) : null;
      if (percent !== null) {
        lastDownloadPercent = percent;
      }
      const now = Date.now();
      const bucket = percent !== null ? Math.floor(percent / 15) : -1;
      if (
        (bucket > lastLoggedPercentBucket && bucket > 0) ||
        (now - lastLogSampleAt >= 2_500 && bytesDownloaded > lastLogSampleBytes)
      ) {
        const dtSec = Math.max(0.05, (now - lastLogSampleAt) / 1000);
        const speedText = formatLogSpeed((bytesDownloaded - lastLogSampleBytes) / dtSec);
        lastLoggedPercentBucket = Math.max(lastLoggedPercentBucket, bucket);
        lastLogSampleAt = now;
        lastLogSampleBytes = bytesDownloaded;
        this.appendProgressLog(
          "info",
          "downloading",
          `下载进度 ${percent !== null ? `${Math.round(percent)}%` : "传输中"} · ${formatLogBytes(bytesDownloaded)}${totalBytes ? ` / ${formatLogBytes(totalBytes)}` : ""}${speedText ? ` (${speedText})` : ""}`,
        );
      }
      params.onProgress({
        stage: "downloading",
        phase: "downloading",
        bytesDownloaded,
        totalBytes,
        percent,
        source: params.asset.source,
        partName: params.asset.name,
        message: `正在下载 ${params.asset.name}...`,
        updatedAt: now,
      });
    };

    const parallelTransfer = await this.tryParallelRangeDownload({
      url: effectiveDownloadUrl,
      partPath: params.partPath,
      expectedSizeHint: params.asset.sizeBytes ?? null,
      maxRetries: params.maxRetries,
      retryDelaysMs: params.retryDelaysMs,
      onChunkProgress: handleChunkProgress,
    });

    const transfer =
      parallelTransfer ??
      (await this.streamDownloadFileWithResume({
        url: effectiveDownloadUrl,
        partPath: params.partPath,
        expectedSizeHint: params.asset.sizeBytes ?? null,
        maxRetries: params.maxRetries,
        retryDelaysMs: params.retryDelaysMs,
        checkCompleteDigest: params.expectedSha256,
        onChunkProgress: handleChunkProgress,
      }));

    if (!existsSync(params.partPath)) {
      throw new Error(`Partial update file missing after download: ${params.partPath}`);
    }

    const verifyTotalBytes = params.asset.sizeBytes ?? transfer.bytes;
    this.appendProgressLog(
      "info",
      "verifying",
      `下载完成（${formatLogBytes(transfer.bytes)}），正在执行 SHA-256 完整性校验…`,
    );
    let lastVerifyPercent = DOWNLOAD_PROGRESS_MAX_PERCENT;
    const computed = await computeFileSha256(params.partPath, (hashedBytes, totalHashBytes) => {
      const frac = totalHashBytes > 0 ? Math.max(0, Math.min(1, hashedBytes / totalHashBytes)) : 1;
      const candidate = roundPercent1(
        DOWNLOAD_PROGRESS_MAX_PERCENT + frac * (VERIFY_MAX_PERCENT - DOWNLOAD_PROGRESS_MAX_PERCENT),
        DOWNLOAD_PROGRESS_MAX_PERCENT,
        VERIFY_MAX_PERCENT,
      );
      const percent = Math.max(lastVerifyPercent, candidate);
      lastVerifyPercent = percent;
      params.onProgress({
        stage: "verifying",
        phase: "verifying",
        bytesDownloaded: transfer.bytes,
        totalBytes: verifyTotalBytes,
        percent,
        source: params.asset.source,
        partName: params.asset.name,
        message: "正在执行 SHA-256 完整性校验...",
        updatedAt: Date.now(),
      });
    });
    if (computed.sha256 !== params.expectedSha256) {
      rmSync(params.partPath, { force: true });
      throw new UpdateIntegrityError(params.asset.name, params.expectedSha256, computed.sha256);
    }

    rmSync(params.targetPath, { force: true });
    renameSync(params.partPath, params.targetPath);

    return {
      downloadedAt: Date.now(),
      version: params.version,
      assetName: params.asset.name,
      filePath: params.targetPath,
      bytesDownloaded: computed.bytes,
      totalBytes: params.asset.sizeBytes ?? computed.bytes,
      resumedFromBytes: transfer.resumedFromBytes,
      sha256: computed.sha256,
      verified: true,
      sourceUsed: params.asset.source,
      usedFallbackSource: params.usedFallbackSource,
      downloadUrl: effectiveDownloadUrl,
      packageKind: params.asset.kind,
    };
  }

  private async downloadAndExtractSplit7zAsset(params: {
    asset: UpdateAssetInfo;
    expectedSha256: string;
    version: string;
    destDir: string;
    targetPath: string;
    usedFallbackSource: boolean;
    maxRetries: number;
    retryDelaysMs: number[];
    onProgress: (progress: UpdateDownloadProgress) => void;
  }): Promise<UpdateDownloadResult> {
    const parts = params.asset.parts ?? [];
    if (parts.length === 0) {
      throw new Error(`Split-7z update asset "${params.asset.name}" contains no archive parts.`);
    }

    // Fail-closed: EVERY .7z.001..N volume MUST have a valid 64-char SHA-256 in SHA256SUMS
    // BEFORE downloading or invoking 7za.exe.
    const expectedPartShas: string[] = parts.map((part) =>
      this.requireValidSha256(part.sha256, part.name),
    );

    const sevenZipExe = this.resolve7zaPath();
    if (!sevenZipExe) {
      throw new Error(
        "未找到受信任的 7za.exe，无法重组 Gitee 分卷安装包。请使用内置 resources/tools/7za.exe 或设置绝对路径 PRISMUX_7ZA_PATH。",
      );
    }

    const expectedExeName = sanitizeAssetFileName(
      params.asset.expectedExeName ?? params.asset.name,
    );
    const workHash = createHash("sha256")
      .update(`${params.version}:${expectedExeName}:${params.expectedSha256}`)
      .digest("hex")
      .slice(0, 12);
    const workDir = join(params.destDir, `.split-work-${workHash}`);
    const extractDir = join(workDir, "extracted");
    mkdirSync(workDir, { recursive: true });

    const knownPartSizes: Array<number | null> = parts.map((p) =>
      typeof p.size === "number" && Number.isFinite(p.size) && p.size > 0 ? p.size : null,
    );

    const computeTotalArchiveBytes = (): number | null => {
      if (knownPartSizes.every((size): size is number => size !== null && size > 0)) {
        return knownPartSizes.reduce((sum, size) => sum + size, 0);
      }
      if (
        typeof params.asset.totalBytes === "number" &&
        Number.isFinite(params.asset.totalBytes) &&
        params.asset.totalBytes > 0
      ) {
        return params.asset.totalBytes;
      }
      return null;
    };

    // Fast parallel HEAD probe for any parts missing size metadata (common on Gitee API/HTML).
    if (computeTotalArchiveBytes() === null) {
      const missingIndices: number[] = [];
      for (let i = 0; i < parts.length; i += 1) {
        if (knownPartSizes[i] === null) {
          missingIndices.push(i);
        }
      }
      if (missingIndices.length > 0) {
        await Promise.all(
          missingIndices.map(async (idx) => {
            const part = parts[idx]!;
            const probeUrl =
              part.effectiveUrl ?? this.resolveSourceUrl(part.url, params.asset.source);
            const probedSize = await this.probeRemoteAssetSize(probeUrl);
            if (probedSize !== null) {
              knownPartSizes[idx] = probedSize;
            }
          }),
        );
      }
    }

    let totalArchiveBytes = computeTotalArchiveBytes();
    let totalResumedBytes = 0;
    let lastDownloadPercent = 0;
    let maxReportedBytes = 0;
    const partDownloadedBytes: number[] = Array.from({ length: parts.length }, () => 0);
    const partCompleted: boolean[] = Array.from({ length: parts.length }, () => false);
    const downloadedPartPaths: string[] = Array.from({ length: parts.length }, () => "");
    const pendingIndices: number[] = [];

    const emitSplitAggregateProgress = (
      activePartIndex: number,
      activePartName: string,
      customMessage?: string,
    ) => {
      const aggregateBytes = partDownloadedBytes.reduce((sum, n) => sum + n, 0);
      if (aggregateBytes > maxReportedBytes) {
        maxReportedBytes = aggregateBytes;
      }
      const completedCount = partCompleted.filter(Boolean).length;
      let weightedPercent: number;
      if (totalArchiveBytes !== null && totalArchiveBytes > 0) {
        weightedPercent = roundPercent1(
          (maxReportedBytes / totalArchiveBytes) * DOWNLOAD_PROGRESS_MAX_PERCENT,
          0,
          DOWNLOAD_PROGRESS_MAX_PERCENT,
        );
      } else {
        let sumFrac = 0;
        for (let idx = 0; idx < parts.length; idx += 1) {
          if (partCompleted[idx]) {
            sumFrac += 1;
          } else {
            const pTotal = knownPartSizes[idx] ?? null;
            const pBytes = partDownloadedBytes[idx] ?? 0;
            sumFrac +=
              pTotal !== null && pTotal > 0
                ? Math.max(0, Math.min(1, pBytes / pTotal))
                : pBytes > 0
                  ? Math.min(0.95, 1 - 1 / (1 + pBytes / (32 * 1024 * 1024)))
                  : 0;
          }
        }
        weightedPercent = roundPercent1(
          (sumFrac / Math.max(1, parts.length)) * DOWNLOAD_PROGRESS_MAX_PERCENT,
          0,
          DOWNLOAD_PROGRESS_MAX_PERCENT,
        );
      }
      const percent = Math.max(lastDownloadPercent, weightedPercent);
      lastDownloadPercent = percent;
      const concurrentRemaining = parts.length - completedCount;
      const activeWorkers = Math.min(SPLIT_PART_CONCURRENCY, Math.max(1, concurrentRemaining));
      // Keep currentPart strictly monotonic (completedCount + 1, clamped to parts.length)
      // and avoid oscillating partName across concurrent workers so the header never jitters.
      const stableCurrentPart = Math.min(
        parts.length,
        completedCount + (concurrentRemaining > 0 ? 1 : 0),
      );
      params.onProgress({
        stage: "downloading",
        phase: "downloading",
        bytesDownloaded: maxReportedBytes,
        totalBytes: totalArchiveBytes,
        percent,
        source: params.asset.source,
        currentPart: stableCurrentPart,
        totalParts: parts.length,
        ...(activeWorkers > 1 ? {} : { partName: activePartName }),
        message:
          customMessage ??
          (activeWorkers > 1
            ? `正在 ${activeWorkers} 路并发下载安装包（已完成 ${completedCount}/${parts.length} 卷）`
            : `正在并发补齐最后分卷（已完成 ${completedCount}/${parts.length} 卷）`),
        updatedAt: Date.now(),
      });
    };

    // Phase 1: reuse any already-completed valid split volumes (exact size + SHA-256).
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      const safePartName = sanitizeAssetFileName(part.name);
      const finalPartPath = join(workDir, safePartName);
      const expectedPartSize = knownPartSizes[i] ?? null;

      let canReusePart = false;
      if (
        existsSync(finalPartPath) &&
        expectedPartSize !== null &&
        statSync(finalPartPath).size === expectedPartSize
      ) {
        const cachedCheck = await computeFileSha256(finalPartPath);
        if (cachedCheck.sha256 === expectedPartShas[i]) {
          canReusePart = true;
        } else {
          rmSync(finalPartPath, { force: true });
        }
      }
      if (canReusePart && expectedPartSize !== null) {
        partDownloadedBytes[i] = expectedPartSize;
        partCompleted[i] = true;
        totalResumedBytes += expectedPartSize;
        downloadedPartPaths[i] = finalPartPath;
        emitSplitAggregateProgress(
          i,
          safePartName,
          `已复用分卷 ${i + 1}/${parts.length} (${safePartName})`,
        );
      } else {
        pendingIndices.push(i);
      }
    }

    const downloadSingleSplitPart = async (i: number) => {
      const part = parts[i]!;
      const safePartName = sanitizeAssetFileName(part.name);
      const finalPartPath = join(workDir, safePartName);
      const tempPartPath = `${finalPartPath}.part`;
      const effectivePartUrl =
        part.effectiveUrl ?? this.resolveSourceUrl(part.url, params.asset.source);
      const expectedPartSize = knownPartSizes[i] ?? null;
      this.appendProgressLog(
        "info",
        "downloading",
        `开始下载分卷 [${i + 1}/${parts.length}] ${safePartName}${expectedPartSize ? ` (${formatLogBytes(expectedPartSize)})` : ""}`,
        { emit: true },
      );

      const transfer = await this.streamDownloadFileWithResume({
        url: effectivePartUrl,
        partPath: tempPartPath,
        expectedSizeHint: expectedPartSize,
        maxRetries: params.maxRetries,
        retryDelaysMs: params.retryDelaysMs,
        checkCompleteDigest: expectedPartShas[i],
        onChunkProgress: (partBytes, partTotal) => {
          if (partTotal !== null && Number.isFinite(partTotal) && partTotal > 0) {
            knownPartSizes[i] = partTotal;
            totalArchiveBytes = computeTotalArchiveBytes();
          }
          partDownloadedBytes[i] = partBytes;
          emitSplitAggregateProgress(i, safePartName);
        },
      });

      rmSync(finalPartPath, { force: true });
      renameSync(tempPartPath, finalPartPath);
      knownPartSizes[i] = transfer.bytes;
      totalArchiveBytes = computeTotalArchiveBytes();
      partDownloadedBytes[i] = transfer.bytes;
      partCompleted[i] = true;
      totalResumedBytes += transfer.resumedFromBytes;
      downloadedPartPaths[i] = finalPartPath;
      const doneCount = partCompleted.filter(Boolean).length;
      this.appendProgressLog(
        "success",
        "downloading",
        `分卷 [${i + 1}/${parts.length}] ${safePartName} 下载完成 (${formatLogBytes(transfer.bytes)})`,
        { emit: true },
      );
      emitSplitAggregateProgress(
        i,
        safePartName,
        doneCount >= parts.length
          ? `全部 ${parts.length} 个分卷下载完成，准备校验合并…`
          : `正在并发下载安装包（已完成 ${doneCount}/${parts.length} 卷）`,
      );
    };

    // Phase 2: download remaining split volumes concurrently.
    // Cap Gitee split concurrency to 2 workers so Gitee CDN/WAF does not drop the tail connection.
    let nextQueueCursor = 0;
    const failedPartIndices: number[] = [];
    const failedPartErrors = new Map<number, unknown>();
    const maxSplitConcurrency =
      params.asset.source === "gitee"
        ? Math.min(SPLIT_PART_CONCURRENCY, 2)
        : SPLIT_PART_CONCURRENCY;
    const workerCount = Math.min(maxSplitConcurrency, pendingIndices.length);
    const runWorker = async () => {
      while (nextQueueCursor < pendingIndices.length) {
        const i = pendingIndices[nextQueueCursor]!;
        nextQueueCursor += 1;
        try {
          await downloadSingleSplitPart(i);
        } catch (err) {
          failedPartIndices.push(i);
          failedPartErrors.set(i, err);
        }
      }
    };

    if (workerCount > 0) {
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }

    // Phase 2.5: Clean single-connection recovery for any volume dropped by mirror concurrency limits
    // (after sibling workers finished and released connection slots — avoids discarding completed parts!).
    if (failedPartIndices.length > 0) {
      const recoveryDelayMs = Math.min(1_500, params.retryDelaysMs[0] ?? 1_500);
      await sleepMs(recoveryDelayMs);
      for (const idx of failedPartIndices) {
        const safePartName = sanitizeAssetFileName(parts[idx]!.name);
        emitSplitAggregateProgress(
          idx,
          safePartName,
          `分卷 ${idx + 1}/${parts.length} 连接波动，正在单路稳定补齐…`,
        );
        try {
          await downloadSingleSplitPart(idx);
          failedPartErrors.delete(idx);
        } catch (err) {
          failedPartErrors.set(idx, err);
        }
      }
      if (failedPartErrors.size > 0) {
        const firstErr = failedPartErrors.values().next().value;
        throw firstErr instanceof Error ? firstErr : new Error(String(firstErr));
      }
    }

    const completedPartsBytes = partDownloadedBytes.reduce((sum, n) => sum + n, 0);

    // Pre-extract gate 1: verify SHA-256 of EVERY .7z.001..N volume BEFORE invoking 7za.exe.
    for (let i = 0; i < downloadedPartPaths.length; i += 1) {
      const volPath = downloadedPartPaths[i]!;
      const expectedVolSha = expectedPartShas[i]!;
      const safeVolName = sanitizeAssetFileName(parts[i]!.name);
      const computedVol = await computeFileSha256(volPath);
      if (computedVol.sha256 !== expectedVolSha) {
        rmSync(workDir, { recursive: true, force: true });
        rmSync(params.targetPath, { force: true });
        throw new UpdateIntegrityError(safeVolName, expectedVolSha, computedVol.sha256);
      }
      this.appendProgressLog(
        "success",
        "verifying",
        `分卷 [${i + 1}/${downloadedPartPaths.length}] ${safeVolName} SHA-256 校验通过 (${computedVol.sha256.slice(0, 12)}…)`,
        { emit: true },
      );
    }

    const firstVolumePath = downloadedPartPaths[0]!;
    const resolvedTotalBytes = totalArchiveBytes ?? completedPartsBytes;
    const reportExtractProgress = (percent: number, message: string) => {
      params.onProgress({
        stage: "extracting",
        phase: "extracting",
        bytesDownloaded: completedPartsBytes,
        totalBytes: resolvedTotalBytes,
        percent,
        source: params.asset.source,
        currentPart: parts.length,
        totalParts: parts.length,
        partName: expectedExeName,
        message,
        updatedAt: Date.now(),
      });
    };

    // Pre-extract gate 2: run `7za l -slt` to verify archive contains ONLY a single flat `.exe`
    // (no `..`, no absolute paths, no subdirectories/multiple files, no symlinks).
    this.appendProgressLog(
      "info",
      "extracting",
      `执行 7za l -slt 扁平路径安全预检：${basename(firstVolumePath)}`,
      { emit: true },
    );
    let listedExeName: string;
    try {
      const { stdout: sltRawStdout } = await execFileAsync(
        sevenZipExe,
        ["l", "-slt", firstVolumePath],
        {
          encoding: "buffer",
          timeout: DEFAULT_EXTRACT_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      const sltStdout = decodeProcessOutputSafely(sltRawStdout);
      const listing = parseAndValidate7zSltListing(sltStdout);
      listedExeName = listing.entryPath;
      this.appendProgressLog(
        "success",
        "extracting",
        `7za l -slt 扁平路径安全预检通过：${listedExeName}`,
        { emit: true },
      );
    } catch (error) {
      rmSync(workDir, { recursive: true, force: true });
      const errObj = error as { stdout?: Buffer | string; stderr?: Buffer | string };
      const extraStderr = decodeProcessOutputSafely(errObj?.stderr).trim();
      const baseDetail = error instanceof Error ? error.message : String(error);
      const detail =
        extraStderr.length > 0 && !baseDetail.includes(extraStderr)
          ? `${baseDetail} (${extraStderr})`
          : baseDetail;
      this.appendProgressLog("error", "extracting", `7za l -slt 安全预检失败：${detail}`, {
        emit: true,
      });
      throw new Error(`分卷 7z 归档安全预检失败（已自动清理残片）：${detail}`);
    }

    reportExtractProgress(
      DOWNLOAD_PROGRESS_MAX_PERCENT,
      `正在使用 7-Zip 无损合并解压 ${expectedExeName}...`,
    );
    this.appendProgressLog(
      "info",
      "extracting",
      `启动 7za x 无损合并解压 ${basename(firstVolumePath)} -> ${expectedExeName}`,
      { emit: true },
    );

    rmSync(extractDir, { recursive: true, force: true });
    mkdirSync(extractDir, { recursive: true });

    let extractPercent = DOWNLOAD_PROGRESS_MAX_PERCENT;
    const extractHeartbeat = this.timers.setInterval(() => {
      if (extractPercent < SPLIT_EXTRACT_END_PERCENT - 1) {
        extractPercent =
          extractPercent < DOWNLOAD_PROGRESS_MAX_PERCENT + 2
            ? DOWNLOAD_PROGRESS_MAX_PERCENT + 2
            : Math.min(SPLIT_EXTRACT_END_PERCENT - 1, extractPercent + 1);
        reportExtractProgress(extractPercent, `正在使用 7-Zip 无损合并解压 ${expectedExeName}...`);
      }
    }, 350);
    unrefTimerHandle(extractHeartbeat);

    try {
      const { stdout: extractRawStdout, stderr: extractRawStderr } = await execFileAsync(
        sevenZipExe,
        ["x", "-y", `-o${extractDir}`, firstVolumePath],
        {
          encoding: "buffer",
          timeout: DEFAULT_EXTRACT_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      const decodedExtract = decodeProcessOutputSafely(extractRawStdout);
      const decodedErr = decodeProcessOutputSafely(extractRawStderr).trim();
      const summaryLines = decodedExtract
        .split("\n")
        .map((line) => line.trim())
        .filter(
          (line) =>
            line.length > 0 &&
            (/^(Extracting|Everything is Ok|Files:|Size:|Volumes:)/i.test(line) ||
              line.toLowerCase().includes(".exe")),
        )
        .slice(-4);
      for (const line of summaryLines) {
        this.appendProgressLog("info", "extracting", `7za: ${line}`);
      }
      if (decodedErr.length > 0) {
        this.appendProgressLog("warn", "extracting", `7za stderr: ${decodedErr}`);
      }
      this.appendProgressLog("success", "extracting", `7za x 无损合并完成：${expectedExeName}`, {
        emit: true,
      });
    } catch (error) {
      rmSync(workDir, { recursive: true, force: true });
      const errObj = error as { stdout?: Buffer | string; stderr?: Buffer | string };
      const extraStderr = decodeProcessOutputSafely(errObj?.stderr).trim();
      const baseDetail = error instanceof Error ? error.message : String(error);
      const detail =
        extraStderr.length > 0 && !baseDetail.includes(extraStderr)
          ? `${baseDetail} (${extraStderr})`
          : baseDetail;
      this.appendProgressLog("error", "extracting", `7za x 解压失败：${detail}`, {
        emit: true,
      });
      throw new Error(`分卷 7z 解压失败（已自动清理残片）：${detail}`);
    } finally {
      this.timers.clearInterval(extractHeartbeat);
    }

    const directListedPath = join(extractDir, listedExeName);
    const extractedExePath =
      existsSync(directListedPath) &&
      !lstatSync(directListedPath).isSymbolicLink() &&
      lstatSync(directListedPath).isFile() &&
      isStrictlyInsideDir(directListedPath, extractDir)
        ? directListedPath
        : findExtractedExeFile(extractDir, expectedExeName);
    if (
      extractedExePath === null ||
      lstatSync(extractedExePath).isSymbolicLink() ||
      !isStrictlyInsideDir(extractedExePath, extractDir)
    ) {
      rmSync(workDir, { recursive: true, force: true });
      throw new Error(`分卷解压后未找到合法的目标安装包 "${expectedExeName}"（已清理临时残片）。`);
    }

    reportExtractProgress(
      SPLIT_EXTRACT_END_PERCENT,
      `分卷合并完成，准备执行 SHA-256 校验 (${expectedExeName})...`,
    );

    let lastVerifyPercent = SPLIT_EXTRACT_END_PERCENT;
    const computed = await computeFileSha256(extractedExePath, (hashedBytes, totalHashBytes) => {
      const frac = totalHashBytes > 0 ? Math.max(0, Math.min(1, hashedBytes / totalHashBytes)) : 1;
      const candidate = roundPercent1(
        SPLIT_EXTRACT_END_PERCENT + frac * (VERIFY_MAX_PERCENT - SPLIT_EXTRACT_END_PERCENT),
        SPLIT_EXTRACT_END_PERCENT,
        VERIFY_MAX_PERCENT,
      );
      const percent = Math.max(lastVerifyPercent, candidate);
      lastVerifyPercent = percent;
      params.onProgress({
        stage: "verifying",
        phase: "verifying",
        bytesDownloaded: completedPartsBytes,
        totalBytes: resolvedTotalBytes,
        percent,
        source: params.asset.source,
        currentPart: parts.length,
        totalParts: parts.length,
        partName: expectedExeName,
        message: `正在校验整包 SHA-256 (${expectedExeName})...`,
        updatedAt: Date.now(),
      });
    });
    if (computed.sha256 !== params.expectedSha256) {
      // Immediately wipe all fragments and extracted tampered artifacts!
      rmSync(workDir, { recursive: true, force: true });
      rmSync(params.targetPath, { force: true });
      throw new UpdateIntegrityError(expectedExeName, params.expectedSha256, computed.sha256);
    }

    rmSync(params.targetPath, { force: true });
    renameSync(extractedExePath, params.targetPath);
    rmSync(workDir, { recursive: true, force: true });

    return {
      downloadedAt: Date.now(),
      version: params.version,
      assetName: expectedExeName,
      filePath: params.targetPath,
      bytesDownloaded: completedPartsBytes,
      totalBytes: resolvedTotalBytes,
      resumedFromBytes: totalResumedBytes,
      sha256: computed.sha256,
      verified: true,
      sourceUsed: params.asset.source,
      usedFallbackSource: params.usedFallbackSource,
      downloadUrl: params.asset.effectiveUrl,
      packageKind: "split-7z-exe",
    };
  }
}
