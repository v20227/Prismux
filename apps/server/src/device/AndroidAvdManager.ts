// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- execAsync owns its child-process deadline in a Promise executor
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DEFAULT_ANDROID_AVD_NAME,
  type DeviceAvdInfo,
  type DeviceImageVariant,
} from "@prismux/core-contracts";

export const DEFAULT_ANDROID_API_LEVEL = 35;
export const PLAYSTORE_ANDROID_AVD_NAME = `${DEFAULT_ANDROID_AVD_NAME}_playstore`;

export function defaultAvdNameForVariant(variant: DeviceImageVariant): string {
  return variant === "playstore" ? PLAYSTORE_ANDROID_AVD_NAME : DEFAULT_ANDROID_AVD_NAME;
}

export function isAndroidSystemImageComplete(sdkRoot: string, systemImage: string): boolean {
  const imageDir = NodePath.join(sdkRoot, ...systemImage.split(";"));
  return (
    NodeFS.existsSync(NodePath.join(imageDir, "source.properties")) &&
    NodeFS.existsSync(NodePath.join(imageDir, "system.img"))
  );
}

export function listInstalledAndroidImageVariants(
  sdkRoot: string,
  apiLevel: number = DEFAULT_ANDROID_API_LEVEL,
  arch: NodeJS.Architecture = "x64",
): Array<DeviceImageVariant> {
  const installed: Array<DeviceImageVariant> = [];
  for (const variant of ["root", "playstore"] as const) {
    const img = preferredAndroidSystemImage(apiLevel, arch, variant);
    if (isAndroidSystemImageComplete(sdkRoot, img)) {
      installed.push(variant);
    }
  }
  return installed;
}

export async function cleanIncompleteSystemImageDir(
  sdkRoot: string,
  systemImage: string,
): Promise<boolean> {
  const imageDir = NodePath.join(sdkRoot, ...systemImage.split(";"));
  if (!NodeFS.existsSync(imageDir)) return false;
  if (isAndroidSystemImageComplete(sdkRoot, systemImage)) return false;
  await NodeFSP.rm(imageDir, { recursive: true, force: true }).catch(() => undefined);
  return true;
}

const AVD_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

const CLONE_SKIP_NAMES = new Set([
  "snapshots",
  "multiinstance.lock",
  "hardware-qemu.ini.lock",
  "userdata-qemu.img.lock",
  "cache.img",
  "cache.img.qcow2",
]);

export function validateAvdName(name: string): string {
  const trimmed = name.trim();
  if (!AVD_NAME_PATTERN.test(trimmed) || trimmed.includes("..")) {
    throw new Error(
      `Invalid AVD name '${name}'. Use 1-64 letters, digits, '.', '_' or '-', starting with an alphanumeric character.`,
    );
  }
  return trimmed;
}

export function resolveAndroidAvdHome(
  env: NodeJS.ProcessEnv = process.env,
  platform?: NodeJS.Platform,
): string {
  const explicit = env.ANDROID_AVD_HOME?.trim();
  if (explicit) return explicit;
  const sdkHome = env.ANDROID_SDK_HOME?.trim();
  if (sdkHome) return NodePath.join(sdkHome, ".android", "avd");
  const isWin = platform ? platform === "win32" : NodePath.sep === "\\";
  const home =
    (isWin ? env.USERPROFILE?.trim() : env.HOME?.trim()) ||
    env.HOME?.trim() ||
    env.USERPROFILE?.trim() ||
    NodeOS.homedir();
  return NodePath.join(home, ".android", "avd");
}

export function preferredAndroidSystemImage(
  apiLevel: number,
  arch: NodeJS.Architecture,
  variant: DeviceImageVariant = "root",
): string {
  const abi = arch === "arm64" ? "arm64-v8a" : "x86_64";
  const tag = variant === "playstore" ? "google_apis_playstore" : "google_apis";
  return `system-images;android-${apiLevel};${tag};${abi}`;
}

export interface ParsedAvdConfig {
  readonly apiLevel?: number | undefined;
  readonly imageTag?: string | undefined;
  readonly abi?: string | undefined;
  readonly deviceProfile?: string | undefined;
  readonly supportsRoot: boolean;
  readonly hasPlayStore: boolean;
}

