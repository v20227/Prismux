import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { backupCorruptConfigFileSync, writeFileAtomicSync } from "../version.js";
import {
  buildQqEnvironmentReport,
  detectWindowsQqExecutable,
  detectWindowsQqExecutableFromRegistry,
  inspectLinuxNativeDependencies,
  inspectWslDistroDependencies,
  listRunningWindowsQqProcesses,
  listWslDistros,
  probeNeroNetStatusEndpoint,
} from "./environment.js";
import {
  buildLinuxWorkdirGuardLines,
  execLinuxBashScript,
  resolveLinuxNativeWorkdirPath,
  spawnLinuxBashScript,
  type LinuxWorkdirName,
} from "./linuxHostExec.js";
import { QqLogRingBuffer } from "./logRingBuffer.js";
import { NeroNetRuntimeManager } from "./neronetManager.js";
import {
  cleanupLegacyNeroNetResources,
  deployNeroNetPackToRuntime,
  resolveNeroNetWebUiOverlayBundle,
} from "./neronetPluginPack.js";
import { portOwnershipGuard, type PortPreflightRequestItem } from "./portOwnershipGuard.js";
import {
  downloadAndLaunchWindowsQqInstaller,
  provisionLinuxNativeDependencies,
  provisionWslDependencies,
} from "./provisioner.js";
import {
  captureLinuxNativeXvfbQr,
  captureWindowsQqWindowQr,
  captureWslXvfbQr,
  hideWindowsQqWindow,
  interactLinuxNativeXvfbScreen,
  interactWslXvfbScreen,
  sanitizeWslDisplay,
} from "./qrCapture.js";
import {
  backupAndRemoveAccountBindingFile,
  buildAccountMismatchInfo,
  buildWinIsolatedDeploymentProfile,
  buildWinIsolatedSandboxSpec,
  buildWinLocalLaunchSpec,
  buildWinStopNeroNetArgs,
  buildWslRebindAccountBindingScript,
  detectAccountMismatchInLogLine,
  detectAccountMismatchInStatusProbe,
  ensureWinIsolatedSandboxDirs,
  NERONET_FIXED_STATUS_PORT,
  readBoundUinFromDataDir,
  resolveWinNodePathForNeroNet,
  type AccountMismatchSignal,
  type WinIsolatedSandboxSpec,
  type WinLocalLaunchSpec,
} from "./winLaunch.js";
import { buildWslWorkdirGuardLines, execWslBashScript, spawnWslBashScript } from "./wslExec.js";
import {
  NERONET_WEBUI_DEFAULT_PORT,
  NERONET_WEBUI_PROXY_PREFERRED_PORT,
  NERONET_WEBUI_USERNAME_HINT,
  probeNeroNetStatusInsideWsl,
  probeWslTcpPortListening,
  readNeroNetMetadataAndSecrets,
  WslRawTcpTunnel,
  WslWebUiProxy,
  type NeroNetMetadataReadResult,
} from "./wslBridge.js";

const execFileAsync = promisify(execFile);
import {
  DEFAULT_QQ_MODE_SETTINGS,
  NERONET_ATTRIBUTION,
  NERONET_VERSION,
  type NeroNetStatusProbe,
  type QqAccountMismatchInfo,
  type QqControllerSnapshot,
  type QqEffectiveRuntimeDiagnostics,
  type QqEnvironmentReport,
  type QqLifecyclePhase,
  type QqModeRuntimeSettings,
  type QqPortReassignmentInfo,
  type QqQrSessionSnapshot,
  type QqRuntimeMode,
  type QqWebUiConsoleCredentials,
  type QqWebUiConsoleInfo,
  type WslDependencyReport,
} from "./types.js";

export {
  buildWinIsolatedDeploymentProfile,
  buildWinIsolatedSandboxSpec,
  buildWinLocalLaunchSpec,
  buildWinStopNeroNetArgs,
  resolveWinNodePathForNeroNet,
  type WinIsolatedSandboxSpec,
  type WinLocalLaunchSpec,
};

export interface WslLaunchSpec {
  readonly distro: string;
  readonly display: string;
  readonly script: string;
  readonly statusPort: number;
  readonly wsPort: number;
  readonly httpPort: number;
}

function isLinuxHeadlessMode(mode: QqRuntimeMode): boolean {
  return mode === "wsl-linux" || mode === "linux-native";
}

export function buildWslStopNeroNetScript(
  workdirName: LinuxWorkdirName = ".prismux-qq-wsl",
): string {
  return [
    ...buildLinuxWorkdirGuardLines(workdirName),
    'if [ -x "${WORKDIR:?}/neronet/stop.sh" ]; then',
    '  cd "${WORKDIR:?}/neronet"',
    "  bash ./stop.sh",
    "fi",
  ].join("\n");
}

export function buildWslLaunchSpec(options: {
  distro: string;
  display?: string;
  statusPort?: number;
  wsPort?: number;
  httpPort?: number;
  cachedWindowsTarballPath?: string | null;
  workdirName?: LinuxWorkdirName;
}): WslLaunchSpec {
  const workdirName: LinuxWorkdirName = options.workdirName ?? ".prismux-qq-wsl";
  const isNativeLinux = workdirName === ".prismux-qq-linux";
  const sanitized = sanitizeWslDisplay(options.display);
  const numMatch = /:(\d{1,3})$/.exec(sanitized);
  const displayNum = numMatch ? Number.parseInt(numMatch[1]!, 10) : 99;
  const unixDisplay = `:${displayNum}`;
  const tcpDisplay = `127.0.0.1:${displayNum}`;
  const tcpPort = 6000 + displayNum;
  const preferTcpOnly = sanitized.startsWith("127.0.0.1:");
  const statusPort = options.statusPort ?? NERONET_FIXED_STATUS_PORT;
  const wsPort = options.wsPort ?? 3021;
  const httpPort = options.httpPort ?? 3020;

  const xvfbFailAdvice = isNativeLinux
    ? "排查建议：请确认本机已安装 Xvfb（如 sudo apt install xvfb），且当前用户对 /tmp/.X11-unix 或 127.0.0.1 回环端口拥有权限。"
    : "排查建议：若 WSLg 导致 /tmp/.X11-unix 只读且本地回环受限，可在 Windows %USERPROFILE%\\\\.wslconfig 中配置 [wsl2] guiApplications=false 并执行 wsl --shutdown，或检查 WSLg :0 显示服务及 Xvfb 安装状态。";

  const lines: string[] = [
    ...buildLinuxWorkdirGuardLines(workdirName),
    'mkdir -p "${WORKDIR:?}/neronet" "${WORKDIR:?}/data" "${WORKDIR:?}/logs" "${WORKDIR:?}/runtime"',
    // 强制 Linux QQ 走 Xvfb X11 通道，避免被桌面 Wayland / WSLg 劫持登录窗口
    "unset WAYLAND_DISPLAY",
    `export DISPLAY=${sanitized}`,
    "export XDG_SESSION_TYPE=x11",
    "export GDK_BACKEND=x11",
    "export ELECTRON_OZONE_PLATFORM_HINT=x11",
    'PMX_NODE_BIN="node"',
    'if [ -x "${WORKDIR:?}/neronet/node" ]; then PMX_NODE_BIN="${WORKDIR:?}/neronet/node"; fi',
    "if [ -x /opt/QQ/qq ] && command -v ldd >/dev/null 2>&1; then",
    "  PMX_MISSING_LIBS=$(ldd /opt/QQ/qq 2>/dev/null | awk '/not found/{print $1}' | sort -u | paste -sd, - || true)",
    '  if [ -n "$PMX_MISSING_LIBS" ]; then',
    '    echo "LINUX_QQ_MISSING_LIBS: Linux QQ 缺少系统运行库 ($PMX_MISSING_LIBS)，请点击顶部「补齐当前模式依赖」一键补齐后重启。" >&2',
    "    exit 13",
    "  fi",
    "fi",
    "pmx_probe_tcp_port() {",
    '  if command -v "$PMX_NODE_BIN" >/dev/null 2>&1; then',
    "    \"$PMX_NODE_BIN\" -e \"const n=require('node:net');const s=n.connect({host:'127.0.0.1',port:$1});s.setTimeout(400);s.on('connect',()=>{s.destroy();process.exit(0);});s.on('error',()=>process.exit(1));s.on('timeout',()=>{s.destroy();process.exit(1);});\" >/dev/null 2>&1",
    "    return $?",
    "  fi",
    '  (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1',
    "}",
    "pmx_probe_unix_x11() {",
    '  if [ -S "/tmp/.X11-unix/X$1" ]; then',
    '    if command -v "$PMX_NODE_BIN" >/dev/null 2>&1; then',
    "      \"$PMX_NODE_BIN\" -e \"const n=require('node:net');const s=n.connect({path:'/tmp/.X11-unix/X$1'});s.setTimeout(400);s.on('connect',()=>{s.destroy();process.exit(0);});s.on('error',()=>process.exit(1));s.on('timeout',()=>{s.destroy();process.exit(1);});\" >/dev/null 2>&1",
    "      return $?",
    "    fi",
    "    return 0",
    "  fi",
    "  return 1",
    "}",
    'PMX_EFFECTIVE_DISPLAY=""',
    `if pmx_probe_unix_x11 ${displayNum} && pgrep -f "Xvfb ${unixDisplay}" >/dev/null 2>&1; then`,
    `  PMX_EFFECTIVE_DISPLAY="${unixDisplay}"`,
    `elif pmx_probe_tcp_port ${tcpPort} && pgrep -f "Xvfb ${unixDisplay}" >/dev/null 2>&1; then`,
    `  PMX_EFFECTIVE_DISPLAY="${tcpDisplay}"`,
    "fi",
    // 启动 Xvfb 前检测 /tmp/.X11-unix 是否存在且可写；只读挂载或 Unix socket 启动失败时自动降级为 TCP 模式
    `if [ -z "$PMX_EFFECTIVE_DISPLAY" ] && [ "${preferTcpOnly ? "0" : "1"}" = "1" ]; then`,
    "  if [ -d /tmp/.X11-unix ] && [ -w /tmp/.X11-unix ]; then",
    `    rm -f "/tmp/.X${displayNum}-lock" "/tmp/.X11-unix/X${displayNum}" 2>/dev/null || true`,
    `    setsid Xvfb ${unixDisplay} -screen 0 1280x800x24 -nolisten tcp >"\${WORKDIR:?}/logs/xvfb.log" 2>&1 </dev/null &`,
    "    XVFB_PID=$!",
    "    for _ in 1 2 3 4 5 6 7 8 9 10; do",
    `      if ! kill -0 "$XVFB_PID" 2>/dev/null && ! pgrep -f "Xvfb ${unixDisplay}" >/dev/null 2>&1; then`,
    "        break",
    "      fi",
    `      if pmx_probe_unix_x11 ${displayNum}; then`,
    `        PMX_EFFECTIVE_DISPLAY="${unixDisplay}"`,
    "        break",
    "      fi",
    "      sleep 0.25",
    "    done",
    '    if [ -z "$PMX_EFFECTIVE_DISPLAY" ]; then',
    '      kill "$XVFB_PID" 2>/dev/null || true',
    "    fi",
    "  else",
    `    echo "PRISMUX_XVFB_UNIX_READONLY: /tmp/.X11-unix 为只读挂载，自动切换 Xvfb TCP 模式 (${tcpDisplay})。" >&2`,
    "  fi",
    "fi",
    'if [ -z "$PMX_EFFECTIVE_DISPLAY" ]; then',
    `  rm -f "/tmp/.X${displayNum}-lock" 2>/dev/null || true`,
    `  setsid Xvfb ${unixDisplay} -screen 0 1280x800x24 -nolisten unix -listen tcp >"\${WORKDIR:?}/logs/xvfb.log" 2>&1 </dev/null &`,
    "  XVFB_PID=$!",
    "  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do",
    `    if ! kill -0 "$XVFB_PID" 2>/dev/null && ! pgrep -f "Xvfb ${unixDisplay}" >/dev/null 2>&1; then`,
    "      break",
    "    fi",
    `    if pmx_probe_tcp_port ${tcpPort}; then`,
    `      PMX_EFFECTIVE_DISPLAY="${tcpDisplay}"`,
    "      break",
    "    fi",
    "    sleep 0.25",
    "  done",
    '  if [ -z "$PMX_EFFECTIVE_DISPLAY" ]; then',
    '    kill "$XVFB_PID" 2>/dev/null || true',
    "  fi",
    "fi",
    'if [ -z "$PMX_EFFECTIVE_DISPLAY" ]; then',
    "  XVFB_TAIL=$(tail -n 5 \"${WORKDIR:?}/logs/xvfb.log\" 2>/dev/null | tr '\\n' ' ' | cut -c1-240 || true)",
    `  echo "XVFB_START_FAILED: Xvfb ${unixDisplay} 在 Unix Socket 与 TCP (127.0.0.1:${tcpPort}) 模式下均启动失败（\${XVFB_TAIL:-请检查 xvfb.log}）。${xvfbFailAdvice}" >&2`,
    "  exit 14",
    "fi",
    'export DISPLAY="$PMX_EFFECTIVE_DISPLAY"',
    'printf \'%s\\n\' "$PMX_EFFECTIVE_DISPLAY" > "${WORKDIR:?}/runtime/effective-display"',
    'echo "PRISMUX_EFFECTIVE_DISPLAY=$PMX_EFFECTIVE_DISPLAY"',
    'if [ -x "${WORKDIR:?}/neronet/start.sh" ]; then',
    `  export NERONET_STATUS_PORT=${statusPort}`,
    `  export NERONET_ONEBOT_WS_PORT=${wsPort}`,
    `  export NERONET_ONEBOT_HTTP_PORT=${httpPort}`,
    `  printf '%s\\n' '${wsPort}' > "\${WORKDIR:?}/runtime/effective-ws-port"`,
    '  cd "${WORKDIR:?}/neronet"',
    "  exec bash ./start.sh --wait 5",
    "else",
    `  echo '${isNativeLinux ? "NERONET_LINUX_NOT_INSTALLED" : "NERONET_WSL_NOT_INSTALLED"}' >&2`,
    "  exit 12",
    "fi",
  ];

  return {
    distro: options.distro.trim(),
    display: sanitized,
    script: lines.join("\n"),
    statusPort,
    wsPort,
    httpPort,
  };
}

export function buildLinuxNativeLaunchSpec(options: {
  display?: string;
  statusPort?: number;
  wsPort?: number;
  httpPort?: number;
}): WslLaunchSpec {
  return buildWslLaunchSpec({
    distro: "linux-native",
    display: options.display,
    statusPort: options.statusPort,
    wsPort: options.wsPort,
    httpPort: options.httpPort,
    workdirName: ".prismux-qq-linux",
  });
}

export function toWslMountPath(windowsPath: string): string | null {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(windowsPath.trim());
  if (!match) return null;
  const drive = match[1]!.toLowerCase();
  const rest = match[2]!.replace(/\\/g, "/");
  return `/mnt/${drive}/${rest}`;
}

export type QqControllerDisposeReason =
  | "host_exit"
  | "upgrade"
  | "reload"
  | "disable"
  | "uninstall";

export interface QqAutoStartResult {
  readonly started: boolean;
  readonly adopted: boolean;
  readonly skipped: boolean;
  readonly mode: QqRuntimeMode;
  readonly reason: string;
}

export interface QqRuntimeControllerOptions {
  readonly pluginDataDir?: string;
  readonly isOneBotConnected?: () => boolean;
  readonly isOneBotReconnecting?: () => boolean;
  readonly onReadyForOneBot?: (
    wsUrl: string,
    selfId: string | null,
    accessToken?: string | null,
    options?: {
      readonly force?: boolean;
      readonly isEphemeralTunnel?: boolean;
      readonly logicalWsPort?: number;
    },
  ) => Promise<void> | void;
  readonly onRuntimeOffline?: (reason: string) => Promise<void> | void;
  readonly metadataReader?: typeof readNeroNetMetadataAndSecrets;
  readonly wslStatusProber?: (distro: string, port: number) => Promise<NeroNetStatusProbe>;
  readonly wslPortListeningProber?: (distro: string, port: number) => Promise<boolean>;
  readonly winStatusProber?: (port: number) => Promise<NeroNetStatusProbe>;
  readonly portPreflightRunner?: typeof portOwnershipGuard.preflightPorts;
  readonly wslDependencyInspector?: (distro: string) => Promise<WslDependencyReport>;
  readonly linuxNativeDependencyInspector?: () => Promise<WslDependencyReport>;
  readonly wslDistroLister?: () => Promise<{
    readonly available: boolean;
    readonly distros: readonly {
      readonly name: string;
      readonly version: number;
      readonly isDefault?: boolean;
    }[];
  }>;
  readonly autoStartRetryDelaysMs?: readonly number[];
  readonly statusPollIntervalMs?: number;
  readonly unexpectedDownRecoveryCooldownMs?: number;
  readonly authoritativePortRetryDelayMs?: number;
  readonly winQqProcessLister?: () => Promise<readonly { readonly pid: number }[]>;
  readonly winQqExecutableDetector?: (preferredPath?: string) => Promise<string | null>;
  readonly stopSupervisorOverride?: (
    mode: QqRuntimeMode,
    isolatedHomeDir: string | null,
    wslDistro: string | null,
  ) => Promise<void>;
  readonly startModeOverride?: (mode: QqRuntimeMode) => Promise<QqControllerSnapshot>;
}

