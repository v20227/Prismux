export type QqRuntimeMode =
  | "win-local"
  | "win-isolated"
  | "wsl-linux"
  | "linux-native"
  | "external-onebot";

export type QqLifecyclePhase =
  | "stopped"
  | "installing"
  | "starting"
  | "waiting_login"
  | "ready"
  | "stopping"
  | "error";

export type QqQrPhase =
  | "idle"
  | "preparing"
  | "qr_ready"
  | "waiting_confirm"
  | "online"
  | "expired"
  | "unavailable"
  | "error";

export interface NeroNetAttributionInfo {
  readonly projectName: string;
  readonly repositoryUrl: string;
  readonly licenseName: string;
  readonly licenseUrl: string;
  readonly eulaUrl: string;
  readonly requiredNotice: string;
  readonly recommendedVersion: string;
  readonly nonCommercialSummary: string;
  readonly riskNotice: string;
}

export const NERONET_VERSION = "2.1.1" as const;

export const NERONET_ATTRIBUTION: NeroNetAttributionInfo = {
  projectName: "RinkaSK/NeroNet",
  repositoryUrl: "https://github.com/RinkaSK/NeroNet",
  licenseName: "PolyForm Noncommercial License 1.0.0",
  licenseUrl: "https://github.com/RinkaSK/NeroNet/blob/main/LICENSE",
  eulaUrl: "https://github.com/RinkaSK/NeroNet/blob/main/EULA.md",
  requiredNotice: "Required Notice: Copyright 2026 NeroNet 项目组",
  recommendedVersion: NERONET_VERSION,
  nonCommercialSummary:
    "NeroNet 仅按需下载至插件隔离目录运行，不包含在 Prismux MIT 主源码或桌面安装包内。依据 PolyForm Noncommercial License 1.0.0，仅限个人、学习、研究与非商业用途使用。",
  riskNotice:
    "NeroNet 与腾讯无任何关联；以非官方方式接入 QQ 可能违反服务条款并存在账号受限风险，建议使用专用小号并自行评估承担风险。",
};

export type NeroNetAssetPlatform = "win-x64" | "linux-x64" | "linux-x64-with-node";

export interface NeroNetReleaseAssetSpec {
  readonly platform: NeroNetAssetPlatform;
  readonly version: string;
  readonly fileName: string;
  readonly downloadUrl: string;
  readonly checksumsUrl: string;
}

export const NERONET_RELEASE_ASSETS: Readonly<
  Record<NeroNetAssetPlatform, NeroNetReleaseAssetSpec>
> = {
  "win-x64": {
    platform: "win-x64",
    version: NERONET_VERSION,
    fileName: `NeroNet-${NERONET_VERSION}-win-x64-with-node.zip`,
    downloadUrl: `https://github.com/RinkaSK/NeroNet/releases/download/v${NERONET_VERSION}/NeroNet-${NERONET_VERSION}-win-x64-with-node.zip`,
    checksumsUrl: `https://github.com/RinkaSK/NeroNet/releases/download/v${NERONET_VERSION}/SHA256SUMS.txt`,
  },
  "linux-x64": {
    platform: "linux-x64",
    version: NERONET_VERSION,
    fileName: `NeroNet-${NERONET_VERSION}-linux-x64.tar.gz`,
    downloadUrl: `https://github.com/RinkaSK/NeroNet/releases/download/v${NERONET_VERSION}/NeroNet-${NERONET_VERSION}-linux-x64.tar.gz`,
    checksumsUrl: `https://github.com/RinkaSK/NeroNet/releases/download/v${NERONET_VERSION}/SHA256SUMS.txt`,
  },
  "linux-x64-with-node": {
    platform: "linux-x64-with-node",
    version: NERONET_VERSION,
    fileName: `NeroNet-${NERONET_VERSION}-linux-x64-with-node.tar.gz`,
    downloadUrl: `https://github.com/RinkaSK/NeroNet/releases/download/v${NERONET_VERSION}/NeroNet-${NERONET_VERSION}-linux-x64-with-node.tar.gz`,
    checksumsUrl: `https://github.com/RinkaSK/NeroNet/releases/download/v${NERONET_VERSION}/SHA256SUMS.txt`,
  },
};

