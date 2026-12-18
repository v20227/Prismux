import { existsSync, readFileSync, readdirSync } from "node:fs";
import { readdir as readdirAsync, stat as statAsync } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import type { SqliteMemoryStore } from "@prismux/memory-core";
import {
  DIAGNOSTIC_CATEGORIES,
  UPDATE_ENDPOINTS,
  type DiagnosticCategoryId,
  type DiagnosticCheckItem,
  type DiagnosticCheckStatus,
  type DiagnosticGroupSummary,
  type ServiceDiagnosticsResponse,
} from "@prismux/protocol";
import type { SyncVaultEngine } from "@prismux/sync-vault";
import type { LifecycleHookBus } from "../hooks/LifecycleHookBus.js";
import type { PersistentPtyPool } from "../pty/PersistentPtyPool.js";
import { selectPlatformSandboxBackend, type WorktreeSandbox } from "../sandbox/WorktreeSandbox.js";
import type { CoreRpcClient } from "../core/CoreRpcClient.js";
import type { CoreServerSupervisor } from "../core/CoreServerSupervisor.js";
import { resolve7zaBinary, type AppUpdater } from "../updater/AppUpdater.js";
import type { WallpaperMediaService } from "../wallpapers/WallpaperMediaService.js";
import type { OvernightFactory } from "../workflows/OvernightFactory.js";
import {
  CLI_DISCOVERY_NEGATIVE_TTL_MS,
  CLI_DISCOVERY_POSITIVE_TTL_MS,
  DEFAULT_DIAGNOSTICS_CLI_TIMEOUT_MS,
  clearCliDiscoveryCaches,
  defaultCliProbe,
  execSafeCli,
  extractDirFromWinCommandOrIcon,
  extractFirstVersionLine,
  findPackagedAntigravityCli,
  findPackagedAntigravityCliAsync,
  findPackagedDshDesktopCli,
  findPackagedDshDesktopCliAsync,
  getDefaultCliExtraDirs,
  getTtlCached,
  isExistingFile,
  isExistingFileAsync,
  isPlaceholderDshVersion,
  locateCliBinaryFastSync,
  normalizeWinInstallDir,
  pathExistsAsync,
  readAsarTextEntrySync,
  readEnvCaseInsensitive,
  registerCliDiscoveryCacheClearHook,
  resolveDshInstalledVersionFastSync,
  setTtlCached,
  type CliProbeResult,
  type DaemonWindowsRegistryQueryRunner,
  type TtlCacheEntry,
} from "./CliBinaryDiscovery.js";
import {
  PRISMUX_PROBE_PROVIDER_SPECS,
  PrismuxProviderProbeService,
  canonicalizeProbeProviderId,
  type ProviderProbeSpec,
} from "./PrismuxProviderProbeService.js";
import type { ResourceMonitorService } from "./ResourceMonitorService.js";
import {
  findExecutableOnPath,
  refreshWindowsEnvironmentFromRegistry,
  type WindowsEnvRefreshResult,
} from "./WindowsEnvRefresh.js";

export {
  CLI_DISCOVERY_NEGATIVE_TTL_MS,
  CLI_DISCOVERY_POSITIVE_TTL_MS,
  DEFAULT_DIAGNOSTICS_CLI_TIMEOUT_MS,
  clearCliDiscoveryCaches,
  defaultCliProbe,
  extractDirFromWinCommandOrIcon,
  findPackagedAntigravityCli,
  findPackagedAntigravityCliAsync,
  findPackagedDshDesktopCli,
  findPackagedDshDesktopCliAsync,
  getDefaultCliExtraDirs,
  isPlaceholderDshVersion,
  locateCliBinaryFastSync,
  normalizeWinInstallDir,
  readAsarTextEntrySync,
  resolveDshInstalledVersionFastSync,
  type CliProbeResult,
  type DaemonWindowsRegistryQueryRunner,
};

const DEFAULT_CACHE_TTL_MS = 30_000;
const DEFAULT_SINGLE_CHECK_TIMEOUT_MS = 1_500;
const DEFAULT_GLOBAL_BUDGET_MS = 4_500;

const androidSdkCache = new Map<
  string,
  TtlCacheEntry<{ sdkRoot: string | null; adbPath: string | null }>
>();
registerCliDiscoveryCacheClearHook(() => {
  androidSdkCache.clear();
});

export interface RunDiagnosticsOptions {
  force?: boolean;
  /** Optional list of configured/enabled provider IDs to scope AI CLI checks. */
  providers?: readonly string[] | null;
  /** Explicitly include all known AI providers regardless of `configuredProviders`. */
  includeAll?: boolean;
  /** Opt-in drive root scan (`C:/D:/E:/F:`); defaults to `false`. */
  deepScan?: boolean;
}

export interface NetworkProbeResult {
  reachable: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  error?: string;
}

export interface ServiceDiagnosticsOptions {
  dataDir: string;
  version: string;
  headless: boolean;
  startedAt: number;
  memoryStore?: SqliteMemoryStore;
  memoryDbPath?: string;
  syncVault?: SyncVaultEngine;
  coreSupervisor?: CoreServerSupervisor;
  coreRpcClient?: CoreRpcClient;
  /** @deprecated Use coreSupervisor */
  t3Supervisor?: CoreServerSupervisor;
  /** @deprecated Use coreRpcClient */
  t3RpcClient?: CoreRpcClient;
  /** Optional explicit Core Server URL (HTTP or WS) when desktop-hosted. */
  coreServerUrl?: string;
  /** Optional Core Server bearer token used strictly as a probe header (never logged/returned). */
  coreToken?: string;
  /** @deprecated Use coreToken */
  t3Token?: string;
  providerProbeService?: PrismuxProviderProbeService;
  ptyPool?: PersistentPtyPool;
  resourceMonitor?: ResourceMonitorService;
  appUpdater?: AppUpdater;
  wallpaperService?: WallpaperMediaService;
  overnightFactory?: OvernightFactory;
  hookBus?: LifecycleHookBus;
  sandbox?: WorktreeSandbox;
  cacheTtlMs?: number;
  singleCheckTimeoutMs?: number;
  globalBudgetMs?: number;
  /** Injectable CLI version probe for deterministic tests (never reads OAuth/keyring). */
  cliProbe?: (command: string, args: string[], timeoutMs: number) => Promise<CliProbeResult>;
  /** Injectable network reachability probe for deterministic tests. */
  networkProbe?: (
    url: string,
    timeoutMs: number,
    headers?: Record<string, string>,
    method?: "HEAD" | "GET",
  ) => Promise<NetworkProbeResult>;
  /** Injectable Android SDK path detector for deterministic tests. */
  detectAndroidSdk?: () => { sdkRoot: string | null; adbPath: string | null };
  /** Injectable 7za path resolver for deterministic tests. */
  resolve7za?: () => string | null;
  /**
   * Injectable environment refresher called before every uncached/forced
   * diagnostics run (defaults to Windows HKLM + HKCU registry refresh).
   */
  refreshEnv?: () => Promise<WindowsEnvRefreshResult | void> | void;
  /** Optional configured/enabled provider IDs to scope AI provider scans by default. */
  configuredProviders?: readonly string[] | (() => readonly string[] | null | undefined);
}

const CATEGORY_LABELS: Record<DiagnosticCategoryId, string> = {
  host_core: "宿主核心",
  memory_sync: "记忆与同步",
  ai_providers: "AI Provider CLI",
  simulators_media: "模拟器与媒体工具",
  network_mirrors: "网络与镜像源",
  dormant_engines: "沉睡内核状态摘要",
};

/**
 * Converts a T3 Server URL (HTTP/HTTPS or WS/WSS, including `/ws` or `/rpc`
 * paths) into an HTTP/HTTPS endpoint suitable for lightweight liveness probing.
 */
export function normalizeCoreHttpProbeUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "ws:") {
      parsed.protocol = "http:";
    } else if (parsed.protocol === "wss:") {
      parsed.protocol = "https:";
    } else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const lowerPath = parsed.pathname.toLowerCase();
    if (
      lowerPath === "/ws" ||
      lowerPath === "/ws/" ||
      lowerPath === "/rpc" ||
      lowerPath === "/rpc/"
    ) {
      parsed.pathname = "/";
      parsed.search = "";
    }
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

async function defaultNetworkProbe(
  url: string,
  timeoutMs: number,
  headers: Record<string, string> = {},
  method: "HEAD" | "GET" = "HEAD",
): Promise<NetworkProbeResult> {
  const started = performance.now();
  return new Promise<NetworkProbeResult>((resolvePromise) => {
    let settled = false;
    const done = (result: NetworkProbeResult) => {
      if (!settled) {
        settled = true;
        resolvePromise(result);
      }
    };

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      done({
        reachable: false,
        statusCode: null,
        latencyMs: null,
        error: `无效 URL: ${url}`,
      });
      return;
    }

    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      parsed,
      {
        method,
        agent: false,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; Prismux-Diagnostics/0.1)",
          "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
          connection: "close",
          ...headers,
        },
      },
      (res) => {
        res.resume();
        const statusCode = res.statusCode ?? 0;
        const latencyMs = Math.max(0, Math.round(performance.now() - started));
        // 2xx, 3xx, or 405 (method not allowed on HEAD) still confirms endpoint reachability.
        const reachable = (statusCode >= 200 && statusCode < 400) || statusCode === 405;
        done({
          reachable,
          statusCode,
          latencyMs,
          ...(reachable ? {} : { error: `HTTP ${statusCode}` }),
        });
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error(`请求超时（>${timeoutMs}ms）`));
    }, timeoutMs);
    timer.unref?.();

    req.on("error", (err) => {
      clearTimeout(timer);
      done({
        reachable: false,
        statusCode: null,
        latencyMs: Math.max(0, Math.round(performance.now() - started)),
        error: err.message,
      });
    });

    req.on("close", () => {
      clearTimeout(timer);
    });

    req.end();
  });
}