export interface QqRebindBotAccountResult {
  readonly ok: boolean;
  readonly mode: QqRuntimeMode;
  readonly backedUp: boolean;
  readonly backupPath: string | null;
  readonly previousBoundUin: string | null;
  readonly effectiveDataDir: string | null;
  readonly message: string;
  readonly runtime: QqControllerSnapshot;
}

export class QqRuntimeController {
  private readonly pluginDataDir: string;
  private readonly runtimeDataDir: string;
  private readonly settingsFilePath: string;
  private readonly logs: QqLogRingBuffer;
  private readonly neronet: NeroNetRuntimeManager;
  private readonly isOneBotConnected?: () => boolean;
  private readonly isOneBotReconnecting?: () => boolean;
  private oneBotReconnectingSinceAt = 0;
  private readonly onReadyForOneBot?: (
    wsUrl: string,
    selfId: string | null,
    accessToken?: string | null,
    options?: {
      readonly force?: boolean;
      readonly isEphemeralTunnel?: boolean;
      readonly logicalWsPort?: number;
    },
  ) => Promise<void> | void;
  private readonly onRuntimeOffline?: (reason: string) => Promise<void> | void;
  private readonly metadataReader: typeof readNeroNetMetadataAndSecrets;
  private readonly wslStatusProber: (distro: string, port: number) => Promise<NeroNetStatusProbe>;
  private readonly wslPortListeningProber: (distro: string, port: number) => Promise<boolean>;
  private readonly winStatusProber: (port: number) => Promise<NeroNetStatusProbe>;
  private readonly portPreflightRunner: typeof portOwnershipGuard.preflightPorts;
  private readonly wslDependencyInspector: (distro: string) => Promise<WslDependencyReport>;
  private readonly linuxNativeDependencyInspector: () => Promise<WslDependencyReport>;
  private readonly wslDistroLister: () => Promise<{
    readonly available: boolean;
    readonly distros: readonly {
      readonly name: string;
      readonly version: number;
      readonly isDefault?: boolean;
    }[];
  }>;
  private readonly autoStartRetryDelaysMs: readonly number[];
  private readonly statusPollIntervalMs: number;
  private readonly unexpectedDownRecoveryCooldownMs: number;
  private readonly authoritativePortRetryDelayMs: number;
  private readonly winQqProcessLister: () => Promise<readonly { readonly pid: number }[]>;
  private readonly winQqExecutableDetector: (preferredPath?: string) => Promise<string | null>;
  private readonly stopSupervisorOverride?: (
    mode: QqRuntimeMode,
    isolatedHomeDir: string | null,
    wslDistro: string | null,
  ) => Promise<void>;
  private readonly startModeOverride?: (mode: QqRuntimeMode) => Promise<QqControllerSnapshot>;
  private autoStartInFlight: Promise<QqAutoStartResult> | null = null;
  private autoStartRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private autoStartRetryAttempt = 0;

  private settings: QqModeRuntimeSettings;
  private phase: QqLifecyclePhase = "stopped";
  private runningMode: QqRuntimeMode | null = null;
  private ownedOrAdoptedRuntime = false;
  private consecutiveUnreachablePolls = 0;
  private unexpectedDownRecoveryInFlight = false;
  private unexpectedDownRecoveryTimestamps: number[] = [];
  private runningIsolatedHomeDir: string | null = null;
  private runningWslDistro: string | null = null;
  private statusMessage = "未启动（请选择运行模式并点击启动）";
  private lastError: string | null = null;
  private botUin: string | null = null;
  private neronetProbe: NeroNetStatusProbe | null = null;
  private accountMismatch: QqAccountMismatchInfo | null = null;
  private effectiveDisplay: string | null = null;
  private portReassignments: QqPortReassignmentInfo[] = [];
  private effectiveWsPort: number | null = null;
  private effectiveHttpPort: number | null = null;
  private effectiveWebUiPort: number | null = null;
  private effectiveWebUiProxyPort: number | null = null;
  private managedChild: ChildProcess | null = null;
  private isolatedQqChild: ChildProcess | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private oneBotConnectedForRun = false;
  private oneBotConnectInFlight = false;
  private oneBotConnectFailures = 0;
  private lastOneBotConnectAttemptAt = 0;
  private isolatedWindowHidden = false;
  private qr: QqQrSessionSnapshot;
  private webUiProxy: WslWebUiProxy | null = null;
  private wslOneBotTunnel: WslRawTcpTunnel | null = null;
  private cachedMetadata: NeroNetMetadataReadResult | null = null;
  private lastMetadataSyncAt = 0;
  private activeWslProvisionPromise: Promise<{
    ok: boolean;
    message: string;
    manualHint?: string;
    wslReport?: WslDependencyReport;
    envReport: QqEnvironmentReport;
  }> | null = null;
  private wslProvisionRunSeq = 0;
  private lastProvisionManualHint: string | null = null;
  private lastAutoQrCaptureAt = 0;
  private autoQrCaptureInFlight = false;

  constructor(options?: QqRuntimeControllerOptions) {
    const pluginRootDir =
      options?.pluginDataDir && options.pluginDataDir.trim().length > 0
        ? resolve(options.pluginDataDir)
        : resolve(homedir(), ".prismux", "plugin-data", "qq");
    this.pluginDataDir = pluginRootDir;
    this.runtimeDataDir = resolve(pluginRootDir, "runtime-data");
    this.settingsFilePath = resolve(this.runtimeDataDir, "mode-settings.json");
    this.logs = new QqLogRingBuffer(400);
    this.neronet = new NeroNetRuntimeManager(this.runtimeDataDir, this.logs);
    this.isOneBotConnected = options?.isOneBotConnected;
    this.isOneBotReconnecting = options?.isOneBotReconnecting;
    this.onReadyForOneBot = options?.onReadyForOneBot;
    this.onRuntimeOffline = options?.onRuntimeOffline;
    this.metadataReader = options?.metadataReader ?? readNeroNetMetadataAndSecrets;
    this.wslStatusProber = options?.wslStatusProber ?? probeNeroNetStatusInsideWsl;
    this.wslPortListeningProber = options?.wslPortListeningProber ?? probeWslTcpPortListening;
    this.winStatusProber = options?.winStatusProber ?? probeNeroNetStatusEndpoint;
    this.portPreflightRunner = options?.portPreflightRunner ?? portOwnershipGuard.preflightPorts;
    this.wslDependencyInspector = options?.wslDependencyInspector ?? inspectWslDistroDependencies;
    this.linuxNativeDependencyInspector =
      options?.linuxNativeDependencyInspector ?? inspectLinuxNativeDependencies;
    this.wslDistroLister = options?.wslDistroLister ?? listWslDistros;
    this.autoStartRetryDelaysMs = options?.autoStartRetryDelaysMs ?? [8_000, 16_000];
    this.statusPollIntervalMs = Math.max(50, options?.statusPollIntervalMs ?? 3_000);
    this.unexpectedDownRecoveryCooldownMs = Math.max(
      0,
      options?.unexpectedDownRecoveryCooldownMs ?? 30_000,
    );
    this.authoritativePortRetryDelayMs = Math.max(0, options?.authoritativePortRetryDelayMs ?? 600);
    this.winQqProcessLister = options?.winQqProcessLister ?? listRunningWindowsQqProcesses;
    this.winQqExecutableDetector =
      options?.winQqExecutableDetector ??
      (async (preferredPath?: string) =>
        detectWindowsQqExecutable(preferredPath) ??
        (await detectWindowsQqExecutableFromRegistry()));
    this.stopSupervisorOverride = options?.stopSupervisorOverride;
    this.startModeOverride = options?.startModeOverride;
    this.settings = this.loadPersistedSettings();
    this.qr = {
      phase: "idle",
      mode: this.settings.activeMode,
      imageDataUrl: null,
      message: "点击「启动实例」后即可在此同步扫码登录界面。",
      updatedAt: Date.now(),
      expiresAt: null,
      targetPid: null,
      hintAutoLogin: isLinuxHeadlessMode(this.settings.activeMode),
    };
  }

  getRuntimeDataDir(): string {
    return this.runtimeDataDir;
  }

  getNeroNetManager(): NeroNetRuntimeManager {
    return this.neronet;
  }

  getLogBuffer(): QqLogRingBuffer {
    return this.logs;
  }

  getSettings(): QqModeRuntimeSettings {
    return { ...this.settings };
  }

  getSnapshot(): QqControllerSnapshot {
    return {
      phase: this.phase,
      activeMode: this.settings.activeMode,
      statusMessage: this.statusMessage,
      lastError: this.lastError,
      managedPid: this.managedChild?.pid ?? null,
      isolatedQqPid: this.isolatedQqChild?.pid ?? null,
      botUin: this.botUin,
      neronetProbe: this.neronetProbe ? { ...this.neronetProbe } : null,
      installProgress: this.neronet.getProgress(),
      qr: { ...this.qr },
      settings: { ...this.settings },
      attribution: NERONET_ATTRIBUTION,
      runtimeInstalled: {
        winX64: this.neronet.isWinInstalled(),
        linuxX64Cached: this.neronet.isLinuxTarballCached(),
      },
      lastProvisionManualHint: this.lastProvisionManualHint,
      webUiConsole: this.buildWebUiConsoleInfo(),
      accountMismatch: this.accountMismatch ? { ...this.accountMismatch } : null,
      effectiveRuntimeDiagnostics: this.buildEffectiveRuntimeDiagnostics(),
    };
  }

  private resolveWinDataDir(mode: QqRuntimeMode): string | null {
    if (mode === "win-isolated") {
      return (
        this.runningIsolatedHomeDir ??
        resolve(this.runtimeDataDir, "instances", "win-isolated", "neronet-data")
      );
    }
    if (mode === "win-local") {
      return join(this.neronet.getPlatformDir("win-x64"), "data");
    }
    return null;
  }

  resolveEffectiveDataDir(
    mode: QqRuntimeMode = this.runningMode ?? this.settings.activeMode,
  ): string | null {
    if (mode === "wsl-linux") {
      return "~/.prismux-qq-wsl/neronet/data";
    }
    if (mode === "linux-native") {
      return join(resolveLinuxNativeWorkdirPath(".prismux-qq-linux"), "neronet", "data");
    }
    return this.resolveWinDataDir(mode);
  }

  private buildEffectiveRuntimeDiagnostics(): QqEffectiveRuntimeDiagnostics {
    const mode = this.runningMode ?? this.settings.activeMode;
    const effectiveDataDir = this.resolveEffectiveDataDir(mode);
    const localBoundUin =
      mode !== "wsl-linux" && effectiveDataDir
        ? readBoundUinFromDataDir(effectiveDataDir).boundUin
        : null;
    const boundUin =
      this.accountMismatch?.boundUin ??
      this.botUin ??
      this.cachedMetadata?.botUin ??
      localBoundUin ??
      null;
    const wslDistro =
      mode === "wsl-linux"
        ? (this.runningWslDistro ?? (this.settings.wslDistro.trim() || null))
        : null;
    const effectiveDisplay = isLinuxHeadlessMode(mode)
      ? (this.effectiveDisplay ??
        this.cachedMetadata?.effectiveDisplay ??
        sanitizeWslDisplay(this.settings.wslDisplay))
      : null;
    return {
      activeMode: this.settings.activeMode,
      runningMode: this.runningMode,
      effectiveDataDir,
      boundUin,
      wslDistro,
      effectiveDisplay,
      portReassignments: this.portReassignments.map((item) => ({ ...item })),
    };
  }

  private resolveActiveWsPort(mode: QqRuntimeMode): number {
    if (this.effectiveWsPort !== null) {
      return this.effectiveWsPort;
    }
    return mode === "win-isolated"
      ? this.settings.winIsolatedWsPort
      : isLinuxHeadlessMode(mode)
        ? this.settings.wslWsPort
        : this.settings.winLocalWsPort;
  }

  private resolveFallbackWebUiPort(mode: QqRuntimeMode): number {
    if (mode === "win-isolated") {
      return this.effectiveWebUiPort ?? this.settings.winIsolatedWebUiPort;
    }
    return NERONET_WEBUI_DEFAULT_PORT;
  }

  private handleAccountMismatchDetected(
    mode: QqRuntimeMode,
    signal: AccountMismatchSignal,
  ): QqAccountMismatchInfo {
    const effectiveDataDir = this.resolveEffectiveDataDir(mode);
    const mismatch = buildAccountMismatchInfo({
      mode,
      dataDir: effectiveDataDir,
      boundUin: signal.boundUin ?? this.cachedMetadata?.botUin ?? null,
      detectedUin: signal.detectedUin,
      rawMessage: signal.rawMessage,
    });
    this.clearPollTimer();
    this.accountMismatch = mismatch;
    this.phase = "error";
    this.lastError = mismatch.message;
    this.statusMessage = mismatch.message;
    this.qr = {
      ...this.qr,
      phase: "error",
      message: mismatch.message,
      updatedAt: Date.now(),
    };
    this.logs.push(
      "error",
      mode,
      `[NERONET_ACCOUNT_MISMATCH] 拒绝接入防误绑：绑定号=${mismatch.boundUin ?? "未知"}，检测到登录号=${mismatch.detectedUin ?? "未知"}，生效数据目录=${mismatch.dataDir ?? "未知"}`,
    );
    return mismatch;
  }

  /**
   * 实时扫描单行运行时日志，识别有效 DISPLAY 与账号错配信号（同时供测试复用）。
   */
  inspectLogLineForDiagnostics(line: string, mode: QqRuntimeMode): boolean {
    const trimmed = line.trim();
    if (!trimmed) return false;
    const displayMatch = /^PRISMUX_EFFECTIVE_DISPLAY=((?:127\.0\.0\.1)?:\d{1,3})$/.exec(trimmed);
    if (displayMatch?.[1]) {
      this.effectiveDisplay = displayMatch[1];
      return true;
    }
    const mismatchSignal = detectAccountMismatchInLogLine(trimmed);
    if (mismatchSignal) {
      this.handleAccountMismatchDetected(mode, mismatchSignal);
      return true;
    }
    return false;
  }

  /**
   * 安全更换机器人账号（Issue #20）：
   * 强制校验 `confirm === true` -> 优雅停机 -> 仅将当前生效 NeroNet 数据目录下的 `account-binding.json`
   * 备份为 `account-binding.json.bak.<ts>` 并移除原文件（绝不触碰桌面 QQ 用户数据与 `ownerQqId` 白名单）
   * -> 清空 `accountMismatch` 并引导重新启动扫码绑定新 Bot 号。
   */
  async rebindBotAccount(options: {
    readonly confirm: boolean;
  }): Promise<QqRebindBotAccountResult> {
    this.assertActive();
    if (options?.confirm !== true) {
      throw new Error("REBIND_CONFIRM_REQUIRED: 更换机器人账号需要二次确认 (confirm=true)。");
    }

    const targetMode = this.runningMode ?? this.settings.activeMode;
    const effectiveDataDir = this.resolveEffectiveDataDir(targetMode);
    const wslDistro = this.runningWslDistro ?? this.settings.wslDistro.trim();

    await this.stopMode();

    let backedUp = false;
    let backupPath: string | null = null;
    let previousBoundUin: string | null = null;

    if (targetMode === "wsl-linux") {
      if (process.platform === "win32" && wslDistro) {
        const { stdout } = await execWslBashScript({
          distro: wslDistro,
          script: buildWslRebindAccountBindingScript(),
          timeoutMs: 10_000,
        });
        const lastLine = stdout.trim().split(/\r?\n/).pop() ?? "";
        const [statusTag, bakPathRaw, prevUinRaw] = lastLine.split("|");
        if (statusTag === "BACKED_UP") {
          backedUp = true;
          backupPath = bakPathRaw?.trim() || null;
          previousBoundUin = prevUinRaw?.trim() || null;
        }
      }
    } else if (effectiveDataDir) {
      const res = backupAndRemoveAccountBindingFile(effectiveDataDir);
      backedUp = res.backedUp;
      backupPath = res.backupPath;
      previousBoundUin = res.previousBoundUin;
    }

    this.accountMismatch = null;
    this.lastError = null;
    this.botUin = null;
    this.neronetProbe = null;
    this.cachedMetadata = null;
    this.lastMetadataSyncAt = 0;
    this.phase = "stopped";
    const guideMessage = backedUp
      ? `已安全解绑原机器人账号${previousBoundUin ? ` (${previousBoundUin})` : ""}并备份至 ${backupPath ?? "account-binding.json.bak"}（未触碰桌面 QQ 个人数据与主人白名单）。请点击「启动实例」重新扫码绑定新的 Bot 账号。`
      : "当前生效数据目录未发现已有账号绑定文件（已清空错配告警，未触碰桌面 QQ 个人数据与主人白名单）。请点击「启动实例」扫码绑定新的 Bot 账号。";
    this.statusMessage = guideMessage;
    this.qr = {
      phase: "idle",
      mode: this.settings.activeMode,
      imageDataUrl: null,
      message: guideMessage,
      updatedAt: Date.now(),
      expiresAt: null,
      targetPid: null,
      hintAutoLogin: isLinuxHeadlessMode(this.settings.activeMode),
      screenBounds: null,
      interactive: false,
    };
    this.logs.push("info", "rebind", guideMessage);

    return {
      ok: true,
      mode: targetMode,
      backedUp,
      backupPath,
      previousBoundUin,
      effectiveDataDir,
      message: guideMessage,
      runtime: this.getSnapshot(),
    };
  }

