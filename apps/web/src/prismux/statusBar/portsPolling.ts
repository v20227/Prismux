import type { DaemonSystemPortEntryDto } from "../daemonClient";
import { formatLastRefreshedTime } from "./statusBarUsage";

/** Non-blocking cold-start yield before automatic startup port scan so boot & splash stay silky smooth. */
export const PORTS_STARTUP_DELAY_MS = 1_200;
/** Active real-time tracking cadence while the Ports popover is open and window is visible. */
export const PORTS_ACTIVE_POLL_INTERVAL_MS = 5_000;
/** Low-power background cadence while the Ports popover is closed and window is visible. */
export const PORTS_IDLE_POLL_INTERVAL_MS = 30_000;
/** Backward-compatible alias for the idle background poll interval (30s). */
export const PORTS_POLL_INTERVAL_MS = PORTS_IDLE_POLL_INTERVAL_MS;
/** Opening the Ports popover triggers an immediate refresh only if last scan is at least this old. */
export const PORTS_POPOVER_STALE_MS = 5_000;
/** Returning from hidden/occluded triggers an automatic catch-up scan if last scan is at least this old. */
export const PORTS_RESUME_STALE_MS = 30_000;
export const PORTS_FAILURE_CLEAR_THRESHOLD = 2;

export type PortsScanTrigger = "startup" | "popover" | "interval" | "resume" | "manual" | "kill";

export type PortsStatusLocale = "zh" | "en";

/* oxlint-disable prismux/no-untranslated-copy -- locale-switched bilingual (zh/en) Prismux status-bar ports copy */
export const PORTS_REFRESH_POLICY_COPY: Readonly<Record<PortsStatusLocale, string>> = Object.freeze(
  {
    zh: "启动自动扫 · 展开浮层 5s 实时 · 后台 30s 节能（最小化暂停）",
    en: "Auto-scan on launch · 5s live when open · 30s idle (paused when hidden)",
  },
);

