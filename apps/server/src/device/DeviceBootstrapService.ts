// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalDateInEffect:off globalFetchInEffect:off globalTimers:off effectFnOpportunity:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  type DeviceBootstrapInput,
  type DeviceBootstrapState,
  type DeviceBootstrapStep,
  type DeviceImageVariant,
  type DeviceLogEntry,
  type DeviceLogsResult,
  type DevicePlatform,
  LOCAL_DEVICE_HOST_ID,
} from "@prismux/core-contracts";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import {
  buildEnvWithFreshWindowsPath,
  discoverFfmpegBinaryCandidates,
  discoverJavaHomeCandidates,
} from "@prismux/core-shared/windowsToolDiscovery";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  cleanIncompleteSystemImageDir,
  configureAvdHardwareDefaults,
  DEFAULT_ANDROID_API_LEVEL,
  defaultAvdNameForVariant,
  defaultEmulatorGpuMode,
  isAndroidSystemImageComplete,
  listInstalledAndroidImageVariants,
  listLocalAvds,
  preferredAndroidSystemImage,
  repairAvdConfigBeforeBoot,
  resolveAndroidAvdHome,
} from "./AndroidAvdManager.ts";
import {
  ensureAgentDevice,
  ensureDeviceHub,
  isAgentDeviceInstalled,
  isDeviceHubInstalled,
} from "./DeviceToolchain.ts";

const CMDLINE_TOOLS_VERSION = "11076708";
const BOOTSTRAP_CONFIG_FILE = "bootstrap-config.json";

export interface PersistedDeviceBootstrapConfig {
  readonly sdkRoot?: string | undefined;
  readonly ffmpegBinary?: string | undefined;
  readonly javaHome?: string | undefined;
  readonly activeImageVariant?: DeviceImageVariant | undefined;
  readonly avdLocales?: Readonly<Record<string, string>> | undefined;
}

export function deviceBootstrapConfigPath(baseDir: string): string {
  return NodePath.join(baseDir, "device", BOOTSTRAP_CONFIG_FILE);
}

export function readPersistedBootstrapConfig(baseDir: string): PersistedDeviceBootstrapConfig {
  try {
    const raw = NodeFS.readFileSync(deviceBootstrapConfigPath(baseDir), "utf8");
    const parsed = JSON.parse(raw) as PersistedDeviceBootstrapConfig;
    const activeImageVariant =
      parsed.activeImageVariant === "root" || parsed.activeImageVariant === "playstore"
        ? parsed.activeImageVariant
        : undefined;
    const avdLocales =
      parsed.avdLocales && typeof parsed.avdLocales === "object"
        ? Object.fromEntries(
            Object.entries(parsed.avdLocales).filter(
              ([k, v]) =>
                typeof k === "string" && k.length > 0 && typeof v === "string" && v.length > 0,
            ),
          )
        : undefined;
    return {
      ...(typeof parsed.sdkRoot === "string" && parsed.sdkRoot.trim().length > 0
        ? { sdkRoot: parsed.sdkRoot.trim() }
        : {}),
      ...(typeof parsed.ffmpegBinary === "string" && parsed.ffmpegBinary.trim().length > 0
        ? { ffmpegBinary: parsed.ffmpegBinary.trim() }
        : {}),
      ...(typeof parsed.javaHome === "string" && parsed.javaHome.trim().length > 0
        ? { javaHome: parsed.javaHome.trim() }
        : {}),
      ...(activeImageVariant ? { activeImageVariant } : {}),
      ...(avdLocales && Object.keys(avdLocales).length > 0 ? { avdLocales } : {}),
    };
  } catch {
    return {};
  }
}

export function readPersistedBootstrapSdkRoot(baseDir: string): string | null {
  return readPersistedBootstrapConfig(baseDir).sdkRoot ?? null;
}

export function readPersistedActiveImageVariant(baseDir: string): DeviceImageVariant | null {
  return readPersistedBootstrapConfig(baseDir).activeImageVariant ?? null;
}

export function readPersistedAvdLocale(baseDir: string, avdName: string): string | null {
  return readPersistedBootstrapConfig(baseDir).avdLocales?.[avdName] ?? null;
}

export async function writePersistedBootstrapConfig(
  baseDir: string,
  patch: PersistedDeviceBootstrapConfig,
): Promise<void> {
  const existing = readPersistedBootstrapConfig(baseDir);
  const mergedLocales =
    patch.avdLocales !== undefined
      ? Object.fromEntries(
          Object.entries({ ...existing.avdLocales, ...patch.avdLocales }).filter(
            ([k, v]) => k.length > 0 && typeof v === "string" && v.trim().length > 0,
          ),
        )
      : existing.avdLocales;
  const merged: PersistedDeviceBootstrapConfig = {
    ...existing,
    ...(patch.sdkRoot?.trim() ? { sdkRoot: patch.sdkRoot.trim() } : {}),
    ...(patch.ffmpegBinary?.trim() ? { ffmpegBinary: patch.ffmpegBinary.trim() } : {}),
    ...(patch.javaHome?.trim() ? { javaHome: patch.javaHome.trim() } : {}),
    ...(patch.activeImageVariant ? { activeImageVariant: patch.activeImageVariant } : {}),
    ...(mergedLocales && Object.keys(mergedLocales).length > 0
      ? { avdLocales: mergedLocales }
      : {}),
  };
  const filePath = deviceBootstrapConfigPath(baseDir);
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
  await NodeFSP.writeFile(filePath, JSON.stringify(merged, null, 2) + "\n", "utf8");
}

export async function writePersistedBootstrapSdkRoot(
  baseDir: string,
  sdkRoot: string,
): Promise<void> {
  await writePersistedBootstrapConfig(baseDir, { sdkRoot });
}

const defaultRuntimePlatform = (): NodeJS.Platform => (NodePath.sep === "\\" ? "win32" : "linux");

export function resolveDefaultAndroidSdkRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = defaultRuntimePlatform(),
  baseDir?: string,
): string {
  if (baseDir) {
    const persisted = readPersistedBootstrapSdkRoot(baseDir);
    if (persisted) return persisted;
  }
  const explicit = env.ANDROID_HOME?.trim() || env.ANDROID_SDK_ROOT?.trim();
  if (explicit) return explicit;
  const home = env.USERPROFILE?.trim() || env.HOME?.trim() || NodeOS.homedir();
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || NodePath.join(home, "AppData", "Local");
    return NodePath.join(localAppData, "Android", "Sdk");
  }
  if (platform === "darwin") {
    return NodePath.join(home, "Library", "Android", "sdk");
  }
  return NodePath.join(home, "Android", "Sdk");
}

function androidBinaryPaths(sdkRoot: string, platform: NodeJS.Platform = defaultRuntimePlatform()) {
  const windows = platform === "win32";
  return {
    adb: NodePath.join(sdkRoot, "platform-tools", windows ? "adb.exe" : "adb"),
    emulator: NodePath.join(sdkRoot, "emulator", windows ? "emulator.exe" : "emulator"),
    sdkmanager: NodePath.join(
      sdkRoot,
      "cmdline-tools",
      "latest",
      "bin",
      windows ? "sdkmanager.bat" : "sdkmanager",
    ),
    avdmanager: NodePath.join(
      sdkRoot,
      "cmdline-tools",
      "latest",
      "bin",
      windows ? "avdmanager.bat" : "avdmanager",
    ),
  };
}

function fileExists(filePath: string): boolean {
  try {
    return NodeFS.existsSync(filePath);
  } catch {
    return false;
  }
}

function findJavaHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = defaultRuntimePlatform(),
  persistedJavaHome?: string | null,
): string | null {
  return discoverJavaHomeCandidates(env, platform, persistedJavaHome)[0] ?? null;
}

function execAsync(
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
    readonly stdinText?: string;
    readonly shell?: boolean;
    readonly onOutputLine?: (line: string) => void;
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
    let stdoutLineBuf = "";
    let stderrLineBuf = "";
    let settled = false;
    const emitBufferedLines = (buf: string, incoming: string, flush = false): string => {
      const combined = buf + incoming;
      const parts = combined.split(/[\r\n]+/u);
      const tail = flush ? "" : (parts.pop() ?? "");
      if (options.onOutputLine) {
        for (const part of parts) {
          const trimmed = part.trim();
          if (trimmed.length > 0) options.onOutputLine(trimmed);
        }
        if (flush) {
          const trimmedTail = tail.trim();
          if (trimmedTail.length > 0) options.onOutputLine(trimmedTail);
        }
      }
      return tail;
    };
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (options.onOutputLine) {
        emitBufferedLines(stdoutLineBuf, "", true);
        emitBufferedLines(stderrLineBuf, "", true);
      }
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
      const text = chunk.toString("utf8");
      if (stdout.length < 256_000) stdout += text;
      if (options.onOutputLine) stdoutLineBuf = emitBufferedLines(stdoutLineBuf, text);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stderr.length < 256_000) stderr += text;
      if (options.onOutputLine) stderrLineBuf = emitBufferedLines(stderrLineBuf, text);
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
      child.stdin?.end();
    } else {
      child.stdin?.end();
    }
  });
}