function inferAndroidSdkRootFromAdb(adbPath: string): string | null {
  const parentDir = dirname(adbPath);
  if (basename(parentDir).toLowerCase() === "platform-tools") {
    return dirname(parentDir);
  }
  return null;
}

function scanWinGetPlatformToolsCandidates(localAppData: string): string[] {
  const packagesDir = join(localAppData, "Microsoft", "WinGet", "Packages");
  const candidates: string[] = [];
  try {
    if (!existsSync(packagesDir)) {
      return candidates;
    }
    const entries = readdirSync(packagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (/^google\.platformtools/i.test(entry.name)) {
        const pkgRoot = join(packagesDir, entry.name);
        candidates.push(join(pkgRoot, "platform-tools", "adb.exe"));
        candidates.push(join(pkgRoot, "adb.exe"));
      }
    }
  } catch {
    // ignore inaccessible WinGet package directories
  }
  return candidates;
}

async function scanWinGetPlatformToolsCandidatesAsync(localAppData: string): Promise<string[]> {
  const packagesDir = join(localAppData, "Microsoft", "WinGet", "Packages");
  const candidates: string[] = [];
  try {
    const entries = await readdirAsync(packagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (/^google\.platformtools/i.test(entry.name)) {
        const pkgRoot = join(packagesDir, entry.name);
        candidates.push(join(pkgRoot, "platform-tools", "adb.exe"));
        candidates.push(join(pkgRoot, "adb.exe"));
      }
    }
  } catch {
    // ignore inaccessible WinGet package directories
  }
  return candidates;
}

function buildAndroidSdkCacheKey(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  homeDir: string,
  scanWellKnownDirs: boolean,
  deepScan: boolean,
): string {
  const readEnv = (k: string) => readEnvCaseInsensitive(env, k, platform) ?? "";
  return [
    platform,
    homeDir,
    scanWellKnownDirs ? "wk1" : "wk0",
    deepScan ? "deep1" : "deep0",
    readEnv("ANDROID_HOME"),
    readEnv("ANDROID_SDK_ROOT"),
    readEnv("PATH"),
    readEnv("USERPROFILE"),
    readEnv("LOCALAPPDATA"),
  ].join("|");
}

export function defaultDetectAndroidSdk(
  options: {
    env?: Record<string, string | undefined>;
    platform?: NodeJS.Platform;
    homeDir?: string;
    scanWellKnownDirs?: boolean;
    deepScan?: boolean;
    bypassCache?: boolean;
  } = {},
): {
  sdkRoot: string | null;
  adbPath: string | null;
} {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? homedir();
  const scanWellKnownDirs = options.scanWellKnownDirs !== false;
  const deepScan = options.deepScan === true;
  const useCache = options.bypassCache !== true;
  const cacheKey = useCache
    ? buildAndroidSdkCacheKey(env, platform, homeDir, scanWellKnownDirs, deepScan)
    : "";
  if (useCache) {
    const cached = getTtlCached(androidSdkCache, cacheKey);
    if (cached.hit) return { ...cached.value };
  }
  const finish = (result: { sdkRoot: string | null; adbPath: string | null }) => {
    if (useCache) {
      setTtlCached(
        androidSdkCache,
        cacheKey,
        result,
        result.adbPath !== null || result.sdkRoot !== null,
      );
    }
    return result;
  };

  const adbBin = platform === "win32" ? "adb.exe" : "adb";

  const envCandidates: string[] = [];
  const bootstrapCfgCandidates = [join(homeDir, ".prismux", "device", "bootstrap-config.json")];
  for (const cfgPath of bootstrapCfgCandidates) {
    try {
      if (existsSync(cfgPath)) {
        const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as { sdkRoot?: unknown };
        if (typeof parsed.sdkRoot === "string" && parsed.sdkRoot.trim().length > 0) {
          envCandidates.push(resolve(parsed.sdkRoot.trim()));
        }
      }
    } catch {
      // Ignore invalid or unreadable bootstrap-config.json
    }
  }
  const envHome = env["ANDROID_HOME"]?.trim();
  const envSdkRoot = env["ANDROID_SDK_ROOT"]?.trim();
  if (envHome) envCandidates.push(resolve(envHome));
  if (envSdkRoot) envCandidates.push(resolve(envSdkRoot));

  let sdkRoot: string | null = null;

  // 1. Explicit ANDROID_HOME / ANDROID_SDK_ROOT (supports both SDK root and direct platform-tools dir)
  for (const dir of envCandidates) {
    if (!existsSync(dir)) {
      continue;
    }
    if (sdkRoot === null) {
      sdkRoot = basename(dir).toLowerCase() === "platform-tools" ? dirname(dir) : dir;
    }
    const nestedAdb = join(dir, "platform-tools", adbBin);
    if (isExistingFile(nestedAdb)) {
      return finish({ sdkRoot: dir, adbPath: nestedAdb });
    }
    const directAdb = join(dir, adbBin);
    if (isExistingFile(directAdb)) {
      return finish({
        sdkRoot: inferAndroidSdkRootFromAdb(directAdb) ?? sdkRoot,
        adbPath: directAdb,
      });
    }
  }

  // 2. Refreshed PATH lookup (covers WinGet, Scoop, Chocolatey, Android Studio, custom PATH)
  const pathAdb = findExecutableOnPath([adbBin], { env, platform });
  if (pathAdb) {
    return finish({
      sdkRoot: sdkRoot ?? inferAndroidSdkRootFromAdb(pathAdb),
      adbPath: pathAdb,
    });
  }

  if (!scanWellKnownDirs) {
    return finish({ sdkRoot, adbPath: null });
  }

  // 3. Env-derived SDK roots & Windows user package manager locations (drive-root scans require deepScan: true)
  const wellKnownRoots: string[] = [];
  const directAdbCandidates: string[] = [];

  if (platform === "win32") {
    const userProfile = env["USERPROFILE"]?.trim() || homeDir;
    const localAppData = env["LOCALAPPDATA"]?.trim() || join(userProfile, "AppData", "Local");
    wellKnownRoots.push(
      join(localAppData, "Android", "Sdk"),
      join(userProfile, "AppData", "Local", "Android", "Sdk"),
    );
    directAdbCandidates.push(
      join(localAppData, "Microsoft", "WinGet", "Links", "adb.exe"),
      ...scanWinGetPlatformToolsCandidates(localAppData),
      join(userProfile, "scoop", "shims", "adb.exe"),
      join(userProfile, "scoop", "apps", "adb", "current", "platform-tools", "adb.exe"),
    );
    if (deepScan) {
      wellKnownRoots.push("C:\\Android\\Sdk", "D:\\Android\\Sdk");
      directAdbCandidates.push(
        "C:\\ProgramData\\chocolatey\\bin\\adb.exe",
        "C:\\platform-tools\\adb.exe",
      );
    }
  } else if (platform === "darwin") {
    wellKnownRoots.push(
      join(homeDir, "Library", "Android", "sdk"),
      "/opt/homebrew/share/android-commandlinetools",
      "/usr/local/share/android-commandlinetools",
    );
  } else {
    wellKnownRoots.push(
      join(homeDir, "Android", "Sdk"),
      "/opt/android-sdk",
      "/usr/lib/android-sdk",
    );
  }

  for (const dir of wellKnownRoots) {
    if (!existsSync(dir)) {
      continue;
    }
    if (sdkRoot === null) {
      sdkRoot = dir;
    }
    const adbCandidate = join(dir, "platform-tools", adbBin);
    if (isExistingFile(adbCandidate)) {
      return finish({ sdkRoot: dir, adbPath: adbCandidate });
    }
  }

  for (const directAdb of directAdbCandidates) {
    if (isExistingFile(directAdb)) {
      return finish({
        sdkRoot: sdkRoot ?? inferAndroidSdkRootFromAdb(directAdb),
        adbPath: directAdb,
      });
    }
  }

  return finish({ sdkRoot, adbPath: null });
}