export interface PortsScanState {
  readonly ports: readonly DaemonSystemPortEntryDto[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly failureStreak: number;
  readonly lastScannedAt: number | null;
  readonly lastTrigger: PortsScanTrigger | null;
  readonly activeIntervalMs: number;
}

export const INITIAL_PORTS_SCAN_STATE: PortsScanState = Object.freeze({
  ports: [],
  loading: false,
  error: null,
  failureStreak: 0,
  lastScannedAt: null,
  lastTrigger: null,
  activeIntervalMs: PORTS_IDLE_POLL_INTERVAL_MS,
});

export function resolvePortsLocale(languageSetting?: string | null): PortsStatusLocale {
  if (typeof languageSetting === "string") {
    const normalized = languageSetting.trim().toLowerCase();
    if (normalized === "en" || normalized.startsWith("en-")) {
      return "en";
    }
  }
  return "zh";
}

export function formatPortsLastUpdated(
  state: Pick<PortsScanState, "loading" | "lastScannedAt">,
  locale: PortsStatusLocale = "zh",
  now = Date.now(),
): string {
  if (state.loading) {
    return locale === "en" ? "Scanning…" : "正在扫描…";
  }
  const formatted = formatLastRefreshedTime(state.lastScannedAt, now);
  if (formatted) {
    return locale === "en" ? `Updated ${formatted}` : `最近更新 ${formatted}`;
  }
  return locale === "en" ? "Awaiting first scan" : "等待首次扫描";
}

export function formatPortsTriggerLabel(
  trigger: PortsScanTrigger | null | undefined,
  locale: PortsStatusLocale = "zh",
): string | null {
  if (!trigger) return null;
  if (locale === "en") {
    switch (trigger) {
      case "startup":
        return "Launch";
      case "popover":
        return "Popover";
      case "interval":
        return "Scheduled";
      case "resume":
        return "Resume";
      case "manual":
        return "Manual";
      case "kill":
        return "Kill";
    }
  }
  switch (trigger) {
    case "startup":
      return "启动自扫";
    case "popover":
      return "展开浮层";
    case "interval":
      return "定时同步";
    case "resume":
      return "恢复前台";
    case "manual":
      return "手动扫描";
    case "kill":
      return "终止进程";
  }
}

export function formatPortsCadenceLabel(
  activeIntervalMs: number,
  locale: PortsStatusLocale = "zh",
): string {
  if (!Number.isFinite(activeIntervalMs) || activeIntervalMs <= 0) {
    return locale === "en" ? "Paused" : "已暂停";
  }
  const seconds = Math.max(1, Math.round(activeIntervalMs / 1_000));
  if (activeIntervalMs <= PORTS_ACTIVE_POLL_INTERVAL_MS) {
    return locale === "en" ? `${seconds}s live` : `${seconds}s 实时`;
  }
  return locale === "en" ? `${seconds}s idle` : `${seconds}s 节能`;
}
/* oxlint-enable prismux/no-untranslated-copy */

export function applyPortsScanSuccess(
  prev: PortsScanState,
  ports: readonly DaemonSystemPortEntryDto[],
  now = Date.now(),
  trigger?: PortsScanTrigger | null,
  activeIntervalMs?: number,
): PortsScanState {
  return {
    ports: [...ports],
    loading: false,
    error: null,
    failureStreak: 0,
    lastScannedAt: now,
    lastTrigger: trigger !== undefined ? trigger : prev.lastTrigger,
    activeIntervalMs: activeIntervalMs ?? prev.activeIntervalMs,
  };
}

/**
 * Consecutive failure debounce:
 * - Failure #1 preserves the previous `ports` snapshot to avoid UI flicker on transient errors.
 * - Failure #2+ clears `ports` so stale entries do not linger indefinitely.
 */
export function applyPortsScanFailure(
  prev: PortsScanState,
  errorMessage: string,
  threshold = PORTS_FAILURE_CLEAR_THRESHOLD,
  activeIntervalMs?: number,
): PortsScanState {
  const failureStreak = prev.failureStreak + 1;
  return {
    ports: failureStreak >= threshold ? [] : prev.ports,
    loading: false,
    error: errorMessage,
    failureStreak,
    lastScannedAt: prev.lastScannedAt,
    lastTrigger: prev.lastTrigger,
    activeIntervalMs: activeIntervalMs ?? prev.activeIntervalMs,
  };
}

export interface PortsPollingControllerOptions {
  readonly fetcher: (workspace?: string) => Promise<readonly DaemonSystemPortEntryDto[]>;
  readonly getWorkspace?: () => string | undefined;
  readonly isPaused: () => boolean;
  readonly onStateChange: (state: PortsScanState) => void;
  /** Idle background polling interval when popover is closed (default: 30_000ms). */
  readonly intervalMs?: number;
  /** Active real-time polling interval when popover is open & visible (default: 5_000ms). */
  readonly activeIntervalMs?: number;
  /** Non-blocking cold-start yield before automatic startup scan (default: 1_200ms). */
  readonly startupDelayMs?: number;
  /** Minimum staleness before opening popover triggers an immediate scan (default: 5_000ms). */
  readonly popoverStaleMs?: number;
  /** Minimum staleness before resuming from hidden/occluded triggers catch-up scan (default: 30_000ms). */
  readonly resumeStaleMs?: number;
  readonly failureClearThreshold?: number;
  readonly now?: () => number;
}

export interface PortsPollingController {
  start(): void;
  stop(): void;
  setPaused(paused: boolean): void;
  setPopoverOpen(open: boolean, workspaceOverride?: string): void;
  refreshNow(workspaceOverride?: string, trigger?: PortsScanTrigger): Promise<void>;
  getState(): PortsScanState;
}

export function createPortsPollingController(
  options: PortsPollingControllerOptions,
): PortsPollingController {
  const idleIntervalMs = Math.max(1_000, options.intervalMs ?? PORTS_IDLE_POLL_INTERVAL_MS);
  const activeIntervalMs = Math.max(
    1_000,
    options.activeIntervalMs ?? PORTS_ACTIVE_POLL_INTERVAL_MS,
  );
  const startupDelayMs = Math.max(0, options.startupDelayMs ?? PORTS_STARTUP_DELAY_MS);
  const popoverStaleMs = Math.max(0, options.popoverStaleMs ?? PORTS_POPOVER_STALE_MS);
  const resumeStaleMs = Math.max(0, options.resumeStaleMs ?? PORTS_RESUME_STALE_MS);
  const failureThreshold = options.failureClearThreshold ?? PORTS_FAILURE_CLEAR_THRESHOLD;
  const nowFn = options.now ?? (() => Date.now());

  let started = false;
  let paused = options.isPaused();
  let popoverOpen = false;
  let startupDone = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inflight: Promise<void> | null = null;
  /**
   * Generation guard modeled after Orca `ports/WorkspacePortScanner.tsx`:
   * Incremented on stop or pause-resume transitions so a stale in-flight scan
   * from an earlier lifecycle generation can never overwrite fresher state.
   */
  let generation = 0;

  const resolveTargetIntervalMs = () => (popoverOpen ? activeIntervalMs : idleIntervalMs);
  const resolveReportedIntervalMs = () => (paused ? 0 : resolveTargetIntervalMs());

  let state: PortsScanState = {
    ...INITIAL_PORTS_SCAN_STATE,
    activeIntervalMs: resolveReportedIntervalMs(),
  };

  const commit = (next: PortsScanState) => {
    state = next;
    options.onStateChange(state);
  };

  const syncReportedInterval = () => {
    const nextInterval = resolveReportedIntervalMs();
    if (state.activeIntervalMs !== nextInterval) {
      commit({ ...state, activeIntervalMs: nextInterval });
    }
  };

  const clearStartupTimer = () => {
    if (startupTimer !== null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
  };

  const clearPollTimer = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const clearAllTimers = () => {
    clearStartupTimer();
    clearPollTimer();
  };

  const portsListEquals = (
    prev: readonly DaemonSystemPortEntryDto[],
    next: readonly DaemonSystemPortEntryDto[],
  ): boolean => {
    if (prev.length !== next.length) return false;
    for (let i = 0; i < prev.length; i += 1) {
      const a = prev[i]!;
      const b = next[i]!;
      if (
        a.port !== b.port ||
        a.pid !== b.pid ||
        a.processName !== b.processName ||
        a.scope !== b.scope ||
        a.protected !== b.protected ||
        a.bindHost !== b.bindHost ||
        a.connectHost !== b.connectHost ||
        a.cwd !== b.cwd
      ) {
        return false;
      }
    }
    return true;
  };

  const runScan = async (trigger: PortsScanTrigger, workspaceOverride?: string): Promise<void> => {
    if (inflight) return inflight;

    const scanGeneration = generation;
    const isSilentBackgroundRefresh =
      trigger === "interval" && !popoverOpen && state.lastScannedAt !== null;
    const task = (async () => {
      if (!isSilentBackgroundRefresh) {
        commit({
          ...state,
          loading: true,
          activeIntervalMs: resolveReportedIntervalMs(),
        });
      }
      try {
        const workspace = workspaceOverride ?? options.getWorkspace?.();
        const ports = await options.fetcher(workspace);
        if (scanGeneration !== generation) {
          return;
        }
        if (
          !started &&
          workspaceOverride === undefined &&
          trigger !== "manual" &&
          trigger !== "kill"
        ) {
          return;
        }
        const nextInterval = resolveReportedIntervalMs();
        const nextState = applyPortsScanSuccess(state, ports, nowFn(), trigger, nextInterval);
        // When background-polling while closed and nothing changed, update internal timestamps
        // without notifying React consumers (zero periodic StatusBar re-renders).
        if (
          isSilentBackgroundRefresh &&
          state.error === null &&
          state.failureStreak === 0 &&
          state.activeIntervalMs === nextInterval &&
          portsListEquals(state.ports, ports)
        ) {
          state = nextState;
          return;
        }
        // Reachable empty scan clears immediately (streak resets to 0), matching Orca.
        commit(nextState);
      } catch (err) {
        if (scanGeneration !== generation) {
          return;
        }
        if (
          !started &&
          workspaceOverride === undefined &&
          trigger !== "manual" &&
          trigger !== "kill"
        ) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        commit(
          applyPortsScanFailure(state, message, failureThreshold, resolveReportedIntervalMs()),
        );
      }
    })().finally(() => {
      if (inflight === task) {
        inflight = null;
      }
    });

    inflight = task;
    return task;
  };

  const ensurePollTimer = () => {
    clearPollTimer();
    if (!started || paused) return;
    const cadence = resolveTargetIntervalMs();
    pollTimer = setInterval(() => {
      if (!started || paused || options.isPaused()) return;
      void runScan("interval");
    }, cadence);
  };

  const scheduleStartupScan = () => {
    clearStartupTimer();
    if (!started || paused || startupDone) return;

    const executeStartup = () => {
      startupTimer = null;
      if (!started || paused || options.isPaused() || startupDone) return;
      startupDone = true;
      void runScan("startup");
      ensurePollTimer();
    };

    if (startupDelayMs <= 0) {
      executeStartup();
      return;
    }

    startupTimer = setTimeout(executeStartup, startupDelayMs);
  };

  return {
    start() {
      if (started) return;
      started = true;
      generation += 1;
      paused = options.isPaused();
      syncReportedInterval();

      if (paused) {
        clearAllTimers();
        return;
      }

      if (popoverOpen) {
        startupDone = true;
        clearStartupTimer();
        const isStale =
          state.lastScannedAt === null || nowFn() - state.lastScannedAt >= popoverStaleMs;
        if (isStale) {
          void runScan("popover");
        }
        ensurePollTimer();
        return;
      }

      if (!startupDone) {
        scheduleStartupScan();
      } else {
        ensurePollTimer();
      }
    },

    stop() {
      started = false;
      generation += 1;
      inflight = null;
      clearAllTimers();
      if (state.loading) {
        commit({ ...state, loading: false });
      }
    },

    setPaused(nextPaused: boolean) {
      if (paused === nextPaused) return;
      paused = nextPaused;
      if (paused) {
        generation += 1;
        inflight = null;
        clearAllTimers();
        if (state.loading || state.activeIntervalMs !== 0) {
          commit({ ...state, loading: false, activeIntervalMs: 0 });
        }
        return;
      }

      syncReportedInterval();
      if (!started) return;

      generation += 1;
      if (state.lastScannedAt === null) {
        const trigger: PortsScanTrigger = popoverOpen
          ? "popover"
          : !startupDone
            ? "startup"
            : "resume";
        startupDone = true;
        clearStartupTimer();
        void runScan(trigger);
        ensurePollTimer();
        return;
      }

      const staleThreshold = popoverOpen ? popoverStaleMs : resumeStaleMs;
      const elapsed = nowFn() - state.lastScannedAt;
      if (elapsed >= staleThreshold) {
        void runScan("resume");
      }
      ensurePollTimer();
    },

    setPopoverOpen(nextOpen: boolean, workspaceOverride?: string) {
      if (popoverOpen === nextOpen) return;
      popoverOpen = nextOpen;
      syncReportedInterval();

      if (!started || paused) {
        if (nextOpen) {
          clearStartupTimer();
        }
        return;
      }

      if (nextOpen) {
        clearStartupTimer();
        startupDone = true;
        const isStale =
          state.lastScannedAt === null || nowFn() - state.lastScannedAt >= popoverStaleMs;
        if (isStale) {
          void runScan("popover", workspaceOverride);
        }
        ensurePollTimer();
      } else {
        ensurePollTimer();
      }
    },

    refreshNow(workspaceOverride?: string, trigger: PortsScanTrigger = "manual") {
      clearStartupTimer();
      startupDone = true;
      const task = runScan(trigger, workspaceOverride);
      if (started && !paused) {
        ensurePollTimer();
      }
      return task;
    },

    getState() {
      return state;
    },
  };
}

export function normalizePathForPortMatch(rawPath: string | null | undefined): string | null {
  if (!rawPath || typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const slashed = trimmed.replaceAll("\\", "/").replace(/\/+$/, "");
  // Windows drive paths (e.g. D:/foo) are case-insensitive.
  if (/^[a-zA-Z]:\//.test(slashed) || /^[a-zA-Z]:$/.test(slashed)) {
    return slashed.toLowerCase();
  }
  return slashed;
}

export function isPortInWorkspace(
  entry: DaemonSystemPortEntryDto,
  workspaceRoot: string | null | undefined,
): boolean {
  const normalizedTarget = normalizePathForPortMatch(workspaceRoot);
  if (!normalizedTarget) {
    return entry.scope === "workspace";
  }

  const candidates = [
    normalizePathForPortMatch(entry.workspace),
    normalizePathForPortMatch(entry.cwd),
  ].filter((value): value is string => value !== null);

  for (const candidate of candidates) {
    if (candidate === normalizedTarget || candidate.startsWith(`${normalizedTarget}/`)) {
      return true;
    }
  }
  return false;
}

const DEVICE_TOOLCHAIN_PROCESS_RE =
  /^(?:qemu-system\S*|emulator(?:-headless)?|adb|netsimd)(?:\.exe)?$/i;

export function isDeviceToolchainPort(entry: DaemonSystemPortEntryDto): boolean {
  if (entry.isDeviceToolchain === true || entry.deviceRole !== undefined) {
    return true;
  }
  return DEVICE_TOOLCHAIN_PROCESS_RE.test(entry.processName.trim());
}

/* oxlint-disable prismux/no-untranslated-copy -- locale-switched bilingual (zh/en) Prismux status-bar device port role copy */
export function formatPortDeviceRoleLabel(
  entry: DaemonSystemPortEntryDto,
  locale: PortsStatusLocale = "zh",
): string | null {
  const isEn = locale === "en";
  switch (entry.deviceRole) {
    case "emulator-adb":
      return isEn ? "Android Emulator · ADB" : "Android 模拟器 · ADB";
    case "emulator-console":
      return isEn ? "Android Emulator · Console" : "Android 模拟器 · 控制台";
    case "emulator-grpc":
      return isEn ? "Android Emulator · gRPC" : "Android 模拟器 · gRPC";
    case "emulator-netsim":
      return isEn ? "Emulator NetSim" : "模拟器网络服务";
    case "adb-server":
      return isEn ? "ADB Server" : "ADB 调试服务";
    case "device-hub":
      return isEn ? "Device Hub" : "设备桥接中心";
    case "agent-device":
      return isEn ? "Agent Device Daemon" : "设备代理服务";
    default:
      if (!isDeviceToolchainPort(entry)) return null;
      return isEn ? "Emulator / Device" : "模拟器 / 设备";
  }
}
/* oxlint-enable prismux/no-untranslated-copy */

export function isPortBrowserOpenable(entry: DaemonSystemPortEntryDto): boolean {
  if (
    entry.deviceRole === "emulator-adb" ||
    entry.deviceRole === "emulator-console" ||
    entry.deviceRole === "emulator-grpc" ||
    entry.deviceRole === "emulator-netsim" ||
    entry.deviceRole === "adb-server"
  ) {
    return false;
  }
  return true;
}

export function partitionPortsByWorkspace(
  ports: readonly DaemonSystemPortEntryDto[],
  workspaceRoot: string | null | undefined,
): {
  readonly workspacePorts: readonly DaemonSystemPortEntryDto[];
  readonly devicePorts: readonly DaemonSystemPortEntryDto[];
  readonly externalPorts: readonly DaemonSystemPortEntryDto[];
} {
  const workspacePorts: DaemonSystemPortEntryDto[] = [];
  const devicePorts: DaemonSystemPortEntryDto[] = [];
  const externalPorts: DaemonSystemPortEntryDto[] = [];

  for (const port of ports) {
    if (isPortInWorkspace(port, workspaceRoot)) {
      workspacePorts.push(port);
    } else if (isDeviceToolchainPort(port)) {
      devicePorts.push(port);
    } else {
      externalPorts.push(port);
    }
  }

  workspacePorts.sort((a, b) => a.port - b.port);
  devicePorts.sort((a, b) => a.port - b.port);
  externalPorts.sort((a, b) => a.port - b.port);
  return { workspacePorts, devicePorts, externalPorts };
}

export function resolvePortOpenUrl(entry: DaemonSystemPortEntryDto): string {
  if (typeof entry.url === "string" && /^https?:\/\//i.test(entry.url.trim())) {
    return entry.url.trim();
  }
  const rawHost =
    entry.connectHost?.trim() ||
    entry.host?.trim() ||
    entry.bindHost?.trim() ||
    entry.address?.trim() ||
    "127.0.0.1";
  const safeHost =
    rawHost === "0.0.0.0" || rawHost === "::" || rawHost === "[::]" || rawHost === "*"
      ? "127.0.0.1"
      : rawHost;
  const scheme =
    entry.serviceProtocol === "https" || entry.port === 443 || entry.port === 8443
      ? "https"
      : "http";
  return `${scheme}://${safeHost}:${entry.port}`;
}