export async function probeFfmpegLibx264(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = defaultRuntimePlatform(),
  persistedFfmpegBin?: string | null,
): Promise<{ readonly ready: boolean; readonly binary: string | null; readonly detail: string }> {
  const freshEnv = buildEnvWithFreshWindowsPath(env, platform);
  const candidates = discoverFfmpegBinaryCandidates(freshEnv, platform, persistedFfmpegBin);
  let missingCodecBinary: string | null = null;
  for (const bin of candidates) {
    const res = await execAsync(bin, ["-hide_banner", "-encoders"], {
      env: freshEnv,
      timeoutMs: 8_000,
    });
    if (res.code !== 0) continue;
    const combined = `${res.stdout}\n${res.stderr}`;
    if (/^\s*V\S*[ \t]+libx264(?:[ \t]|$)/m.test(combined)) {
      return { ready: true, binary: bin, detail: `已就绪（${bin}，支持 libx264）` };
    }
    if (missingCodecBinary === null) {
      missingCodecBinary = bin;
    }
  }
  if (missingCodecBinary !== null) {
    return {
      ready: false,
      binary: missingCodecBinary,
      detail: `已检测到 ${missingCodecBinary}，但缺少 libx264 编码器`,
    };
  }
  return {
    ready: false,
    binary: null,
    detail: "未检测到 ffmpeg（Android 模拟器投屏流编码需要带 libx264 的 ffmpeg）",
  };
}

export function applyProcessAndroidEnvironment(
  sdkRoot: string,
  javaHome?: string | null,
  ffmpegBinary?: string | null,
  platform: NodeJS.Platform = defaultRuntimePlatform(),
): void {
  const isWin = platform === "win32";
  const sep = isWin ? ";" : ":";
  const pathOps = isWin ? NodePath.win32 : NodePath.posix;
  process.env.ANDROID_HOME = sdkRoot;
  process.env.ANDROID_SDK_ROOT = sdkRoot;
  const extraDirs = [
    pathOps.join(sdkRoot, "platform-tools"),
    pathOps.join(sdkRoot, "emulator"),
    pathOps.join(sdkRoot, "cmdline-tools", "latest", "bin"),
  ];
  if (javaHome) {
    process.env.JAVA_HOME = javaHome;
    extraDirs.push(pathOps.join(javaHome, "bin"));
  }
  if (ffmpegBinary && pathOps.isAbsolute(ffmpegBinary)) {
    process.env.SERVE_EMU_FFMPEG = ffmpegBinary;
    extraDirs.push(pathOps.dirname(ffmpegBinary));
  }
  const currentPath = process.env.PATH ?? process.env.Path ?? "";
  const existingParts = currentPath.split(sep).filter(Boolean);
  const existingSet = new Set(existingParts.map((part) => (isWin ? part.toLowerCase() : part)));
  const prepend = extraDirs.filter((dir) => !existingSet.has(isWin ? dir.toLowerCase() : dir));
  if (prepend.length > 0) {
    const nextPath = [...prepend, ...existingParts].join(sep);
    process.env.PATH = nextPath;
    if (isWin) process.env.Path = nextPath;
  }
}

function buildRuntimeEnv(
  sdkRoot: string,
  javaHome?: string | null,
  platform: NodeJS.Platform = defaultRuntimePlatform(),
): NodeJS.ProcessEnv {
  const sep = platform === "win32" ? ";" : ":";
  const currentPath = process.env.PATH ?? process.env.Path ?? "";
  const extra = [
    NodePath.join(sdkRoot, "platform-tools"),
    NodePath.join(sdkRoot, "emulator"),
    NodePath.join(sdkRoot, "cmdline-tools", "latest", "bin"),
    ...(javaHome ? [NodePath.join(javaHome, "bin")] : []),
  ];
  return {
    ...process.env,
    ANDROID_HOME: sdkRoot,
    ANDROID_SDK_ROOT: sdkRoot,
    ...(javaHome ? { JAVA_HOME: javaHome } : {}),
    PATH: [...extra, currentPath].filter(Boolean).join(sep),
  };
}

const STEP_WEIGHTS: Readonly<Record<string, number>> = {
  toolchain: 10,
  ffmpeg: 12,
  java: 10,
  "cmdline-tools": 15,
  "android-sdk": 43,
  avd: 10,
  "ios-simulator": 10,
};

export interface ParsedSdkManagerProgress {
  readonly percent?: number | undefined;
  readonly detail?: string | undefined;
}

/** Parses real-time `sdkmanager` stdout/stderr progress lines (e.g. `[=== ] 42% Downloading ...`). */
export function parseSdkManagerProgressLine(rawLine: string): ParsedSdkManagerProgress | null {
  const cleaned = rawLine
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/gu, "")
    .replace(/^\[[=\s>#-]*\]\s*/u, "")
    .trim();
  if (!cleaned) return null;
  if (/^Warning:\s/iu.test(cleaned)) return null;
  const pctMatch = /^(\d{1,3})%\s*(.*)$/u.exec(cleaned);
  if (pctMatch) {
    const percent = Math.max(0, Math.min(100, Number(pctMatch[1])));
    const tail = pctMatch[2]?.trim() ?? "";
    const detail = tail
      ? tail
          .replace(/^Downloading\s+/iu, "正在下载 ")
          .replace(/^Unzipping\s+/iu, "正在解压 ")
          .replace(/^Installing\s+/iu, "正在安装 ")
          .replace(/^Fetch(?:ing)?\s+remote\s+repository\.{0,3}/iu, "正在拉取 SDK 仓库索引…")
          .replace(/^Computing\s+updates\.{0,3}/iu, "正在计算组件清单…")
      : undefined;
    return { percent, ...(detail ? { detail } : {}) };
  }
  if (/^Info:\s*Preparing\s+"Install\s+([^"]+)"/iu.test(cleaned)) {
    const match = /"Install\s+([^"]+)"/iu.exec(cleaned);
    return { detail: `正在准备安装 ${match?.[1] ?? "Android SDK 组件"}…` };
  }
  if (/^Done\b/iu.test(cleaned)) {
    return { percent: 100, detail: "组件安装完成" };
  }
  return null;
}

export function calcWeightedBootstrapProgress(steps: ReadonlyArray<DeviceBootstrapStep>): number {
  if (steps.length === 0) return 0;
  let totalWeight = 0;
  let earned = 0;
  for (const step of steps) {
    const weight = STEP_WEIGHTS[step.id] ?? 10;
    totalWeight += weight;
    if (step.status === "done" || step.status === "skipped") {
      earned += weight;
    } else if (step.status === "running") {
      const ratio =
        step.progressPercent !== undefined && Number.isFinite(step.progressPercent)
          ? Math.max(0.05, Math.min(0.98, step.progressPercent / 100))
          : 0.15;
      earned += weight * ratio;
    }
  }
  if (totalWeight <= 0) return 0;
  return Math.min(100, Math.round((earned / totalWeight) * 100));
}

function calcProgress(steps: ReadonlyArray<DeviceBootstrapStep>): number {
  return calcWeightedBootstrapProgress(steps);
}

function preferredSystemImage(
  apiLevel: number,
  arch: NodeJS.Architecture,
  variant: DeviceImageVariant = "root",
): string {
  return preferredAndroidSystemImage(apiLevel, arch, variant);
}

function cmdlineToolsDownloadUrl(platform: NodeJS.Platform): string | null {
  if (platform === "win32") {
    return `https://dl.google.com/android/repository/commandlinetools-win-${CMDLINE_TOOLS_VERSION}_latest.zip`;
  }
  if (platform === "darwin") {
    return `https://dl.google.com/android/repository/commandlinetools-mac-${CMDLINE_TOOLS_VERSION}_latest.zip`;
  }
  if (platform === "linux") {
    return `https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_VERSION}_latest.zip`;
  }
  return null;
}