export function parseAvdConfigIni(raw: string): ParsedAvdConfig {
  const map = new Map<string, string>();
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  const sysdir = map.get("image.sysdir.1") ?? "";
  const sysdirNormalized = sysdir.replaceAll("\\", "/");
  const apiMatch = /android-(\d+)/iu.exec(sysdirNormalized);
  const apiLevel = apiMatch ? Number(apiMatch[1]) : undefined;
  const tagId = map.get("tag.id")?.trim();
  const sysdirParts = sysdirNormalized.split("/").filter(Boolean);
  const inferredTag =
    tagId ||
    sysdirParts.find((part) => part === "google_apis_playstore" || part === "google_apis") ||
    sysdirParts.at(-2);
  const abi = map.get("abi.type")?.trim() || sysdirParts.at(-1);
  const deviceProfile = map.get("hw.device.name")?.trim();
  const playStoreProp = map.get("PlayStore.enabled")?.toLowerCase();
  const hasPlayStore =
    inferredTag === "google_apis_playstore" ||
    sysdirNormalized.includes("google_apis_playstore") ||
    playStoreProp === "yes" ||
    playStoreProp === "true";
  const supportsRoot = !hasPlayStore;
  return {
    ...(apiLevel !== undefined && Number.isFinite(apiLevel) ? { apiLevel } : {}),
    ...(inferredTag ? { imageTag: inferredTag } : {}),
    ...(abi ? { abi } : {}),
    ...(deviceProfile ? { deviceProfile } : {}),
    supportsRoot,
    hasPlayStore,
  };
}

export function defaultEmulatorGpuMode(platform?: NodeJS.Platform): "host" | "auto" {
  const isWin = platform ? platform === "win32" : NodePath.sep === "\\";
  // On Windows headless (-no-window) emulators, `-gpu auto` frequently falls back to
  // SwiftShader software rendering (6-12 FPS on WebGL / backdrop-filter); `host` uses host GPU drivers.
  return isWin ? "host" : "auto";
}

export async function configureAvdHardwareDefaults(
  avdDir: string,
  avdName: string,
  variant: DeviceImageVariant,
  platform?: NodeJS.Platform,
): Promise<void> {
  const configPath = NodePath.join(avdDir, "config.ini");
  let existing = "";
  try {
    existing = await NodeFSP.readFile(configPath, "utf8");
  } catch {
    return;
  }
  const gpuMode = defaultEmulatorGpuMode(platform);
  const overrides: Record<string, string> = {
    AvdId: avdName,
    "avd.ini.displayname": avdName,
    "hw.keyboard": "yes",
    "hw.gpu.enabled": "yes",
    "hw.gpu.mode": gpuMode,
    "hw.ramSize": "4096",
    "vm.heapSize": "512",
    "disk.dataPartition.size": "8192M",
    "hw.device.name": "pixel_7",
    "PlayStore.enabled": variant === "playstore" ? "yes" : "no",
    "tag.id": variant === "playstore" ? "google_apis_playstore" : "google_apis",
    "tag.display": variant === "playstore" ? "Google Play" : "Google APIs",
  };
  const seen = new Set<string>();
  const nextLines = existing.split(/\r?\n/u).map((line) => {
    const eq = line.indexOf("=");
    if (eq <= 0) return line;
    const key = line.slice(0, eq).trim();
    if (Object.hasOwn(overrides, key)) {
      seen.add(key);
      return `${key}=${overrides[key]}`;
    }
    return line;
  });
  for (const [key, value] of Object.entries(overrides)) {
    if (!seen.has(key)) nextLines.push(`${key}=${value}`);
  }
  await NodeFSP.writeFile(configPath, `${nextLines.filter(Boolean).join("\n")}\n`, "utf8");
}

function parseMbSize(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toUpperCase();
  const match = /^(\d+(?:\.\d+)?)\s*([MG]?B?)?$/u.exec(trimmed);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = match[2] ?? "";
  if (unit.startsWith("G")) return value * 1024;
  return value;
}

/**
 * Self-heals legacy or under-provisioned AVD `config.ini` files before boot so API 35
 * (especially Google Play images) does not stall or OOM with 1536 MB RAM or disabled GPU.
 */