export async function defaultDetectAndroidSdkAsync(
  options: {
    env?: Record<string, string | undefined>;
    platform?: NodeJS.Platform;
    homeDir?: string;
    scanWellKnownDirs?: boolean;
    deepScan?: boolean;
    bypassCache?: boolean;
  } = {},
): Promise<{
  sdkRoot: string | null;
  adbPath: string | null;
}> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? homedir();
  const scanWellKnownDirs = options.scanWellKnownDirs !== false;
  const deepScan = options.deepScan === true;
  const useCache = options.bypassCache !== true;
  const cacheKey = useCache
    ? buildAndroidSdkCacheKey(env, platform, homeDir, scanWellKnownDirs, deepScan)
    : "";
  if (useCache) {
    const cached = getTtlCached(androidSdkCache, cacheKey);
    if (cached.hit) return { ...cached.value };
  }
  const finish = (result: { sdkRoot: string | null; adbPath: string | null }) => {
    if (useCache) {
      setTtlCached(
        androidSdkCache,
        cacheKey,
        result,
        result.adbPath !== null || result.sdkRoot !== null,
      );
    }
    return result;
  };

  const adbBin = platform === "win32" ? "adb.exe" : "adb";

  const envCandidates: string[] = [];
  const bootstrapCfgCandidates = [join(homeDir, ".prismux", "device", "bootstrap-config.json")];
  for (const cfgPath of bootstrapCfgCandidates) {
    try {
      if (existsSync(cfgPath)) {
        const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as { sdkRoot?: unknown };
        if (typeof parsed.sdkRoot === "string" && parsed.sdkRoot.trim().length > 0) {
          envCandidates.push(resolve(parsed.sdkRoot.trim()));
        }
      }
    } catch {
      // Ignore invalid or unreadable bootstrap-config.json
    }
  }
  const envHome = env["ANDROID_HOME"]?.trim();
  const envSdkRoot = env["ANDROID_SDK_ROOT"]?.trim();
  if (envHome) envCandidates.push(resolve(envHome));
  if (envSdkRoot) envCandidates.push(resolve(envSdkRoot));

  let sdkRoot: string | null = null;

  for (const dir of envCandidates) {
    if (!(await pathExistsAsync(dir))) {
      continue;
    }
    if (sdkRoot === null) {
      sdkRoot = basename(dir).toLowerCase() === "platform-tools" ? dirname(dir) : dir;
    }
    const nestedAdb = join(dir, "platform-tools", adbBin);
    if (await isExistingFileAsync(nestedAdb)) {
      return finish({ sdkRoot: dir, adbPath: nestedAdb });
    }
    const directAdb = join(dir, adbBin);
    if (await isExistingFileAsync(directAdb)) {
      return finish({
        sdkRoot: inferAndroidSdkRootFromAdb(directAdb) ?? sdkRoot,
        adbPath: directAdb,
      });
    }
  }

  const pathAdb = findExecutableOnPath([adbBin], { env, platform });
  if (pathAdb) {
    return finish({
      sdkRoot: sdkRoot ?? inferAndroidSdkRootFromAdb(pathAdb),
      adbPath: pathAdb,
    });
  }

  if (!scanWellKnownDirs) {
    return finish({ sdkRoot, adbPath: null });
  }

  const wellKnownRoots: string[] = [];
  const directAdbCandidates: string[] = [];

  if (platform === "win32") {
    const userProfile = env["USERPROFILE"]?.trim() || homeDir;
    const localAppData = env["LOCALAPPDATA"]?.trim() || join(userProfile, "AppData", "Local");
    wellKnownRoots.push(
      join(localAppData, "Android", "Sdk"),
      join(userProfile, "AppData", "Local", "Android", "Sdk"),
    );
    directAdbCandidates.push(
      join(localAppData, "Microsoft", "WinGet", "Links", "adb.exe"),
      ...(await scanWinGetPlatformToolsCandidatesAsync(localAppData)),
      join(userProfile, "scoop", "shims", "adb.exe"),
      join(userProfile, "scoop", "apps", "adb", "current", "platform-tools", "adb.exe"),
    );
    if (deepScan) {
      wellKnownRoots.push("C:\\Android\\Sdk", "D:\\Android\\Sdk");
      directAdbCandidates.push(
        "C:\\ProgramData\\chocolatey\\bin\\adb.exe",
        "C:\\platform-tools\\adb.exe",
      );
    }
  } else if (platform === "darwin") {
    wellKnownRoots.push(
      join(homeDir, "Library", "Android", "sdk"),
      "/opt/homebrew/share/android-commandlinetools",
      "/usr/local/share/android-commandlinetools",
    );
  } else {
    wellKnownRoots.push(
      join(homeDir, "Android", "Sdk"),
      "/opt/android-sdk",
      "/usr/lib/android-sdk",
    );
  }

  for (const dir of wellKnownRoots) {
    if (!(await pathExistsAsync(dir))) {
      continue;
    }
    if (sdkRoot === null) {
      sdkRoot = dir;
    }
    const adbCandidate = join(dir, "platform-tools", adbBin);
    if (await isExistingFileAsync(adbCandidate)) {
      return finish({ sdkRoot: dir, adbPath: adbCandidate });
    }
  }

  for (const directAdb of directAdbCandidates) {
    if (await isExistingFileAsync(directAdb)) {
      return finish({
        sdkRoot: sdkRoot ?? inferAndroidSdkRootFromAdb(directAdb),
        adbPath: directAdb,
      });
    }
  }

  return finish({ sdkRoot, adbPath: null });
}

async function detectLocalToolchainPackageAsync(
  packageBinary: string,
  dataDir: string,
): Promise<string | null> {
  const onPath = findExecutableOnPath([packageBinary], {
    extraDirs: getDefaultCliExtraDirs(),
  });
  if (onPath) {
    return onPath;
  }

  const binExt = process.platform === "win32" ? ".cmd" : "";
  const home = homedir();

  // Check real DeviceToolchain installation layout: <baseDir>/tools/<pkg>/<version>/node_modules/<pkg>
  const toolBaseDirs = Array.from(
    new Set([
      join(dataDir, "tools", packageBinary),
      join(home, ".prismux", "tools", packageBinary),
    ]),
  );
  for (const pkgRoot of toolBaseDirs) {
    try {
      const entries = await readdirAsync(pkgRoot);
      for (const versionDir of entries) {
        const versionPath = join(pkgRoot, versionDir);
        const candidates = [
          join(versionPath, "node_modules", ".bin", `${packageBinary}${binExt}`),
          join(versionPath, "node_modules", packageBinary, "package.json"),
        ];
        for (const candidate of candidates) {
          if (await pathExistsAsync(candidate)) {
            return candidate;
          }
        }
      }
    } catch {
      // Directory does not exist yet
    }
  }

  const legacyRoots = Array.from(
    new Set([join(dataDir, "device-toolchain"), join(home, ".prismux", "device-toolchain")]),
  );

  for (const root of legacyRoots) {
    const candidates = [
      join(root, "node_modules", ".bin", `${packageBinary}${binExt}`),
      join(root, "node_modules", packageBinary, "package.json"),
    ];
    for (const candidate of candidates) {
      if (await pathExistsAsync(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

function withTimeoutFallback<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: () => T,
): Promise<T> {
  return new Promise<T>((resolvePromise) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolvePromise(fallback());
      }
    }, timeoutMs);
    timer.unref?.();

    promise
      .then((value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolvePromise(value);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolvePromise(fallback());
        }
      });
  });
}

function computeGroupStatus(items: readonly DiagnosticCheckItem[]): DiagnosticCheckStatus {
  if (items.some((item) => item.status === "error")) {
    return "error";
  }
  if (items.some((item) => item.status === "degraded")) {
    return "degraded";
  }
  return "ok";
}

/**
 * Full-system asynchronous health & environment diagnostics service.
 * Runs all 6 groups in parallel with per-check timeouts, a hard <3s global budget,
 * and a 30s response cache (bypassable via `?force=1`).
 *
 * Security redline: AI Provider CLI probes ONLY inspect binary presence & `--version`;
 * NEVER reads any OAuth tokens, Keyring entries, or credential files.
 */
export class ServiceDiagnosticsService {
  private readonly opts: ServiceDiagnosticsOptions;
  private readonly cacheTtlMs: number;
  private readonly singleCheckTimeoutMs: number;
  private readonly cliCheckTimeoutMs: number;
  private readonly globalBudgetMs: number;
  private readonly customCliProbe: boolean;
  private readonly usesCustomCliProbe: boolean;
  private readonly cliProbeFn: (
    command: string,
    args: string[],
    timeoutMs: number,
  ) => Promise<CliProbeResult>;
  private readonly networkProbeFn: (
    url: string,
    timeoutMs: number,
    headers?: Record<string, string>,
    method?: "HEAD" | "GET",
  ) => Promise<NetworkProbeResult>;
  private readonly customDetectAndroidSdkFn:
    | (() => { sdkRoot: string | null; adbPath: string | null })
    | undefined;
  private readonly resolve7zaFn: () => string | null;
  private readonly refreshEnvFn: () => Promise<WindowsEnvRefreshResult | void> | void;
  private readonly providerProbeService: PrismuxProviderProbeService;
  private configuredProvidersSource:
    | readonly string[]
    | (() => readonly string[] | null | undefined)
    | undefined;

  private readonly cachedReports = new Map<string, ServiceDiagnosticsResponse>();
  private readonly inflightRuns = new Map<string, Promise<ServiceDiagnosticsResponse>>();
  private generation = 0;

  constructor(options: ServiceDiagnosticsOptions) {
    this.opts = options;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.singleCheckTimeoutMs = Math.min(
      options.singleCheckTimeoutMs ?? DEFAULT_SINGLE_CHECK_TIMEOUT_MS,
      2_500,
    );
    // Installed CLI cold-start probes on Windows get a dedicated timeout decoupled from
    // slow network mirrors; explicit test overrides (`singleCheckTimeoutMs`) are still honored.
    this.cliCheckTimeoutMs =
      options.singleCheckTimeoutMs !== undefined
        ? Math.min(options.singleCheckTimeoutMs, 5_000)
        : DEFAULT_DIAGNOSTICS_CLI_TIMEOUT_MS;
    this.globalBudgetMs = Math.min(options.globalBudgetMs ?? DEFAULT_GLOBAL_BUDGET_MS, 6_000);
    this.customCliProbe = options.cliProbe !== undefined;
    this.cliProbeFn = options.cliProbe ?? defaultCliProbe;
    this.networkProbeFn = options.networkProbe ?? defaultNetworkProbe;
    this.customDetectAndroidSdkFn = options.detectAndroidSdk;
    this.resolve7zaFn =
      options.resolve7za ?? (() => this.opts.appUpdater?.resolve7zaPath() ?? resolve7zaBinary());
    this.refreshEnvFn =
      options.refreshEnv ??
      (() =>
        refreshWindowsEnvironmentFromRegistry({
          timeoutMs: Math.min(600, this.singleCheckTimeoutMs),
        }));
    this.configuredProvidersSource = options.configuredProviders;
    if (options.providerProbeService && !options.cliProbe) {
      this.providerProbeService = options.providerProbeService;
    } else {
      this.providerProbeService = new PrismuxProviderProbeService({
        coreRpcClient: options.coreRpcClient ?? options.t3RpcClient,
        cliTimeoutMs: this.cliCheckTimeoutMs,
        ...(options.cliProbe ? { cliProbe: options.cliProbe } : {}),
        refreshEnv: this.refreshEnvFn,
        ...(options.configuredProviders !== undefined
          ? { configuredProviders: options.configuredProviders }
          : {}),
      });
    }
    this.usesCustomCliProbe = this.customCliProbe || this.providerProbeService.hasCustomCliProbe();
  }