export const inspectDeviceBootstrapEnvironment = Effect.fn(
  "DeviceBootstrapService.inspectEnvironment",
)(function* (
  options?: {
    readonly sdkRoot?: string | undefined;
    readonly imageVariant?: DeviceImageVariant | undefined;
  },
  onProgress?: (state: DeviceBootstrapState) => Effect.Effect<void>,
): Effect.fn.Return<
  DeviceBootstrapState,
  never,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
> {
  const config = yield* ServerConfig.ServerConfig;
  const hostPlatform = yield* HostProcess.Platform;
  const hostArch = yield* HostProcess.Architecture;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const defaultSdkRoot = resolveDefaultAndroidSdkRoot(process.env, hostPlatform, config.baseDir);
  const sdkRoot = options?.sdkRoot?.trim() || defaultSdkRoot;
  const persisted = readPersistedBootstrapConfig(config.baseDir);
  const targetPlatform = (hostPlatform === "darwin" ? "auto" : "android") as
    | "ios"
    | "android"
    | "auto";

  const initialSteps: Array<DeviceBootstrapStep> = [
    {
      id: "toolchain",
      label: "设备桥接工具链（expo-device-hub / agent-device）",
      status: "pending",
      detail: "等待校验…",
    },
    {
      id: "ffmpeg",
      label: "投屏编码器（ffmpeg + libx264）",
      status: "pending",
      detail: "等待校验…",
    },
    ...(hostPlatform === "darwin"
      ? [
          {
            id: "ios-simulator",
            label: "iOS Simulator 运行环境",
            status: "pending" as const,
            detail: "等待校验…",
          },
        ]
      : []),
    {
      id: "java",
      label: "Java 运行时（JDK 17+）",
      status: "pending",
      detail: "等待校验…",
    },
    {
      id: "cmdline-tools",
      label: "Android Command-line Tools (latest)",
      status: "pending",
      detail: "等待校验…",
    },
    {
      id: "android-sdk",
      label: "Android SDK（adb / Emulator / 系统镜像）",
      status: "pending",
      detail: "等待校验…",
    },
    {
      id: "avd",
      label: "Android 虚拟设备（AVD）",
      status: "pending",
      detail: "等待校验…",
    },
  ];

  let activeImageVariant: DeviceImageVariant | undefined = persisted.activeImageVariant;
  let installedVariants: Array<DeviceImageVariant> = listInstalledAndroidImageVariants(
    sdkRoot,
    DEFAULT_ANDROID_API_LEVEL,
    hostArch,
  );
  const targetVariant: DeviceImageVariant = options?.imageVariant ?? activeImageVariant ?? "root";
  const targetVariantName = targetVariant === "playstore" ? "Google Play 版" : "Root 开发版";
  const targetSystemImage = preferredSystemImage(
    DEFAULT_ANDROID_API_LEVEL,
    hostArch,
    targetVariant,
  );

  const emitInspectSnapshot = async (
    inspecting: boolean,
    checkedSteps: number,
    summary: string,
  ): Promise<DeviceBootstrapState> => {
    const runningStep = initialSteps.find((step) => step.status === "running");
    const progressPercent = inspecting
      ? Math.max(4, Math.min(96, Math.round((checkedSteps / initialSteps.length) * 100)))
      : calcProgress(initialSteps);
    const snapshot: DeviceBootstrapState = {
      running: false,
      inspecting,
      platform: targetPlatform,
      sdkRoot,
      defaultSdkRoot,
      ...(activeImageVariant ? { activeImageVariant } : {}),
      installedVariants: [...installedVariants],
      progressPercent,
      currentStep: runningStep?.label ?? null,
      summary,
      error: null,
      steps: initialSteps.map((step) => ({ ...step })),
      updatedAt: new Date().toISOString(),
    };
    if (onProgress) {
      await runPromise(onProgress(snapshot)).catch(() => undefined);
    }
    return snapshot;
  };

  const setInspectStep = (
    stepId: string,
    status: DeviceBootstrapStep["status"],
    detail: string,
    label?: string,
  ) => {
    const idx = initialSteps.findIndex((step) => step.id === stepId);
    if (idx < 0) return;
    initialSteps[idx] = {
      ...initialSteps[idx]!,
      ...(label !== undefined ? { label } : {}),
      status,
      detail,
    };
  };

  // Step 1: toolchain
  setInspectStep("toolchain", "running", "正在校验 expo-device-hub 与 agent-device…");
  yield* Effect.promise(() =>
    emitInspectSnapshot(true, 0.2, "正在校验设备桥接工具链（expo-device-hub / agent-device）…"),
  );
  const [hubInstalled, agentInstalled] = yield* Effect.all([
    isDeviceHubInstalled(config.baseDir),
    isAgentDeviceInstalled(config.baseDir),
  ]);
  setInspectStep(
    "toolchain",
    hubInstalled && agentInstalled ? "done" : "pending",
    hubInstalled && agentInstalled
      ? "已就绪"
      : `缺失：${[!hubInstalled ? "expo-device-hub" : "", !agentInstalled ? "agent-device" : ""].filter(Boolean).join("、")}`,
  );

  const inspected = yield* Effect.promise(async () => {
    const bins = androidBinaryPaths(sdkRoot, hostPlatform);
    const javaHome = findJavaHome(process.env, hostPlatform, persisted.javaHome);
    const freshEnv = buildEnvWithFreshWindowsPath(process.env, hostPlatform);

    // Step 2: ffmpeg
    setInspectStep("ffmpeg", "running", "正在检测 ffmpeg 与 libx264 编码器…");
    await emitInspectSnapshot(true, 1.3, "正在校验投屏编码器（ffmpeg + libx264）…");
    const ffmpeg = await probeFfmpegLibx264(freshEnv, hostPlatform, persisted.ffmpegBinary);
    if (ffmpeg.ready && ffmpeg.binary) {
      applyProcessAndroidEnvironment(sdkRoot, javaHome, ffmpeg.binary, hostPlatform);
      await writePersistedBootstrapConfig(config.baseDir, {
        ffmpegBinary: ffmpeg.binary,
        ...(javaHome ? { javaHome } : {}),
      }).catch(() => undefined);
    }
    setInspectStep("ffmpeg", ffmpeg.ready ? "done" : "pending", ffmpeg.detail);

    // Optional macOS iOS Simulator check
    let checkedBase = 2;
    if (hostPlatform === "darwin") {
      setInspectStep("ios-simulator", "running", "正在检测 macOS iOS Simulator 运行环境…");
      await emitInspectSnapshot(true, 2.3, "正在校验 iOS Simulator 运行环境…");
      const simRes = await execAsync("xcrun", ["simctl", "list", "devices", "available"], {
        timeoutMs: 8_000,
      });
      const iosReady = simRes.code === 0 && /iPhone|iPad/u.test(simRes.stdout);
      setInspectStep(
        "ios-simulator",
        iosReady ? "done" : "pending",
        iosReady
          ? "已检测到可用 iOS Simulator 设备"
          : "未检测到可用 iOS Simulator，可点击一键配置自动创建",
      );
      checkedBase = 3;
    }

    // Step 3: Java
    setInspectStep("java", "running", "正在检测 Java 运行时（JDK 17+）…");
    await emitInspectSnapshot(true, checkedBase + 0.3, "正在校验 Java 运行时（JDK 17+）…");
    const javaOk =
      javaHome !== null ||
      (await execAsync("java", ["-version"], { env: freshEnv, timeoutMs: 5_000 })).code === 0;
    setInspectStep(
      "java",
      javaOk ? "done" : "pending",
      javaHome ? `已就绪（${javaHome}）` : javaOk ? "PATH 中已就绪" : "未检测到 Java",
    );

    // Step 4: cmdline-tools
    setInspectStep("cmdline-tools", "running", "正在校验 Android Command-line Tools…");
    await emitInspectSnapshot(true, checkedBase + 1.3, "正在校验 Android Command-line Tools…");
    const hasCmdlineTools = fileExists(bins.sdkmanager) && fileExists(bins.avdmanager);
    setInspectStep(
      "cmdline-tools",
      hasCmdlineTools ? "done" : "pending",
      hasCmdlineTools ? `${sdkRoot}` : "未安装 sdkmanager / avdmanager",
    );

    // Step 5: Android SDK + target system image completeness
    setInspectStep(
      "android-sdk",
      "running",
      `正在校验 adb、Emulator 与 ${targetVariantName} 系统镜像完整性…`,
      `Android SDK（adb / Emulator / ${targetVariantName} 镜像）`,
    );
    await emitInspectSnapshot(
      true,
      checkedBase + 2.3,
      `正在校验 Android SDK 与 ${targetVariantName} 镜像完整性…`,
    );
    const hasAdb = fileExists(bins.adb);
    const hasEmulator = fileExists(bins.emulator);
    const env = buildRuntimeEnv(sdkRoot, javaHome, hostPlatform);
    installedVariants = listInstalledAndroidImageVariants(
      sdkRoot,
      DEFAULT_ANDROID_API_LEVEL,
      hostArch,
    );
    const targetImageComplete = isAndroidSystemImageComplete(sdkRoot, targetSystemImage);
    const targetImageDirExists = fileExists(
      NodePath.join(sdkRoot, ...targetSystemImage.split(";")),
    );

    let usbDevices: string[] = [];
    if (hasAdb) {
      const adbRes = await execAsync(bins.adb, ["devices"], { env, timeoutMs: 5_000 });
      if (adbRes.code === 0) {
        usbDevices = adbRes.stdout
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => /\s+device$/u.test(line) && !line.startsWith("emulator-"))
          .map((line) => line.split(/\s+/u)[0]!)
          .filter(Boolean);
      }
    }

    const sdkStepReady = hasAdb && hasEmulator && (targetImageComplete || usbDevices.length > 0);
    const missingSdkParts = [
      !hasAdb ? "platform-tools (adb)" : "",
      !hasEmulator ? "emulator" : "",
      !targetImageComplete
        ? targetImageDirExists
          ? `${targetVariantName} 镜像不完整（缺少 system.img，需清理重下）`
          : `${targetVariantName} 系统镜像（API ${DEFAULT_ANDROID_API_LEVEL}）`
        : "",
    ].filter(Boolean);
    setInspectStep(
      "android-sdk",
      sdkStepReady ? "done" : "pending",
      sdkStepReady
        ? usbDevices.length > 0
          ? `adb、Emulator 与 ${targetVariantName} 镜像已就绪（已连 ${usbDevices.length} 台 USB 真机）`
          : `adb、Emulator 与 ${targetVariantName} 镜像（API ${DEFAULT_ANDROID_API_LEVEL}）已完整就绪`
        : `待补齐：${missingSdkParts.join("、")}`,
    );

    // Step 6: AVDs
    setInspectStep("avd", "running", `正在扫描本机 Android 虚拟设备（AVD）…`);
    await emitInspectSnapshot(true, checkedBase + 3.3, "正在校验 Android 虚拟设备（AVD）…");
    let avdNamesFromEmulator: string[] = [];
    if (hasEmulator) {
      const listRes = await execAsync(bins.emulator, ["-list-avds"], { env, timeoutMs: 6_000 });
      if (listRes.code === 0) {
        avdNamesFromEmulator = listRes.stdout
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !/^(?:INFO|WARNING|ERROR)\b/u.test(line));
      }
    }
    const localAvds = await listLocalAvds({
      env,
      platform: hostPlatform,
      extraAvdNames: avdNamesFromEmulator,
    }).catch(() => []);
    const matchingVariantAvds = localAvds.filter((avd) =>
      targetVariant === "playstore" ? avd.hasPlayStore : avd.supportsRoot,
    );
    if (!activeImageVariant && localAvds.length > 0) {
      const preferred = localAvds.find((avd) => avd.isDefault) ?? localAvds[0];
      activeImageVariant = preferred?.hasPlayStore ? "playstore" : "root";
    }
    const avdStepReady = matchingVariantAvds.length > 0 || usbDevices.length > 0;
    setInspectStep(
      "avd",
      avdStepReady ? "done" : "pending",
      matchingVariantAvds.length > 0
        ? `已检测到 ${matchingVariantAvds.length} 个${targetVariantName} AVD：${matchingVariantAvds.map((avd) => avd.name).join("、")}`
        : localAvds.length > 0
          ? `已有 ${localAvds.map((avd) => `${avd.name}（${avd.hasPlayStore ? "Google Play 版" : "Root 开发版"}）`).join("、")}；尚未创建${targetVariantName} AVD，点击下方按钮即可自动创建并切换`
          : usbDevices.length > 0
            ? `已连接 ${usbDevices.length} 台 USB 真机（无 AVD 亦可直接调试）`
            : `尚未创建虚拟设备（一键配置将自动创建默认 ${targetVariantName} Pixel 7 模拟器）`,
    );

    const allReady = initialSteps.every(
      (step) => step.status === "done" || step.status === "skipped",
    );
    return await emitInspectSnapshot(
      false,
      initialSteps.length,
      allReady
        ? `手机模拟器（${targetVariantName}）运行环境已全部就绪，可直接启动并供 AI 实时调试。`
        : `${targetVariantName}环境尚有组件待补齐，点击下方按钮即可自动下载并完成配置。`,
    );
  });

  return inspected;
});