  private buildWebUiConsoleInfo(): QqWebUiConsoleInfo {
    const mode = this.runningMode ?? this.settings.activeMode;
    const upstreamPort = this.cachedMetadata?.webuiPort ?? this.resolveFallbackWebUiPort(mode);
    const upstreamUrl = `http://127.0.0.1:${upstreamPort}`;
    const proxyUrl = this.webUiProxy?.getLocalUrl() ?? null;
    const isActive =
      this.phase === "ready" ||
      this.phase === "waiting_login" ||
      this.neronetProbe?.reachable === true;
    const localUrl = proxyUrl ?? (isActive ? upstreamUrl : null);
    return {
      available: Boolean(localUrl && isActive),
      localUrl,
      upstreamUrl,
      viaWslTunnel: mode === "wsl-linux" && proxyUrl !== null,
      usernameHint: NERONET_WEBUI_USERNAME_HINT,
      hasInitialPassword: Boolean(this.cachedMetadata?.initialPassword),
      passwordChanged: this.cachedMetadata?.passwordChanged === true,
      passwordFilePath: this.cachedMetadata?.passwordFilePath ?? null,
    };
  }

  private async syncNeroNetMetadata(
    mode: QqRuntimeMode,
    force = false,
  ): Promise<NeroNetMetadataReadResult> {
    const now = Date.now();
    if (!force && this.cachedMetadata !== null && now - this.lastMetadataSyncAt < 8_000) {
      return this.cachedMetadata;
    }
    const distro = this.runningWslDistro ?? this.settings.wslDistro.trim();
    const meta = await this.metadataReader({
      mode,
      wslDistro: mode === "wsl-linux" ? distro : null,
      winDataDir: this.resolveWinDataDir(mode),
      fallbackWebUiPort: this.resolveFallbackWebUiPort(mode),
    });
    this.cachedMetadata = meta;
    this.lastMetadataSyncAt = Date.now();
    if (meta.botUin) {
      this.botUin = meta.botUin;
    }
    if (meta.effectiveDisplay) {
      this.effectiveDisplay = meta.effectiveDisplay;
    }
    // Only override effectiveWsPort from a verified LIVE runtime port (process env / effective-ws-port).
    // Never overwrite it with static `onebot_<uin>.json` port (which stays at NeroNet's default 3001
    // even when WSL2 NeroNet is actually listening on NERONET_ONEBOT_WS_PORT=3021).
    if (
      typeof meta.runtimeWsPort === "number" &&
      Number.isInteger(meta.runtimeWsPort) &&
      meta.runtimeWsPort >= 1 &&
      meta.runtimeWsPort <= 65535
    ) {
      this.effectiveWsPort = meta.runtimeWsPort;
    }
    return meta;
  }

  private async ensureWebUiConsoleProxy(mode: QqRuntimeMode): Promise<string | null> {
    if (this.disposed) return null;
    const meta = await this.syncNeroNetMetadata(mode, false);
    if (this.disposed) return null;
    const upstreamPort = meta.webuiPort;
    const useWslTunnel = mode === "wsl-linux" && process.platform === "win32";
    const distro = useWslTunnel ? (this.runningWslDistro ?? this.settings.wslDistro.trim()) : "";
    if (useWslTunnel && !distro) {
      return `http://127.0.0.1:${upstreamPort}`;
    }
    const targetDistro = useWslTunnel ? distro : null;
    if (
      this.webUiProxy !== null &&
      this.webUiProxy.getLocalUrl() !== null &&
      this.webUiProxy.getUpstreamPort() === upstreamPort &&
      this.webUiProxy.getWslDistro() === targetDistro &&
      this.webUiProxy.isPreferWslTunnel() === useWslTunnel
    ) {
      return this.webUiProxy.getLocalUrl();
    }
    await this.closeWebUiProxy();
    if (this.disposed) return null;
    try {
      // WSL 模式强制 preferWslTunnel: true；所有模式均通过本机代理零篡改注入重构版 WebUI 面板
      const proxy = new WslWebUiProxy({
        upstreamPort,
        preferredLocalPort: this.effectiveWebUiProxyPort ?? NERONET_WEBUI_PROXY_PREFERRED_PORT,
        wslDistro: targetDistro,
        preferWslTunnel: useWslTunnel,
        overlayProvider: () => resolveNeroNetWebUiOverlayBundle(this.pluginDataDir),
      });
      const localUrl = await proxy.start();
      if (this.disposed) {
        await proxy.close();
        return null;
      }
      this.webUiProxy = proxy;
      this.logs.push(
        "info",
        "webui-proxy",
        useWslTunnel
          ? `已建立 NeroNet 控制台本机穿透入口（强制 WSL 隧道 + 零篡改面板注入）：${localUrl} -> WSL (${distro}) 127.0.0.1:${upstreamPort}`
          : `已建立 NeroNet 控制台本机代理入口（零篡改面板注入）：${localUrl} -> 127.0.0.1:${upstreamPort}`,
      );
      return localUrl;
    } catch (err) {
      this.logs.push(
        "warn",
        "webui-proxy",
        `启动本机控制台穿透代理失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private async closeWebUiProxy(): Promise<void> {
    if (this.webUiProxy !== null) {
      const proxy = this.webUiProxy;
      this.webUiProxy = null;
      await proxy.close();
    }
  }

  private async closeWslOneBotTunnel(): Promise<void> {
    if (this.wslOneBotTunnel !== null) {
      const tunnel = this.wslOneBotTunnel;
      this.wslOneBotTunnel = null;
      await tunnel.close();
    }
  }

  private async resolveOneBotWsUrl(
    mode: QqRuntimeMode,
    wsPort: number,
    options?: { readonly forceRebuildTunnel?: boolean },
  ): Promise<{ readonly wsUrl: string; readonly isEphemeralTunnel: boolean }> {
    if (mode !== "wsl-linux" || process.platform !== "win32") {
      return { wsUrl: `ws://127.0.0.1:${wsPort}`, isEphemeralTunnel: false };
    }
    const distro = this.runningWslDistro ?? this.settings.wslDistro.trim();
    if (!distro) {
      return { wsUrl: `ws://127.0.0.1:${wsPort}`, isEphemeralTunnel: false };
    }
    if (
      !options?.forceRebuildTunnel &&
      this.wslOneBotTunnel !== null &&
      this.wslOneBotTunnel.getLocalPort() !== null &&
      this.wslOneBotTunnel.getDistro() === distro &&
      this.wslOneBotTunnel.getTargetPort() === wsPort
    ) {
      return {
        wsUrl: `ws://127.0.0.1:${this.wslOneBotTunnel.getLocalPort()!}`,
        isEphemeralTunnel: true,
      };
    }
    await this.closeWslOneBotTunnel();
    if (this.disposed) {
      return { wsUrl: `ws://127.0.0.1:${wsPort}`, isEphemeralTunnel: false };
    }
    // WSL 模式优先直走 WslRawTcpTunnel，绝不因 Windows 本机同端口监听导致误连「假在线」
    const tunnel = new WslRawTcpTunnel(distro, wsPort);
    const localPort = await tunnel.start();
    if (this.disposed) {
      await tunnel.close();
      return { wsUrl: `ws://127.0.0.1:${wsPort}`, isEphemeralTunnel: false };
    }
    this.wslOneBotTunnel = tunnel;
    this.logs.push(
      "info",
      "onebot",
      `已${options?.forceRebuildTunnel ? "重建" : "启用"} WSL 专属穿透隧道 ws://127.0.0.1:${localPort} -> WSL (${distro}) 127.0.0.1:${wsPort}`,
    );
    return { wsUrl: `ws://127.0.0.1:${localPort}`, isEphemeralTunnel: true };
  }

  private resolveOneBotTokenCandidates(
    meta: NeroNetMetadataReadResult,
    fallbackLocalToken: string | null,
  ): readonly (string | null)[] {
    const candidates: (string | null)[] = [];
    const pushUnique = (value: string | null | undefined) => {
      if (value === undefined || value === null) return;
      if (!candidates.includes(value)) {
        candidates.push(value);
      }
    };
    // 1. 最高优先级：onebot_<uin>.json 实际声明的 accessToken（含显式 "" 无鉴权配置）
    if (typeof meta.onebotAccessToken === "string") {
      pushUnique(meta.onebotAccessToken);
    }
    // 2. 次优先级：NeroNet local-token（旧配置或统一令牌部署）
    if (typeof meta.localToken === "string" && meta.localToken.trim().length > 0) {
      pushUnique(meta.localToken.trim());
    }
    if (typeof fallbackLocalToken === "string" && fallbackLocalToken.trim().length > 0) {
      pushUnique(fallbackLocalToken.trim());
    }
    // 3. 最终兜底：允许无鉴权回退，避免远端关闭 token 后被旧 local-token 401 卡死
    pushUnique("");
    return candidates.length > 0 ? candidates : [null];
  }

  private isOneBotAuthRejectedError(err: unknown): boolean {
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    return (
      msg.includes("401") ||
      msg.includes("403") ||
      msg.includes("unauthorized") ||
      msg.includes("forbidden") ||
      msg.includes("access_token") ||
      msg.includes("token")
    );
  }

  private isOneBotPortTransportError(err: unknown): boolean {
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    return (
      msg.includes("socket hang up") ||
      msg.includes("econnrefused") ||
      msg.includes("econnreset") ||
      msg.includes("closed before websocket upgrade") ||
      msg.includes("handshake timed out") ||
      msg.includes("etimedout")
    );
  }

  private resolveOneBotPortCandidates(
    mode: QqRuntimeMode,
    meta: NeroNetMetadataReadResult,
  ): readonly number[] {
    const ports: number[] = [];
    const pushPort = (p: number | null | undefined) => {
      if (typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= 65535) {
        if (!ports.includes(p)) {
          ports.push(p);
        }
      }
    };
    // 1. Live runtime port from active NeroNet process env / effective-ws-port (authoritative)
    pushPort(meta.runtimeWsPort);
    // 2. Current effective/configured mode port (e.g. WSL 3021 / win-isolated 3011 / win-local 3001)
    pushPort(this.resolveActiveWsPort(mode));
    // 3. Static onebot_<uin>.json port as final fallback only (e.g. custom user port without env override)
    pushPort(meta.onebotWsPort);
    return ports;
  }

  private async connectOneBotWithFallback(
    mode: QqRuntimeMode,
    options?: {
      readonly forceMetadata?: boolean;
      readonly forceRebuildTunnel?: boolean;
      readonly forceTransport?: boolean;
    },
  ): Promise<{
    readonly wsUrl: string;
    readonly logicalWsUrl: string;
    readonly isEphemeralTunnel: boolean;
    readonly wsPort: number;
  }> {
    const meta = await this.syncNeroNetMetadata(mode, options?.forceMetadata === true);
    const fallbackLocalToken =
      meta.onebotAccessToken === undefined && !meta.localToken
        ? await this.readNeroNetLocalToken(mode)
        : null;
    const portCandidates = this.resolveOneBotPortCandidates(mode, meta);
    const tokenCandidates = this.resolveOneBotTokenCandidates(meta, fallbackLocalToken);
    const authoritativePort =
      typeof meta.runtimeWsPort === "number" &&
      Number.isInteger(meta.runtimeWsPort) &&
      meta.runtimeWsPort >= 1 &&
      meta.runtimeWsPort <= 65535
        ? meta.runtimeWsPort
        : null;
    const distro =
      mode === "wsl-linux" ? (this.runningWslDistro ?? this.settings.wslDistro.trim()) : "";
    let lastErr: unknown = null;

    for (let pIdx = 0; pIdx < portCandidates.length; pIdx += 1) {
      const wsPort = portCandidates[pIdx]!;
      const isAuthoritative =
        pIdx === 0 && authoritativePort !== null && wsPort === authoritativePort;

      // Never blindly switch away from an authoritative live runtimeWsPort (e.g. 3021) onto a dead
      // static onebot_<uin>.json port (e.g. 3001) in WSL mode unless that fallback port is actually listening.
      if (pIdx > 0 && authoritativePort !== null && mode === "wsl-linux" && distro) {
        const candidateListening = await this.wslPortListeningProber(distro, wsPort).catch(
          () => false,
        );
        if (!candidateListening) {
          this.logs.push(
            "info",
            "onebot",
            `候选静态端口 ${wsPort} 在 WSL (${distro}) 中未监听，跳过切换以保持权威运行端口 ${authoritativePort}。`,
          );
          continue;
        }
      }

      const maxPortAttempts = isAuthoritative ? 2 : 1;
      let switchToNextPort = false;

      for (let attempt = 0; attempt < maxPortAttempts; attempt += 1) {
        if (attempt > 0 && this.authoritativePortRetryDelayMs > 0) {
          await new Promise((resolveWait) =>
            setTimeout(resolveWait, this.authoritativePortRetryDelayMs),
          );
          if (this.disposed) {
            throw new Error("QQ 控制器已释放，中止 OneBot 连接重试。");
          }
        }
        const { wsUrl, isEphemeralTunnel } = await this.resolveOneBotWsUrl(mode, wsPort, {
          forceRebuildTunnel: options?.forceRebuildTunnel === true || pIdx > 0 || attempt > 0,
        });

        let retrySamePort = false;
        for (let tIdx = 0; tIdx < tokenCandidates.length; tIdx += 1) {
          const token = tokenCandidates[tIdx] ?? null;
          try {
            await this.onReadyForOneBot?.(wsUrl, this.botUin ?? meta.botUin, token, {
              force: options?.forceTransport === true || pIdx > 0 || tIdx > 0 || attempt > 0,
              isEphemeralTunnel,
              logicalWsPort: wsPort,
            });
            this.effectiveWsPort = wsPort;
            this.oneBotConnectFailures = 0;
            this.oneBotConnectedForRun = true;
            return {
              wsUrl,
              logicalWsUrl: `ws://127.0.0.1:${wsPort}`,
              isEphemeralTunnel,
              wsPort,
            };
          } catch (err) {
            lastErr = err;
            if (tIdx + 1 < tokenCandidates.length && this.isOneBotAuthRejectedError(err)) {
              this.logs.push(
                "warn",
                "onebot",
                `OneBot WS 鉴权未通过（端口 ${wsPort}，尝试第 ${tIdx + 1}/${tokenCandidates.length} 组令牌），正在自动切换回退令牌重试…`,
              );
              continue;
            }
            if (this.isOneBotPortTransportError(err)) {
              if (attempt + 1 < maxPortAttempts) {
                this.logs.push(
                  "warn",
                  "onebot",
                  `权威 OneBot WS 端口 ${wsPort} 首次连接未响应（${err instanceof Error ? err.message : String(err)}），正在重建隧道快速重试一次…`,
                );
                retrySamePort = true;
                break;
              }
              if (pIdx + 1 < portCandidates.length) {
                this.logs.push(
                  "warn",
                  "onebot",
                  `OneBot WS 端口 ${wsPort} 连接未响应（${err instanceof Error ? err.message : String(err)}），正在核查候选端口 ${portCandidates[pIdx + 1]}…`,
                );
                switchToNextPort = true;
                break;
              }
            }
            if (mode === "wsl-linux") {
              await this.closeWslOneBotTunnel();
            }
            throw err;
          }
        }
        if (!retrySamePort) {
          break;
        }
      }

      if (!switchToNextPort) {
        break;
      }
    }

    if (mode === "wsl-linux") {
      await this.closeWslOneBotTunnel();
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? "OneBot 连接失败"));
  }

  async getWebUiConsoleCredentials(): Promise<QqWebUiConsoleCredentials> {
    this.assertActive();
    const mode = this.runningMode ?? this.settings.activeMode;
    const meta = await this.syncNeroNetMetadata(mode, true);
    const isActive =
      this.phase === "ready" ||
      this.phase === "waiting_login" ||
      this.neronetProbe?.reachable === true;
    if (isActive && isLinuxHeadlessMode(mode)) {
      await this.ensureWebUiConsoleProxy(mode);
    }
    const info = this.buildWebUiConsoleInfo();
    return {
      ...info,
      initialPassword: meta.initialPassword,
      botUin: this.botUin ?? meta.botUin,
    };
  }