export async function repairAvdConfigBeforeBoot(
  avdDir: string,
  platform?: NodeJS.Platform,
): Promise<boolean> {
  const configPath = NodePath.join(avdDir, "config.ini");
  let existing = "";
  try {
    existing = await NodeFSP.readFile(configPath, "utf8");
  } catch {
    return false;
  }
  const map = new Map<string, string>();
  for (const line of existing.split(/\r?\n/u)) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    map.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  const patch: Record<string, string> = {};
  const ramMb = parseMbSize(map.get("hw.ramSize"));
  if (ramMb === null || ramMb < 3072) {
    patch["hw.ramSize"] = "4096";
  }
  const heapMb = parseMbSize(map.get("vm.heapSize"));
  if (heapMb === null || heapMb < 384) {
    patch["vm.heapSize"] = "512";
  }
  const preferredGpuMode = defaultEmulatorGpuMode(platform);
  const gpuEnabled = map.get("hw.gpu.enabled")?.toLowerCase();
  const currentGpuMode = map.get("hw.gpu.mode")?.toLowerCase();
  if (gpuEnabled !== "yes" && gpuEnabled !== "true") {
    patch["hw.gpu.enabled"] = "yes";
    patch["hw.gpu.mode"] = preferredGpuMode;
  } else if (
    preferredGpuMode === "host" &&
    (!currentGpuMode || currentGpuMode === "auto" || currentGpuMode === "off")
  ) {
    patch["hw.gpu.mode"] = "host";
  }
  if (map.get("hw.keyboard")?.toLowerCase() === "no") {
    patch["hw.keyboard"] = "yes";
  }
  if (Object.keys(patch).length === 0) return false;
  const seen = new Set<string>();
  const nextLines = existing.split(/\r?\n/u).map((line) => {
    const eq = line.indexOf("=");
    if (eq <= 0) return line;
    const key = line.slice(0, eq).trim();
    if (Object.hasOwn(patch, key)) {
      seen.add(key);
      return `${key}=${patch[key]}`;
    }
    return line;
  });
  for (const [key, value] of Object.entries(patch)) {
    if (!seen.has(key)) nextLines.push(`${key}=${value}`);
  }
  await NodeFSP.writeFile(configPath, `${nextLines.filter(Boolean).join("\n")}\n`, "utf8");
  return true;
}

function execAsync(
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
    readonly stdinText?: string;
    readonly shell?: boolean;
  } = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, [...args], {
      env: options.env ?? process.env,
      windowsHide: true,
      shell: options.shell ?? false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer =
      options.timeoutMs !== undefined
        ? setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {}
            finish(124);
          }, options.timeoutMs)
        : null;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 256_000) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 256_000) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      stderr += err.message;
      finish(1);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
    if (options.stdinText !== undefined) {
      child.stdin?.write(options.stdinText);
    }
    child.stdin?.end();
  });
}