export const runDeviceBootstrap = Effect.fn("DeviceBootstrapService.runBootstrap")(function* (
  input: DeviceBootstrapInput,
  onProgress: (state: DeviceBootstrapState) => Effect.Effect<void>,
): Effect.fn.Return<
  DeviceBootstrapState,
  never,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path | ProcessRunner.ProcessRunner
> {
  const config = yield* ServerConfig.ServerConfig;
  const hostPlatform = yield* HostProcess.Platform;
  const hostArch = yield* HostProcess.Architecture;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const defaultSdkRoot = resolveDefaultAndroidSdkRoot(process.env, hostPlatform, config.baseDir);
  const sdkRoot = input.sdkRoot?.trim() || defaultSdkRoot;
  const apiLevel = input.apiLevel ?? DEFAULT_ANDROID_API_LEVEL;
  const persistedBootstrap = readPersistedBootstrapConfig(config.baseDir);
  const imageVariant: DeviceImageVariant =
    input.imageVariant ?? persistedBootstrap.activeImageVariant ?? "root";
  const variantLabelZh = imageVariant === "playstore" ? "Google Play 版" : "Root 开发版";
  const avdName = input.avdName?.trim() || defaultAvdNameForVariant(imageVariant);
  const targetPlatform: "ios" | "android" | "auto" =
    input.platform ?? (hostPlatform === "darwin" ? "auto" : "android");
  const wantAndroid = targetPlatform === "android" || targetPlatform === "auto";
  const wantIos =
    hostPlatform === "darwin" && (targetPlatform === "ios" || targetPlatform === "auto");

  const steps: Array<DeviceBootstrapStep> = [
    {
      id: "toolchain",
      label: "安装设备桥接工具链（expo-device-hub / agent-device）",
      status: "pending",
    },
    ...(wantAndroid
      ? [
          { id: "ffmpeg", label: "配置投屏编码器（ffmpeg + libx264）", status: "pending" as const },
          { id: "java", label: "检查/配置 Java 运行时（JDK 17+）", status: "pending" as const },
          {
            id: "cmdline-tools",
            label: "安装 Android Command-line Tools (latest)",
            status: "pending" as const,
          },
          {
            id: "android-sdk",
            label: `安装 Android SDK（platform-tools / emulator / API ${apiLevel} ${variantLabelZh}镜像）`,
            status: "pending" as const,
          },
          {
            id: "avd",
            label: `准备默认虚拟设备（${avdName} · ${variantLabelZh}）`,
            status: "pending" as const,
          },
        ]
      : []),
    ...(wantIos
      ? [{ id: "ios-simulator", label: "检查/创建 iOS Simulator 设备", status: "pending" as const }]
      : []),
  ];

  let currentState: DeviceBootstrapState = {
    running: true,
    inspecting: false,
    platform: targetPlatform,
    sdkRoot,
    defaultSdkRoot,
    activeImageVariant: persistedBootstrap.activeImageVariant ?? imageVariant,
    installedVariants: listInstalledAndroidImageVariants(sdkRoot, apiLevel, hostArch),
    progressPercent: 2,
    currentStep: steps[0]?.label ?? null,
    summary: `正在初始化手机模拟器运行环境（${variantLabelZh}）…`,
    error: null,
    steps: [...steps],
    updatedAt: new Date().toISOString(),
  };

  const buildNextStepState = (
    stepId: string,
    status: DeviceBootstrapStep["status"],
    detail?: string,
    summary?: string,
    stepProgressPercent?: number,
  ): DeviceBootstrapState => {
    const idx = steps.findIndex((step) => step.id === stepId);
    if (idx >= 0) {
      const nextStep: DeviceBootstrapStep = {
        ...steps[idx]!,
        status,
        ...(detail !== undefined ? { detail } : {}),
        ...(status === "running" && stepProgressPercent !== undefined
          ? { progressPercent: Math.max(0, Math.min(100, Math.round(stepProgressPercent))) }
          : {}),
      };
      if (status !== "running") {
        const { progressPercent: _drop, ...cleanStep } = nextStep;
        steps[idx] = cleanStep;
      } else {
        steps[idx] = nextStep;
      }
    }
    const runningStep = steps.find((step) => step.status === "running");
    currentState = {
      ...currentState,
      steps: steps.map((step) => ({ ...step })),
      currentStep: runningStep?.label ?? null,
      progressPercent: calcProgress(steps),
      installedVariants: listInstalledAndroidImageVariants(sdkRoot, apiLevel, hostArch),
      ...(summary !== undefined ? { summary } : {}),
      updatedAt: new Date().toISOString(),
    };
    return currentState;
  };

  const publishStep = (
    stepId: string,
    status: DeviceBootstrapStep["status"],
    detail?: string,
    summary?: string,
    stepProgressPercent?: number,
  ) => onProgress(buildNextStepState(stepId, status, detail, summary, stepProgressPercent));

  const publishLiveStepUpdate = (
    stepId: string,
    detail: string,
    stepProgressPercent?: number,
  ): void => {
    const snapshot = buildNextStepState(stepId, "running", detail, undefined, stepProgressPercent);
    void runPromise(onProgress(snapshot)).catch(() => undefined);
  };

  const failBootstrap = Effect.fn("DeviceBootstrapService.failBootstrap")(function* (
    stepId: string,
    errorMessage: string,
  ) {
    const idx = steps.findIndex((step) => step.id === stepId);
    if (idx >= 0) {
      steps[idx] = { ...steps[idx]!, status: "failed", detail: errorMessage };
    }
    currentState = {
      ...currentState,
      running: false,
      currentStep: null,
      error: errorMessage,
      summary: `配置中断：${errorMessage}`,
      steps: [...steps],
      updatedAt: new Date().toISOString(),
    };
    yield* onProgress(currentState);
    return currentState;
  });

  yield* onProgress(currentState);

  // Step 1: Device toolchain (expo-device-hub + agent-device, npmmirror-first)
  yield* publishStep("toolchain", "running", "正在检查并安装 expo-device-hub 与 agent-device…");
  const toolchainOutcome = yield* Effect.gen(function* () {
    yield* ensureDeviceHub(config.baseDir);
    yield* ensureAgentDevice(config.baseDir);
    return { ok: true as const };
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      }),
    ),
  );
  if (!toolchainOutcome.ok) {
    return yield* failBootstrap("toolchain", toolchainOutcome.message);
  }
  yield* publishStep("toolchain", "done", "expo-device-hub 与 agent-device 已就绪");

  let resolvedJavaHome: string | null = findJavaHome(
    process.env,
    hostPlatform,
    persistedBootstrap.javaHome,
  );
  let resolvedFfmpegBin: string | null = persistedBootstrap.ffmpegBinary ?? null;

  if (wantAndroid) {
    yield* Effect.promise(() => NodeFSP.mkdir(sdkRoot, { recursive: true })).pipe(Effect.ignore);
    yield* Effect.promise(() => writePersistedBootstrapSdkRoot(config.baseDir, sdkRoot)).pipe(
      Effect.ignore,
    );

    // Step 2: ffmpeg (libx264)
    yield* publishStep("ffmpeg", "running", "正在检测 ffmpeg 与 libx264 编码器…");
    let ffmpegCheck = yield* Effect.promise(() =>
      probeFfmpegLibx264(process.env, hostPlatform, resolvedFfmpegBin),
    );
    if (!ffmpegCheck.ready) {
      if (hostPlatform === "win32") {
        yield* publishStep("ffmpeg", "running", "正在通过 winget 安装 Gyan.FFmpeg…");
        awaitExecOrIgnore: {
          const winget = yield* Effect.promise(() =>
            execAsync(
              "winget",
              [
                "install",
                "--id",
                "Gyan.FFmpeg",
                "-e",
                "--accept-source-agreements",
                "--accept-package-agreements",
              ],
              { timeoutMs: 180_000 },
            ),
          );
          void winget;
          break awaitExecOrIgnore;
        }
        ffmpegCheck = yield* Effect.promise(() =>
          probeFfmpegLibx264(process.env, hostPlatform, resolvedFfmpegBin),
        );
      } else if (hostPlatform === "darwin") {
        yield* publishStep("ffmpeg", "running", "正在通过 Homebrew 安装 ffmpeg…");
        yield* Effect.promise(() =>
          execAsync("brew", ["install", "ffmpeg"], { timeoutMs: 180_000 }),
        );
        ffmpegCheck = yield* Effect.promise(() =>
          probeFfmpegLibx264(process.env, hostPlatform, resolvedFfmpegBin),
        );
      }
    }
    if (ffmpegCheck.ready) {
      resolvedFfmpegBin = ffmpegCheck.binary;
      yield* Effect.promise(() =>
        writePersistedBootstrapConfig(
          config.baseDir,
          resolvedFfmpegBin ? { ffmpegBinary: resolvedFfmpegBin } : {},
        ),
      ).pipe(Effect.ignore);
      yield* publishStep("ffmpeg", "done", ffmpegCheck.detail);
    } else {
      yield* publishStep(
        "ffmpeg",
        "skipped",
        "未自动安装 ffmpeg（若仅使用 USB 真机或稍后手动安装 `winget install Gyan.FFmpeg` 均可）",
      );
    }

    // Step 3: Java (JDK 17+)
    yield* publishStep("java", "running", "正在检测 Java (JDK 17+)…");
    const javaProbe = yield* Effect.promise(async () => {
      if (resolvedJavaHome) return { ok: true, javaHome: resolvedJavaHome };
      const freshEnv = buildEnvWithFreshWindowsPath(process.env, hostPlatform);
      const res = await execAsync("java", ["-version"], { env: freshEnv, timeoutMs: 5_000 });
      return { ok: res.code === 0, javaHome: null as string | null };
    });
    if (!javaProbe.ok) {
      if (hostPlatform === "win32") {
        yield* publishStep("java", "running", "正在通过 winget 安装 Eclipse Temurin 17 JDK…");
        yield* Effect.promise(() =>
          execAsync(
            "winget",
            [
              "install",
              "--id",
              "EclipseAdoptium.Temurin.17.JDK",
              "-e",
              "--accept-source-agreements",
              "--accept-package-agreements",
            ],
            { timeoutMs: 240_000 },
          ),
        );
        resolvedJavaHome = findJavaHome(process.env, hostPlatform, resolvedJavaHome);
      }
      const afterJava = yield* Effect.promise(async () => {
        if (resolvedJavaHome) return true;
        const freshEnv = buildEnvWithFreshWindowsPath(process.env, hostPlatform);
        return (
          (await execAsync("java", ["-version"], { env: freshEnv, timeoutMs: 5_000 })).code === 0
        );
      });
      if (!afterJava) {
        return yield* failBootstrap(
          "java",
          "未检测到 Java 17+，且自动安装未完成。请先安装 JDK 17（例如 `winget install EclipseAdoptium.Temurin.17.JDK` 或安装 Android Studio）后重试。",
        );
      }
    }
    yield* publishStep(
      "java",
      "done",
      resolvedJavaHome ? `已就绪（${resolvedJavaHome}）` : "PATH 中 Java 已就绪",
    );

    // Step 4: Android Command-line Tools (latest)
    const bins = androidBinaryPaths(sdkRoot, hostPlatform);
    if (fileExists(bins.sdkmanager) && fileExists(bins.avdmanager)) {
      yield* publishStep("cmdline-tools", "done", `已存在：${sdkRoot}`);
    } else {
      const downloadUrl = cmdlineToolsDownloadUrl(hostPlatform);
      if (!downloadUrl) {
        return yield* failBootstrap(
          "cmdline-tools",
          "当前操作系统不支持自动下载 Android cmdline-tools。",
        );
      }
      yield* publishStep(
        "cmdline-tools",
        "running",
        `正在下载并解压 Android Command-line Tools 至 ${sdkRoot}…`,
      );
      const installCmdlineResult = yield* Effect.promise(async () => {
        const tmpDir = await NodeFSP.mkdtemp(
          NodePath.join(NodeOS.tmpdir(), "prismux-android-cli-"),
        );
        const zipPath = NodePath.join(tmpDir, "cmdline-tools.zip");
        const extractDir = NodePath.join(tmpDir, "extracted");
        try {
          const response = await fetch(downloadUrl, { signal: AbortSignal.timeout(180_000) });
          if (!response.ok) {
            return {
              ok: false as const,
              error: `下载失败（HTTP ${response.status}）：${downloadUrl}`,
            };
          }
          const totalBytes = Number(response.headers.get("content-length") ?? "0");
          if (response.body) {
            const reader = response.body.getReader();
            const chunks: Array<Buffer> = [];
            let received = 0;
            let lastEmitAt = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                chunks.push(Buffer.from(value));
                received += value.byteLength;
                const now = Date.now();
                if (now - lastEmitAt >= 250) {
                  lastEmitAt = now;
                  const pct =
                    totalBytes > 0 ? Math.min(82, Math.round((received / totalBytes) * 82)) : 35;
                  const mbDone = (received / (1024 * 1024)).toFixed(1);
                  const mbTotal =
                    totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : " MB";
                  publishLiveStepUpdate(
                    "cmdline-tools",
                    `正在下载 Android Command-line Tools（${mbDone}${mbTotal}）…`,
                    pct,
                  );
                }
              }
            }
            await NodeFSP.writeFile(zipPath, Buffer.concat(chunks));
          } else {
            const arrayBuf = await response.arrayBuffer();
            await NodeFSP.writeFile(zipPath, Buffer.from(arrayBuf));
          }
          publishLiveStepUpdate("cmdline-tools", "正在解压 Android Command-line Tools…", 88);
          await NodeFSP.mkdir(extractDir, { recursive: true });
          const unzip =
            hostPlatform === "win32"
              ? await execAsync(
                  "powershell",
                  [
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    `Expand-Archive -LiteralPath '${zipPath.replaceAll("'", "''")}' -DestinationPath '${extractDir.replaceAll("'", "''")}' -Force`,
                  ],
                  { timeoutMs: 120_000 },
                )
              : await execAsync("unzip", ["-oq", zipPath, "-d", extractDir], {
                  timeoutMs: 120_000,
                });
          if (unzip.code !== 0) {
            return {
              ok: false as const,
              error: `解压 cmdline-tools 失败：${unzip.stderr || unzip.stdout}`,
            };
          }
          const extractedRoot = NodePath.join(extractDir, "cmdline-tools");
          const targetLatest = NodePath.join(sdkRoot, "cmdline-tools", "latest");
          await NodeFSP.mkdir(NodePath.join(sdkRoot, "cmdline-tools"), { recursive: true });
          await NodeFSP.rm(targetLatest, { recursive: true, force: true });
          await NodeFSP.cp(extractedRoot, targetLatest, { recursive: true });
          return { ok: true as const };
        } catch (err) {
          return {
            ok: false as const,
            error: err instanceof Error ? err.message : String(err),
          };
        } finally {
          await NodeFSP.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
        }
      });
      if (!installCmdlineResult.ok) {
        return yield* failBootstrap("cmdline-tools", installCmdlineResult.error);
      }
      yield* publishStep(
        "cmdline-tools",
        "done",
        `已安装至 ${NodePath.join(sdkRoot, "cmdline-tools", "latest")}`,
      );
    }

    // Step 5: Install platform-tools, emulator, platform & system-image via sdkmanager
    const runtimeEnv = buildRuntimeEnv(sdkRoot, resolvedJavaHome, hostPlatform);
    const systemImage = preferredSystemImage(apiLevel, hostArch, imageVariant);
    const hasPlatformJar = fileExists(
      NodePath.join(sdkRoot, "platforms", `android-${apiLevel}`, "android.jar"),
    );
    const targetImageComplete = isAndroidSystemImageComplete(sdkRoot, systemImage);
    const needSdkInstall =
      !fileExists(bins.adb) ||
      !fileExists(bins.emulator) ||
      !hasPlatformJar ||
      (input.autoCreateAvd !== false && !targetImageComplete);
    if (needSdkInstall) {
      yield* publishStep(
        "android-sdk",
        "running",
        `正在准备安装 platform-tools、emulator 与 ${systemImage}（首次下载镜像约 1.5 GB，请稍候）…`,
        undefined,
        5,
      );
      const sdkInstallResult = yield* Effect.promise(async () => {
        const useShell = hostPlatform === "win32";
        const yesFeed = "y\n".repeat(40);
        const cleanedCorrupt = await cleanIncompleteSystemImageDir(sdkRoot, systemImage);
        if (cleanedCorrupt) {
          publishLiveStepUpdate(
            "android-sdk",
            `已清理上次中断残留的半截镜像目录，正在重新下载 ${systemImage}…`,
            8,
          );
        }
        publishLiveStepUpdate("android-sdk", "正在接受 Android SDK 许可协议…", 10);
        await execAsync(bins.sdkmanager, [`--sdk_root=${sdkRoot}`, "--licenses"], {
          env: runtimeEnv,
          stdinText: yesFeed,
          timeoutMs: 60_000,
          shell: useShell,
        });
        const packages = [
          ...(!fileExists(bins.adb) ? ["platform-tools"] : []),
          ...(!fileExists(bins.emulator) ? ["emulator"] : []),
          ...(!hasPlatformJar ? [`platforms;android-${apiLevel}`] : []),
          ...(input.autoCreateAvd !== false && !targetImageComplete ? [systemImage] : []),
        ];
        if (packages.length === 0) {
          return { ok: true as const };
        }
        let lastPercent = 12;
        let lastDetail = `正在通过 sdkmanager 下载并安装：${packages.join("、")}…`;
        let lastEmitAt = 0;
        publishLiveStepUpdate("android-sdk", lastDetail, lastPercent);
        const installRes = await execAsync(
          bins.sdkmanager,
          [`--sdk_root=${sdkRoot}`, ...packages],
          {
            env: runtimeEnv,
            stdinText: yesFeed,
            timeoutMs: 12 * 60_000,
            shell: useShell,
            onOutputLine: (line) => {
              const parsed = parseSdkManagerProgressLine(line);
              if (!parsed) return;
              // Map sdkmanager's 0-100% into step range 12-98% smoothly.
              const mappedPct =
                parsed.percent !== undefined
                  ? Math.max(lastPercent, Math.min(98, 12 + Math.round(parsed.percent * 0.86)))
                  : lastPercent;
              const nextDetail = parsed.detail ?? lastDetail;
              const now = Date.now();
              if (
                mappedPct >= lastPercent + 2 ||
                (nextDetail !== lastDetail && now - lastEmitAt >= 250) ||
                now - lastEmitAt >= 800
              ) {
                lastPercent = mappedPct;
                lastDetail = nextDetail;
                lastEmitAt = now;
                publishLiveStepUpdate("android-sdk", nextDetail, mappedPct);
              }
            },
          },
        );
        if (installRes.code !== 0) {
          return {
            ok: false as const,
            error: (
              installRes.stderr ||
              installRes.stdout ||
              `sdkmanager exit ${installRes.code}`
            ).slice(-500),
          };
        }
        if (input.autoCreateAvd !== false && !isAndroidSystemImageComplete(sdkRoot, systemImage)) {
          return {
            ok: false as const,
            error: `Android 系统镜像 ${systemImage} 下载后校验不完整（缺少 system.img 或 source.properties），请检查网络后重试。`,
          };
        }
        return { ok: true as const };
      });
      if (!sdkInstallResult.ok) {
        return yield* failBootstrap("android-sdk", sdkInstallResult.error);
      }
      yield* publishStep(
        "android-sdk",
        "done",
        `已完整安装（${variantLabelZh} · API ${apiLevel} · ${sdkRoot}）`,
      );
    } else {
      yield* publishStep(
        "android-sdk",
        "done",
        `已完整就绪（${variantLabelZh} · API ${apiLevel} · ${sdkRoot}）`,
      );
    }

    // Step 6: Create or repair target-variant default AVD
    yield* publishStep(
      "avd",
      "running",
      `正在校验并准备 ${variantLabelZh} 虚拟设备（${avdName}）…`,
      undefined,
      20,
    );
    const avdResult = yield* Effect.promise(async () => {
      const avdHome = resolveAndroidAvdHome(runtimeEnv, hostPlatform);
      const localAvds = await listLocalAvds({
        avdHome,
        env: runtimeEnv,
        platform: hostPlatform,
      }).catch(() => []);
      const existingTarget = localAvds.find((candidate) => candidate.name === avdName);
      const existingVariantMatches =
        existingTarget !== undefined &&
        (imageVariant === "playstore" ? existingTarget.hasPlayStore : existingTarget.supportsRoot);
      if (existingVariantMatches) {
        const avdDir = NodePath.join(avdHome, `${avdName}.avd`);
        await repairAvdConfigBeforeBoot(avdDir).catch(() => undefined);
        return {
          ok: true as const,
          detail: `已就绪并校验硬件配置：${avdName}（${variantLabelZh}）`,
        };
      }
      if (input.autoCreateAvd === false) {
        return { ok: true as const, detail: "已跳过自动创建 AVD" };
      }
      publishLiveStepUpdate("avd", `正在通过 avdmanager 创建 ${avdName}（${variantLabelZh}）…`, 60);
      let createRes = await execAsync(
        bins.avdmanager,
        ["create", "avd", "--force", "-n", avdName, "-k", systemImage, "-d", "pixel_7"],
        {
          env: runtimeEnv,
          stdinText: "no\n",
          timeoutMs: 60_000,
          shell: hostPlatform === "win32",
        },
      );
      if (createRes.code !== 0) {
        createRes = await execAsync(
          bins.avdmanager,
          ["create", "avd", "--force", "-n", avdName, "-k", systemImage],
          {
            env: runtimeEnv,
            stdinText: "no\n",
            timeoutMs: 60_000,
            shell: hostPlatform === "win32",
          },
        );
      }
      if (createRes.code !== 0) {
        return {
          ok: false as const,
          error: (
            createRes.stderr ||
            createRes.stdout ||
            `avdmanager exit ${createRes.code}`
          ).slice(-500),
        };
      }
      const avdDir = NodePath.join(avdHome, `${avdName}.avd`);
      await configureAvdHardwareDefaults(avdDir, avdName, imageVariant).catch(() => undefined);
      return {
        ok: true as const,
        detail: `已自动创建并启用 Pixel 7 模拟器：${avdName}（${variantLabelZh}）`,
      };
    });
    if (!avdResult.ok) {
      return yield* failBootstrap("avd", avdResult.error);
    }
    yield* publishStep("avd", "done", avdResult.detail);

    // Hot-apply environment variables in-process and persist active image variant on disk
    applyProcessAndroidEnvironment(sdkRoot, resolvedJavaHome, resolvedFfmpegBin, hostPlatform);
    yield* Effect.promise(() =>
      writePersistedBootstrapConfig(config.baseDir, {
        sdkRoot,
        activeImageVariant: imageVariant,
        ...(resolvedFfmpegBin ? { ffmpegBinary: resolvedFfmpegBin } : {}),
        ...(resolvedJavaHome ? { javaHome: resolvedJavaHome } : {}),
      }),
    ).pipe(Effect.ignore);
    if (hostPlatform === "win32") {
      yield* Effect.promise(async () => {
        await execAsync("setx", ["ANDROID_HOME", sdkRoot], { timeoutMs: 10_000 });
        await execAsync("setx", ["ANDROID_SDK_ROOT", sdkRoot], { timeoutMs: 10_000 });
        if (resolvedFfmpegBin && NodePath.isAbsolute(resolvedFfmpegBin)) {
          await execAsync("setx", ["SERVE_EMU_FFMPEG", resolvedFfmpegBin], { timeoutMs: 10_000 });
        }
      }).pipe(Effect.ignore);
    }
  }

  if (wantIos) {
    yield* publishStep("ios-simulator", "running", "正在检查 macOS iOS Simulator 设备…");
    const iosRes = yield* Effect.promise(async () => {
      const list = await execAsync("xcrun", ["simctl", "list", "devices", "available", "--json"], {
        timeoutMs: 10_000,
      });
      if (list.code !== 0) {
        return { ok: false as const, error: "未检测到 Xcode Command Line Tools（xcrun simctl）" };
      }
      if (/iPhone/u.test(list.stdout)) {
        return { ok: true as const, detail: "已存在可用的 iOS Simulator 设备" };
      }
      const runtimes = await execAsync("xcrun", ["simctl", "list", "runtimes", "--json"], {
        timeoutMs: 10_000,
      });
      const runtimeMatch = /"(com\.apple\.CoreSimulator\.SimRuntime\.iOS-[^"]+)"/u.exec(
        runtimes.stdout,
      );
      if (!runtimeMatch?.[1]) {
        return {
          ok: false as const,
          error:
            "Xcode 已安装但未下载 iOS Simulator Runtime，请在 Xcode -> Settings -> Components 安装。",
        };
      }
      const created = await execAsync(
        "xcrun",
        [
          "simctl",
          "create",
          "Prismux iPhone",
          "com.apple.CoreSimulator.SimDeviceType.iPhone-16",
          runtimeMatch[1],
        ],
        { timeoutMs: 20_000 },
      );
      if (created.code !== 0) {
        return { ok: false as const, error: created.stderr || "自动创建 iOS Simulator 失败" };
      }
      return { ok: true as const, detail: "已自动创建 Prismux iPhone 模拟器" };
    });
    if (!iosRes.ok) {
      return yield* failBootstrap("ios-simulator", iosRes.error);
    }
    yield* publishStep("ios-simulator", "done", iosRes.detail);
  }

  currentState = {
    ...currentState,
    running: false,
    inspecting: false,
    activeImageVariant: imageVariant,
    installedVariants: listInstalledAndroidImageVariants(sdkRoot, apiLevel, hostArch),
    progressPercent: 100,
    currentStep: null,
    summary: `手机模拟器（${variantLabelZh}）配置完成！已自动开启设备支持与 AI 联调权限，无需重启软件。`,
    error: null,
    steps: [...steps],
    updatedAt: new Date().toISOString(),
  };
  yield* onProgress(currentState);
  return currentState;
});