  async probeStatusForMode(mode: QqRuntimeMode): Promise<NeroNetStatusProbe> {
    if (mode === "external-onebot") {
      return {
        reachable: true,
        ready: true,
        waitingForLogin: false,
        state: "external",
        reason: null,
        selfId: this.botUin,
        rawStatusCode: 200,
      };
    }
    const statusPort =
      mode === "win-isolated"
        ? this.settings.winIsolatedStatusPort
        : isLinuxHeadlessMode(mode)
          ? this.settings.wslStatusPort
          : this.settings.winLocalStatusPort;

    // 根治 WSL「假在线」：wsl-linux 模式唯一走 WSL 命名空间探活，绝不短路探测 Windows 127.0.0.1:5100
    if (mode === "wsl-linux") {
      const distro = this.runningWslDistro ?? this.settings.wslDistro.trim();
      if (!distro) {
        return {
          reachable: false,
          ready: false,
          waitingForLogin: false,
          state: "unreachable",
          reason: "missing_wsl_distro",
          selfId: null,
          rawStatusCode: null,
        };
      }
      let wslProbe = await this.wslStatusProber(distro, NERONET_FIXED_STATUS_PORT);
      if (!wslProbe.reachable && statusPort !== NERONET_FIXED_STATUS_PORT) {
        const altProbe = await this.wslStatusProber(distro, statusPort);
        if (altProbe.reachable) {
          wslProbe = altProbe;
        }
      }
      return wslProbe;
    }

    let probe = await this.winStatusProber(statusPort);
    // NeroNet 2.1.1 固定监听 5100 状态端口；兼容旧配置中的 5110/5120 遗留端口回退
    if (!probe.reachable && statusPort !== NERONET_FIXED_STATUS_PORT) {
      const fallbackProbe = await this.winStatusProber(NERONET_FIXED_STATUS_PORT);
      if (fallbackProbe.reachable) {
        probe = fallbackProbe;
      }
    }
    return probe;
  }

  async triggerOneBotReconnect(): Promise<{
    ok: boolean;
    wsUrl: string | null;
    logicalWsUrl?: string;
    isEphemeralTunnel?: boolean;
    restartedRuntime?: boolean;
    message: string;
  }> {
    this.assertActive();
    const mode = this.runningMode ?? this.settings.activeMode;
    const probe = await this.probeStatusForMode(mode);
    if (this.disposed) {
      throw new Error("QQ 控制器已释放。");
    }
    this.neronetProbe = probe;

    if (!probe.reachable) {
      this.oneBotConnectedForRun = false;
      this.oneBotConnectInFlight = false;
      this.oneBotReconnectingSinceAt = 0;
      await this.closeWslOneBotTunnel();
      await this.onRuntimeOffline?.("NeroNet 状态端口无响应，运行实例已离线");
      const logicalWsUrl = `ws://127.0.0.1:${this.resolveActiveWsPort(mode)}`;
      if (this.settings.licenseAccepted) {
        this.logs.push(
          "warn",
          "onebot",
          "点击重连 OneBot 时检测到 NeroNet 实例已离线，正在自动重新拉起实例…",
        );
        if (this.startModeOverride) {
          await this.startModeOverride(mode);
        } else {
          await this.startMode(mode);
        }
        return {
          ok: true,
          wsUrl: null,
          logicalWsUrl,
          isEphemeralTunnel: false,
          restartedRuntime: true,
          message:
            "检测到 NeroNet 运行实例已离线，已自动重新拉起；请稍候约 5–10 秒自动连通 OneBot。",
        };
      }
      const errMsg =
        "NeroNet 运行实例当前已离线（5100 状态端口无响应），请先确认许可协议并启动实例。";
      this.phase = "error";
      this.lastError = errMsg;
      this.statusMessage = errMsg;
      throw new Error(errMsg);
    }

    if (probe.waitingForLogin) {
      this.phase = "waiting_login";
      this.statusMessage = "等待扫码登录机器人 QQ…";
      throw new Error("NeroNet 正在等待 QQ 扫码登录，登录成功后将自动连通 OneBot。");
    }

    if (!probe.ready) {
      this.phase = "starting";
      this.statusMessage = probe.reason ? `初始化中：${probe.reason}` : `状态：${probe.state}`;
      throw new Error(`NeroNet 正在初始化中（state=${probe.state}），请稍候几秒再试。`);
    }

    this.oneBotConnectedForRun = false;
    this.oneBotConnectInFlight = false;
    this.lastOneBotConnectAttemptAt = Date.now();
    const connected = await this.connectOneBotWithFallback(mode, {
      forceMetadata: true,
      forceRebuildTunnel: true,
      forceTransport: true,
    });
    this.logs.push(
      "info",
      "onebot",
      connected.isEphemeralTunnel
        ? `已重新建立 OneBot v11 WebSocket 连接 (${connected.logicalWsUrl} via ${connected.wsUrl})。`
        : `已重新建立 OneBot v11 WebSocket 连接 (${connected.logicalWsUrl})。`,
    );
    return {
      ok: true,
      wsUrl: connected.isEphemeralTunnel ? connected.logicalWsUrl : connected.wsUrl,
      logicalWsUrl: connected.logicalWsUrl,
      isEphemeralTunnel: connected.isEphemeralTunnel,
      message: `已连接 ${connected.logicalWsUrl}`,
    };
  }

  private clearAutoStartRetryTimer(): void {
    if (this.autoStartRetryTimer !== null) {
      clearTimeout(this.autoStartRetryTimer);
      this.autoStartRetryTimer = null;
    }
  }

  private async resolveAutoStartWslDistro(): Promise<string | null> {
    const existing = this.settings.wslDistro.trim();
    if (existing.length > 0) {
      return existing;
    }
    try {
      const listed = await this.wslDistroLister();
      if (!listed.available || listed.distros.length === 0) {
        return null;
      }
      const picked =
        listed.distros.find((d) => d.isDefault && d.version === 2) ??
        listed.distros.find((d) => d.version === 2) ??
        listed.distros.find((d) => d.isDefault) ??
        listed.distros[0];
      const name = picked?.name.trim() ?? "";
      if (!name) {
        return null;
      }
      this.settings = { ...this.settings, wslDistro: name };
      this.persistSettings();
      this.logs.push(
        "info",
        "autostart",
        `未显式指定 WSL2 发行版，已自动匹配默认发行版 "${name}" 用于随 Prismux 自启动。`,
      );
      return name;
    } catch {
      return null;
    }
  }

  private isTransientAutoStartReason(reason: string): boolean {
    return (
      reason === "wsl-inspect-failed" ||
      reason === "wsl-cold-timeout" ||
      reason === "win-local-qq-not-running" ||
      reason.startsWith("start-failed:")
    );
  }

  private scheduleAutoStartRetryIfTransient(reason: string): boolean {
    if (
      this.disposed ||
      !this.settings.autoStartOnLaunch ||
      !this.settings.licenseAccepted ||
      this.phase !== "stopped" ||
      !this.isTransientAutoStartReason(reason)
    ) {
      return false;
    }
    const delayMs = this.autoStartRetryDelaysMs[this.autoStartRetryAttempt];
    if (delayMs === undefined) {
      return false;
    }
    this.autoStartRetryAttempt += 1;
    this.clearAutoStartRetryTimer();
    this.logs.push(
      "info",
      "autostart",
      `检测到瞬时启动未就绪（${reason}），将在 ${Math.round(delayMs / 1000)} 秒后执行第 ${this.autoStartRetryAttempt} 次自动重试…`,
    );
    this.autoStartRetryTimer = setTimeout(() => {
      this.autoStartRetryTimer = null;
      if (this.disposed || this.phase !== "stopped" || !this.settings.autoStartOnLaunch) {
        return;
      }
      void this.autoStartIfConfigured().catch(() => undefined);
    }, delayMs);
    if (typeof this.autoStartRetryTimer.unref === "function") {
      this.autoStartRetryTimer.unref();
    }
    return true;
  }

  /**
   * 自动接管后台已在运行的 NeroNet 实例（例如 Prismux 重启后仍在运行的 24h WSL2 实例）。
   */
  async adoptRunningInstanceIfAvailable(): Promise<boolean> {
    if (this.disposed || this.phase !== "stopped" || !this.settings.licenseAccepted) {
      return false;
    }
    const mode = this.settings.activeMode;
    if (mode === "wsl-linux") {
      const resolvedDistro = await this.resolveAutoStartWslDistro();
      if (!resolvedDistro) {
        return false;
      }
    }
    const probe = await this.probeStatusForMode(mode);
    if (this.disposed || this.phase !== "stopped" || !probe.reachable) {
      return false;
    }
    this.runningMode = mode;
    this.ownedOrAdoptedRuntime = true;
    this.consecutiveUnreachablePolls = 0;
    if (mode === "wsl-linux") {
      this.runningWslDistro = this.settings.wslDistro.trim();
    } else if (mode === "win-isolated") {
      this.runningIsolatedHomeDir = resolve(
        this.runtimeDataDir,
        "instances",
        "win-isolated",
        "neronet-data",
      );
    }
    this.neronetProbe = probe;
    const mismatchSignal = detectAccountMismatchInStatusProbe(probe);
    if (mismatchSignal) {
      this.handleAccountMismatchDetected(mode, mismatchSignal);
      return true;
    }
    this.lastError = null;
    this.accountMismatch = null;
    this.oneBotConnectedForRun = false;
    this.oneBotConnectInFlight = false;
    this.oneBotConnectFailures = 0;
    this.phase = probe.ready ? "ready" : "waiting_login";
    this.statusMessage = probe.ready
      ? "检测到后台运行中的 NeroNet，已自动接管连接…"
      : "检测到后台运行中的 NeroNet（等待扫码登录），已自动接管…";
    this.logs.push(
      "info",
      mode,
      `检测到后台已运行的 NeroNet 实例（state=${probe.state}），已自动接管状态监控、控制台穿透与 OneBot 连接。`,
    );
    await this.syncNeroNetMetadata(mode, true).catch(() => undefined);
    if (this.isInactive()) {
      return false;
    }
    await this.ensureWebUiConsoleProxy(mode);
    if (this.isInactive()) {
      await this.closeWebUiProxy();
      return false;
    }
    this.startStatusPolling(mode);
    return true;
  }

  /**
   * 随 Prismux 启动自动接管或拉起 QQBOT 实例：
   * 1) 优先无感接管后台仍在运行的 NeroNet 实例；
   * 2) 若后台未运行且已开启 `autoStartOnLaunch` 与 `licenseAccepted`，校验当前模式前置条件就绪后自动拉起；
   * 3) 前置条件未就绪时仅写入清晰日志并保持 `stopped`，绝不阻塞 Daemon 或置红异常态。
   */
  async autoStartIfConfigured(): Promise<QqAutoStartResult> {
    if (this.autoStartInFlight) {
      return this.autoStartInFlight;
    }
    const run = this.executeAutoStartIfConfigured();
    this.autoStartInFlight = run;
    try {
      return await run;
    } finally {
      if (this.autoStartInFlight === run) {
        this.autoStartInFlight = null;
      }
    }
  }

