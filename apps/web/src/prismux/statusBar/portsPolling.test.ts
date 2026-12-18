import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { DaemonSystemPortEntryDto } from "../daemonClient";
import {
  applyPortsScanFailure,
  applyPortsScanSuccess,
  createPortsPollingController,
  formatPortsCadenceLabel,
  formatPortsLastUpdated,
  formatPortsTriggerLabel,
  INITIAL_PORTS_SCAN_STATE,
  partitionPortsByWorkspace,
  PORTS_ACTIVE_POLL_INTERVAL_MS,
  PORTS_IDLE_POLL_INTERVAL_MS,
  PORTS_POPOVER_STALE_MS,
  PORTS_REFRESH_POLICY_COPY,
  PORTS_RESUME_STALE_MS,
  PORTS_STARTUP_DELAY_MS,
  resolvePortsLocale,
  type PortsScanState,
} from "./portsPolling";
import { PortsStatusPopover } from "./PortsStatusPopover";

function makePort(port: number, pid = 1000 + port, processName = "node"): DaemonSystemPortEntryDto {
  return {
    port,
    pid,
    processName,
    cwd: "D:\\Fish-code\\AGY\\Prismux",
    scope: "workspace",
    protected: false,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("portsPolling adaptive strategy", () => {
  it("runs automatic startup scan after 1.2s non-blocking yield and enters 30s idle cadence without opening popover", async () => {
    vi.useFakeTimers();
    let clock = 1_700_000_000_000;
    vi.setSystemTime(clock);

    const fetcher = vi.fn(async () => [makePort(5173, 4242, "vite")]);
    const snapshots: PortsScanState[] = [];

    const controller = createPortsPollingController({
      fetcher,
      isPaused: () => false,
      onStateChange: (next) => snapshots.push(next),
      now: () => clock,
    });

    controller.start();

    // Immediately after start: non-blocking yield window has not fired yet.
    expect(fetcher).toHaveBeenCalledTimes(0);
    expect(controller.getState().ports).toEqual([]);
    expect(controller.getState().lastScannedAt).toBeNull();
    expect(controller.getState().activeIntervalMs).toBe(PORTS_IDLE_POLL_INTERVAL_MS);

    // Just before 1.2s yield expires -> still zero scans.
    clock += PORTS_STARTUP_DELAY_MS - 1;
    await vi.advanceTimersByTimeAsync(PORTS_STARTUP_DELAY_MS - 1);
    expect(fetcher).toHaveBeenCalledTimes(0);

    // At 1.2s -> automatic startup scan runs once!
    clock += 1;
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.getState().ports).toHaveLength(1);
    expect(controller.getState().lastTrigger).toBe("startup");
    expect(controller.getState().lastScannedAt).toBe(clock);
    expect(controller.getState().activeIntervalMs).toBe(PORTS_IDLE_POLL_INTERVAL_MS);

    // 29.9s later -> no premature poll while popover is closed.
    clock += PORTS_IDLE_POLL_INTERVAL_MS - 1;
    await vi.advanceTimersByTimeAsync(PORTS_IDLE_POLL_INTERVAL_MS - 1);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // At +30s -> idle interval poll runs silently (no loading flicker, no redundant UI commit when unchanged).
    const snapshotsBeforeIdleInterval = snapshots.length;
    clock += 1;
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(controller.getState().lastTrigger).toBe("interval");
    expect(controller.getState().activeIntervalMs).toBe(PORTS_IDLE_POLL_INTERVAL_MS);
    expect(snapshots.length).toBe(snapshotsBeforeIdleInterval);

    controller.stop();
    expect(snapshots.length).toBeGreaterThanOrEqual(2);
  });

  it("switches to 5s live tracking on popover open (skipping immediate rescan if <5s fresh, scanning immediately if >=5s stale) and reverts to 30s on close", async () => {
    vi.useFakeTimers();
    let clock = 1_700_000_000_000;
    vi.setSystemTime(clock);

    const fetcher = vi.fn(async () => [makePort(3000)]);
    const controller = createPortsPollingController({
      fetcher,
      isPaused: () => false,
      onStateChange: () => {},
      now: () => clock,
    });

    controller.start();
    clock += PORTS_STARTUP_DELAY_MS;
    await vi.advanceTimersByTimeAsync(PORTS_STARTUP_DELAY_MS);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.getState().lastTrigger).toBe("startup");

    // Open popover 2s later (< 5s fresh) -> does NOT redundantly rescan immediately, switches to 5s active cadence.
    clock += 2_000;
    await vi.advanceTimersByTimeAsync(2_000);
    controller.setPopoverOpen(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.getState().activeIntervalMs).toBe(PORTS_ACTIVE_POLL_INTERVAL_MS);

    // While open, polls every 5s.
    clock += PORTS_ACTIVE_POLL_INTERVAL_MS;
    await vi.advanceTimersByTimeAsync(PORTS_ACTIVE_POLL_INTERVAL_MS);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(controller.getState().lastTrigger).toBe("interval");

    clock += PORTS_ACTIVE_POLL_INTERVAL_MS;
    await vi.advanceTimersByTimeAsync(PORTS_ACTIVE_POLL_INTERVAL_MS);
    expect(fetcher).toHaveBeenCalledTimes(3);

    // Close popover -> immediately downgrades back to 30s idle with zero extra scan on close.
    controller.setPopoverOpen(false);
    expect(controller.getState().activeIntervalMs).toBe(PORTS_IDLE_POLL_INTERVAL_MS);
    clock += 10_000;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetcher).toHaveBeenCalledTimes(3);

    // Re-open popover after 10s (>= 5s stale) -> triggers immediate `popover` scan!
    controller.setPopoverOpen(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(controller.getState().lastTrigger).toBe("popover");
    expect(controller.getState().activeIntervalMs).toBe(PORTS_ACTIVE_POLL_INTERVAL_MS);

    // Close again and confirm 30s idle cadence fires at 30s.
    controller.setPopoverOpen(false);
    clock += PORTS_IDLE_POLL_INTERVAL_MS;
    await vi.advanceTimersByTimeAsync(PORTS_IDLE_POLL_INTERVAL_MS);
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(controller.getState().lastTrigger).toBe("interval");

    controller.stop();
  });

  it("cancels pending 1.2s startup timer and scans immediately if popover opens during startup yield", async () => {
    vi.useFakeTimers();
    let clock = 1_700_000_000_000;
    vi.setSystemTime(clock);

    const fetcher = vi.fn(async () => [makePort(8080)]);
    const controller = createPortsPollingController({
      fetcher,
      isPaused: () => false,
      onStateChange: () => {},
      now: () => clock,
    });

    controller.start();
    clock += 300;
    await vi.advanceTimersByTimeAsync(300);
    expect(fetcher).toHaveBeenCalledTimes(0);

    controller.setPopoverOpen(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.getState().lastTrigger).toBe("popover");

    // Passing the original 1.2s mark must NOT fire a duplicate startup scan.
    clock += 1_500;
    await vi.advanceTimersByTimeAsync(1_500);
    expect(fetcher).toHaveBeenCalledTimes(1);

    controller.stop();
  });

  it("pauses completely when hidden/occluded (0 scans) and catches up on resume only when >= 30s elapsed (idle) or >= 5s (open)", async () => {
    vi.useFakeTimers();
    let clock = 1_700_000_000_000;
    vi.setSystemTime(clock);
    let hidden = false;

    const fetcher = vi.fn(async () => [makePort(5173)]);
    const controller = createPortsPollingController({
      fetcher,
      isPaused: () => hidden,
      onStateChange: () => {},
      now: () => clock,
    });

    controller.start();
    clock += PORTS_STARTUP_DELAY_MS;
    await vi.advanceTimersByTimeAsync(PORTS_STARTUP_DELAY_MS);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Hide for 12s (< 30s resume threshold) -> 0 scans while hidden AND no immediate catch-up on resume.
    hidden = true;
    controller.setPaused(true);
    expect(controller.getState().activeIntervalMs).toBe(0);
    clock += 12_000;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(fetcher).toHaveBeenCalledTimes(1);

    hidden = false;
    controller.setPaused(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.getState().activeIntervalMs).toBe(PORTS_IDLE_POLL_INTERVAL_MS);

    // Hide for 30s (>= 30s resume threshold) -> 0 scans while hidden, immediate `resume` catch-up scan upon visibility restore!
    hidden = true;
    controller.setPaused(true);
    clock += PORTS_RESUME_STALE_MS;
    await vi.advanceTimersByTimeAsync(PORTS_RESUME_STALE_MS);
    expect(fetcher).toHaveBeenCalledTimes(1);

    hidden = false;
    controller.setPaused(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(controller.getState().lastTrigger).toBe("resume");
    expect(controller.getState().activeIntervalMs).toBe(PORTS_IDLE_POLL_INTERVAL_MS);

    // When popover is open, hiding for 5s (>= 5s popover threshold) triggers `resume` catch-up.
    controller.setPopoverOpen(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2); // fresh (<5s)
    hidden = true;
    controller.setPaused(true);
    clock += PORTS_POPOVER_STALE_MS;
    await vi.advanceTimersByTimeAsync(PORTS_POPOVER_STALE_MS);
    expect(fetcher).toHaveBeenCalledTimes(2);

    hidden = false;
    controller.setPaused(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(controller.getState().lastTrigger).toBe("resume");
    expect(controller.getState().activeIntervalMs).toBe(PORTS_ACTIVE_POLL_INTERVAL_MS);

    controller.stop();
  });

  it("defers startup scan when started while hidden and automatically executes initial scan on first visibility restore", async () => {
    vi.useFakeTimers();
    let clock = 1_700_000_000_000;
    vi.setSystemTime(clock);
    let hidden = true;

    const fetcher = vi.fn(async () => [makePort(4000)]);
    const controller = createPortsPollingController({
      fetcher,
      isPaused: () => hidden,
      onStateChange: () => {},
      now: () => clock,
    });

    controller.start();
    clock += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledTimes(0);
    expect(controller.getState().activeIntervalMs).toBe(0);

    hidden = false;
    controller.setPaused(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.getState().lastTrigger).toBe("startup");
    expect(controller.getState().ports).toHaveLength(1);

    controller.stop();
  });

  it("deduplicates concurrent manual and kill refreshes via singleflight and records exact trigger metadata", async () => {
    const deferred: { resolve?: (ports: readonly DaemonSystemPortEntryDto[]) => void } = {};
    const fetcher = vi.fn(
      () =>
        new Promise<readonly DaemonSystemPortEntryDto[]>((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    const controller = createPortsPollingController({
      fetcher,
      isPaused: () => false,
      onStateChange: () => {},
      startupDelayMs: 60_000,
    });
    controller.start();

    const p1 = controller.refreshNow(undefined, "manual");
    const p2 = controller.refreshNow(undefined, "manual");
    const p3 = controller.refreshNow(undefined, "kill");

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.getState().loading).toBe(true);

    deferred.resolve?.([makePort(5173)]);
    await Promise.all([p1, p2, p3]);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.getState().loading).toBe(false);
    expect(controller.getState().lastTrigger).toBe("manual");
    expect(controller.getState().ports).toHaveLength(1);

    // Subsequent kill refresh runs cleanly once previous in-flight completed.
    const killPromise = controller.refreshNow(undefined, "kill");
    expect(fetcher).toHaveBeenCalledTimes(2);
    deferred.resolve?.([]);
    await killPromise;
    expect(controller.getState().lastTrigger).toBe("kill");
    expect(controller.getState().ports).toHaveLength(0);

    controller.stop();
  });

  it("preserves lastTrigger and activeIntervalMs across success and 2-failure debounce helpers", () => {
    const ok = applyPortsScanSuccess(
      INITIAL_PORTS_SCAN_STATE,
      [makePort(5173)],
      1_700_000_000_000,
      "startup",
      PORTS_ACTIVE_POLL_INTERVAL_MS,
    );
    expect(ok.lastTrigger).toBe("startup");
    expect(ok.activeIntervalMs).toBe(PORTS_ACTIVE_POLL_INTERVAL_MS);

    const fail1 = applyPortsScanFailure(ok, "timeout");
    expect(fail1.ports).toHaveLength(1);
    expect(fail1.lastTrigger).toBe("startup");
    expect(fail1.activeIntervalMs).toBe(PORTS_ACTIVE_POLL_INTERVAL_MS);

    const fail2 = applyPortsScanFailure(fail1, "offline");
    expect(fail2.ports).toHaveLength(0);
    expect(fail2.lastTrigger).toBe("startup");
  });
});

describe("PortsStatusPopover timestamp & bilingual refresh policy UI", () => {
  it("formats same-day HH:mm:ss, cross-day MM/DD HH:mm, scanning, and awaiting states in zh and en", () => {
    const now = new Date(2026, 10, 30, 14, 25, 9).getTime();
    const sameDay = new Date(2026, 10, 30, 14, 24, 58).getTime();
    const prevDay = new Date(2026, 10, 29, 23, 40, 12).getTime();

    expect(resolvePortsLocale("en-US")).toBe("en");
    expect(resolvePortsLocale("zh-CN")).toBe("zh");
    expect(resolvePortsLocale(undefined)).toBe("zh");

    expect(formatPortsLastUpdated({ loading: true, lastScannedAt: sameDay }, "zh", now)).toBe(
      "正在扫描…",
    );
    expect(formatPortsLastUpdated({ loading: true, lastScannedAt: sameDay }, "en", now)).toBe(
      "Scanning…",
    );

    expect(formatPortsLastUpdated({ loading: false, lastScannedAt: null }, "zh", now)).toBe(
      "等待首次扫描",
    );
    expect(formatPortsLastUpdated({ loading: false, lastScannedAt: null }, "en", now)).toBe(
      "Awaiting first scan",
    );

    expect(formatPortsLastUpdated({ loading: false, lastScannedAt: sameDay }, "zh", now)).toBe(
      "最近更新 14:24:58",
    );
    expect(formatPortsLastUpdated({ loading: false, lastScannedAt: sameDay }, "en", now)).toBe(
      "Updated 14:24:58",
    );

    expect(formatPortsLastUpdated({ loading: false, lastScannedAt: prevDay }, "zh", now)).toBe(
      "最近更新 11/29 23:40",
    );
    expect(formatPortsLastUpdated({ loading: false, lastScannedAt: prevDay }, "en", now)).toBe(
      "Updated 11/29 23:40",
    );

    expect(formatPortsTriggerLabel("startup", "zh")).toBe("启动自扫");
    expect(formatPortsTriggerLabel("popover", "en")).toBe("Popover");
    expect(formatPortsCadenceLabel(5_000, "zh")).toBe("5s 实时");
    expect(formatPortsCadenceLabel(30_000, "en")).toBe("30s idle");
    expect(formatPortsCadenceLabel(0, "zh")).toBe("已暂停");
  });

  it("renders header last-updated time, active cadence, trigger source, and refresh policy copy in both Chinese and English", () => {
    const now = new Date(2026, 10, 30, 18, 5, 30).getTime();
    const scannedAt = new Date(2026, 10, 30, 18, 5, 22).getTime();

    const zhHtml = renderToStaticMarkup(
      createElement(PortsStatusPopover, {
        state: {
          ports: [makePort(5173, 4321, "vite")],
          loading: false,
          error: null,
          failureStreak: 0,
          lastScannedAt: scannedAt,
          lastTrigger: "startup",
          activeIntervalMs: PORTS_ACTIVE_POLL_INTERVAL_MS,
        },
        activeWorkspaceRoot: "D:\\Fish-code\\AGY\\Prismux",
        daemonReady: true,
        now,
        locale: "zh",
        onRefresh: async () => {},
        onKillPort: async () => ({ ok: true }),
        onOpenUrl: () => {},
      }),
    );

    expect(zhHtml).toContain("最近更新 18:05:22");
    expect(zhHtml).toContain("当前策略：5s 实时");
    expect(zhHtml).toContain("来源：启动自扫");
    expect(zhHtml).toContain(PORTS_REFRESH_POLICY_COPY.zh);

    const enHtml = renderToStaticMarkup(
      createElement(PortsStatusPopover, {
        state: {
          ports: [makePort(5173, 4321, "vite")],
          loading: false,
          error: null,
          failureStreak: 0,
          lastScannedAt: scannedAt,
          lastTrigger: "popover",
          activeIntervalMs: PORTS_ACTIVE_POLL_INTERVAL_MS,
        },
        activeWorkspaceRoot: "D:\\Fish-code\\AGY\\Prismux",
        daemonReady: true,
        now,
        locale: "en",
        onRefresh: async () => {},
        onKillPort: async () => ({ ok: true }),
        onOpenUrl: () => {},
      }),
    );

    expect(enHtml).toContain("Updated 18:05:22");
    expect(enHtml).toContain("Cadence: 5s live");
    expect(enHtml).toContain("Trigger: Popover");
    expect(enHtml).toContain(PORTS_REFRESH_POLICY_COPY.en);

    const awaitingHtml = renderToStaticMarkup(
      createElement(PortsStatusPopover, {
        state: INITIAL_PORTS_SCAN_STATE,
        activeWorkspaceRoot: null,
        daemonReady: true,
        now,
        locale: "zh",
        onRefresh: async () => {},
        onKillPort: async () => ({ ok: true }),
        onOpenUrl: () => {},
      }),
    );
    expect(awaitingHtml).toContain("等待首次扫描");

    const scanningHtml = renderToStaticMarkup(
      createElement(PortsStatusPopover, {
        state: { ...INITIAL_PORTS_SCAN_STATE, loading: true },
        activeWorkspaceRoot: null,
        daemonReady: true,
        now,
        locale: "zh",
        onRefresh: async () => {},
        onKillPort: async () => ({ ok: true }),
        onOpenUrl: () => {},
      }),
    );
    expect(scanningHtml).toContain("正在扫描…");
  });

  it("separates Android emulator and ADB listeners into a dedicated Emulator & Device Ports section", () => {
    const emulatorAdb = {
      ...makePort(5555, 8100, "qemu-system-x86_64.exe"),
      scope: "external" as const,
      cwd: null,
      workspace: null,
      isDeviceToolchain: true,
      deviceRole: "emulator-adb" as const,
    };
    const adbServer = {
      ...makePort(5037, 8101, "adb.exe"),
      scope: "external" as const,
      cwd: null,
      workspace: null,
      isDeviceToolchain: true,
      deviceRole: "adb-server" as const,
    };
    const systemNoise = {
      ...makePort(135, 2208, "svchost.exe"),
      scope: "external" as const,
      cwd: null,
      workspace: null,
      protected: true,
    };

    const partitioned = partitionPortsByWorkspace(
      [systemNoise, emulatorAdb, adbServer],
      "D:\\Fish-code\\AGY\\Prismux",
    );
    expect(partitioned.workspacePorts).toHaveLength(0);
    expect(partitioned.devicePorts.map((p) => p.port)).toEqual([5037, 5555]);
    expect(partitioned.externalPorts.map((p) => p.port)).toEqual([135]);

    const zhHtml = renderToStaticMarkup(
      createElement(PortsStatusPopover, {
        state: {
          ports: [systemNoise, emulatorAdb, adbServer],
          loading: false,
          error: null,
          failureStreak: 0,
          lastScannedAt: 1_700_000_000_000,
          lastTrigger: "manual",
          activeIntervalMs: PORTS_ACTIVE_POLL_INTERVAL_MS,
        },
        activeWorkspaceRoot: "D:\\Fish-code\\AGY\\Prismux",
        daemonReady: true,
        locale: "zh",
        onRefresh: async () => {},
        onKillPort: async () => ({ ok: true }),
        onOpenUrl: () => {},
      }),
    );
    expect(zhHtml).toContain("模拟器与设备端口（2）");
    expect(zhHtml).toContain("Android 模拟器 · ADB");
    expect(zhHtml).toContain("ADB 调试服务");
    expect(zhHtml).not.toContain("在浏览器中打开 http://127.0.0.1:5555");
  });
});