const ANDROID_LOGCAT_RE =
  /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\s+([VDIWEFA])\/([^(:]+?)(?:\(\s*\d+\))?:\s*(.*)$/u;

export function parseAndroidLogcat(raw: string, filter?: string): ReadonlyArray<DeviceLogEntry> {
  const needle = filter?.trim().toLowerCase() ?? "";
  const entries: DeviceLogEntry[] = [];
  for (const rawLine of raw.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("---------")) continue;
    if (needle && !line.toLowerCase().includes(needle)) continue;
    const match = ANDROID_LOGCAT_RE.exec(line);
    if (match) {
      entries.push({
        timestamp: match[1]!,
        level: match[2]!,
        tag: match[3]!.trim(),
        message: match[4] ?? "",
      });
    } else {
      entries.push({
        timestamp: "",
        level: "I",
        tag: "logcat",
        message: line,
      });
    }
  }
  return entries;
}

const LOG_LEVEL_PRIORITY: Readonly<Record<string, number>> = {
  V: 0,
  D: 1,
  I: 2,
  W: 3,
  E: 4,
  F: 5,
  A: 5,
};

const ANDROID_SYSTEM_NOISE_TAG_RE =
  /^(?:Gms(?:Core|Client|Module|Service|Chimera|Auth)?|g1x\.android\.gms|Auth|Chimera|GoogleApiManager|PlayStore|Finsky|CarrierServices|Telephony|Ril|RILJ?|Gnss|Gps|LocationManager|audio_hw|AudioFlinger|AudioTrack|AudioPolicy|SurfaceFlinger|hwcomposer|HWC|gralloc|Mapper|BufferQueue|GraphicBuffer|WifiHAL|wpa_supplicant|netd|ConnectivityService|NetworkMonitor|Bluetooth|bt_|MessagingApp|Bugle|Dialer|ContactsProvider|MediaProvider|JobScheduler|WorkManager|StatsLog|DropBoxManager|ThermalEngine|Healthd|BatteryStats|storaged|vold|tombstoned|lmkd|init|logd|auditd|selinux|SELinux|InputDispatcher|InputReader|WindowManager|ActivityTaskManager|PackageManager|BackupManager|SystemServer|art|dalvikvm|OpenGLRenderer|EGL_emulation|GoldfishAddressSpace|HostConnection|Vulkan|vulkan|libEGL|Mesa|swrast)$/iu;