/** Normalizes a host proxy string into an Android emulator reachable `host:port` (loopback -> `10.0.2.2`). */
export function normalizeProxyForAndroidEmulator(
  rawProxy: string | null | undefined,
): string | null {
  if (!rawProxy) return null;
  const trimmed = rawProxy.trim();
  if (!trimmed || trimmed === ":0" || trimmed.toLowerCase() === "null") return null;
  let candidate = trimmed;
  // Windows ProxyServer may list per-scheme pairs like `http=127.0.0.1:7890;https=127.0.0.1:7890`.
  if (candidate.includes("=") && !candidate.includes("://")) {
    const entries = candidate.split(";").map((part) => part.trim());
    const httpEntry =
      entries.find((entry) => /^https?=/iu.test(entry)) ??
      entries.find((entry) => entry.includes("="));
    if (httpEntry) candidate = httpEntry.slice(httpEntry.indexOf("=") + 1).trim();
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(candidate);
  try {
    const parsed = new URL(hasScheme ? candidate : `http://${candidate}`);
    if (!parsed.hostname || !parsed.port) return null;
    const host =
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1" ||
      parsed.hostname === "[::1]"
        ? "10.0.2.2"
        : parsed.hostname;
    return `${host}:${parsed.port}`;
  } catch {
    return null;
  }
}

/** Asynchronously detects host HTTP/HTTPS proxy (env vars first, then Windows Internet Settings). */
export async function detectHostHttpProxy(
  env: NodeJS.ProcessEnv = process.env,
  platform?: NodeJS.Platform,
): Promise<string | null> {
  const fromEnv =
    env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy ?? env.ALL_PROXY;
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  const isWin = platform ? platform === "win32" : NodePath.sep === "\\";
  if (isWin) {
    const regKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
    const [enableRes, serverRes] = await Promise.all([
      execAsync("reg.exe", ["query", regKey, "/v", "ProxyEnable"], { timeoutMs: 2_500 }),
      execAsync("reg.exe", ["query", regKey, "/v", "ProxyServer"], { timeoutMs: 2_500 }),
    ]);
    const enabled =
      enableRes.code === 0 && /ProxyEnable\s+REG_DWORD\s+0x1/iu.test(enableRes.stdout);
    if (enabled && serverRes.code === 0) {
      const match = /ProxyServer\s+REG_SZ\s+(.+)$/im.exec(serverRes.stdout);
      if (match?.[1]?.trim()) return match[1].trim();
    }
  }
  return null;
}

export async function listLocalAvds(options: {
  readonly avdHome?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly runningAvdToSerial?: ReadonlyMap<string, string> | undefined;
  readonly extraAvdNames?: ReadonlyArray<string> | undefined;
}): Promise<ReadonlyArray<DeviceAvdInfo>> {
  const env = options.env ?? process.env;
  const avdHome = options.avdHome ?? resolveAndroidAvdHome(env, options.platform);
  const discoveredNames = new Set<string>(options.extraAvdNames ?? []);
  try {
    const entries = await NodeFSP.readdir(avdHome, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.endsWith(".avd")) {
        discoveredNames.add(entry.name.slice(0, -4));
      } else if (entry.isFile() && entry.name.endsWith(".ini")) {
        discoveredNames.add(entry.name.slice(0, -4));
      }
    }
  } catch {
    // AVD directory may not exist yet before first creation.
  }

  const results: Array<DeviceAvdInfo> = [];
  for (const name of [...discoveredNames].sort((a, b) => {
    if (a === DEFAULT_ANDROID_AVD_NAME) return -1;
    if (b === DEFAULT_ANDROID_AVD_NAME) return 1;
    return a.localeCompare(b);
  })) {
    const avdDir = NodePath.join(avdHome, `${name}.avd`);
    const configPath = NodePath.join(avdDir, "config.ini");
    let parsed: ParsedAvdConfig = { supportsRoot: true, hasPlayStore: false };
    try {
      const raw = await NodeFSP.readFile(configPath, "utf8");
      parsed = parseAvdConfigIni(raw);
    } catch {
      // Keep default capability assumptions if config.ini is unreadable.
    }
    const serial = options.runningAvdToSerial?.get(name);
    results.push({
      name,
      isDefault: name === DEFAULT_ANDROID_AVD_NAME,
      running: serial !== undefined,
      ...(serial ? { serial } : {}),
      ...(parsed.apiLevel !== undefined ? { apiLevel: parsed.apiLevel } : {}),
      ...(parsed.imageTag ? { imageTag: parsed.imageTag } : {}),
      ...(parsed.abi ? { abi: parsed.abi } : {}),
      ...(parsed.deviceProfile ? { deviceProfile: parsed.deviceProfile } : {}),
      supportsRoot: parsed.supportsRoot,
      hasPlayStore: parsed.hasPlayStore,
      ...(NodeFS.existsSync(avdDir) ? { path: avdDir } : {}),
    });
  }
  return results;
}

async function copyAvdDirFiltered(srcDir: string, dstDir: string): Promise<void> {
  await NodeFSP.mkdir(dstDir, { recursive: true });
  const entries = await NodeFSP.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (CLONE_SKIP_NAMES.has(entry.name) || entry.name.endsWith(".lock")) continue;
    const src = NodePath.join(srcDir, entry.name);
    const dst = NodePath.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyAvdDirFiltered(src, dst);
    } else if (entry.isFile()) {
      await NodeFSP.copyFile(src, dst);
    }
  }
}

async function rewriteAvdMetadata(avdHome: string, name: string, avdDir: string): Promise<void> {
  const iniPath = NodePath.join(avdHome, `${name}.ini`);
  const iniContent = [
    "avd.ini.encoding=UTF-8",
    `path=${avdDir}`,
    `path.rel=avd/${name}.avd`,
    "",
  ].join("\n");
  await NodeFSP.writeFile(iniPath, iniContent, "utf8");

  const configPath = NodePath.join(avdDir, "config.ini");
  try {
    const raw = await NodeFSP.readFile(configPath, "utf8");
    const updated = raw
      .split(/\r?\n/u)
      .map((line) => {
        if (line.startsWith("AvdId=")) return `AvdId=${name}`;
        if (line.startsWith("avd.ini.displayname=")) return `avd.ini.displayname=${name}`;
        return line;
      })
      .join("\n");
    await NodeFSP.writeFile(configPath, updated, "utf8");
  } catch {
    // Skip if config.ini is absent.
  }
}