export interface QqProcessInfo {
  readonly pid: number;
  readonly name: string;
  readonly windowTitle: string;
  readonly executablePath: string;
  readonly memoryMb: number;
}

export interface WslDistroInfo {
  readonly name: string;
  readonly state: string;
  readonly version: number;
  readonly isDefault: boolean;
}

export interface WslDependencyReport {
  readonly distro: string;
  readonly hasNode24: boolean;
  readonly nodeVersion: string | null;
  readonly hasXvfb: boolean;
  readonly hasLinuxQq: boolean;
  readonly hasCaptureTool: boolean;
  readonly hasNeroNet: boolean;
  readonly linuxQqMissingLibs?: readonly string[];
}

export interface QqModeAvailability {
  readonly mode: QqRuntimeMode;
  readonly available: boolean;
  readonly readiness: "ready" | "needs_setup" | "unavailable";
  readonly summary: string;
  readonly blockers: readonly string[];
}

export interface QqEnvironmentReport {
  readonly platform: string;
  readonly checkedAt: number;
  readonly nodeVersion: string;
  readonly windowsQqExecutable: string | null;
  readonly runningQqProcesses: readonly QqProcessInfo[];
  readonly neronetWinInstalled: boolean;
  readonly neronetWinDir: string;
  readonly wslAvailable: boolean;
  readonly wslDistros: readonly WslDistroInfo[];
  readonly selectedWslReport: WslDependencyReport | null;
  readonly linuxNativeReport?: WslDependencyReport | null;
  readonly modes: Readonly<Record<QqRuntimeMode, QqModeAvailability>>;
}

export interface QqVirtualScreenBounds {
  readonly fullWidth: number;
  readonly fullHeight: number;
  readonly cropLeft: number;
  readonly cropTop: number;
  readonly width: number;
  readonly height: number;
  readonly trimmed: boolean;
}

export interface QqQrSessionSnapshot {
  readonly phase: QqQrPhase;
  readonly mode: QqRuntimeMode;
  readonly imageDataUrl: string | null;
  readonly message: string;
  readonly updatedAt: number;
  readonly expiresAt: number | null;
  readonly targetPid: number | null;
  readonly hintAutoLogin: boolean;
  readonly screenBounds?: QqVirtualScreenBounds | null;
  readonly interactive?: boolean;
}

export interface NeroNetStatusProbe {
  readonly reachable: boolean;
  readonly ready: boolean;
  readonly waitingForLogin: boolean;
  readonly state: string;
  readonly reason: string | null;
  readonly selfId: string | null;
  readonly rawStatusCode: number | null;
  readonly startupRejected?: boolean;
  readonly errorCode?: string | null;
  readonly detectedUin?: string | null;
  readonly boundUin?: string | null;
  readonly rawMessage?: string | null;
}

export interface QqAccountMismatchInfo {
  readonly detected: boolean;
  readonly boundUin?: string | null;
  readonly detectedUin?: string | null;
  readonly dataDir?: string | null;
  readonly mode?: string | null;
  readonly message: string;
  readonly detectedAt: string;
}

export interface QqPortReassignmentInfo {
  readonly name: string;
  readonly originalPort: number;
  readonly assignedPort: number;
  readonly foreignProcess?: string | null;
}

export interface QqEffectiveRuntimeDiagnostics {
  readonly activeMode: string;
  readonly runningMode?: string | null;
  readonly effectiveDataDir?: string | null;
  readonly boundUin?: string | null;
  readonly wslDistro?: string | null;
  readonly effectiveDisplay?: string | null;
  readonly portReassignments?: readonly QqPortReassignmentInfo[];
}

export interface NeroNetInstallProgress {
  readonly active: boolean;
  readonly platform: NeroNetAssetPlatform | null;
  readonly phase: "idle" | "downloading" | "verifying" | "extracting" | "done" | "error";
  readonly percent: number;
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly message: string;
  readonly error?: string;
}