export function filterDeviceLogEntries(
  entries: ReadonlyArray<DeviceLogEntry>,
  options?: {
    readonly minLevel?: "V" | "D" | "I" | "W" | "E" | "F" | undefined;
    readonly hideSystemNoise?: boolean | undefined;
    readonly explicitFilter?: string | undefined;
    readonly limit?: number | undefined;
  },
): ReadonlyArray<DeviceLogEntry> {
  const minRank = options?.minLevel !== undefined ? (LOG_LEVEL_PRIORITY[options.minLevel] ?? 0) : 0;
  const hideNoise = options?.hideSystemNoise !== false;
  const explicitNeedle = options?.explicitFilter?.trim().toLowerCase() ?? "";

  const filtered = entries.filter((entry) => {
    const rank = LOG_LEVEL_PRIORITY[entry.level.toUpperCase()] ?? 2;
    if (rank < minRank) return false;
    if (hideNoise) {
      const tag = entry.tag.trim();
      const explicitlyMatched =
        explicitNeedle.length > 0 &&
        (tag.toLowerCase().includes(explicitNeedle) ||
          entry.message.toLowerCase().includes(explicitNeedle));
      if (!explicitlyMatched && ANDROID_SYSTEM_NOISE_TAG_RE.test(tag)) {
        return false;
      }
    }
    return true;
  });

  if (options?.limit !== undefined && options.limit > 0 && filtered.length > options.limit) {
    return filtered.slice(-options.limit);
  }
  return filtered;
}