  setConfiguredProviders(providers: readonly string[] | null): void {
    this.configuredProvidersSource = providers ?? undefined;
    this.providerProbeService.setConfiguredProviders(providers);
    this.cachedReports.clear();
  }

  private resolveScopedProviderIds(options: RunDiagnosticsOptions): string[] | null {
    if (options.includeAll === true) {
      return null;
    }
    const rawList =
      options.providers !== undefined && options.providers !== null
        ? options.providers
        : typeof this.configuredProvidersSource === "function"
          ? this.configuredProvidersSource()
          : this.configuredProvidersSource;
    if (rawList === undefined || rawList === null) {
      return null;
    }
    const seen = new Set<string>();
    const canonical: string[] = [];
    for (const raw of rawList) {
      const id = canonicalizeProbeProviderId(raw);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      canonical.push(id);
    }
    canonical.sort();
    return canonical;
  }

  setCoreToken(token: string): void {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      return;
    }
    this.opts.coreToken = trimmed;
    this.clearCache();
  }

  clearCache(): void {
    this.generation += 1;
    this.cachedReports.clear();
    this.inflightRuns.clear();
    if (!this.usesCustomCliProbe) {
      clearCliDiscoveryCaches();
    }
    this.providerProbeService.clearCache();
  }

  invalidateCache(): void {
    this.clearCache();
  }

  async runDiagnostics(
    forceOrOptions: boolean | RunDiagnosticsOptions = false,
  ): Promise<ServiceDiagnosticsResponse> {
    const opts: RunDiagnosticsOptions =
      typeof forceOrOptions === "boolean" ? { force: forceOrOptions } : forceOrOptions;
    const force = opts.force === true;
    const deepScan = opts.deepScan === true;
    const scopedProviders = this.resolveScopedProviderIds(opts);
    const scopeKey = `${scopedProviders === null ? "all" : scopedProviders.length === 0 ? "none" : scopedProviders.join(",")}:${deepScan ? "deep" : "std"}`;

    const now = Date.now();
    const cachedReport = this.cachedReports.get(scopeKey);
    if (!force && cachedReport !== undefined && now - cachedReport.checkedAt < this.cacheTtlMs) {
      return {
        ...cachedReport,
        cached: true,
      };
    }

    const existingInflight = this.inflightRuns.get(scopeKey);
    if (!force && existingInflight !== undefined) {
      return existingInflight;
    }

    if (force) {
      this.generation += 1;
      this.cachedReports.clear();
      if (!this.usesCustomCliProbe) {
        clearCliDiscoveryCaches();
      }
      this.providerProbeService.clearCache();
    }

    const runGeneration = this.generation;
    const run = this.executeAllChecks(runGeneration, {
      force,
      deepScan,
      scopedProviders,
      scopeKey,
    }).finally(() => {
      if (this.inflightRuns.get(scopeKey) === run) {
        this.inflightRuns.delete(scopeKey);
      }
    });
    this.inflightRuns.set(scopeKey, run);
    return run;
  }

  private async executeAllChecks(
    runGeneration: number,
    ctx: {
      force: boolean;
      deepScan: boolean;
      scopedProviders: string[] | null;
      scopeKey: string;
    },
  ): Promise<ServiceDiagnosticsResponse> {
    const startedAt = performance.now();
    const budget = this.globalBudgetMs;

    // Refresh Windows HKLM + HKCU environment variables before probing so
    // newly installed CLIs / WinGet tools / SDK variables take effect immediately.
    const envRefreshTimeoutMs = Math.min(650, Math.max(150, Math.floor(budget / 3)));
    await withTimeoutFallback(
      Promise.resolve().then(() => this.refreshEnvFn()),
      envRefreshTimeoutMs,
      () => undefined,
    );

    const elapsedAfterEnvMs = Math.max(0, performance.now() - startedAt);
    const remainingBudget = Math.max(400, budget - elapsedAfterEnvMs);
    const perCheckTimeout = Math.min(this.singleCheckTimeoutMs, remainingBudget);
    const cliPerCheckTimeout = Math.min(this.cliCheckTimeoutMs, remainingBudget);

    const allowedProviderSet = ctx.scopedProviders !== null ? new Set(ctx.scopedProviders) : null;
    const providerSpecsToProbe = PRISMUX_PROBE_PROVIDER_SPECS.filter(
      (spec) => allowedProviderSet === null || allowedProviderSet.has(spec.providerId),
    );

    const checkSpecs: Array<{
      id: string;
      category: DiagnosticCategoryId;
      name: string;
      settingsRoute?: string;
      timeoutMs?: number;
      onTimeout?: () => DiagnosticCheckItem | null;
      run: () => Promise<DiagnosticCheckItem | null>;
    }> = [
      // a. 宿主核心 (4)
      {
        id: "host.daemon",
        category: "host_core",
        name: "Prismux Daemon",
        run: async () => this.checkDaemonCore(),
      },
      {
        id: "host.core_server",
        category: "host_core",
        name: "Prismux Server",
        run: () => this.checkCoreServer(perCheckTimeout),
      },
      {
        id: "host.electron_bridge",
        category: "host_core",
        name: "Electron Bridge",
        run: async () => this.checkElectronBridge(),
      },
      {
        id: "host.resource_monitor",
        category: "host_core",
        name: "Resource Monitor",
        run: async () => this.checkResourceMonitor(),
      },

      // b. 记忆与同步 (3)
      {
        id: "memory.sqlite_wal",
        category: "memory_sync",
        name: "memory.db (SQLite WAL + FTS5)",
        settingsRoute: "/settings/memory",
        run: () => this.checkMemoryDb(),
      },
      {
        id: "memory.sqlite_vec",
        category: "memory_sync",
        name: "sqlite-vec 混合向量引擎",
        settingsRoute: "/settings/memory",
        run: async () => this.checkSqliteVec(),
      },
      {
        id: "sync.vault",
        category: "memory_sync",
        name: "SyncVault 加密同步通道",
        settingsRoute: "/settings/sync",
        run: async () => this.checkSyncVault(),
      },

      // c. AI Provider CLI — scoped to configured providers when specified; ZERO OAuth/keyring reads
      ...providerSpecsToProbe.map((spec) => ({
        id: spec.diagId,
        category: "ai_providers" as const,
        name: spec.diagName,
        settingsRoute: "/settings/providers",
        timeoutMs: cliPerCheckTimeout,
        ...(!this.usesCustomCliProbe
          ? {
              // Rule A & B: NEVER emit a degraded timeout card for an uninstalled CLI, and
              // gracefully accept installed binaries whose auth mode resolved even if --version was slow.
              onTimeout: () => this.buildFastProviderTimeoutFallback(spec),
            }
          : {}),
        run: () =>
          this.checkProviderViaUnifiedProbe(
            spec.providerId,
            cliPerCheckTimeout,
            ctx.force,
            ctx.deepScan,
          ),
      })),

      // d. 模拟器与媒体工具 (7)
      {
        id: "tool.7zip",
        category: "simulators_media",
        name: "7za / 7z 解压工具",
        settingsRoute: "/settings/updates",
        timeoutMs: cliPerCheckTimeout,
        run: () => this.check7Zip(cliPerCheckTimeout),
      },
      {
        id: "tool.steam_431960",
        category: "simulators_media",
        name: "Steam Workshop 431960 (Wallpaper Engine)",
        settingsRoute: "/settings/wallpaper",
        run: () => this.checkSteam431960(),
      },
      {
        id: "tool.android_sdk",
        category: "simulators_media",
        name: "Android SDK / 模拟器",
        settingsRoute: "/settings/devices",
        timeoutMs: cliPerCheckTimeout,
        run: () => this.checkAndroidSdk(cliPerCheckTimeout, ctx.force, ctx.deepScan),
      },
      {
        id: "tool.ffmpeg",
        category: "simulators_media",
        name: "ffmpeg (libx264)",
        settingsRoute: "/settings/devices",
        timeoutMs: cliPerCheckTimeout,
        run: () => this.checkFfmpegLibx264(cliPerCheckTimeout),
      },
      {
        id: "tool.expo_device_hub",
        category: "simulators_media",
        name: "expo-device-hub",
        settingsRoute: "/settings/devices",
        run: () =>
          this.checkDeviceToolchainBinary(
            "tool.expo_device_hub",
            "expo-device-hub",
            "expo-device-hub",
          ),
      },
      {
        id: "tool.agent_device",
        category: "simulators_media",
        name: "agent-device",
        settingsRoute: "/settings/devices",
        run: () =>
          this.checkDeviceToolchainBinary("tool.agent_device", "agent-device", "agent-device"),
      },
      {
        id: "tool.git",
        category: "simulators_media",
        name: "Git",
        timeoutMs: cliPerCheckTimeout,
        run: () =>
          this.checkGenericCliTool({
            id: "tool.git",
            name: "Git",
            command: "git",
            args: ["--version"],
            fixAction: "安装 Git 并加入 PATH",
            fixCommand: "winget install --id Git.Git -e",
            timeoutMs: cliPerCheckTimeout,
            force: ctx.force,
            deepScan: ctx.deepScan,
          }),
      },
      {
        id: "tool.gh",
        category: "simulators_media",
        name: "GitHub CLI (gh)",
        timeoutMs: cliPerCheckTimeout,
        run: () =>
          this.checkGenericCliTool({
            id: "tool.gh",
            name: "GitHub CLI (gh)",
            command: "gh",
            args: ["--version"],
            fixAction: "按需安装 GitHub CLI（仅做版本探测）",
            fixCommand: "winget install --id GitHub.cli -e",
            timeoutMs: cliPerCheckTimeout,
            force: ctx.force,
            deepScan: ctx.deepScan,
          }),
      },

      // e. 网络与镜像源 (5)
      {
        id: "mirror.github_releases",
        category: "network_mirrors",
        name: "GitHub Releases",
        settingsRoute: "/settings/updates",
        run: () =>
          this.checkMirrorEndpoint({
            id: "mirror.github_releases",
            name: "GitHub Releases",
            url: `${UPDATE_ENDPOINTS.githubWebBase}/${UPDATE_ENDPOINTS.githubOwner}/${UPDATE_ENDPOINTS.githubRepo}/releases/latest`,
            headers: {
              accept: "text/html,application/xhtml+xml,*/*;q=0.8",
            },
            fixAction: "可在「软件更新」切换国内镜像或配置自定义代理前缀",
            settingsRoute: "/settings/updates",
            timeoutMs: perCheckTimeout,
          }),
      },
      {
        id: "mirror.gitee_releases",
        category: "network_mirrors",
        name: "Gitee Releases（国内源）",
        settingsRoute: "/settings/updates",
        run: () =>
          this.checkMirrorEndpoint({
            id: "mirror.gitee_releases",
            name: "Gitee Releases（国内源）",
            url: `${UPDATE_ENDPOINTS.giteeWebBase}/${UPDATE_ENDPOINTS.giteeOwner}/${UPDATE_ENDPOINTS.giteeRepo}/releases/latest`,
            headers: {
              accept: "text/html,application/xhtml+xml,*/*;q=0.8",
            },
            fixAction: "可在「软件更新」切换为海外 GitHub 源",
            settingsRoute: "/settings/updates",
            timeoutMs: perCheckTimeout,
          }),
      },
      {
        id: "mirror.npmjs",
        category: "network_mirrors",
        name: "npmjs Registry",
        settingsRoute: "/settings/plugins",
        run: () =>
          this.checkMirrorEndpoint({
            id: "mirror.npmjs",
            name: "npmjs Registry",
            url: `${UPDATE_ENDPOINTS.npmRegistry}/-/ping`,
            fixAction: "可在「软件更新」将插件源切换至 npmmirror 国内镜像",
            settingsRoute: "/settings/updates",
            timeoutMs: perCheckTimeout,
          }),
      },
      {
        id: "mirror.npmmirror",
        category: "network_mirrors",
        name: "npmmirror 国内镜像",
        settingsRoute: "/settings/plugins",
        run: () =>
          this.checkMirrorEndpoint({
            id: "mirror.npmmirror",
            name: "npmmirror 国内镜像",
            url: `${UPDATE_ENDPOINTS.npmMirrorRegistry}/-/ping`,
            fixAction: "检查网络连接或切换至 npmjs 官方源",
            settingsRoute: "/settings/updates",
            timeoutMs: perCheckTimeout,
          }),
      },
      {
        id: "mirror.huggingface",
        category: "network_mirrors",
        name: "HuggingFace / HF-Mirror",
        run: () => this.checkHuggingFaceMirror(perCheckTimeout),
      },

      // f. 沉睡内核状态摘要 (3) — read-only summaries
      {
        id: "engine.overnight_factory",
        category: "dormant_engines",
        name: "OvernightFactory（夜间全自动工场）",
        run: async () => this.checkOvernightFactory(),
      },
      {
        id: "engine.lifecycle_hook_bus",
        category: "dormant_engines",
        name: "LifecycleHookBus（生命周期钩子总线）",
        run: async () => this.checkLifecycleHookBus(),
      },
      {
        id: "engine.worktree_sandbox",
        category: "dormant_engines",
        name: "WorktreeSandbox（工作树隔离沙箱）",
        run: async () => this.checkWorktreeSandbox(),
      },
    ];

    const settledRaw = await Promise.all(
      checkSpecs.map((spec) => {
        const effectiveTimeout = spec.timeoutMs ?? perCheckTimeout;
        const guardTimeout = Math.min(effectiveTimeout + 250, remainingBudget);
        return withTimeoutFallback<DiagnosticCheckItem | null>(
          spec.run(),
          guardTimeout,
          (): DiagnosticCheckItem | null => {
            if (spec.onTimeout) {
              return spec.onTimeout();
            }
            return {
              id: spec.id,
              category: spec.category,
              name: spec.name,
              status: "degraded",
              summary: `探测超时（>${effectiveTimeout}ms），已跳过以保护整体体检响应速度`,
              ...(spec.settingsRoute !== undefined ? { settingsRoute: spec.settingsRoute } : {}),
            };
          },
        );
      }),
    );
    const settledItems = settledRaw.filter((item): item is DiagnosticCheckItem => item !== null);

    const groups: DiagnosticGroupSummary[] = DIAGNOSTIC_CATEGORIES.map((catId) => {
      const catItems = settledItems.filter((item) => item.category === catId);
      const okCount = catItems.filter((i) => i.status === "ok").length;
      const degradedCount = catItems.filter((i) => i.status === "degraded").length;
      const errorCount = catItems.filter((i) => i.status === "error").length;
      const label = CATEGORY_LABELS[catId];
      return {
        id: catId,
        label,
        title: label,
        status: computeGroupStatus(catItems),
        okCount,
        degradedCount,
        errorCount,
        items: catItems,
      };
    });

    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    const okTotal = settledItems.filter((i) => i.status === "ok").length;
    const degradedTotal = settledItems.filter((i) => i.status === "degraded").length;
    const errorTotal = settledItems.filter((i) => i.status === "error").length;

    const report: ServiceDiagnosticsResponse = {
      ok: true,
      checkedAt: Date.now(),
      durationMs,
      cached: false,
      summary: {
        total: settledItems.length,
        ok: okTotal,
        degraded: degradedTotal,
        error: errorTotal,
      },
      groups,
      items: settledItems,
    };

    if (runGeneration === this.generation) {
      if (this.cachedReports.size >= 8 && !this.cachedReports.has(ctx.scopeKey)) {
        const oldest = this.cachedReports.keys().next().value;
        if (oldest !== undefined) {
          this.cachedReports.delete(oldest);
        }
      }
      this.cachedReports.set(ctx.scopeKey, report);
    }
    return report;
  }

  private checkDaemonCore(): DiagnosticCheckItem {
    const uptimeSec = Math.max(0, Math.round((Date.now() - this.opts.startedAt) / 1000));
    return {
      id: "host.daemon",
      category: "host_core",
      name: "Prismux Daemon",
      status: "ok",
      version: this.opts.version,
      summary: `运行正常（v${this.opts.version}，已运行 ${uptimeSec}s）`,
      detail: `PID ${process.pid} · 数据目录 ${this.opts.dataDir}`,
    };
  }

  private async checkCoreServer(timeoutMs: number): Promise<DiagnosticCheckItem> {
    const sup = (this.opts.coreSupervisor ?? this.opts.t3Supervisor)?.getStatus();
    const rpc = (this.opts.coreRpcClient ?? this.opts.t3RpcClient)?.getStatus();
    const connected = rpc?.connected ?? false;
    if (connected) {
      return {
        id: "host.core_server",
        category: "host_core",
        name: "Prismux Server",
        status: "ok",
        summary: `已连接${sup?.pid ? `（PID ${sup.pid}）` : ""}`,
        detail: rpc?.wsUrl ? `RPC: ${rpc.wsUrl}` : undefined,
      };
    }

    const rawCandidates = [
      this.opts.coreServerUrl,
      this.opts.coreServerUrl,
      process.env["PRISMUX_SERVER_URL"],
      process.env["PRISMUX_CORE_SERVER_URL"],
      process.env["PRISMUX_CORE_SERVER_URL"],
      sup?.healthUrl,
      rpc?.wsUrl,
    ];
    const probeUrls: string[] = [];
    for (const raw of rawCandidates) {
      if (typeof raw !== "string") {
        continue;
      }
      const normalized = normalizeCoreHttpProbeUrl(raw);
      if (normalized !== null && !probeUrls.includes(normalized)) {
        probeUrls.push(normalized);
      }
    }

    if (probeUrls.length > 0) {
      const probeHeaders: Record<string, string> = {
        accept: "*/*",
      };
      const serverToken = (this.opts.coreToken ?? this.opts.t3Token)?.trim();
      if (serverToken && serverToken.length > 0) {
        probeHeaders["authorization"] = `Bearer ${serverToken}`;
      }

      let lastProbeError: string | undefined;
      for (const probeUrl of probeUrls) {
        const probed = await this.networkProbeFn(probeUrl, timeoutMs, probeHeaders, "GET");
        const httpAlive =
          probed.reachable ||
          (probed.statusCode !== null && probed.statusCode >= 200 && probed.statusCode < 500);
        if (httpAlive) {
          let hostLabel = probeUrl;
          try {
            hostLabel = new URL(probeUrl).host;
          } catch {
            // keep full URL label
          }
          const codeLabel = probed.statusCode !== null ? `HTTP ${probed.statusCode}` : "HTTP OK";
          const latencySuffix = probed.latencyMs !== null ? ` · ${probed.latencyMs}ms` : "";
          return {
            id: "host.core_server",
            category: "host_core",
            name: "Prismux Server",
            status: "ok",
            ...(probed.latencyMs !== null ? { latencyMs: probed.latencyMs } : {}),
            summary: sup?.pid
              ? `运行中（PID ${sup.pid} · ${codeLabel}${latencySuffix}）`
              : `桌面托管运行中（${hostLabel} · ${codeLabel}${latencySuffix}）`,
            detail: `HTTP 存活探测通过：${probeUrl}`,
          };
        }
        lastProbeError = probed.error ?? lastProbeError;
      }

      if (sup?.state === "running") {
        return {
          id: "host.core_server",
          category: "host_core",
          name: "Prismux Server",
          status: "degraded",
          summary: `进程已启动（PID ${sup.pid ?? "?"}），HTTP/RPC 就绪探测中`,
          detail: lastProbeError ?? rpc?.lastError ?? sup.lastError,
        };
      }

      let firstHost = probeUrls[0]!;
      try {
        firstHost = new URL(probeUrls[0]!).host;
      } catch {
        // keep full URL
      }
      return {
        id: "host.core_server",
        category: "host_core",
        name: "Prismux Server",
        status: "degraded",
        summary: `Prismux Server 未响应（${firstHost}）`,
        detail:
          lastProbeError ?? sup?.lastError ?? rpc?.lastError ?? `HTTP 探测未连通：${probeUrls[0]}`,
      };
    }

    if (sup?.state === "running") {
      return {
        id: "host.core_server",
        category: "host_core",
        name: "Prismux Server",
        status: "degraded",
        summary: `进程已启动（PID ${sup.pid ?? "?"}），RPC 重连中`,
        detail: rpc?.lastError ?? sup.lastError,
      };
    }
    return {
      id: "host.core_server",
      category: "host_core",
      name: "Prismux Server",
      status: "degraded",
      summary: "独立模式或未附加 Prismux Server 监督器",
      detail: sup?.lastError ?? rpc?.lastError ?? "可由桌面宿主托管连接",
    };
  }

  private checkElectronBridge(): DiagnosticCheckItem {
    const hasMainPid = Boolean(process.env["PRISMUX_MAIN_PID"]?.trim());
    const hasResourcesPath = Boolean(
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
    );
    if (!this.opts.headless || hasMainPid || hasResourcesPath) {
      return {
        id: "host.electron_bridge",
        category: "host_core",
        name: "Electron Bridge",
        status: "ok",
        summary: "桌面宿主桥接模式就绪",
        detail: hasMainPid
          ? `宿主主进程 PID ${process.env["PRISMUX_MAIN_PID"]}`
          : "已启用桌面窗口桥接上下文",
      };
    }
    return {
      id: "host.electron_bridge",
      category: "host_core",
      name: "Electron Bridge",
      status: "degraded",
      summary: "当前为无头守护模式（--headless）",
      detail: "从 Prismux 桌面客户端启动后自动接通原生 Electron Bridge",
    };
  }

  private checkResourceMonitor(): DiagnosticCheckItem {
    const ptyCount = this.opts.ptyPool?.listSessions().length ?? 0;
    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    return {
      id: "host.resource_monitor",
      category: "host_core",
      name: "Resource Monitor",
      status: this.opts.resourceMonitor ? "ok" : "degraded",
      summary: this.opts.resourceMonitor
        ? `采样正常（Daemon ${rssMb} MB · ${ptyCount} 个 PTY）`
        : "资源监控服务未挂载",
      detail: `平台 ${process.platform}`,
    };
  }

  private async checkMemoryDb(): Promise<DiagnosticCheckItem> {
    const dbPath = this.opts.memoryDbPath ?? join(this.opts.dataDir, "data", "memory.db");
    if (!this.opts.memoryStore) {
      return {
        id: "memory.sqlite_wal",
        category: "memory_sync",
        name: "memory.db (SQLite WAL + FTS5)",
        status: "error",
        summary: "记忆存储未初始化",
        settingsRoute: "/settings/memory",
      };
    }
    let exists = dbPath === ":memory:";
    let sizeKb: number | null = null;
    if (!exists) {
      try {
        const st = await statAsync(dbPath);
        exists = true;
        sizeKb = Math.round((st.size / 1024) * 10) / 10;
      } catch {
        exists = false;
      }
    }
    return {
      id: "memory.sqlite_wal",
      category: "memory_sync",
      name: "memory.db (SQLite WAL + FTS5)",
      status: exists ? "ok" : "degraded",
      summary: exists
        ? `SQLite WAL + FTS5 就绪${sizeKb !== null ? `（${sizeKb} KB）` : ""}`
        : "memory.db 尚未落盘",
      detail: dbPath,
      settingsRoute: "/settings/memory",
    };
  }

  private checkSqliteVec(): DiagnosticCheckItem {
    const vecStatus = this.opts.memoryStore?.getVectorExtensionStatus();
    const loaded = vecStatus?.loaded ?? this.opts.memoryStore?.isVectorSearchEnabled() ?? false;
    if (loaded) {
      const version = vecStatus?.version ?? null;
      const extPath = vecStatus?.extensionPath ?? null;
      return {
        id: "memory.sqlite_vec",
        category: "memory_sync",
        name: "sqlite-vec 混合向量引擎",
        status: "ok",
        ...(version !== null ? { version } : {}),
        summary: version
          ? `FTS5 + sqlite-vec 混合态（vec0 ${version}）`
          : "FTS5 + sqlite-vec 混合态",
        detail: extPath
          ? `已加载 vec0 原生向量扩展（${extPath}），支持 RRF 混合检索。`
          : "已加载 vec0 原生向量扩展，支持 RRF 混合检索。",
        settingsRoute: "/settings/memory",
      };
    }
    const reason = vecStatus?.error?.trim();
    return {
      id: "memory.sqlite_vec",
      category: "memory_sync",
      name: "sqlite-vec 混合向量引擎",
      status: "degraded",
      summary: "FTS5 降级态（缺 vec0.dll，无兼容风险）",
      detail: reason
        ? `当前自动使用 SQLite FTS5 trigram 全文检索（${reason}），记忆读写与隔离完全正常。`
        : "当前自动使用 SQLite FTS5 trigram 全文检索，记忆读写与隔离完全正常。",
      settingsRoute: "/settings/memory",
    };
  }

  private checkSyncVault(): DiagnosticCheckItem {
    if (!this.opts.syncVault) {
      return {
        id: "sync.vault",
        category: "memory_sync",
        name: "SyncVault 加密同步通道",
        status: "degraded",
        summary: "SyncVault 引擎未启用",
        settingsRoute: "/settings/sync",
      };
    }
    const status = this.opts.syncVault.getStatus();
    const enabled = status.enabledChannels;
    if (enabled.length > 0) {
      return {
        id: "sync.vault",
        category: "memory_sync",
        name: "SyncVault 加密同步通道",
        status: "ok",
        summary: `已启用通道：${enabled.join(", ")}`,
        detail: status.portable.isPortable
          ? `便携模式 (${status.portable.dataDir})`
          : `看门狗 ${Math.round(status.watchdog.stallTimeoutMs / 1000)}s`,
        settingsRoute: "/settings/sync",
      };
    }
    return {
      id: "sync.vault",
      category: "memory_sync",
      name: "SyncVault 加密同步通道",
      status: "degraded",
      summary: "尚未启用远程加密同步通道（仅本地存储）",
      fixAction: "前往「云同步」配置 WebDAV / S3 / GitHub 加密同步",
      settingsRoute: "/settings/sync",
    };
  }

  private buildFastProviderTimeoutFallback(spec: ProviderProbeSpec): DiagnosticCheckItem | null {
    const fastSnap = this.providerProbeService.getFastFallbackSnapshotSync(spec.providerId);
    if (!fastSnap.installed) {
      // Rule A: uninstalled CLIs MUST be omitted, never rendered as degraded timeout cards.
      return null;
    }
    // Rule B: binary exists on disk and auth mode is resolved -> graceful `ok` fallback.
    return {
      id: spec.diagId,
      category: "ai_providers",
      name: spec.diagName,
      status: "ok",
      ...(fastSnap.version ? { version: fastSnap.version } : {}),
      summary: fastSnap.version
        ? `已安装（${fastSnap.version}）· ${fastSnap.authLabel}`
        : `已安装（版本探测较慢，已快速放行）· ${fastSnap.authLabel}`,
      detail: fastSnap.binaryPath ?? undefined,
      settingsRoute: "/settings/providers",
    };
  }

  private async checkProviderViaUnifiedProbe(
    providerId: string,
    timeoutMs: number,
    force = false,
    deepScan = false,
  ): Promise<DiagnosticCheckItem | null> {
    const spec: ProviderProbeSpec | undefined =
      this.providerProbeService.getProviderSpec(providerId);
    if (!spec) {
      return null;
    }
    const snapshot = await this.providerProbeService.probeProvider(providerId, {
      refresh: force,
      skipEnvRefresh: true,
      timeoutMs,
      deepScan,
    });
    if (!snapshot.installed) {
      // Optional AI Provider CLIs that are not installed on this machine are omitted
      // completely so uninstalled tools never surface as degraded warning cards.
      return null;
    }
    if (!snapshot.error && (snapshot.version || snapshot.status === "ready")) {
      return {
        id: spec.diagId,
        category: "ai_providers",
        name: spec.diagName,
        status: "ok",
        ...(snapshot.version ? { version: snapshot.version } : {}),
        ...(snapshot.latencyMs !== undefined ? { latencyMs: snapshot.latencyMs } : {}),
        summary: snapshot.version
          ? `已安装（${snapshot.version}）· ${snapshot.authLabel}`
          : `已安装（版本探测较慢，已快速放行）· ${snapshot.authLabel}`,
        detail: snapshot.binaryPath ?? undefined,
        settingsRoute: "/settings/providers",
      };
    }
    return {
      id: spec.diagId,
      category: "ai_providers",
      name: spec.diagName,
      status: "degraded",
      ...(snapshot.latencyMs !== undefined ? { latencyMs: snapshot.latencyMs } : {}),
      summary: snapshot.error
        ? "本机 CLI 启动或探测异常（需修复）"
        : "已发现可执行文件，但版本探测未返回",
      detail: snapshot.error ?? snapshot.binaryPath ?? undefined,
      fixAction: spec.fixAction,
      fixCommand: spec.fixCommand,
      settingsRoute: "/settings/providers",
    };
  }

  private async check7Zip(timeoutMs: number): Promise<DiagnosticCheckItem> {
    const binPath = this.resolve7zaFn();
    if (!binPath) {
      return {
        id: "tool.7zip",
        category: "simulators_media",
        name: "7za / 7z 解压工具",
        status: "degraded",
        summary: "未找到 7za.exe / 7z.exe（Gitee 分卷更新重组需要）",
        fixAction: "安装 7-Zip 或设置环境变量 PRISMUX_7ZA_PATH",
        fixCommand: "winget install --id 7zip.7zip -e",
        settingsRoute: "/settings/updates",
      };
    }
    const started = performance.now();
    let version: string | null = null;
    try {
      const { stdout } = await execSafeCli(binPath, ["i"], timeoutMs, {
        maxBuffer: 256 * 1024,
      });
      version = extractFirstVersionLine(stdout);
    } catch {
      // Presence alone is sufficient
    }
    return {
      id: "tool.7zip",
      category: "simulators_media",
      name: "7za / 7z 解压工具",
      status: "ok",
      version,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      summary: version ? `可用（${version}）` : "已就绪（可解压 Gitee 分卷安装包）",
      detail: binPath,
      settingsRoute: "/settings/updates",
    };
  }

  private async checkSteam431960(): Promise<DiagnosticCheckItem> {
    try {
      if (this.opts.wallpaperService) {
        const inv = await this.opts.wallpaperService.getInventory();
        const workshopCount = inv.workshopDirs.length;
        const steamItems = inv.items.filter((item) => item.source === "steam").length;
        if (workshopCount > 0) {
          return {
            id: "tool.steam_431960",
            category: "simulators_media",
            name: "Steam Workshop 431960 (Wallpaper Engine)",
            status: "ok",
            summary: `已接入 ${workshopCount} 个创意工坊目录（共 ${steamItems} 个壁纸）`,
            detail: inv.workshopDirs.join("; "),
            settingsRoute: "/settings/wallpaper",
          };
        }
      }
    } catch {
      // fall through to degraded state
    }

    return {
      id: "tool.steam_431960",
      category: "simulators_media",
      name: "Steam Workshop 431960 (Wallpaper Engine)",
      status: "degraded",
      summary: "未检测到 Steam 431960 创意工坊目录（可使用内置或本地壁纸）",
      fixAction: "前往「壁纸引擎」设置手动指定 Steam 根目录或自定义壁纸文件夹",
      settingsRoute: "/settings/wallpaper",
    };
  }

  private async checkAndroidSdk(
    timeoutMs: number,
    force = false,
    deepScan = false,
  ): Promise<DiagnosticCheckItem> {
    const detected = this.customDetectAndroidSdkFn
      ? this.customDetectAndroidSdkFn()
      : await defaultDetectAndroidSdkAsync({
          deepScan,
          bypassCache: force,
        });
    if (detected.adbPath) {
      let version: string | null = null;
      const started = performance.now();
      try {
        const { stdout } = await execSafeCli(detected.adbPath, ["version"], timeoutMs, {
          maxBuffer: 256 * 1024,
        });
        version = extractFirstVersionLine(stdout);
      } catch {
        // adb exists even if version failed
      }
      const isWin = process.platform === "win32";
      const emulatorPath = detected.sdkRoot
        ? join(detected.sdkRoot, "emulator", isWin ? "emulator.exe" : "emulator")
        : null;
      const avdmanagerPath = detected.sdkRoot
        ? join(
            detected.sdkRoot,
            "cmdline-tools",
            "latest",
            "bin",
            isWin ? "avdmanager.bat" : "avdmanager",
          )
        : null;
      const hasEmulator = emulatorPath ? await isExistingFileAsync(emulatorPath) : false;
      const hasAvdmanager = avdmanagerPath ? await isExistingFileAsync(avdmanagerPath) : false;
      const missingParts: string[] = [];
      if (!hasEmulator) missingParts.push("Android Emulator");
      if (!hasAvdmanager) missingParts.push("cmdline-tools (latest)");

      if (missingParts.length > 0) {
        return {
          id: "tool.android_sdk",
          category: "simulators_media",
          name: "Android SDK / 模拟器",
          status: "degraded",
          version,
          latencyMs: Math.max(0, Math.round(performance.now() - started)),
          summary: `仅检测到 adb（可连 USB 真机），但缺少 ${missingParts.join(" / ")}`,
          detail: detected.sdkRoot
            ? `SDK: ${detected.sdkRoot} · adb: ${detected.adbPath}`
            : detected.adbPath,
          fixAction: "前往「设置 -> 浏览器与设备」或侧边栏手机模拟器点击一键配置补齐",
          settingsRoute: "/settings/devices",
        };
      }

      return {
        id: "tool.android_sdk",
        category: "simulators_media",
        name: "Android SDK / 模拟器",
        status: "ok",
        version,
        latencyMs: Math.max(0, Math.round(performance.now() - started)),
        summary: version ? `SDK、adb 与模拟器均就绪（${version}）` : "SDK、adb 与模拟器均就绪",
        detail: detected.sdkRoot
          ? `SDK: ${detected.sdkRoot} · adb: ${detected.adbPath}`
          : detected.adbPath,
        settingsRoute: "/settings/devices",
      };
    }

    return {
      id: "tool.android_sdk",
      category: "simulators_media",
      name: "Android SDK / 模拟器",
      status: "degraded",
      summary: detected.sdkRoot
        ? `已检测到 SDK 目录但缺少 platform-tools/adb`
        : "未检测到 Android SDK 或模拟器（可在手机模拟器面板一键自动配置）",
      detail: detected.sdkRoot ?? undefined,
      fixAction: "前往「设置 -> 浏览器与设备」或侧边栏手机模拟器点击「一键配置手机模拟器」",
      settingsRoute: "/settings/devices",
    };
  }

  private discoverFfmpegCandidates(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    const push = (candidate: string | null | undefined) => {
      const trimmed = candidate?.trim();
      if (!trimmed) return;
      const key = process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(trimmed);
    };

    try {
      const cfgPath = join(this.opts.dataDir, "device", "bootstrap-config.json");
      if (existsSync(cfgPath)) {
        const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as { ffmpegBinary?: unknown };
        if (typeof parsed.ffmpegBinary === "string" && existsSync(parsed.ffmpegBinary.trim())) {
          push(parsed.ffmpegBinary);
        }
      }
    } catch {
      // Ignore invalid config
    }

    push(process.env["SERVE_EMU_FFMPEG"]);

    if (process.platform === "win32") {
      const home = process.env["USERPROFILE"]?.trim() || homedir();
      const localAppData = process.env["LOCALAPPDATA"]?.trim() || join(home, "AppData", "Local");
      const wingetLink = join(localAppData, "Microsoft", "WinGet", "Links", "ffmpeg.exe");
      if (existsSync(wingetLink)) push(wingetLink);
      const wingetPackagesDir = join(localAppData, "Microsoft", "WinGet", "Packages");
      try {
        for (const pkg of readdirSync(wingetPackagesDir)) {
          if (!/ffmpeg/i.test(pkg)) continue;
          const pkgRoot = join(wingetPackagesDir, pkg);
          const direct = join(pkgRoot, "bin", "ffmpeg.exe");
          if (existsSync(direct)) push(direct);
          try {
            for (const sub of readdirSync(pkgRoot)) {
              const nested = join(pkgRoot, sub, "bin", "ffmpeg.exe");
              if (existsSync(nested)) push(nested);
            }
          } catch {
            // Skip unreadable subdir
          }
        }
      } catch {
        // No WinGet packages dir
      }
      for (const fallback of [
        join(home, "scoop", "shims", "ffmpeg.exe"),
        "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
        "C:\\ffmpeg\\bin\\ffmpeg.exe",
      ]) {
        if (existsSync(fallback)) push(fallback);
      }
    } else if (process.platform === "darwin") {
      for (const fallback of ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]) {
        if (existsSync(fallback)) push(fallback);
      }
    }

    push("ffmpeg");
    return out;
  }

  private async checkFfmpegLibx264(timeoutMs: number): Promise<DiagnosticCheckItem> {
    const started = performance.now();
    const candidates = this.discoverFfmpegCandidates();
    let missingX264Bin: string | null = null;
    for (const bin of candidates) {
      try {
        const { stdout, stderr } = await execSafeCli(
          bin,
          ["-hide_banner", "-encoders"],
          timeoutMs,
          {
            maxBuffer: 2 * 1024 * 1024,
          },
        );
        const combined = `${stdout}\n${stderr}`;
        const hasX264 = /^\s*V\S*[ \t]+libx264(?:[ \t]|$)/mu.test(combined);
        if (hasX264) {
          return {
            id: "tool.ffmpeg",
            category: "simulators_media",
            name: "ffmpeg (libx264)",
            status: "ok",
            latencyMs: Math.max(0, Math.round(performance.now() - started)),
            summary: "ffmpeg 已就绪且支持 libx264（Android 模拟器画面串流可用）",
            detail: bin,
            settingsRoute: "/settings/devices",
          };
        }
        if (missingX264Bin === null) {
          missingX264Bin = bin;
        }
      } catch {
        // Try next candidate
      }
    }
    if (missingX264Bin !== null) {
      return {
        id: "tool.ffmpeg",
        category: "simulators_media",
        name: "ffmpeg (libx264)",
        status: "degraded",
        latencyMs: Math.max(0, Math.round(performance.now() - started)),
        summary: "已检测到 ffmpeg 但缺少 libx264 编码器，模拟器串流将失败",
        detail: missingX264Bin,
        fixAction: "使用「一键配置手机模拟器」自动安装含 libx264 的完整版 ffmpeg",
        settingsRoute: "/settings/devices",
      };
    }
    return {
      id: "tool.ffmpeg",
      category: "simulators_media",
      name: "ffmpeg (libx264)",
      status: "degraded",
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      summary: "未检测到 ffmpeg（Android 模拟器视频串流必需）",
      fixAction: "前往「设置 -> 浏览器与设备」或侧边栏手机模拟器点击一键配置自动安装",
      settingsRoute: "/settings/devices",
    };
  }

  private async checkDeviceToolchainBinary(
    id: string,
    name: string,
    binName: string,
  ): Promise<DiagnosticCheckItem> {
    const located = await detectLocalToolchainPackageAsync(binName, this.opts.dataDir);
    if (located) {
      return {
        id,
        category: "simulators_media",
        name,
        status: "ok",
        summary: "已安装（移动设备联调工具就绪）",
        detail: located,
        settingsRoute: "/settings/devices",
      };
    }
    return {
      id,
      category: "simulators_media",
      name,
      status: "degraded",
      summary: "尚未安装（可在手机模拟器面板一键自动配置，支持国内镜像）",
      fixAction: "前往「设置 -> 浏览器与设备」点击一键配置自动安装",
      fixCommand: `npm install -g ${binName} --registry=https://registry.npmmirror.com`,
      settingsRoute: "/settings/devices",
    };
  }

  private async checkGenericCliTool(params: {
    id: string;
    name: string;
    command: string;
    args: string[];
    fixAction: string;
    fixCommand: string;
    timeoutMs: number;
    force?: boolean;
    deepScan?: boolean;
  }): Promise<DiagnosticCheckItem> {
    const probed = this.customCliProbe
      ? await this.cliProbeFn(params.command, params.args, params.timeoutMs)
      : await defaultCliProbe(params.command, params.args, params.timeoutMs, {
          refresh: params.force === true,
          deepScan: params.deepScan === true,
        });
    if (probed.found) {
      return {
        id: params.id,
        category: "simulators_media",
        name: params.name,
        status: "ok",
        version: probed.version ?? null,
        latencyMs: probed.latencyMs,
        summary: probed.version ? `已安装（${probed.version}）` : "已安装",
        detail: probed.path ?? undefined,
      };
    }
    return {
      id: params.id,
      category: "simulators_media",
      name: params.name,
      status: "degraded",
      latencyMs: probed.latencyMs,
      summary: `未在 PATH 中找到 ${params.command}`,
      fixAction: params.fixAction,
      fixCommand: params.fixCommand,
    };
  }

  private async checkMirrorEndpoint(params: {
    id: string;
    name: string;
    url: string;
    headers?: Record<string, string>;
    fixAction: string;
    settingsRoute?: string;
    timeoutMs: number;
  }): Promise<DiagnosticCheckItem> {
    const probed = await this.networkProbeFn(params.url, params.timeoutMs, params.headers);
    if (probed.reachable) {
      return {
        id: params.id,
        category: "network_mirrors",
        name: params.name,
        status: "ok",
        latencyMs: probed.latencyMs,
        summary: `可达（${probed.latencyMs ?? 0}ms · HTTP ${probed.statusCode ?? 200}）`,
        detail: params.url,
        ...(params.settingsRoute !== undefined ? { settingsRoute: params.settingsRoute } : {}),
      };
    }
    return {
      id: params.id,
      category: "network_mirrors",
      name: params.name,
      status: "degraded",
      latencyMs: probed.latencyMs,
      summary: `不可达或超时（${probed.error ?? "连接失败"}）`,
      detail: params.url,
      fixAction: params.fixAction,
      ...(params.settingsRoute !== undefined ? { settingsRoute: params.settingsRoute } : {}),
    };
  }

  private async checkHuggingFaceMirror(timeoutMs: number): Promise<DiagnosticCheckItem> {
    const configured = process.env["HF_ENDPOINT"]?.trim();
    const primaryUrl =
      configured && /^https?:\/\//i.test(configured)
        ? configured.replace(/\/+$/, "")
        : "https://hf-mirror.com";
    const probe = await this.networkProbeFn(primaryUrl, timeoutMs);
    if (probe.reachable) {
      return {
        id: "mirror.huggingface",
        category: "network_mirrors",
        name: "HuggingFace / HF-Mirror",
        status: "ok",
        latencyMs: probe.latencyMs,
        summary: `镜像可达（${primaryUrl} · ${probe.latencyMs ?? 0}ms）`,
        detail: configured
          ? `已配置 HF_ENDPOINT=${configured}`
          : "国内网络建议设置 HF_ENDPOINT=https://hf-mirror.com 以加速语音/本地模型下载",
      };
    }
    return {
      id: "mirror.huggingface",
      category: "network_mirrors",
      name: "HuggingFace / HF-Mirror",
      status: "degraded",
      latencyMs: probe.latencyMs,
      summary: `镜像暂不可达（${primaryUrl}：${probe.error ?? "连接失败"}）`,
      fixAction: "国内环境建议配置 HF_ENDPOINT=https://hf-mirror.com",
      fixCommand: "$env:HF_ENDPOINT = 'https://hf-mirror.com'",
    };
  }

  private checkOvernightFactory(): DiagnosticCheckItem {
    if (!this.opts.overnightFactory) {
      return {
        id: "engine.overnight_factory",
        category: "dormant_engines",
        name: "OvernightFactory（夜间全自动工场）",
        status: "degraded",
        summary: "未挂载夜间工场实例",
      };
    }
    const cfg = this.opts.overnightFactory.getInboundConfig();
    const stages = this.opts.overnightFactory.getStages();
    const processedCount = this.opts.overnightFactory.getProcessedMessageIds().length;
    return {
      id: "engine.overnight_factory",
      category: "dormant_engines",
      name: "OvernightFactory（夜间全自动工场）",
      status: "ok",
      summary: `待命就绪（模式 ${cfg.mode} · 标签 ${cfg.matchAliasOrTag} · ${stages.length} 阶段）`,
      detail: `已处理任务邮件 ${processedCount} 封（只读摘要）`,
      settingsRoute: "/settings/overnight-factory",
    };
  }

  private checkLifecycleHookBus(): DiagnosticCheckItem {
    if (!this.opts.hookBus) {
      return {
        id: "engine.lifecycle_hook_bus",
        category: "dormant_engines",
        name: "LifecycleHookBus（生命周期钩子总线）",
        status: "degraded",
        summary: "未挂载钩子总线实例",
      };
    }
    const permMode = this.opts.hookBus.getPermissionMode();
    const hooksCount = this.opts.hookBus.getRegisteredHooks().length;
    const pendingApprovals = this.opts.hookBus
      .listApprovalRecords()
      .filter((r) => r.status === "pending").length;
    return {
      id: "engine.lifecycle_hook_bus",
      category: "dormant_engines",
      name: "LifecycleHookBus（生命周期钩子总线）",
      status: "ok",
      summary: `运行待命（权限档 ${permMode} · 已注册 ${hooksCount} 条钩子 · 待审批 ${pendingApprovals} 条）`,
      detail: "安全钩子默认 onFailure=block（只读摘要）",
    };
  }

  private checkWorktreeSandbox(): DiagnosticCheckItem {
    const backend = selectPlatformSandboxBackend(process.platform);
    return {
      id: "engine.worktree_sandbox",
      category: "dormant_engines",
      name: "WorktreeSandbox（工作树隔离沙箱）",
      status: this.opts.sandbox ? "ok" : "degraded",
      summary: this.opts.sandbox ? `隔离引擎待命（后端 ${backend}）` : "未挂载工作树隔离沙箱",
      detail: `平台 ${process.platform} · OS 级写隔离 + 域名白名单网关（只读摘要）`,
    };
  }
}