export interface QqModeRuntimeSettings {
  readonly activeMode: QqRuntimeMode;
  /** Mode 1 (win-local) process selection */
  readonly winLocalBotPid: number | null;
  readonly winLocalAdminPid: number | null;
  readonly winLocalStatusPort: number;
  readonly winLocalWsPort: number;
  /** Mode 2 (win-isolated, no WSL) sandbox settings */
  readonly winIsolatedQqPath: string;
  readonly winIsolatedStatusPort: number;
  readonly winIsolatedWsPort: number;
  readonly winIsolatedHttpPort: number;
  readonly winIsolatedWebUiPort: number;
  readonly winIsolatedAutoHideOnReady: boolean;
  /** Mode 3 (wsl-linux) settings */
  readonly wslDistro: string;
  readonly wslDisplay: string;
  readonly wslStatusPort: number;
  readonly wslWsPort: number;
  readonly wslHttpPort: number;
  /** Lifecycle automation */
  readonly autoStartOnLaunch: boolean;
  readonly autoStopOnHostExit: boolean;
  /** Compliance */
  readonly licenseAccepted: boolean;
  readonly licenseAcceptedAt: number | null;
  readonly licenseAcceptedVersion: string | null;
}

export const DEFAULT_QQ_MODE_SETTINGS: QqModeRuntimeSettings = {
  activeMode: "win-local",
  winLocalBotPid: null,
  winLocalAdminPid: null,
  winLocalStatusPort: 5100,
  winLocalWsPort: 3001,
  winIsolatedQqPath: "",
  winIsolatedStatusPort: 5100,
  winIsolatedWsPort: 3011,
  winIsolatedHttpPort: 3010,
  winIsolatedWebUiPort: 5109,
  winIsolatedAutoHideOnReady: true,
  wslDistro: "",
  wslDisplay: ":99",
  wslStatusPort: 5100,
  wslWsPort: 3021,
  wslHttpPort: 3020,
  autoStartOnLaunch: true,
  autoStopOnHostExit: true,
  licenseAccepted: false,
  licenseAcceptedAt: null,
  licenseAcceptedVersion: null,
};

export interface QqLogEntry {
  readonly id: number;
  readonly timestamp: number;
  readonly level: "info" | "warn" | "error";
  readonly source: string;
  readonly message: string;
}

export interface QqWebUiConsoleInfo {
  readonly available: boolean;
  readonly localUrl: string | null;
  readonly upstreamUrl: string | null;
  readonly viaWslTunnel: boolean;
  readonly usernameHint: string;
  readonly hasInitialPassword: boolean;
  readonly passwordChanged: boolean;
  readonly passwordFilePath: string | null;
}

export interface QqWebUiConsoleCredentials extends QqWebUiConsoleInfo {
  readonly initialPassword: string | null;
  readonly botUin: string | null;
}

export interface QqControllerSnapshot {
  readonly phase: QqLifecyclePhase;
  readonly activeMode: QqRuntimeMode;
  readonly statusMessage: string;
  readonly lastError: string | null;
  readonly managedPid: number | null;
  readonly isolatedQqPid: number | null;
  readonly botUin: string | null;
  readonly neronetProbe: NeroNetStatusProbe | null;
  readonly installProgress: NeroNetInstallProgress;
  readonly qr: QqQrSessionSnapshot;
  readonly settings: QqModeRuntimeSettings;
  readonly attribution: NeroNetAttributionInfo;
  readonly runtimeInstalled: {
    readonly winX64: boolean;
    readonly linuxX64Cached: boolean;
  };
  readonly lastProvisionManualHint?: string | null;
  readonly webUiConsole?: QqWebUiConsoleInfo | null;
  readonly accountMismatch?: QqAccountMismatchInfo | null;
  readonly effectiveRuntimeDiagnostics?: QqEffectiveRuntimeDiagnostics | null;
}