const MAX_STORED_DEVICE_SCREENSHOTS = 40;
let deviceScreenshotSeq = 0;

export async function persistDeviceScreenshotPng(
  png: Uint8Array,
  deviceId: string,
  baseDir?: string,
  explicitDir?: string,
): Promise<string | undefined> {
  try {
    const rootDir =
      explicitDir && explicitDir.trim().length > 0
        ? explicitDir
        : baseDir
          ? NodePath.join(baseDir, "device", "screenshots")
          : NodePath.join(NodeOS.tmpdir(), "prismux-device-screenshots");
    await NodeFSP.mkdir(rootDir, { recursive: true });
    const safeId = deviceId.replaceAll(/[^A-Za-z0-9._-]+/gu, "_").slice(0, 40) || "device";
    deviceScreenshotSeq = (deviceScreenshotSeq + 1) % 1_000_000;
    const fileName = `${safeId}-${Date.now()}-${deviceScreenshotSeq.toString(36)}.png`;
    const filePath = NodePath.join(rootDir, fileName);
    await NodeFSP.writeFile(filePath, png);

    // Best-effort bounded cleanup so screenshots never accumulate unboundedly.
    const names = (await NodeFSP.readdir(rootDir)).filter((name) => name.endsWith(".png"));
    if (names.length > MAX_STORED_DEVICE_SCREENSHOTS) {
      const stats = await Promise.all(
        names.map(async (name) => {
          const full = NodePath.join(rootDir, name);
          try {
            const st = await NodeFSP.stat(full);
            return { full, mtimeMs: st.mtimeMs };
          } catch {
            return { full, mtimeMs: 0 };
          }
        }),
      );
      stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const stale = stats.slice(0, Math.max(0, stats.length - MAX_STORED_DEVICE_SCREENSHOTS));
      await Promise.all(
        stale.map((item) => NodeFSP.rm(item.full, { force: true }).catch(() => undefined)),
      );
    }

    return filePath;
  } catch {
    return undefined;
  }
}