  private async executeAutoStartIfConfigured(): Promise<QqAutoStartResult> {
    const mode = this.settings.activeMode;
    if (this.disposed) {
      return { started: false, adopted: false, skipped: true, mode, reason: "disposed" };
    }
    if (this.phase !== "stopped") {
      return { started: false, adopted: false, skipped: true, mode, reason: `phase:${this.phase}` };
    }
    if (!this.settings.licenseAccepted) {
      this.logs.push(
        "info",
        "autostart",
        "尚未确认 NeroNet 许可协议，本次跳过随 Prismux 自动拉起 QQBOT。",
      );
      return {
        started: false,
        adopted: false,
        skipped: true,
        mode,
        reason: "license-not-accepted",
      };
    }

    const adopted = await this.adoptRunningInstanceIfAvailable();
    if (adopted) {
      this.autoStartRetryAttempt = 0;
      this.clearAutoStartRetryTimer();
      return {
        started: true,
        adopted: true,
        skipped: false,
        mode,
        reason: "adopted-running-instance",
      };
    }

    if (this.disposed || this.phase !== "stopped") {
      return { started: false, adopted: false, skipped: true, mode, reason: "state-changed" };
    }

    if (!this.settings.autoStartOnLaunch) {
      this.logs.push("info", "autostart", "已关闭「随 Prismux 自动启动 QQBOT」，跳过自动拉起。");
      return {
        started: false,
        adopted: false,
        skipped: true,
        mode,
        reason: "autostart-disabled",
      };
    }

    const readiness = await this.checkAutoStartReadiness(mode);
    if (!readiness.ready) {
      this.logs.push(
        "info",
        "autostart",
        `已开启随 Prismux 自启动，但当前 ${mode} 模式前置条件未就绪（${readiness.detail}），本次跳过自动拉起。`,
      );
      this.scheduleAutoStartRetryIfTransient(readiness.reason);
      return {
        started: false,
        adopted: false,
        skipped: true,
        mode,
        reason: readiness.reason,
      };
    }

    if (this.disposed || this.phase !== "stopped") {
      return { started: false, adopted: false, skipped: true, mode, reason: "state-changed" };
    }

    this.logs.push(
      "info",
      "autostart",
      `已开启随 Prismux 自动启动，正在自动拉起 ${mode} 模式 QQBOT 实例…`,
    );
    try {
      if (this.startModeOverride) {
        await this.startModeOverride(mode);
      } else {
        await this.startMode(mode);
      }
      this.autoStartRetryAttempt = 0;
      this.clearAutoStartRetryTimer();
      return {
        started: true,
        adopted: false,
        skipped: false,
        mode,
        reason: "started",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failReason = `start-failed:${msg}`;
      this.logs.push("warn", "autostart", `随 Prismux 自动拉起 QQBOT 失败：${msg}`);
      // Allow bounded transient retry (e.g. cold boot or port release after plugin hot-upgrade)
      // without leaving the controller stuck in a terminal error phase on startup.
      if (this.autoStartRetryAttempt < this.autoStartRetryDelaysMs.length && !this.disposed) {
        this.phase = "stopped";
        this.statusMessage = "随 Prismux 自动启动遇到瞬时异常，正在准备自动重试…";
        this.scheduleAutoStartRetryIfTransient(failReason);
      }
      return {
        started: false,
        adopted: false,
        skipped: false,
        mode,
        reason: failReason,
      };
    }
  }

  private async checkAutoStartReadiness(mode: QqRuntimeMode): Promise<{
    readonly ready: boolean;
    readonly reason: string;
    readonly detail: string;
  }> {
    if (mode === "external-onebot") {
      return {
        ready: false,
        reason: "external-onebot-direct",
        detail: "外部 OneBot v11 接入模式无需拉起本机 NeroNet，直接通过 OneBot WebSocket 连接",
      };
    }
    if (mode === "linux-native") {
      if (process.platform !== "linux" && !this.startModeOverride) {
        return {
          ready: false,
          reason: "unsupported-platform",
          detail: `当前平台 ${process.platform} 不支持 Linux 原生托管模式`,
        };
      }
      try {
        const dep = await this.linuxNativeDependencyInspector();
        if (!dep.hasNeroNet || !dep.hasLinuxQq || !dep.hasXvfb || !dep.hasNode24) {
          const missing: string[] = [];
          if (!dep.hasNode24) missing.push("Node 24");
          if (!dep.hasXvfb) missing.push("Xvfb");
          if (!dep.hasLinuxQq) missing.push("Linux QQ");
          if (!dep.hasNeroNet) missing.push("NeroNet");
          return {
            ready: false,
            reason: "linux-native-deps-missing",
            detail: `本机 Linux 缺少依赖：${missing.join("、")}`,
          };
        }
        return { ready: true, reason: "ok", detail: "ok" };
      } catch (err) {
        return {
          ready: false,
          reason: "linux-native-inspect-failed",
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    }
    if (process.platform !== "win32" && !this.startModeOverride) {
      return {
        ready: false,
        reason: "unsupported-platform",
        detail: `当前平台 ${process.platform} 请使用「外部 OneBot v11 接入」或「Linux 原生托管」模式`,
      };
    }

    if (mode === "wsl-linux") {
      const distro = await this.resolveAutoStartWslDistro();
      if (!distro) {
        return { ready: false, reason: "wsl-distro-empty", detail: "尚未选择目标 WSL2 发行版" };
      }
      try {
        const dep = await this.wslDependencyInspector(distro);
        if (!dep.hasNeroNet || !dep.hasLinuxQq || !dep.hasXvfb || !dep.hasNode24) {
          if (
            !dep.hasNeroNet &&
            !dep.hasLinuxQq &&
            !dep.hasXvfb &&
            !dep.hasNode24 &&
            dep.nodeVersion === null
          ) {
            return {
              ready: false,
              reason: "wsl-cold-timeout",
              detail: `WSL (${distro}) 探测无响应（可能仍在冷启动中）`,
            };
          }
          const missing: string[] = [];
          if (!dep.hasNode24) missing.push("Node 24");
          if (!dep.hasXvfb) missing.push("Xvfb");
          if (!dep.hasLinuxQq) missing.push("Linux QQ");
          if (!dep.hasNeroNet) missing.push("NeroNet");
          return {
            ready: false,
            reason: "wsl-deps-missing",
            detail: `WSL (${distro}) 缺少依赖：${missing.join("、")}`,
          };
        }
        return { ready: true, reason: "ok", detail: "ok" };
      } catch (err) {
        return {
          ready: false,
          reason: "wsl-inspect-failed",
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (!this.neronet.isWinInstalled() && !this.startModeOverride) {
      return {
        ready: false,
        reason: "neronet-win-not-installed",
        detail: "尚未下载 Windows 版 NeroNet 运行时",
      };
    }

    if (mode === "win-isolated") {
      const qqExe = await this.winQqExecutableDetector(this.settings.winIsolatedQqPath);
      if (!qqExe) {
        return {
          ready: false,
          reason: "win-qq-not-found",
          detail: "未检测到 Windows NTQQ 可执行文件",
        };
      }
      return { ready: true, reason: "ok", detail: "ok" };
    }

    // win-local: requires an active target Windows QQ process (avoiding admin main account)
    const procs = await this.winQqProcessLister();
    if (procs.length === 0) {
      return {
        ready: false,
        reason: "win-local-qq-not-running",
        detail: "尚未检测到运行中的本机 Windows QQ 进程",
      };
    }
    if (
      this.settings.winLocalAdminPid !== null &&
      procs.every((p) => p.pid === this.settings.winLocalAdminPid)
    ) {
      return {
        ready: false,
        reason: "win-local-only-admin-qq",
        detail: "当前仅检测到受保护的个人主号 QQ 进程，为防误接已跳过自启动",
      };
    }
    return { ready: true, reason: "ok", detail: "ok" };
  }

  updateSettings(patch: Partial<QqModeRuntimeSettings>): QqModeRuntimeSettings {
    const nextMode: QqRuntimeMode =
      patch.activeMode === "win-local" ||
      patch.activeMode === "win-isolated" ||
      patch.activeMode === "wsl-linux" ||
      patch.activeMode === "linux-native" ||
      patch.activeMode === "external-onebot"
        ? patch.activeMode
        : this.settings.activeMode;

    this.settings = {
      ...this.settings,
      ...patch,
      activeMode: nextMode,
    };
    if (this.phase === "stopped") {
      this.qr = {
        ...this.qr,
        mode: nextMode,
        hintAutoLogin: isLinuxHeadlessMode(nextMode),
      };
    }
    if (patch.autoStartOnLaunch === false) {
      this.clearAutoStartRetryTimer();
    }
    this.persistSettings();
    return this.getSettings();
  }

  acceptLicense(accepted = true): QqModeRuntimeSettings {
    this.settings = {
      ...this.settings,
      licenseAccepted: accepted,
      licenseAcceptedAt: accepted ? Date.now() : null,
      licenseAcceptedVersion: accepted ? NERONET_VERSION : null,
    };
    this.persistSettings();
    if (accepted) {
      this.logs.push(
        "info",
        "compliance",
        `已确认 ${NERONET_ATTRIBUTION.projectName} (${NERONET_ATTRIBUTION.licenseName}) 非商业许可与账号风险须知。`,
      );
    }
    return this.getSettings();
  }

  async detectEnvironment(): Promise<QqEnvironmentReport> {
    return buildQqEnvironmentReport({
      neronetWinInstalled: this.neronet.isWinInstalled(),
      neronetWinDir: this.neronet.getPlatformDir("win-x64"),
      customQqPath: this.settings.winIsolatedQqPath,
      preferredWslDistro: this.settings.wslDistro,
    });
  }

  async listProcesses() {
    return listRunningWindowsQqProcesses();
  }

  async installRuntime(platform: "win-x64" | "linux-x64" | "linux-x64-with-node"): Promise<{
    ok: boolean;
    installedDir: string;
    archivePath: string;
    sha256: string;
  }> {
    if (!this.settings.licenseAccepted) {
      throw new Error(
        `请先阅读并确认 ${NERONET_ATTRIBUTION.projectName} 的 ${NERONET_ATTRIBUTION.licenseName} 非商业许可与风控须知后再下载运行时。`,
      );
    }
    this.phase = "installing";
    this.statusMessage = `正在按需下载并校验 NeroNet ${NERONET_VERSION} (${platform})…`;
    this.lastError = null;
    try {
      const result = await this.neronet.installPlatformRuntime(platform, {
        skipExtract: platform !== "win-x64",
      });
      if (platform === "win-x64") {
        await this.syncBundledPackBestEffort("win-local");
        await this.cleanupLegacyArtifactsBestEffort("win-local");
      }
      this.phase = "stopped";
      this.statusMessage = `NeroNet ${NERONET_VERSION} (${platform}) 已安装就绪`;
      return { ok: true, ...result };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.phase = "error";
      this.lastError = msg;
      this.statusMessage = `运行时安装失败：${msg}`;
      throw err;
    }
  }

  async installWindowsQq(options?: { launchInstaller?: boolean }) {
    this.assertActive();
    this.phase = "installing";
    this.statusMessage = "正在联网获取官方 Windows NTQQ 安装包…";
    this.lastError = null;
    try {
      const result = await downloadAndLaunchWindowsQqInstaller({
        runtimeDataDir: this.runtimeDataDir,
        logs: this.logs,
        launchInstaller: options?.launchInstaller,
        onProgress: (_pct, message) => {
          this.statusMessage = message;
        },
      });
      this.phase = "stopped";
      this.statusMessage = result.message;
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.phase = "error";
      this.lastError = msg;
      this.statusMessage = `下载 Windows QQ 失败：${msg}`;
      throw err;
    }
  }

  isWslProvisioning(): boolean {
    return this.activeWslProvisionPromise !== null;
  }

  startProvisionWslBackground(distroOverride?: string): {
    ok: boolean;
    accepted: boolean;
    running: boolean;
    alreadyRunning: boolean;
    message: string;
  } {
    this.assertActive();
    if (!this.settings.licenseAccepted) {
      throw new Error(
        `请先确认 ${NERONET_ATTRIBUTION.projectName} 的 ${NERONET_ATTRIBUTION.licenseName} 非商业许可与风控须知。`,
      );
    }
    if (this.activeWslProvisionPromise !== null) {
      return {
        ok: true,
        accepted: true,
        running: true,
        alreadyRunning: true,
        message: this.statusMessage || "WSL 依赖部署正在后台执行中，请勿重复触发。",
      };
    }

    const isNativeLinuxHint =
      this.settings.activeMode === "linux-native" ||
      (process.platform === "linux" &&
        this.settings.activeMode !== "wsl-linux" &&
        !distroOverride?.trim());
    const hintDistro = isNativeLinuxHint
      ? "Linux 本机"
      : distroOverride?.trim() || this.settings.wslDistro.trim() || "WSL2";
    this.phase = "installing";
    this.lastError = null;
    this.lastProvisionManualHint = null;
    this.statusMessage = isNativeLinuxHint
      ? "正在后台启动本机 Linux 依赖检测与补齐…"
      : `正在后台启动 WSL (${hintDistro}) 依赖检测与补齐…`;
    this.neronet.setExternalProgress({
      active: true,
      platform: "linux-x64-with-node",
      phase: "downloading",
      percent: 2,
      downloadedBytes: 0,
      totalBytes: 0,
      message: this.statusMessage,
      error: undefined,
    });

    void this.provisionWsl(distroOverride).catch(() => {
      // Failure state & diagnostic logs are already persisted on controller snapshot for UI polling.
    });

    return {
      ok: true,
      accepted: true,
      running: true,
      alreadyRunning: false,
      message: this.statusMessage,
    };
  }

  async provisionWsl(distroOverride?: string) {
    this.assertActive();
    if (!this.settings.licenseAccepted) {
      throw new Error(
        `请先确认 ${NERONET_ATTRIBUTION.projectName} 的 ${NERONET_ATTRIBUTION.licenseName} 非商业许可与风控须知。`,
      );
    }
    if (this.activeWslProvisionPromise !== null) {
      this.logs.push(
        "info",
        "wsl-provision",
        "已有 WSL 依赖部署任务正在进行，已复用当前任务避免并发冲突。",
      );
      return this.activeWslProvisionPromise;
    }

    const runSeq = ++this.wslProvisionRunSeq;
    const isCurrentRun = () => runSeq === this.wslProvisionRunSeq && !this.disposed;
    const runPromise = this.executeWslProvision(distroOverride, isCurrentRun).finally(() => {
      if (this.activeWslProvisionPromise === runPromise) {
        this.activeWslProvisionPromise = null;
      }
    });
    this.activeWslProvisionPromise = runPromise;
    return runPromise;
  }

  private async executeWslProvision(
    distroOverride: string | undefined,
    isCurrentRun: () => boolean,
  ) {
    let isNativeLinuxProvision =
      this.settings.activeMode === "linux-native" ||
      (process.platform === "linux" &&
        this.settings.activeMode !== "wsl-linux" &&
        !distroOverride?.trim());
    if (isCurrentRun()) {
      this.phase = "installing";
      this.lastError = null;
      this.lastProvisionManualHint = null;
      this.statusMessage = isNativeLinuxProvision
        ? "正在检测本机 Linux 缺失依赖…"
        : "正在检测 WSL2 发行版与缺失依赖…";
      this.neronet.setExternalProgress({
        active: true,
        platform: "linux-x64-with-node",
        phase: "downloading",
        percent: 3,
        downloadedBytes: 0,
        totalBytes: 0,
        message: this.statusMessage,
        error: undefined,
      });
    }

    try {
      const env = await this.detectEnvironment();
      isNativeLinuxProvision =
        this.settings.activeMode === "linux-native" ||
        (env.platform === "linux" &&
          this.settings.activeMode !== "wsl-linux" &&
          !distroOverride?.trim());
      if (isNativeLinuxProvision) {
        const depReport = env.linuxNativeReport ?? (await this.linuxNativeDependencyInspector());
        if (isCurrentRun()) {
          this.phase = "installing";
          this.statusMessage = "正在为本机 Linux 自动补齐 Linux QQ / Xvfb / NeroNet 依赖…";
          this.lastError = null;
          this.neronet.setExternalProgress({
            active: true,
            platform: depReport.hasNode24 ? "linux-x64" : "linux-x64-with-node",
            phase: "downloading",
            percent: 4,
            downloadedBytes: 0,
            totalBytes: 0,
            message: "正在准备本机 Linux 依赖部署…",
            error: undefined,
          });
        }
        const res = await provisionLinuxNativeDependencies({
          runtimeDataDir: this.runtimeDataDir,
          neronet: this.neronet,
          logs: this.logs,
          hasNode24: depReport.hasNode24,
          hasXvfb: depReport.hasXvfb,
          hasCaptureTool: depReport.hasCaptureTool,
          hasLinuxQq: depReport.hasLinuxQq,
          linuxQqMissingLibs: depReport.linuxQqMissingLibs,
          hasNeroNet: depReport.hasNeroNet,
          onProgress: (percent, message, phase) => {
            if (!isCurrentRun()) return;
            this.statusMessage = message;
            this.neronet.setExternalProgress({
              active: true,
              phase: phase ?? "downloading",
              percent,
              message,
            });
          },
        });
        const freshEnvReport = await this.detectEnvironment();
        if (res.ok && isCurrentRun()) {
          await this.syncBundledPackBestEffort("linux-native");
          await this.cleanupLegacyArtifactsBestEffort("linux-native");
        }
        if (isCurrentRun()) {
          this.phase = res.ok ? "stopped" : "error";
          this.lastError = res.ok ? null : res.message;
          this.lastProvisionManualHint = res.manualHint ?? null;
          this.statusMessage = res.message;
          this.neronet.setExternalProgress({
            active: false,
            phase: res.ok ? "done" : "error",
            percent: res.ok ? 100 : 0,
            message: res.message,
            ...(res.ok ? { error: undefined } : { error: res.message }),
          });
        }
        return { ...res, envReport: freshEnvReport };
      }

      const distro =
        distroOverride?.trim() ||
        this.settings.wslDistro.trim() ||
        env.selectedWslReport?.distro ||
        env.wslDistros[0]?.name ||
        "";
      if (!distro) {
        throw new Error("未检测到可用的 WSL2 发行版，请先安装 Ubuntu 等 WSL2 Linux 发行版。");
      }
      if (distro !== this.settings.wslDistro) {
        this.updateSettings({ wslDistro: distro });
      }
      const depReport =
        env.selectedWslReport?.distro === distro
          ? env.selectedWslReport
          : await inspectWslDistroDependencies(distro);

      if (isCurrentRun()) {
        this.phase = "installing";
        this.statusMessage = `正在为 WSL (${distro}) 自动补齐 Linux QQ / Xvfb / NeroNet 依赖…`;
        this.lastError = null;
        this.neronet.setExternalProgress({
          active: true,
          platform: depReport.hasNode24 ? "linux-x64" : "linux-x64-with-node",
          phase: "downloading",
          percent: 4,
          downloadedBytes: 0,
          totalBytes: 0,
          message: `正在准备 WSL (${distro}) 依赖部署…`,
          error: undefined,
        });
      }

      const res = await provisionWslDependencies({
        distro,
        runtimeDataDir: this.runtimeDataDir,
        neronet: this.neronet,
        logs: this.logs,
        hasNode24InWsl: depReport.hasNode24,
        hasXvfb: depReport.hasXvfb,
        hasCaptureTool: depReport.hasCaptureTool,
        hasLinuxQq: depReport.hasLinuxQq,
        linuxQqMissingLibs: depReport.linuxQqMissingLibs,
        hasNeroNet: depReport.hasNeroNet,
        toWslPath: toWslMountPath,
        onProgress: (percent, message, phase) => {
          if (!isCurrentRun()) return;
          this.statusMessage = message;
          this.neronet.setExternalProgress({
            active: true,
            phase: phase ?? "downloading",
            percent,
            message,
          });
        },
      });
      const freshEnvReport = await this.detectEnvironment();
      if (res.ok && isCurrentRun()) {
        await this.syncBundledPackBestEffort("wsl-linux", distro);
        await this.cleanupLegacyArtifactsBestEffort("wsl-linux", distro);
      }
      if (isCurrentRun()) {
        this.phase = res.ok ? "stopped" : "error";
        this.lastError = res.ok ? null : res.message;
        this.lastProvisionManualHint = res.manualHint ?? null;
        this.statusMessage = res.message;
        this.neronet.setExternalProgress({
          active: false,
          phase: res.ok ? "done" : "error",
          percent: res.ok ? 100 : 0,
          message: res.message,
          ...(res.ok ? { error: undefined } : { error: res.message }),
        });
      }
      return { ...res, envReport: freshEnvReport };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const prefix = isNativeLinuxProvision ? "Linux 依赖部署失败：" : "WSL 依赖部署失败：";
      const cleanMsg =
        rawMsg.replace(/^(?:(?:WSL|Linux) 依赖部署失败[：:]\s*)+/u, "").trim() || "未知错误";
      const displayMsg = `${prefix}${cleanMsg}`;
      if (isCurrentRun()) {
        this.phase = "error";
        this.lastError = displayMsg;
        this.statusMessage = displayMsg;
        this.neronet.setExternalProgress({
          active: false,
          phase: "error",
          percent: 0,
          message: displayMsg,
          error: cleanMsg,
        });
      }
      throw new Error(displayMsg);
    }
  }

  async startMode(requestedMode?: QqRuntimeMode): Promise<QqControllerSnapshot> {
    this.assertActive();
    this.clearAutoStartRetryTimer();
    const mode = requestedMode ?? this.settings.activeMode;
    if (mode !== this.settings.activeMode) {
      this.updateSettings({ activeMode: mode });
    }
    if (mode === "external-onebot") {
      await this.stopMode({ preserveExternalWslSupervisor: true });
      this.runningMode = "external-onebot";
      this.ownedOrAdoptedRuntime = false;
      this.phase = "ready";
      this.lastError = null;
      this.accountMismatch = null;
      this.statusMessage = "已切换至外部 OneBot v11 接入模式，请直接配置并连接外部 OneBot 服务。";
      this.qr = {
        phase: "idle",
        mode: "external-onebot",
        imageDataUrl: null,
        message:
          "外部 OneBot v11 模式无需内置扫码，请在外部 NapCatQQ / Lagrange.Core 客户端完成登录。",
        updatedAt: Date.now(),
        expiresAt: null,
        targetPid: null,
        hintAutoLogin: false,
      };
      return this.getSnapshot();
    }
    if (!this.settings.licenseAccepted) {
      throw new Error(
        `启动前请先确认 ${NERONET_ATTRIBUTION.projectName} (${NERONET_ATTRIBUTION.licenseName}) 许可协议与风险提示。`,
      );
    }

    // Idempotent Linux/WSL attach: if NeroNet is already running (e.g. survived a Prismux
    // restart or prior launch), adopt it seamlessly instead of invoking start.sh and hitting
    // "NeroNet 已经在运行... (code=1)". Explicit "重启" calls stopMode() before startMode().
    if (
      (mode === "wsl-linux" && this.settings.wslDistro.trim().length > 0) ||
      (mode === "linux-native" && process.platform === "linux")
    ) {
      const existingProbe = await this.probeStatusForMode(mode);
      if (existingProbe.reachable) {
        this.runningMode = mode;
        this.ownedOrAdoptedRuntime = true;
        this.consecutiveUnreachablePolls = 0;
        if (mode === "wsl-linux") {
          this.runningWslDistro = this.settings.wslDistro.trim();
        }
        this.neronetProbe = existingProbe;
        const mismatchSignal = detectAccountMismatchInStatusProbe(existingProbe);
        if (mismatchSignal) {
          this.handleAccountMismatchDetected(mode, mismatchSignal);
          return this.getSnapshot();
        }
        this.lastError = null;
        this.accountMismatch = null;
        this.oneBotConnectedForRun = false;
        this.lastOneBotConnectAttemptAt = 0;
        this.phase = existingProbe.ready ? "ready" : "waiting_login";
        const hostLabel = mode === "linux-native" ? "本机 Linux" : `WSL (${this.runningWslDistro})`;
        this.statusMessage = existingProbe.ready
          ? `检测到 ${hostLabel} 内 NeroNet 已就绪，正在同步控制台与 OneBot 连接…`
          : `检测到 ${hostLabel} 内 NeroNet 正在等待扫码登录，已自动接管…`;
        this.logs.push(
          "info",
          mode,
          `检测到 ${hostLabel} 内 NeroNet 已在运行（state=${existingProbe.state}），已直接接管无需重复拉起。`,
        );
        await this.ensureWebUiConsoleProxy(mode);
        this.startStatusPolling(mode);
        return this.getSnapshot();
      }
    }

    await this.stopMode();
    this.oneBotConnectedForRun = false;
    this.oneBotConnectInFlight = false;
    this.lastOneBotConnectAttemptAt = 0;
    this.isolatedWindowHidden = false;
    this.lastAutoQrCaptureAt = 0;
    this.autoQrCaptureInFlight = false;
    this.lastError = null;
    this.accountMismatch = null;
    this.effectiveDisplay = null;
    this.portReassignments = [];
    this.effectiveWsPort = null;
    this.effectiveHttpPort = null;
    this.effectiveWebUiPort = null;
    this.effectiveWebUiProxyPort = null;
    this.phase = "starting";
    this.statusMessage = `正在启动 ${mode} 模式…`;
    this.qr = {
      phase: "preparing",
      mode,
      imageDataUrl: null,
      message: "正在初始化运行实例与扫码通道…",
      updatedAt: Date.now(),
      expiresAt: null,
      targetPid: null,
      hintAutoLogin: isLinuxHeadlessMode(mode),
    };

    try {
      if (mode === "win-local") {
        await this.startWinLocalMode();
      } else if (mode === "win-isolated") {
        await this.startWinIsolatedMode();
      } else if (mode === "linux-native") {
        await this.startLinuxNativeMode();
      } else {
        await this.startWslLinuxMode();
      }
      this.ownedOrAdoptedRuntime = true;
      this.consecutiveUnreachablePolls = 0;
      this.startStatusPolling(mode);
      return this.getSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.phase = "error";
      this.lastError = msg;
      this.statusMessage = `启动失败：${msg}`;
      this.qr = {
        ...this.qr,
        phase: "error",
        message: msg,
        updatedAt: Date.now(),
      };
      this.logs.push("error", mode, `启动失败：${msg}`);
      throw err;
    }
  }

  async stopMode(options?: {
    preserveExternalWslSupervisor?: boolean;
    forceStopOnDispose?: boolean;
  }): Promise<QqControllerSnapshot> {
    this.clearAutoStartRetryTimer();
    this.clearPollTimer();
    const prevMode = this.runningMode;
    const prevIsolatedHome = this.runningIsolatedHomeDir;
    const prevWslDistro = this.runningWslDistro;
    this.runningMode = null;
    this.ownedOrAdoptedRuntime = false;
    this.consecutiveUnreachablePolls = 0;
    this.runningIsolatedHomeDir = null;
    this.runningWslDistro = null;

    this.phase = "stopping";
    this.statusMessage = "正在优雅停止 QQBot 实例…";

    await this.closeWebUiProxy();
    await this.closeWslOneBotTunnel();

    if (this.managedChild) {
      const child = this.managedChild;
      this.managedChild = null;
      this.terminateChild(child, "neronet");
    }

    const skipWslStop = options?.preserveExternalWslSupervisor === true;
    // Only explicit (pre-dispose) stopMode() calls may probe and stop an external unowned WSL supervisor.
    // Disposing a controller that never launched/adopted a runtime must NEVER assassinate a live WSL instance.
    const allowStrayCheck = !this.disposed;
    if (prevMode && prevMode !== "external-onebot") {
      if (!(skipWslStop && isLinuxHeadlessMode(prevMode))) {
        await this.stopManagedNeroNetSupervisor(prevMode, prevIsolatedHome, prevWslDistro);
      }
    } else if (
      !skipWslStop &&
      allowStrayCheck &&
      (process.platform === "win32" || Boolean(this.stopSupervisorOverride)) &&
      this.settings.activeMode === "wsl-linux" &&
      this.settings.wslDistro.trim().length > 0
    ) {
      // Even if this controller did not launch the WSL supervisor (e.g. survived a Prismux restart),
      // explicit stop/restart or host-exit release must stop any reachable WSL NeroNet.
      const strayProbe = await this.probeStatusForMode("wsl-linux");
      if (strayProbe.reachable) {
        await this.stopManagedNeroNetSupervisor("wsl-linux", null, this.settings.wslDistro.trim());
      }
    } else if (
      !skipWslStop &&
      allowStrayCheck &&
      (process.platform === "linux" || Boolean(this.stopSupervisorOverride)) &&
      this.settings.activeMode === "linux-native"
    ) {
      const strayProbe = await this.probeStatusForMode("linux-native");
      if (strayProbe.reachable) {
        await this.stopManagedNeroNetSupervisor("linux-native", null, null);
      }
    }

    if (this.isolatedQqChild) {
      const qqChild = this.isolatedQqChild;
      this.isolatedQqChild = null;
      this.terminateChild(qqChild, "isolated-qq");
    }

    this.phase = "stopped";
    this.statusMessage = "实例已停止";
    this.botUin = null;
    this.neronetProbe = null;
    this.effectiveWsPort = null;
    this.effectiveHttpPort = null;
    this.effectiveWebUiPort = null;
    this.effectiveWebUiProxyPort = null;
    this.oneBotConnectedForRun = false;
    this.oneBotConnectInFlight = false;
    this.lastOneBotConnectAttemptAt = 0;
    this.lastAutoQrCaptureAt = 0;
    this.autoQrCaptureInFlight = false;
    this.qr = {
      phase: "idle",
      mode: this.settings.activeMode,
      imageDataUrl: null,
      message: "实例已停止，点击「启动实例」重新接入。",
      updatedAt: Date.now(),
      expiresAt: null,
      targetPid: null,
      hintAutoLogin: isLinuxHeadlessMode(this.settings.activeMode),
      screenBounds: null,
      interactive: false,
    };
    this.logs.push("info", "controller", "已停止所有受管子进程并释放状态轮询器。");
    return this.getSnapshot();
  }

  async refreshQrCapture(): Promise<QqQrSessionSnapshot> {
    this.assertActive();
    const mode = this.settings.activeMode;

    if (this.phase === "ready") {
      this.qr = {
        phase: "online",
        mode,
        imageDataUrl: null,
        message: this.botUin ? `QQ 账号 ${this.botUin} 已在线就绪` : "机器人 QQ 已在线就绪",
        updatedAt: Date.now(),
        expiresAt: null,
        targetPid: this.isolatedQqChild?.pid ?? this.settings.winLocalBotPid,
        hintAutoLogin: isLinuxHeadlessMode(mode),
      };
      return { ...this.qr };
    }

    if (mode === "linux-native") {
      const cap = await captureLinuxNativeXvfbQr(this.effectiveDisplay ?? this.settings.wslDisplay);
      const keepPrevImage =
        !cap.ok &&
        Boolean(this.qr.imageDataUrl) &&
        this.qr.mode === "linux-native" &&
        /timed out|timeout|失败/i.test(cap.message);
      this.qr = {
        phase: cap.ok || keepPrevImage ? "qr_ready" : "unavailable",
        mode,
        imageDataUrl: cap.ok ? cap.imageDataUrl : keepPrevImage ? this.qr.imageDataUrl : null,
        message: cap.message,
        updatedAt: Date.now(),
        expiresAt: cap.ok ? Date.now() + 90_000 : keepPrevImage ? this.qr.expiresAt : null,
        targetPid: null,
        hintAutoLogin: true,
        screenBounds: cap.ok
          ? (cap.screenBounds ?? null)
          : keepPrevImage
            ? (this.qr.screenBounds ?? null)
            : null,
        interactive: cap.ok || keepPrevImage,
      };
      return { ...this.qr };
    }

    if (mode === "wsl-linux") {
      if (!this.settings.wslDistro.trim()) {
        this.qr = {
          phase: "unavailable",
          mode,
          imageDataUrl: null,
          message: "请先选择目标 WSL2 发行版并启动 WSL 实例。",
          updatedAt: Date.now(),
          expiresAt: null,
          targetPid: null,
          hintAutoLogin: true,
          screenBounds: null,
          interactive: false,
        };
        return { ...this.qr };
      }
      const cap = await captureWslXvfbQr(
        this.settings.wslDistro,
        this.effectiveDisplay ?? this.settings.wslDisplay,
      );
      // Preserve last valid virtual screen image on transient capture timeouts so clicking Refresh never blanks out the screen.
      const keepPrevImage =
        !cap.ok &&
        Boolean(this.qr.imageDataUrl) &&
        this.qr.mode === "wsl-linux" &&
        /timed out|timeout|失败/i.test(cap.message);
      this.qr = {
        phase: cap.ok || keepPrevImage ? "qr_ready" : "unavailable",
        mode,
        imageDataUrl: cap.ok ? cap.imageDataUrl : keepPrevImage ? this.qr.imageDataUrl : null,
        message: cap.message,
        updatedAt: Date.now(),
        expiresAt: cap.ok ? Date.now() + 90_000 : keepPrevImage ? this.qr.expiresAt : null,
        targetPid: null,
        hintAutoLogin: true,
        screenBounds: cap.ok
          ? (cap.screenBounds ?? null)
          : keepPrevImage
            ? (this.qr.screenBounds ?? null)
            : null,
        interactive: cap.ok || keepPrevImage,
      };
      return { ...this.qr };
    }

    let targetPid =
      mode === "win-isolated" ? (this.isolatedQqChild?.pid ?? null) : this.settings.winLocalBotPid;

    if (!targetPid && mode === "win-local") {
      const procs = await listRunningWindowsQqProcesses();
      const filtered = procs.filter((p) => p.pid !== this.settings.winLocalAdminPid);
      if (filtered.length === 1) {
        targetPid = filtered[0]!.pid;
      }
    }

    if (!targetPid) {
      this.qr = {
        phase: "unavailable",
        mode,
        imageDataUrl: null,
        message:
          mode === "win-isolated"
            ? "独立隔离 QQ 进程尚未启动，请先点击「启动实例」。"
            : "未定位到单一本机 QQ 窗口；请在本机打开机器人 QQ 并在下方选择进程号后刷新。",
        updatedAt: Date.now(),
        expiresAt: null,
        targetPid: null,
        hintAutoLogin: false,
      };
      return { ...this.qr };
    }

    const cap = await captureWindowsQqWindowQr(targetPid);
    this.qr = {
      phase: cap.ok ? "qr_ready" : "unavailable",
      mode,
      imageDataUrl: cap.imageDataUrl,
      message: cap.message,
      updatedAt: Date.now(),
      expiresAt: cap.ok ? Date.now() + 90_000 : null,
      targetPid,
      hintAutoLogin: false,
      screenBounds: null,
      interactive: false,
    };
    return { ...this.qr };
  }

  async interactVirtualScreen(input: {
    action: "click" | "double_click" | "key";
    x?: number;
    y?: number;
    key?: string;
  }): Promise<QqQrSessionSnapshot> {
    this.assertActive();
    const mode = this.settings.activeMode;
    if (!isLinuxHeadlessMode(mode)) {
      throw new Error("当前仅 WSL2 / Linux 原生 Xvfb 虚拟屏支持直接点击交互。");
    }
    let cap;
    if (mode === "linux-native") {
      cap = await interactLinuxNativeXvfbScreen({
        display: this.effectiveDisplay ?? this.settings.wslDisplay,
        action: input.action,
        x: input.x,
        y: input.y,
        key: input.key,
      });
    } else {
      const distro = this.runningWslDistro ?? this.settings.wslDistro.trim();
      if (!distro) {
        throw new Error("未配置目标 WSL2 发行版，无法执行虚拟屏交互。");
      }
      cap = await interactWslXvfbScreen({
        distro,
        display: this.effectiveDisplay ?? this.settings.wslDisplay,
        action: input.action,
        x: input.x,
        y: input.y,
        key: input.key,
      });
    }
    const keepPrevImage = !cap.ok && Boolean(this.qr.imageDataUrl) && this.qr.mode === mode;
    this.qr = {
      phase: cap.ok || keepPrevImage ? "qr_ready" : "unavailable",
      mode,
      imageDataUrl: cap.ok ? cap.imageDataUrl : keepPrevImage ? this.qr.imageDataUrl : null,
      message: cap.message,
      updatedAt: Date.now(),
      expiresAt: cap.ok ? Date.now() + 90_000 : keepPrevImage ? this.qr.expiresAt : null,
      targetPid: null,
      hintAutoLogin: true,
      screenBounds: cap.ok
        ? (cap.screenBounds ?? null)
        : keepPrevImage
          ? (this.qr.screenBounds ?? null)
          : null,
      interactive: cap.ok || keepPrevImage,
    };
    return { ...this.qr };
  }

  async dispose(options?: { readonly reason?: QqControllerDisposeReason }): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.clearAutoStartRetryTimer();
    const reason = options?.reason;
    const isHotReplace = reason === "upgrade" || reason === "reload";
    const ownsLiveRuntime = this.runningMode !== null || this.ownedOrAdoptedRuntime;

    if (!isHotReplace && this.settings.autoStopOnHostExit && ownsLiveRuntime) {
      this.logs.push(
        "info",
        "controller",
        "「关闭软件自动释放并关闭 QQBOT」已开启，正在释放本实例托管的运行进程、隧道与端口…",
      );
      await this.stopMode({
        preserveExternalWslSupervisor: false,
      });
      return;
    }

    if (isHotReplace && ownsLiveRuntime) {
      this.logs.push(
        "info",
        "controller",
        "检测到插件热升级或重载，已保留外部 NeroNet 运行实例，待新版本挂载后秒级无损接管。",
      );
    }

    // Detach Prismux-side pollers/proxies/handles cleanly while leaving external
    // NeroNet / QQ / WSL2 background processes intact (e.g. plugin upgrade, 24h hosting,
    // or disposing a controller that never started/adopted any runtime).
    this.clearPollTimer();
    await this.closeWebUiProxy();
    await this.closeWslOneBotTunnel();
    if (this.managedChild) {
      try {
        this.managedChild.unref();
      } catch {
        // ignore
      }
      this.managedChild = null;
    }
    if (this.isolatedQqChild) {
      try {
        this.isolatedQqChild.unref();
      } catch {
        // ignore
      }
      this.isolatedQqChild = null;
    }
    this.runningMode = null;
    this.ownedOrAdoptedRuntime = false;
    this.consecutiveUnreachablePolls = 0;
    this.runningIsolatedHomeDir = null;
    this.runningWslDistro = null;
    this.oneBotConnectedForRun = false;
    this.oneBotConnectInFlight = false;
    this.oneBotConnectFailures = 0;
    this.phase = "stopped";
    this.statusMessage = "已释放 Prismux 本侧连接（后台 QQBOT 保持运行）";
    this.logs.push(
      "info",
      "controller",
      "已关闭「退出软件自动释放 QQBOT」，仅断开本侧轮询与代理并保留后台运行实例。",
    );
  }

  private async runPreflightForMode(mode: QqRuntimeMode): Promise<{
    readonly wsPort: number;
    readonly httpPort: number;
    readonly webUiPort: number;
    readonly webUiProxyPort: number;
  }> {
    const distro = this.runningWslDistro ?? this.settings.wslDistro.trim();
    const isolatedHomeDir = resolve(
      this.runtimeDataDir,
      "instances",
      "win-isolated",
      "neronet-data",
    );

    const requestItems: PortPreflightRequestItem[] =
      mode === "win-local"
        ? [
            {
              name: "statusPort",
              port: NERONET_FIXED_STATUS_PORT,
              configurable: false,
              scope: "windows",
            },
            {
              name: "wsPort",
              port: this.settings.winLocalWsPort,
              configurable: true,
              scope: "windows",
            },
          ]
        : mode === "win-isolated"
          ? [
              {
                name: "statusPort",
                port: NERONET_FIXED_STATUS_PORT,
                configurable: false,
                scope: "windows",
              },
              {
                name: "wsPort",
                port: this.settings.winIsolatedWsPort,
                configurable: true,
                scope: "windows",
              },
              {
                name: "httpPort",
                port: this.settings.winIsolatedHttpPort,
                configurable: true,
                scope: "windows",
              },
              {
                name: "webuiPort",
                port: this.settings.winIsolatedWebUiPort,
                configurable: true,
                scope: "windows",
              },
            ]
          : mode === "linux-native"
            ? [
                {
                  name: "statusPort",
                  port: NERONET_FIXED_STATUS_PORT,
                  configurable: false,
                  scope: "linux",
                },
                {
                  name: "wsPort",
                  port: this.settings.wslWsPort,
                  configurable: true,
                  scope: "linux",
                },
                {
                  name: "httpPort",
                  port: this.settings.wslHttpPort,
                  configurable: true,
                  scope: "linux",
                },
                {
                  name: "webuiProxyPort",
                  port: NERONET_WEBUI_PROXY_PREFERRED_PORT,
                  configurable: true,
                  scope: "linux",
                },
              ]
            : [
                {
                  name: "statusPort",
                  port: NERONET_FIXED_STATUS_PORT,
                  configurable: false,
                  scope: "wsl",
                },
                {
                  name: "wsPort",
                  port: this.settings.wslWsPort,
                  configurable: true,
                  scope: "wsl",
                },
                {
                  name: "httpPort",
                  port: this.settings.wslHttpPort,
                  configurable: true,
                  scope: "wsl",
                },
                {
                  name: "webuiProxyPort",
                  port: NERONET_WEBUI_PROXY_PREFERRED_PORT,
                  configurable: true,
                  scope: "windows",
                },
              ];

    const summary = await this.portPreflightRunner(requestItems, {
      wslDistro: mode === "wsl-linux" ? distro : null,
      managedDataRoots: [
        this.runtimeDataDir,
        this.neronet.getRuntimeRoot(),
        ...(mode === "linux-native" ? [resolveLinuxNativeWorkdirPath(".prismux-qq-linux")] : []),
      ],
      gracefulStopSameKind: async (scope) => {
        if (scope === "wsl") {
          await this.stopManagedNeroNetSupervisor("wsl-linux", null, distro || null);
        } else if (scope === "linux") {
          await this.stopManagedNeroNetSupervisor("linux-native", null, null);
        } else {
          await this.stopManagedNeroNetSupervisor(
            mode === "win-isolated" ? "win-isolated" : "win-local",
            mode === "win-isolated" ? isolatedHomeDir : null,
            null,
          );
        }
      },
      log: (level, message) => {
        this.logs.push(level, "port-guard", message);
      },
    });

    this.portReassignments = summary.reassignments.map((item) => ({ ...item }));
    if (!summary.ok) {
      throw new Error(summary.blockingErrors.join("；"));
    }

    const assigned = (name: string, fallback: number): number =>
      summary.items.find((item) => item.name === name)?.assignedPort ?? fallback;

    const wsPort = assigned(
      "wsPort",
      mode === "win-isolated"
        ? this.settings.winIsolatedWsPort
        : isLinuxHeadlessMode(mode)
          ? this.settings.wslWsPort
          : this.settings.winLocalWsPort,
    );
    const httpPort = assigned(
      "httpPort",
      mode === "win-isolated" ? this.settings.winIsolatedHttpPort : this.settings.wslHttpPort,
    );
    const webUiPort = assigned("webuiPort", this.settings.winIsolatedWebUiPort);
    const webUiProxyPort = assigned("webuiProxyPort", NERONET_WEBUI_PROXY_PREFERRED_PORT);

    this.effectiveWsPort = wsPort;
    this.effectiveHttpPort = httpPort;
    this.effectiveWebUiPort = webUiPort;
    this.effectiveWebUiProxyPort = webUiProxyPort;

    return { wsPort, httpPort, webUiPort, webUiProxyPort };
  }

  private async startWinLocalMode(): Promise<void> {
    if (process.platform !== "win32") {
      throw new Error("模式一（本机 Windows QQ）仅支持 Windows 宿主机。");
    }
    if (!this.neronet.isWinInstalled()) {
      throw new Error("尚未安装 NeroNet Windows 运行时，请先点击「一键下载 NeroNet 运行时」。");
    }
    const ports = await this.runPreflightForMode("win-local");
    const neronetWinDir = this.neronet.getPlatformDir("win-x64");
    await this.syncBundledPackBestEffort("win-local");
    const launch = buildWinLocalLaunchSpec({
      neronetWinDir,
      nodeExecutable: resolveWinNodePathForNeroNet(neronetWinDir),
      botPid: this.settings.winLocalBotPid,
      adminPid: this.settings.winLocalAdminPid,
      statusPort: this.settings.winLocalStatusPort,
      wsPort: ports.wsPort,
    });
    this.logs.push(
      "info",
      "win-local",
      `正在启动 NeroNet 本机挂载：${launch.executable} ${launch.args.join(" ")}`,
    );
    const child = spawn(launch.executable, [...launch.args], {
      cwd: launch.cwd,
      env: {
        ...process.env,
        NERONET_ONEBOT_WS_PORT: String(launch.wsPort),
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.runningMode = "win-local";
    this.attachChildListeners(child, "win-local");
    this.managedChild = child;
    this.phase = "waiting_login";
    this.statusMessage = "已拉起 NeroNet，正在检测本机 QQ 登录与就绪状态…";
  }

  private async startWinIsolatedMode(): Promise<void> {
    if (process.platform !== "win32") {
      throw new Error("模式二（无 WSL 独立隔离实例）仅支持 Windows 宿主机。");
    }
    if (!this.neronet.isWinInstalled()) {
      throw new Error("尚未安装 NeroNet Windows 运行时，请先点击「一键下载 NeroNet 运行时」。");
    }
    const qqExe =
      detectWindowsQqExecutable(this.settings.winIsolatedQqPath) ??
      (await detectWindowsQqExecutableFromRegistry());
    if (!qqExe) {
      throw new Error(
        "未检测到 NTQQ 可执行文件，请点击「联网下载官方 Windows QQ」或在下方指定 QQ.exe 路径。",
      );
    }
    const ports = await this.runPreflightForMode("win-isolated");

    // 启动隔离沙箱前先记录所有个人 QQ PID，避免误附着或触碰主号
    const existingProcs = await listRunningWindowsQqProcesses();
    const excludedPids = existingProcs.map((p) => p.pid);
    const excludedSet = new Set(excludedPids);
    const sandbox = buildWinIsolatedSandboxSpec({
      pluginRuntimeDataDir: this.runtimeDataDir,
      qqExecutable: qqExe,
      excludedPersonalPids: excludedPids,
      statusPort: this.settings.winIsolatedStatusPort,
      wsPort: ports.wsPort,
      httpPort: ports.httpPort,
      webUiPort: ports.webUiPort,
    });

    ensureWinIsolatedSandboxDirs(sandbox);
    await this.syncBundledPackBestEffort("win-isolated");

    const neronetWinDir = this.neronet.getPlatformDir("win-x64");
    const deploymentProfilePath = join(sandbox.instanceRoot, "deployment.json");
    writeFileAtomicSync(
      deploymentProfilePath,
      `${JSON.stringify(
        buildWinIsolatedDeploymentProfile({
          qqExecutable: sandbox.qqExecutable,
          neronetWinDir,
          neronetHomeDir: sandbox.neronetHomeDir,
        }),
        null,
        2,
      )}\n`,
    );

    this.logs.push(
      "info",
      "win-isolated",
      `已构建独立沙箱目录 (${sandbox.instanceRoot})，预创建 AppData\\Roaming 与 AppData\\Local，自动排除个人 QQ PID: [${excludedPids.join(", ") || "无"}]`,
    );

    const qqChild = spawn(sandbox.qqExecutable, [], {
      cwd: sandbox.instanceRoot,
      env: sandbox.env,
      windowsHide: false,
      stdio: "ignore",
    });
    this.isolatedQqChild = qqChild;
    qqChild.on("exit", (code) => {
      if (this.isolatedQqChild === qqChild) {
        this.isolatedQqChild = null;
      }
      this.logs.push("warn", "win-isolated", `独立隔离 QQ 进程已退出 (code=${code ?? "null"})`);
    });

    // Give NTQQ up to 6s to initialize its main window process so NeroNet does not hit NERONET_NOT_A_QQ_PROCESS.
    let isolatedPid: number | null = qqChild.pid ?? null;
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (this.disposed || this.phase === "stopping" || this.phase === "stopped") {
        return;
      }
      const currentProcs = await listRunningWindowsQqProcesses();
      const fresh = currentProcs.find((p) => !excludedSet.has(p.pid));
      if (fresh) {
        isolatedPid = fresh.pid;
        break;
      }
    }

    const launch = buildWinLocalLaunchSpec({
      neronetWinDir,
      nodeExecutable: resolveWinNodePathForNeroNet(neronetWinDir),
      deploymentProfile: deploymentProfilePath,
      homeDirectory: sandbox.neronetHomeDir,
      botPid: isolatedPid,
      adminPid: excludedPids[0] ?? null,
      statusPort: sandbox.statusPort,
      wsPort: sandbox.wsPort,
    });

    const child = spawn(launch.executable, [...launch.args], {
      cwd: launch.cwd,
      env: {
        ...process.env,
        NERONET_STATUS_PORT: String(sandbox.statusPort),
        NERONET_ONEBOT_WS_PORT: String(sandbox.wsPort),
        NERONET_ONEBOT_HTTP_PORT: String(sandbox.httpPort),
        NERONET_WEBUI_PORT: String(sandbox.webUiPort),
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.runningMode = "win-isolated";
    this.runningIsolatedHomeDir = sandbox.neronetHomeDir;
    this.attachChildListeners(child, "win-isolated");
    this.managedChild = child;
    this.phase = "waiting_login";
    this.statusMessage = `已拉起独立隔离 QQ (PID ${isolatedPid ?? "?"})，等待扫码登录…`;
  }

  private async startWslLinuxMode(): Promise<void> {
    if (process.platform !== "win32") {
      throw new Error("WSL2 模式仅支持 Windows 宿主机。");
    }
    const distro = this.settings.wslDistro.trim();
    if (!distro) {
      throw new Error("请先在设置中选择要使用的 WSL2 Linux 发行版。");
    }
    const ports = await this.runPreflightForMode("wsl-linux");
    await this.syncBundledPackBestEffort("wsl-linux", distro);
    const spec = buildWslLaunchSpec({
      distro,
      display: this.settings.wslDisplay,
      statusPort: this.settings.wslStatusPort,
      wsPort: ports.wsPort,
      httpPort: ports.httpPort,
      cachedWindowsTarballPath: this.neronet.isLinuxTarballCached()
        ? this.neronet.getCachedLinuxTarballPath()
        : null,
    });
    this.logs.push(
      "info",
      "wsl-linux",
      `正在 WSL (${spec.distro}) 中启动 Xvfb ${spec.display} 与 NeroNet Linux…`,
    );
    const child = spawnWslBashScript({
      distro: spec.distro,
      script: spec.script,
    });
    this.runningMode = "wsl-linux";
    this.runningWslDistro = spec.distro;
    this.attachChildListeners(child, "wsl-linux");
    this.managedChild = child;
    this.phase = "waiting_login";
    this.statusMessage = `WSL (${spec.distro}) 实例启动中，等待 Xvfb 扫码登录…`;
  }

  private async startLinuxNativeMode(): Promise<void> {
    if (process.platform !== "linux") {
      throw new Error("Linux 原生托管模式仅支持 Linux 宿主机。");
    }
    const ports = await this.runPreflightForMode("linux-native");
    await this.syncBundledPackBestEffort("linux-native");
    const spec = buildLinuxNativeLaunchSpec({
      display: this.settings.wslDisplay,
      statusPort: this.settings.wslStatusPort,
      wsPort: ports.wsPort,
      httpPort: ports.httpPort,
    });
    this.logs.push(
      "info",
      "linux-native",
      `正在本机 Linux 中启动 Xvfb ${spec.display} 与 NeroNet Linux…`,
    );
    const child = spawnLinuxBashScript({
      transport: { kind: "native" },
      script: spec.script,
    });
    this.runningMode = "linux-native";
    this.attachChildListeners(child, "linux-native");
    this.managedChild = child;
    this.phase = "waiting_login";
    this.statusMessage = `Linux 原生托管实例启动中，等待 Xvfb (${spec.display}) 扫码登录…`;
  }

  private attachChildListeners(child: ChildProcess, source: QqRuntimeMode): void {
    const recentErrors: string[] = [];
    let alreadyRunningNotice = false;
    const recordErrorLine = (line: string) => {
      recentErrors.push(line);
      if (recentErrors.length > 8) recentErrors.shift();
      if (/已经在运行|already\s+running/i.test(line)) {
        alreadyRunningNotice = true;
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) {
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) {
            this.logs.push("info", source, trimmed);
            this.inspectLogLineForDiagnostics(trimmed, source);
            if (
              /失败|错误|NERONET_|XVFB_START_FAILED|already|已经在运行|没有找到|请先|拒绝/i.test(
                trimmed,
              )
            ) {
              recordErrorLine(trimmed);
            }
          }
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) {
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) {
            this.logs.push("warn", source, trimmed);
            this.inspectLogLineForDiagnostics(trimmed, source);
            recordErrorLine(trimmed);
          }
        }
      }
    });
    child.on("error", (err) => {
      this.lastError = err.message;
      this.logs.push("error", source, `子进程异常：${err.message}`);
    });
    child.on("exit", (code) => {
      if (this.managedChild === child) {
        this.managedChild = null;
      }
      this.logs.push("info", source, `启动脚本退出 (code=${code ?? "null"})`);
      if (this.accountMismatch?.detected) {
        return;
      }
      if (
        typeof code === "number" &&
        code !== 0 &&
        !this.disposed &&
        this.phase !== "ready" &&
        this.phase !== "stopped" &&
        this.phase !== "stopping"
      ) {
        // NeroNet start.sh exits code=1 when an existing supervisor is already active.
        // Treat that as an idempotent adopt event and keep status polling alive!
        if (alreadyRunningNotice) {
          this.lastError = null;
          this.statusMessage = "检测到 NeroNet 已在后台运行，正在自动接管状态与 OneBot 连接…";
          this.logs.push(
            "info",
            source,
            "检测到 NeroNet 已在运行，已自动切入接管模式（无需报错中断）。",
          );
          return;
        }
        const detail =
          recentErrors.length > 0
            ? recentErrors.slice(-3).join(" | ")
            : `启动脚本异常退出（退出码 ${code}），请查看下方实时日志。`;
        this.clearPollTimer();
        this.phase = "error";
        this.lastError = detail;
        this.statusMessage = `启动失败：${detail}`;
        this.qr = {
          ...this.qr,
          phase: "error",
          message: detail,
          updatedAt: Date.now(),
        };
      }
    });
  }

  private async stopManagedNeroNetSupervisor(
    mode: QqRuntimeMode,
    isolatedHomeDir: string | null,
    wslDistro: string | null,
  ): Promise<void> {
    if (this.stopSupervisorOverride) {
      await this.stopSupervisorOverride(mode, isolatedHomeDir, wslDistro);
      return;
    }
    if (mode === "linux-native") {
      if (process.platform !== "linux") return;
      try {
        await execLinuxBashScript({
          transport: { kind: "native" },
          script: buildWslStopNeroNetScript(".prismux-qq-linux"),
          timeoutMs: 15_000,
        });
      } catch (err) {
        this.logs.push(
          "warn",
          "controller",
          `优雅停止 Linux NeroNet 后台进程时出现告警：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return;
    }
    if (process.platform !== "win32") return;
    try {
      if (mode === "wsl-linux") {
        if (!wslDistro) return;
        await execWslBashScript({
          distro: wslDistro,
          script: buildWslStopNeroNetScript(),
          timeoutMs: 15_000,
        });
        return;
      }
      if (!this.neronet.isWinInstalled()) return;
      const neronetWinDir = this.neronet.getPlatformDir("win-x64");
      const stopArgs = buildWinStopNeroNetArgs({
        neronetWinDir,
        homeDirectory: mode === "win-isolated" ? isolatedHomeDir : null,
      });
      await execFileAsync("powershell.exe", stopArgs, {
        cwd: neronetWinDir,
        windowsHide: true,
        timeout: 15_000,
      });
    } catch (err) {
      this.logs.push(
        "warn",
        "controller",
        `优雅停止 NeroNet 后台进程时出现告警：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async readNeroNetLocalToken(mode: QqRuntimeMode): Promise<string | null> {
    try {
      if (mode === "wsl-linux") {
        const distro = this.runningWslDistro ?? this.settings.wslDistro.trim();
        if (!distro) return null;
        const { stdout } = await execWslBashScript({
          distro,
          script: [
            ...buildWslWorkdirGuardLines(),
            'if [ -f "${WORKDIR:?}/neronet/data/config/local-token" ]; then',
            '  cat "${WORKDIR:?}/neronet/data/config/local-token"',
            "fi",
          ].join("\n"),
          timeoutMs: 8_000,
        });
        const tok = stdout.trim();
        return tok.length > 0 ? tok : null;
      }
      const tokenPath =
        mode === "linux-native"
          ? join(
              resolveLinuxNativeWorkdirPath(".prismux-qq-linux"),
              "neronet",
              "data",
              "config",
              "local-token",
            )
          : mode === "win-isolated" && this.runningIsolatedHomeDir
            ? join(this.runningIsolatedHomeDir, "config", "local-token")
            : join(this.neronet.getPlatformDir("win-x64"), "data", "config", "local-token");
      if (!existsSync(tokenPath)) return null;
      const tok = readFileSync(tokenPath, "utf8").trim();
      return tok.length > 0 ? tok : null;
    } catch {
      return null;
    }
  }

  private async handleUnexpectedRuntimeOffline(mode: QqRuntimeMode): Promise<void> {
    if (this.disposed || this.unexpectedDownRecoveryInFlight) return;
    this.oneBotConnectedForRun = false;
    this.oneBotConnectInFlight = false;
    this.oneBotReconnectingSinceAt = 0;
    await this.closeWslOneBotTunnel();
    await this.onRuntimeOffline?.("NeroNet 状态端口连续无响应，运行实例已离线");

    const now = Date.now();
    // Bounded recovery budget: at most 2 automatic restarts per 10-minute sliding window, with cooldown.
    this.unexpectedDownRecoveryTimestamps = this.unexpectedDownRecoveryTimestamps.filter(
      (ts) => now - ts < 10 * 60_000,
    );
    const lastRecoveryAt = this.unexpectedDownRecoveryTimestamps.at(-1) ?? 0;
    const withinCooldown =
      lastRecoveryAt > 0 && now - lastRecoveryAt < this.unexpectedDownRecoveryCooldownMs;
    const canAutoRecover =
      !this.disposed &&
      this.settings.autoStartOnLaunch &&
      this.settings.licenseAccepted &&
      this.unexpectedDownRecoveryTimestamps.length < 2 &&
      !withinCooldown;

    if (canAutoRecover) {
      this.unexpectedDownRecoveryInFlight = true;
      this.unexpectedDownRecoveryTimestamps.push(now);
      const attemptNum = this.unexpectedDownRecoveryTimestamps.length;
      this.phase = "starting";
      this.lastError = null;
      this.statusMessage = `检测到 NeroNet 运行实例意外离线，正在自动重新拉起恢复（第 ${attemptNum}/2 次）…`;
      this.logs.push(
        "warn",
        "controller",
        `检测到 NeroNet 状态端口连续无响应（实例可能意外退出），正在自动重新拉起 ${mode} 实例（10 分钟内第 ${attemptNum}/2 次）…`,
      );
      try {
        if (this.startModeOverride) {
          await this.startModeOverride(mode);
        } else {
          await this.startMode(mode);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const display = `NeroNet 意外离线且自动恢复失败：${msg}`;
        this.phase = "error";
        this.lastError = display;
        this.statusMessage = display;
        this.qr = {
          ...this.qr,
          phase: "error",
          message: display,
          updatedAt: Date.now(),
        };
        this.logs.push("error", "controller", display);
      } finally {
        this.unexpectedDownRecoveryInFlight = false;
      }
      return;
    }

    const offlineMessage =
      "NeroNet 运行实例已离线（5100 状态端口连续无响应），请点击「重启实例」或「立即重连 OneBot」恢复。";
    this.phase = "error";
    this.lastError = offlineMessage;
    this.statusMessage = offlineMessage;
    this.qr = {
      ...this.qr,
      phase: "error",
      message: offlineMessage,
      updatedAt: Date.now(),
    };
    this.logs.push("error", "controller", offlineMessage);
  }

  private startStatusPolling(mode: QqRuntimeMode): void {
    this.clearPollTimer();
    let pollInFlight = false;

    const poll = async (): Promise<void> => {
      if (pollInFlight || this.isInactive()) return;
      pollInFlight = true;
      try {
        await runPollTick();
      } finally {
        pollInFlight = false;
      }
    };

    const runPollTick = async (): Promise<void> => {
      if (this.isInactive()) return;
      const probe = await this.probeStatusForMode(mode);
      if (this.isInactive()) return;
      this.neronetProbe = probe;
      const mismatchSignal = detectAccountMismatchInStatusProbe(probe);
      if (mismatchSignal) {
        this.handleAccountMismatchDetected(mode, mismatchSignal);
        return;
      }
      if (probe.ready) {
        this.consecutiveUnreachablePolls = 0;
        this.phase = "ready";
        this.lastError = null;
        this.accountMismatch = null;
        if (probe.selfId) {
          this.botUin = probe.selfId;
        }
        // Sync botUin, WebUI port, initial password presence, and ensure WSL->Win WebUI proxy is up.
        const meta = await this.syncNeroNetMetadata(mode, !this.botUin);
        if (this.isInactive()) return;
        if (meta.botUin && !this.botUin) {
          this.botUin = meta.botUin;
        }
        await this.ensureWebUiConsoleProxy(mode);
        if (this.isInactive()) return;

        const wsAlive = this.isOneBotConnected
          ? this.isOneBotConnected()
          : this.oneBotConnectedForRun;
        if (wsAlive) {
          this.oneBotReconnectingSinceAt = 0;
        } else {
          this.oneBotConnectedForRun = false;
        }

        // Yield for up to 15s while `OneBotWsBridge` is already executing its own smooth
        // forward-ws backoff reconnect so outer pollers never kill an in-flight handshake
        // and cause `socket hang up` thrashing.
        const bridgeAutoReconnecting = !wsAlive && this.isOneBotReconnecting?.() === true;
        if (bridgeAutoReconnecting) {
          if (this.oneBotReconnectingSinceAt === 0) {
            this.oneBotReconnectingSinceAt = Date.now();
          }
        } else {
          this.oneBotReconnectingSinceAt = 0;
        }
        const yieldToBridgeReconnect =
          bridgeAutoReconnecting && Date.now() - this.oneBotReconnectingSinceAt < 15_000;

        if (
          !wsAlive &&
          !yieldToBridgeReconnect &&
          !this.oneBotConnectInFlight &&
          Date.now() - this.lastOneBotConnectAttemptAt >= 4_000
        ) {
          this.oneBotConnectInFlight = true;
          this.lastOneBotConnectAttemptAt = Date.now();
          try {
            const shouldForceRebuild =
              this.oneBotConnectFailures > 0 ||
              (mode === "wsl-linux" && this.wslOneBotTunnel === null);
            const connected = await this.connectOneBotWithFallback(mode, {
              forceMetadata:
                this.oneBotConnectFailures > 0 ||
                meta.runtimeWsPort === null ||
                (meta.onebotAccessToken === undefined && !meta.localToken),
              forceRebuildTunnel: shouldForceRebuild,
              forceTransport: this.oneBotConnectFailures > 0,
            });
            this.logs.push(
              "info",
              "onebot",
              connected.isEphemeralTunnel
                ? `OneBot v11 WebSocket 已自动连接并就绪 (${connected.logicalWsUrl} via ${connected.wsUrl})。`
                : `OneBot v11 WebSocket 已自动连接并就绪 (${connected.logicalWsUrl})。`,
            );
          } catch (err) {
            this.oneBotConnectedForRun = false;
            this.oneBotConnectFailures += 1;
            this.logs.push(
              "warn",
              "onebot",
              `自动衔接 OneBot WS 失败（第 ${this.oneBotConnectFailures} 次，稍后将自动重试）：${err instanceof Error ? err.message : String(err)}`,
            );
          } finally {
            this.oneBotConnectInFlight = false;
          }
        }

        const connectedNow = this.isOneBotConnected
          ? this.isOneBotConnected()
          : this.oneBotConnectedForRun;
        this.statusMessage = this.botUin
          ? connectedNow
            ? `已就绪 · 机器人 QQ ${this.botUin} 在线（OneBot WS 已连接）`
            : `NeroNet 已就绪 · 机器人 QQ ${this.botUin}（OneBot WS 自动重连中…）`
          : connectedNow
            ? "已就绪 · OneBot v11 已连接运行中"
            : "NeroNet 已就绪 · OneBot v11 自动重连中…";
        this.qr = {
          phase: "online",
          mode,
          imageDataUrl: null,
          message: this.statusMessage,
          updatedAt: Date.now(),
          expiresAt: null,
          targetPid: this.isolatedQqChild?.pid ?? this.settings.winLocalBotPid,
          hintAutoLogin: isLinuxHeadlessMode(mode),
        };
        if (
          mode === "win-isolated" &&
          this.settings.winIsolatedAutoHideOnReady &&
          !this.isolatedWindowHidden &&
          this.isolatedQqChild?.pid
        ) {
          this.isolatedWindowHidden = await hideWindowsQqWindow(this.isolatedQqChild.pid);
          if (this.isolatedWindowHidden) {
            this.logs.push("info", "win-isolated", "登录成功，已自动将隔离 QQ 窗口最小化至后台。");
          }
        }
      } else if (probe.waitingForLogin) {
        this.consecutiveUnreachablePolls = 0;
        this.phase = "waiting_login";
        this.statusMessage = "等待扫码登录机器人 QQ…";
      } else if (probe.reachable) {
        this.consecutiveUnreachablePolls = 0;
        this.phase = "starting";
        this.statusMessage = probe.reason ? `初始化中：${probe.reason}` : `状态：${probe.state}`;
      } else {
        this.consecutiveUnreachablePolls += 1;
        if (
          (this.phase === "ready" || this.phase === "waiting_login") &&
          this.consecutiveUnreachablePolls >= 2
        ) {
          await this.handleUnexpectedRuntimeOffline(mode);
          return;
        }
      }

      // Automatically sync virtual screen / isolated QR window while waiting for login so the
      // login画面 appears smoothly after startup without requiring manual refresh clicks.
      if (
        !probe.ready &&
        (mode === "wsl-linux" || mode === "linux-native" || mode === "win-isolated") &&
        (this.phase === "waiting_login" || this.phase === "starting") &&
        !this.autoQrCaptureInFlight
      ) {
        const now = Date.now();
        const intervalMs = this.qr.imageDataUrl ? 8_000 : 3_500;
        if (now - this.lastAutoQrCaptureAt >= intervalMs) {
          this.lastAutoQrCaptureAt = now;
          this.autoQrCaptureInFlight = true;
          void this.refreshQrCapture()
            .catch(() => undefined)
            .finally(() => {
              this.autoQrCaptureInFlight = false;
            });
        }
      }
    };

    void poll();
    this.pollTimer = setInterval(() => {
      void poll();
    }, this.statusPollIntervalMs);
    if (typeof this.pollTimer.unref === "function") {
      this.pollTimer.unref();
    }
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private terminateChild(child: ChildProcess, label: string): void {
    try {
      if (!child.killed) {
        child.kill("SIGTERM");
      }
    } catch (err) {
      this.logs.push(
        "warn",
        label,
        `终止子进程时出现告警：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private loadPersistedSettings(): QqModeRuntimeSettings {
    const platformDefaultMode: QqRuntimeMode =
      process.platform === "win32" ? DEFAULT_QQ_MODE_SETTINGS.activeMode : "external-onebot";
    const defaultSettings: QqModeRuntimeSettings = {
      ...DEFAULT_QQ_MODE_SETTINGS,
      activeMode: platformDefaultMode,
    };
    try {
      if (!existsSync(this.settingsFilePath)) {
        return defaultSettings;
      }
      const parsed: unknown = JSON.parse(readFileSync(this.settingsFilePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        backupCorruptConfigFileSync(this.settingsFilePath);
        return defaultSettings;
      }
      const raw = parsed as Record<string, unknown>;
      const validPort = (v: unknown, fallback: number): number =>
        typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535 ? v : fallback;
      const validNullablePid = (v: unknown, fallback: number | null): number | null =>
        v === null ? null : typeof v === "number" && Number.isInteger(v) && v > 0 ? v : fallback;
      return {
        activeMode:
          raw["activeMode"] === "win-local" ||
          raw["activeMode"] === "win-isolated" ||
          raw["activeMode"] === "wsl-linux" ||
          raw["activeMode"] === "linux-native" ||
          raw["activeMode"] === "external-onebot"
            ? raw["activeMode"]
            : platformDefaultMode,
        winLocalBotPid: validNullablePid(
          raw["winLocalBotPid"],
          DEFAULT_QQ_MODE_SETTINGS.winLocalBotPid,
        ),
        winLocalAdminPid: validNullablePid(
          raw["winLocalAdminPid"],
          DEFAULT_QQ_MODE_SETTINGS.winLocalAdminPid,
        ),
        winLocalStatusPort: validPort(
          raw["winLocalStatusPort"],
          DEFAULT_QQ_MODE_SETTINGS.winLocalStatusPort,
        ),
        winLocalWsPort: validPort(raw["winLocalWsPort"], DEFAULT_QQ_MODE_SETTINGS.winLocalWsPort),
        winIsolatedQqPath:
          typeof raw["winIsolatedQqPath"] === "string"
            ? raw["winIsolatedQqPath"]
            : DEFAULT_QQ_MODE_SETTINGS.winIsolatedQqPath,
        winIsolatedStatusPort: validPort(
          raw["winIsolatedStatusPort"],
          DEFAULT_QQ_MODE_SETTINGS.winIsolatedStatusPort,
        ),
        winIsolatedWsPort: validPort(
          raw["winIsolatedWsPort"],
          DEFAULT_QQ_MODE_SETTINGS.winIsolatedWsPort,
        ),
        winIsolatedHttpPort: validPort(
          raw["winIsolatedHttpPort"],
          DEFAULT_QQ_MODE_SETTINGS.winIsolatedHttpPort,
        ),
        winIsolatedWebUiPort: validPort(
          raw["winIsolatedWebUiPort"],
          DEFAULT_QQ_MODE_SETTINGS.winIsolatedWebUiPort,
        ),
        winIsolatedAutoHideOnReady:
          typeof raw["winIsolatedAutoHideOnReady"] === "boolean"
            ? raw["winIsolatedAutoHideOnReady"]
            : DEFAULT_QQ_MODE_SETTINGS.winIsolatedAutoHideOnReady,
        wslDistro:
          typeof raw["wslDistro"] === "string"
            ? raw["wslDistro"]
            : DEFAULT_QQ_MODE_SETTINGS.wslDistro,
        wslDisplay:
          typeof raw["wslDisplay"] === "string"
            ? raw["wslDisplay"]
            : DEFAULT_QQ_MODE_SETTINGS.wslDisplay,
        wslStatusPort: validPort(raw["wslStatusPort"], DEFAULT_QQ_MODE_SETTINGS.wslStatusPort),
        wslWsPort: validPort(raw["wslWsPort"], DEFAULT_QQ_MODE_SETTINGS.wslWsPort),
        wslHttpPort: validPort(raw["wslHttpPort"], DEFAULT_QQ_MODE_SETTINGS.wslHttpPort),
        autoStartOnLaunch:
          typeof raw["autoStartOnLaunch"] === "boolean"
            ? raw["autoStartOnLaunch"]
            : DEFAULT_QQ_MODE_SETTINGS.autoStartOnLaunch,
        autoStopOnHostExit:
          typeof raw["autoStopOnHostExit"] === "boolean"
            ? raw["autoStopOnHostExit"]
            : DEFAULT_QQ_MODE_SETTINGS.autoStopOnHostExit,
        licenseAccepted:
          typeof raw["licenseAccepted"] === "boolean"
            ? raw["licenseAccepted"]
            : DEFAULT_QQ_MODE_SETTINGS.licenseAccepted,
        licenseAcceptedAt:
          raw["licenseAcceptedAt"] === null ||
          (typeof raw["licenseAcceptedAt"] === "number" &&
            Number.isFinite(raw["licenseAcceptedAt"]))
            ? raw["licenseAcceptedAt"]
            : DEFAULT_QQ_MODE_SETTINGS.licenseAcceptedAt,
        licenseAcceptedVersion:
          raw["licenseAcceptedVersion"] === null ||
          typeof raw["licenseAcceptedVersion"] === "string"
            ? raw["licenseAcceptedVersion"]
            : DEFAULT_QQ_MODE_SETTINGS.licenseAcceptedVersion,
      };
    } catch {
      backupCorruptConfigFileSync(this.settingsFilePath);
      return { ...DEFAULT_QQ_MODE_SETTINGS };
    }
  }

  private persistSettings(): void {
    try {
      writeFileAtomicSync(this.settingsFilePath, `${JSON.stringify(this.settings, null, 2)}\n`);
    } catch (err) {
      this.logs.push(
        "warn",
        "settings",
        `写入模式配置失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async syncBundledPackBestEffort(
    mode: QqRuntimeMode,
    wslDistroOverride?: string,
  ): Promise<void> {
    try {
      const result = await deployNeroNetPackToRuntime({
        mode,
        pluginDataDir: this.pluginDataDir,
        runtimeDataDir: this.runtimeDataDir,
        neronetWinDir: this.neronet.getPlatformDir("win-x64"),
        isolatedDataDir:
          mode === "win-isolated"
            ? (this.resolveEffectiveDataDir("win-isolated") ?? undefined)
            : undefined,
        wslDistro:
          mode === "wsl-linux"
            ? wslDistroOverride?.trim() || this.runningWslDistro || this.settings.wslDistro.trim()
            : undefined,
      });
      this.logs.push("info", "neronet-pack", result.message);
    } catch (err) {
      this.logs.push(
        "warn",
        "neronet-pack",
        `离线装配内置 NeroNet 插件包跳过：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async cleanupLegacyArtifactsBestEffort(
    mode: QqRuntimeMode,
    wslDistroOverride?: string,
  ): Promise<void> {
    try {
      const cleanup = await cleanupLegacyNeroNetResources({
        mode,
        pluginDataDir: this.pluginDataDir,
        runtimeDataDir: this.runtimeDataDir,
        neronetWinDir: this.neronet.getPlatformDir("win-x64"),
        isolatedDataDir:
          mode === "win-isolated"
            ? (this.resolveEffectiveDataDir("win-isolated") ?? undefined)
            : undefined,
        wslDistro:
          mode === "wsl-linux"
            ? wslDistroOverride?.trim() || this.runningWslDistro || this.settings.wslDistro.trim()
            : undefined,
        neronetManager: this.neronet,
      });
      if (cleanup.removedCount > 0) {
        this.logs.push("info", "cleanup", cleanup.message);
      }
    } catch {
      // Best-effort cleanup never blocks startup or installation
    }
  }

  private isInactive(): boolean {
    return this.disposed || this.phase === "stopped" || this.phase === "stopping";
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error("QqRuntimeController has been disposed.");
    }
  }
}