export async function cloneLocalAvd(options: {
  readonly sourceName: string;
  readonly newName: string;
  readonly avdHome?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): Promise<{ readonly name: string; readonly path: string }> {
  const sourceName = validateAvdName(options.sourceName);
  const newName = validateAvdName(options.newName);
  const avdHome =
    options.avdHome ?? resolveAndroidAvdHome(options.env ?? process.env, options.platform);
  const srcDir = NodePath.join(avdHome, `${sourceName}.avd`);
  const dstDir = NodePath.join(avdHome, `${newName}.avd`);
  const dstIni = NodePath.join(avdHome, `${newName}.ini`);
  if (!NodeFS.existsSync(srcDir)) {
    throw new Error(`Source AVD '${sourceName}' was not found in ${avdHome}.`);
  }
  if (NodeFS.existsSync(dstDir) || NodeFS.existsSync(dstIni)) {
    throw new Error(`AVD '${newName}' already exists. Choose a unique clone name.`);
  }
  await copyAvdDirFiltered(srcDir, dstDir);
  await rewriteAvdMetadata(avdHome, newName, dstDir);
  return { name: newName, path: dstDir };
}

export async function renameLocalAvd(options: {
  readonly sourceName: string;
  readonly newName: string;
  readonly isRunning?: boolean | undefined;
  readonly avdHome?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): Promise<{ readonly name: string; readonly path: string }> {
  if (options.isRunning) {
    throw new Error(`AVD '${options.sourceName}' is currently running. Stop it before renaming.`);
  }
  const sourceName = validateAvdName(options.sourceName);
  const newName = validateAvdName(options.newName);
  const avdHome =
    options.avdHome ?? resolveAndroidAvdHome(options.env ?? process.env, options.platform);
  const srcDir = NodePath.join(avdHome, `${sourceName}.avd`);
  const srcIni = NodePath.join(avdHome, `${sourceName}.ini`);
  const dstDir = NodePath.join(avdHome, `${newName}.avd`);
  const dstIni = NodePath.join(avdHome, `${newName}.ini`);
  if (!NodeFS.existsSync(srcDir)) {
    throw new Error(`AVD '${sourceName}' was not found in ${avdHome}.`);
  }
  if (NodeFS.existsSync(dstDir) || NodeFS.existsSync(dstIni)) {
    throw new Error(`Target AVD name '${newName}' already exists.`);
  }
  await NodeFSP.rename(srcDir, dstDir);
  await NodeFSP.rm(srcIni, { force: true }).catch(() => undefined);
  await rewriteAvdMetadata(avdHome, newName, dstDir);
  return { name: newName, path: dstDir };
}

export async function deleteLocalAvd(options: {
  readonly name: string;
  readonly confirmDefaultDelete?: boolean | undefined;
  readonly isRunning?: boolean | undefined;
  readonly avdHome?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): Promise<void> {
  const name = validateAvdName(options.name);
  if (name === DEFAULT_ANDROID_AVD_NAME && options.confirmDefaultDelete !== true) {
    throw new Error(
      `Deleting the global default AVD '${DEFAULT_ANDROID_AVD_NAME}' requires confirmDefaultDelete=true.`,
    );
  }
  if (options.isRunning) {
    throw new Error(`AVD '${name}' is currently running. Stop it before deleting.`);
  }
  const avdHome =
    options.avdHome ?? resolveAndroidAvdHome(options.env ?? process.env, options.platform);
  const dirPath = NodePath.join(avdHome, `${name}.avd`);
  const iniPath = NodePath.join(avdHome, `${name}.ini`);
  if (!NodeFS.existsSync(dirPath) && !NodeFS.existsSync(iniPath)) {
    throw new Error(`AVD '${name}' was not found in ${avdHome}.`);
  }
  await NodeFSP.rm(dirPath, { recursive: true, force: true });
  await NodeFSP.rm(iniPath, { force: true });
}

export async function createLocalAvd(options: {
  readonly sdkRoot: string;
  readonly name: string;
  readonly apiLevel?: number | undefined;
  readonly imageVariant?: DeviceImageVariant | undefined;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly arch: NodeJS.Architecture;
}): Promise<{ readonly name: string; readonly systemImage: string; readonly avdDir: string }> {
  const name = validateAvdName(options.name);
  const apiLevel = options.apiLevel ?? DEFAULT_ANDROID_API_LEVEL;
  const variant = options.imageVariant ?? "root";
  const systemImage = preferredAndroidSystemImage(apiLevel, options.arch, variant);
  const windows = options.platform === "win32";
  const sdkmanager = NodePath.join(
    options.sdkRoot,
    "cmdline-tools",
    "latest",
    "bin",
    windows ? "sdkmanager.bat" : "sdkmanager",
  );
  const avdmanager = NodePath.join(
    options.sdkRoot,
    "cmdline-tools",
    "latest",
    "bin",
    windows ? "avdmanager.bat" : "avdmanager",
  );
  if (!NodeFS.existsSync(sdkmanager) || !NodeFS.existsSync(avdmanager)) {
    throw new Error(
      `Android Command-line Tools (sdkmanager/avdmanager) were not found under ${options.sdkRoot}.`,
    );
  }
  if (!isAndroidSystemImageComplete(options.sdkRoot, systemImage)) {
    await cleanIncompleteSystemImageDir(options.sdkRoot, systemImage);
    const yesFeed = "y\n".repeat(40);
    await execAsync(sdkmanager, [`--sdk_root=${options.sdkRoot}`, "--licenses"], {
      env: options.env,
      stdinText: yesFeed,
      timeoutMs: 60_000,
      shell: windows,
    });
    const installRes = await execAsync(
      sdkmanager,
      [`--sdk_root=${options.sdkRoot}`, `platforms;android-${apiLevel}`, systemImage],
      {
        env: options.env,
        stdinText: yesFeed,
        timeoutMs: 12 * 60_000,
        shell: windows,
      },
    );
    if (installRes.code !== 0 || !isAndroidSystemImageComplete(options.sdkRoot, systemImage)) {
      throw new Error(
        `Failed to install ${systemImage}: ${(installRes.stderr || installRes.stdout).slice(-400)}`,
      );
    }
  }
  let createRes = await execAsync(
    avdmanager,
    ["create", "avd", "--force", "-n", name, "-k", systemImage, "-d", "pixel_7"],
    {
      env: options.env,
      stdinText: "no\n",
      timeoutMs: 60_000,
      shell: windows,
    },
  );
  if (createRes.code !== 0) {
    createRes = await execAsync(
      avdmanager,
      ["create", "avd", "--force", "-n", name, "-k", systemImage],
      {
        env: options.env,
        stdinText: "no\n",
        timeoutMs: 60_000,
        shell: windows,
      },
    );
  }
  if (createRes.code !== 0) {
    throw new Error(
      `Failed to create AVD '${name}': ${(createRes.stderr || createRes.stdout).slice(-400)}`,
    );
  }
  const avdHome = resolveAndroidAvdHome(options.env, options.platform);
  const avdDir = NodePath.join(avdHome, `${name}.avd`);
  await configureAvdHardwareDefaults(avdDir, name, variant);
  return { name, systemImage, avdDir };
}

export async function upgradeAndroidSystemImages(options: {
  readonly sdkRoot: string;
  readonly apiLevel?: number | undefined;
  readonly imageVariant?: DeviceImageVariant | undefined;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly arch: NodeJS.Architecture;
}): Promise<{ readonly systemImage: string; readonly detail: string }> {
  const apiLevel = options.apiLevel ?? DEFAULT_ANDROID_API_LEVEL;
  const variant = options.imageVariant ?? "root";
  const systemImage = preferredAndroidSystemImage(apiLevel, options.arch, variant);
  const windows = options.platform === "win32";
  const sdkmanager = NodePath.join(
    options.sdkRoot,
    "cmdline-tools",
    "latest",
    "bin",
    windows ? "sdkmanager.bat" : "sdkmanager",
  );
  if (!NodeFS.existsSync(sdkmanager)) {
    throw new Error(`sdkmanager was not found under ${options.sdkRoot}.`);
  }
  const yesFeed = "y\n".repeat(40);
  await execAsync(sdkmanager, [`--sdk_root=${options.sdkRoot}`, "--update"], {
    env: options.env,
    stdinText: yesFeed,
    timeoutMs: 12 * 60_000,
    shell: windows,
  });
  const installRes = await execAsync(
    sdkmanager,
    [
      `--sdk_root=${options.sdkRoot}`,
      "platform-tools",
      "emulator",
      `platforms;android-${apiLevel}`,
      systemImage,
    ],
    {
      env: options.env,
      stdinText: yesFeed,
      timeoutMs: 12 * 60_000,
      shell: windows,
    },
  );
  if (installRes.code !== 0) {
    throw new Error(
      `Failed to upgrade Android SDK/image: ${(installRes.stderr || installRes.stdout).slice(-400)}`,
    );
  }
  return {
    systemImage,
    detail: `Updated platform-tools, emulator, and ${systemImage}.`,
  };
}