export const readLocalDeviceLogs = Effect.fn("DeviceBootstrapService.readLocalDeviceLogs")(
  function* (input: {
    readonly deviceId: string;
    readonly platform: DevicePlatform;
    readonly limit?: number | undefined;
    readonly filter?: string | undefined;
  }): Effect.fn.Return<DeviceLogsResult, never, ServerConfig.ServerConfig> {
    const config = yield* ServerConfig.ServerConfig;
    const hostPlatform = yield* HostProcess.Platform;
    const limit = input.limit ?? 120;
    const sdkRoot = resolveDefaultAndroidSdkRoot(process.env, hostPlatform, config.baseDir);
    const result = yield* Effect.promise(async () => {
      if (input.platform === "android") {
        const bins = androidBinaryPaths(sdkRoot, hostPlatform);
        const adbCmd = fileExists(bins.adb) ? bins.adb : "adb";
        const res = await execAsync(
          adbCmd,
          ["-s", input.deviceId, "logcat", "-d", "-v", "time", "-t", String(limit)],
          { timeoutMs: 8_000 },
        );
        const raw = res.stdout || res.stderr || "";
        return {
          raw,
          entries: parseAndroidLogcat(raw, input.filter),
        };
      }
      if (hostPlatform === "darwin") {
        const res = await execAsync(
          "xcrun",
          ["simctl", "spawn", input.deviceId, "log", "show", "--last", "2m", "--style", "compact"],
          { timeoutMs: 10_000 },
        );
        const needle = input.filter?.trim().toLowerCase() ?? "";
        const lines = (res.stdout || "")
          .split(/\r?\n/u)
          .filter(
            (line) => line.trim().length > 0 && (!needle || line.toLowerCase().includes(needle)),
          )
          .slice(-limit);
        return {
          raw: lines.join("\n"),
          entries: lines.map((line) => ({
            timestamp: line.slice(0, 19).trim(),
            level: "I",
            tag: "simctl",
            message: line,
          })),
        };
      }
      return { raw: "", entries: [] as ReadonlyArray<DeviceLogEntry> };
    });

    return {
      hostId: LOCAL_DEVICE_HOST_ID,
      deviceId: input.deviceId,
      platform: input.platform,
      entries: [...result.entries],
      raw: result.raw,
      readAt: new Date().toISOString(),
    };
  },
);

export interface HiddenEmulatorSpawnHandle {
  readonly serial: string;
  readonly port: number;
  readonly avdName: string;
  readonly pid: number | undefined;
  readonly getExitState: () => {
    readonly exited: boolean;
    readonly code: number | null;
    readonly error: string | null;
  };
  readonly terminate: () => Promise<void>;
}

/** Splits an `EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS` string honoring single/double quotes. */
export function parseEmulatorExtraArgs(raw: string | undefined): ReadonlyArray<string> {
  if (!raw || !raw.trim()) return [];
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) args.push(current);
  return args;
}

/**
 * Spawns `emulator.exe` on Windows with `detached: false, windowsHide: true` so Win32
 * creates an invisible windowless console (`CREATE_NO_WINDOW`) inherited by both
 * `qemu-system-*` and `netsimd.exe` — preventing the black Windows Terminal `netsimd` popup.
 */
export function buildHiddenAndroidEmulatorArgs(input: {
  readonly avdName: string;
  readonly port: number;
  readonly extraArgsRaw?: string | undefined;
  readonly httpProxy?: string | null | undefined;
  readonly changeLocale?:
    | {
        readonly language: string;
        readonly country: string;
        readonly bcp47: string;
      }
    | null
    | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): Array<string> {
  const extraArgs = parseEmulatorExtraArgs(input.extraArgsRaw);
  const hasProxyArg = extraArgs.some((arg) => arg === "-http-proxy");
  const hasGpuArg = extraArgs.some((arg) => arg === "-gpu" || arg.startsWith("-gpu="));
  const hasLocaleArg = extraArgs.some(
    (arg) => arg === "-change-locale" || arg === "-change-language" || arg === "-change-country",
  );
  const gpuMode = defaultEmulatorGpuMode(input.platform);
  // Never pass `-writable-system` by default: on API 35 it disables QuickBoot, stalls adbd,
  // and breaks Google Play (user-build) images. On-demand `adb root` works on google_apis without it.
  return [
    "-avd",
    input.avdName,
    "-no-audio",
    "-no-window",
    "-no-metrics",
    ...(hasGpuArg ? [] : ["-gpu", gpuMode]),
    "-no-boot-anim",
    "-port",
    String(input.port),
    ...(input.changeLocale && !hasLocaleArg
      ? [
          "-change-language",
          input.changeLocale.language,
          "-change-country",
          input.changeLocale.country,
          "-change-locale",
          input.changeLocale.bcp47,
        ]
      : []),
    ...(input.httpProxy && !hasProxyArg ? ["-http-proxy", input.httpProxy] : []),
    ...extraArgs,
  ];
}

export function spawnHiddenAndroidEmulator(input: {
  readonly emulatorPath: string;
  readonly avdName: string;
  readonly port: number;
  readonly env: NodeJS.ProcessEnv;
  readonly extraArgsRaw?: string | undefined;
  readonly httpProxy?: string | null | undefined;
  readonly changeLocale?:
    | {
        readonly language: string;
        readonly country: string;
        readonly bcp47: string;
      }
    | null
    | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): Promise<HiddenEmulatorSpawnHandle> {
  const args = buildHiddenAndroidEmulatorArgs(input);
  const serial = `emulator-${input.port}`;
  return new Promise((resolve, reject) => {
    let exited = false;
    let exitCode: number | null = null;
    let spawnErrorMessage: string | null = null;
    const child = NodeChildProcess.spawn(input.emulatorPath, args, {
      env: input.env,
      detached: false,
      windowsHide: true,
      shell: false,
      stdio: "ignore",
    });
    const onInitialError = (error: Error) => {
      exited = true;
      spawnErrorMessage = error.message;
      reject(error);
    };
    child.once("error", onInitialError);
    child.once("spawn", () => {
      child.removeListener("error", onInitialError);
      child.on("error", (error) => {
        exited = true;
        spawnErrorMessage = error.message;
      });
      child.on("exit", (code) => {
        exited = true;
        exitCode = code;
      });
      child.unref();
      resolve({
        serial,
        port: input.port,
        avdName: input.avdName,
        pid: child.pid,
        getExitState: () => ({ exited, code: exitCode, error: spawnErrorMessage }),
        terminate: async () => {
          if (exited || !child.pid) return;
          if ((input.platform ?? "win32") === "win32") {
            await execAsync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
              timeoutMs: 5_000,
            });
          } else {
            try {
              process.kill(child.pid, "SIGTERM");
            } catch {}
          }
        },
      });
    });
  });
}
