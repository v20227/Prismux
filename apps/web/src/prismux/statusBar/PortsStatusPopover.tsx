/* oxlint-disable prismux/no-untranslated-copy -- locale-switched bilingual (zh/en) Prismux status-bar ports popover copy */
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GlobeIcon,
  NetworkIcon,
  RefreshCwIcon,
  ShieldIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { getClientSettings, subscribeClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { PrismuxDaemonError, type DaemonSystemPortEntryDto } from "../daemonClient";
import {
  formatPortDeviceRoleLabel,
  formatPortsCadenceLabel,
  formatPortsLastUpdated,
  formatPortsTriggerLabel,
  isPortBrowserOpenable,
  partitionPortsByWorkspace,
  PORTS_ACTIVE_POLL_INTERVAL_MS,
  PORTS_IDLE_POLL_INTERVAL_MS,
  PORTS_REFRESH_POLICY_COPY,
  resolvePortOpenUrl,
  resolvePortsLocale,
  type PortsScanState,
  type PortsStatusLocale,
} from "./portsPolling";
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from "./statusBarContextMenuPolicy";
import { STATUS_BAR_ACTION_BUTTON_CLASS } from "./statusBarControlStyles";

export interface PortsStatusPopoverProps {
  readonly state: PortsScanState;
  readonly activeWorkspaceRoot: string | null;
  readonly daemonReady: boolean;
  readonly now?: number;
  readonly locale?: PortsStatusLocale;
  readonly onRefresh: () => Promise<void>;
  readonly onKillPort: (pid: number) => Promise<{ ok: boolean; message?: string; error?: string }>;
  readonly onOpenUrl: (url: string) => void;
  readonly embeddedInPopover?: boolean;
}

export function PortsStatusPopover({
  state,
  activeWorkspaceRoot,
  daemonReady,
  now,
  locale,
  onRefresh,
  onKillPort,
  onOpenUrl,
  embeddedInPopover = false,
}: PortsStatusPopoverProps) {
  const clientLanguageSetting = useSyncExternalStore(
    subscribeClientSettings,
    () => getClientSettings().language,
    () => "zh",
  );
  const nowMinuteIso = useNowMinute();
  const resolvedLocale: PortsStatusLocale = locale ?? resolvePortsLocale(clientLanguageSetting);
  const isEn = resolvedLocale === "en";

  const { workspacePorts, devicePorts, externalPorts } = partitionPortsByWorkspace(
    state.ports,
    activeWorkspaceRoot,
  );
  const [externalExpanded, setExternalExpanded] = useState(
    () => workspacePorts.length === 0 && devicePorts.length === 0 && externalPorts.length > 0,
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmKillPid, setConfirmKillPid] = useState<number | null>(null);
  const [killingPid, setKillingPid] = useState<number | null>(null);
  const [refreshingLocal, setRefreshingLocal] = useState(false);
  const [justRefreshed, setJustRefreshed] = useState(false);
  const [actionAlert, setActionAlert] = useState<{
    readonly tone: "error" | "ok";
    readonly message: string;
  } | null>(null);
  const triggerRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- clears the transient refresh-confirmation flash timer on unmount
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- intercepts window Escape capture while inline kill confirmation is open
  useEffect(() => {
    if (confirmKillPid === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      // Modeled after Orca resource-usage-kill-dialog: never dismiss mid-flight kill.
      if (killingPid !== null) {
        event.preventDefault();
        return;
      }
      const pid = confirmKillPid;
      setConfirmKillPid(null);
      queueMicrotask(() => {
        triggerRefs.current.get(pid)?.focus();
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [confirmKillPid, killingPid]);

  const isBusy = state.loading || refreshingLocal;
  const parsedMinuteNow = Date.parse(nowMinuteIso);
  const effectiveNow =
    now ?? (Number.isFinite(parsedMinuteNow) ? parsedMinuteNow : (state.lastScannedAt ?? 0));
  const lastUpdatedLabel = formatPortsLastUpdated(
    { loading: isBusy, lastScannedAt: state.lastScannedAt },
    resolvedLocale,
    effectiveNow,
  );
  const activeIntervalMs =
    typeof state.activeIntervalMs === "number"
      ? state.activeIntervalMs
      : PORTS_IDLE_POLL_INTERVAL_MS;
  const cadenceLabel = formatPortsCadenceLabel(activeIntervalMs, resolvedLocale);
  const triggerLabel = formatPortsTriggerLabel(state.lastTrigger, resolvedLocale);
  const isPausedCadence = activeIntervalMs <= 0;
  const isLiveCadence = activeIntervalMs > 0 && activeIntervalMs <= PORTS_ACTIVE_POLL_INTERVAL_MS;

  const handleRefresh = async () => {
    if (!daemonReady || isBusy) return;
    setRefreshingLocal(true);
    await Promise.resolve()
      .then(async () => {
        await onRefresh();
        setJustRefreshed(true);
        if (flashTimerRef.current !== null) {
          clearTimeout(flashTimerRef.current);
        }
        flashTimerRef.current = setTimeout(() => {
          setJustRefreshed(false);
          flashTimerRef.current = null;
        }, 1_400);
      })
      .finally(() => {
        setRefreshingLocal(false);
      });
  };

  const copyAddress = async (entry: DaemonSystemPortEntryDto) => {
    const canOpenInBrowser = isPortBrowserOpenable(entry);
    const value = canOpenInBrowser
      ? resolvePortOpenUrl(entry)
      : `${entry.connectHost || entry.host || "127.0.0.1"}:${entry.port}`;
    const key = `${entry.pid}:${entry.port}`;
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1500);
    } catch {
      // Ignore clipboard error.
    }
  };

  const executeKill = async (entry: DaemonSystemPortEntryDto) => {
    setKillingPid(entry.pid);
    setActionAlert(null);
    try {
      const res = await onKillPort(entry.pid);
      setConfirmKillPid(null);
      if (res?.ok === false) {
        setActionAlert({
          tone: "error",
          message:
            res.error ||
            res.message ||
            (isEn ? `Unable to terminate PID ${entry.pid}` : `无法终止进程 PID ${entry.pid}`),
        });
      } else {
        setActionAlert({
          tone: "ok",
          message: isEn
            ? `Requested termination of ${entry.processName} (PID ${entry.pid} / :${entry.port}).`
            : `已请求终止 ${entry.processName}（PID ${entry.pid} / :${entry.port}）。`,
        });
      }
    } catch (error) {
      setConfirmKillPid(null);
      if (error instanceof PrismuxDaemonError && error.status === 403) {
        setActionAlert({
          tone: "error",
          message: isEn
            ? `Protection guard blocked (403): ${error.message}`
            : `防误杀拦截（403）：${error.message}`,
        });
      } else {
        setActionAlert({
          tone: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    setKillingPid(null);
  };

  const renderPortRow = (entry: DaemonSystemPortEntryDto) => {
    const url = resolvePortOpenUrl(entry);
    const deviceRoleLabel = formatPortDeviceRoleLabel(entry, resolvedLocale);
    const canOpenInBrowser = isPortBrowserOpenable(entry);
    const copyValue = canOpenInBrowser
      ? url
      : `${entry.connectHost || entry.host || "127.0.0.1"}:${entry.port}`;
    const rowKey = `${entry.pid}:${entry.port}`;
    const isCopied = copiedKey === rowKey;
    const isConfirming = confirmKillPid === entry.pid;
    const isKilling = killingPid === entry.pid;

    return (
      <div
        key={rowKey}
        className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/35 px-2.5 py-2 text-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="rounded-sm bg-success/15 px-1.5 py-0.5 font-mono text-2xs font-semibold text-success tabular-nums">
              :{entry.port}
            </span>
            <span className="truncate font-medium text-foreground">{entry.processName}</span>
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              PID {entry.pid}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {canOpenInBrowser ? (
              <button
                type="button"
                aria-label={isEn ? `Open ${url} in browser` : `在浏览器中打开 ${url}`}
                onClick={(event) => {
                  onOpenUrl(url);
                  if (event.detail > 0) event.currentTarget.blur();
                }}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border/80 bg-background text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <ExternalLinkIcon aria-hidden className="size-3" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={isEn ? `Copy ${copyValue}` : `复制地址 ${copyValue}`}
              onClick={(event) => {
                void copyAddress(entry);
                if (event.detail > 0) event.currentTarget.blur();
              }}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border/80 bg-background text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              {isCopied ? (
                <CheckIcon aria-hidden className="size-3 text-success" />
              ) : (
                <CopyIcon aria-hidden className="size-3" />
              )}
            </button>
            {entry.protected ? (
              <span
                aria-label={
                  entry.protectedReason ||
                  (isEn
                    ? "Protected Prismux or system process cannot be terminated"
                    : "受 Prismux 防误杀保护的核心/系统进程，禁止终止")
                }
                className="inline-flex size-6 items-center justify-center rounded-md border border-border/60 bg-muted text-muted-foreground opacity-60"
              >
                <ShieldIcon aria-hidden className="size-3" />
              </span>
            ) : (
              <button
                ref={(node) => {
                  if (node) triggerRefs.current.set(entry.pid, node);
                  else triggerRefs.current.delete(entry.pid);
                }}
                type="button"
                disabled={isKilling}
                aria-label={
                  isEn
                    ? `Terminate ${entry.processName} (PID ${entry.pid})`
                    : `终止进程 ${entry.processName} (PID ${entry.pid})`
                }
                onClick={() => setConfirmKillPid(isConfirming ? null : entry.pid)}
                className={cn(
                  "inline-flex size-6 cursor-pointer items-center justify-center rounded-md border transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  isConfirming
                    ? "border-destructive bg-destructive text-destructive-foreground"
                    : "border-border/80 bg-background text-destructive hover:bg-destructive/15",
                )}
              >
                <Trash2Icon aria-hidden className="size-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
          <span className="truncate font-mono">
            {deviceRoleLabel ? `${deviceRoleLabel} · ${copyValue}` : entry.cwd ? entry.cwd : url}
          </span>
          {deviceRoleLabel ? (
            <span className="shrink-0 rounded-xs bg-primary/12 px-1.5 py-0.5 font-medium text-3xs text-primary">
              {isEn ? "Device" : "设备"}
            </span>
          ) : entry.isContainer ||
            (entry.attributionConfidence && entry.attributionConfidence !== "none") ? (
            <span className="shrink-0 rounded-xs bg-muted px-1 py-0.5 font-mono text-3xs text-muted-foreground">
              {entry.isContainer ? "container" : entry.attributionConfidence}
            </span>
          ) : null}
        </div>

        {isConfirming ? (
          <div
            role="alert"
            className="mt-1 flex items-center justify-between gap-2 rounded-md border border-destructive/50 bg-destructive/10 px-2 py-1.5 text-2xs"
          >
            <span className="font-medium text-destructive">
              {isEn
                ? `Terminate PID ${entry.pid} (:${entry.port})?`
                : `确认终止 PID ${entry.pid}（:${entry.port}）？`}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={isKilling}
                onClick={() => {
                  setConfirmKillPid(null);
                  queueMicrotask(() => triggerRefs.current.get(entry.pid)?.focus());
                }}
                className="cursor-pointer rounded-sm border border-border bg-background px-2 py-0.5 font-medium text-foreground hover:bg-accent"
              >
                {isEn ? "Cancel" : "取消"}
              </button>
              <button
                type="button"
                disabled={isKilling}
                onClick={() => void executeKill(entry)}
                className="cursor-pointer rounded-sm bg-destructive px-2 py-0.5 font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
              >
                {isKilling ? (isEn ? "Stopping…" : "终止中…") : isEn ? "Terminate" : "确认终止"}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div
      {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      {...(!embeddedInPopover
        ? {
            "data-pmx-glass-zone": "overlays",
            "data-pmx-status-popover": "1",
          }
        : {})}
      className={cn(
        "flex w-100 max-w-[calc(100vw-1rem)] flex-col gap-3 p-3.5 text-popover-foreground",
        embeddedInPopover
          ? "bg-transparent"
          : "overflow-hidden rounded-xl border border-border bg-popover bg-clip-padding shadow-xl",
      )}
      data-testid="prismux-ports-popover"
    >
      {/* Header: title on left, last-updated status + scan action on right */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <NetworkIcon aria-hidden className="size-3.5 shrink-0 text-foreground" />
          <span className="truncate text-xs font-semibold text-foreground">
            {isEn
              ? `Listening Ports (${state.ports.length})`
              : `本机监听端口（${state.ports.length}）`}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span
            data-testid="ports-last-updated-at"
            aria-live="polite"
            className="whitespace-nowrap text-2xs font-medium text-foreground/80 tabular-nums"
          >
            {lastUpdatedLabel}
          </span>
          <button
            type="button"
            disabled={!daemonReady || isBusy}
            onClick={() => void handleRefresh()}
            aria-busy={isBusy || undefined}
            data-testid="ports-refresh-button"
            className={STATUS_BAR_ACTION_BUTTON_CLASS}
          >
            {justRefreshed && !isBusy ? (
              <CheckIcon aria-hidden className="size-3 text-success" />
            ) : (
              <RefreshCwIcon aria-hidden className={cn("size-3", isBusy && "animate-spin")} />
            )}
            <span>
              {isBusy
                ? isEn
                  ? "Scanning…"
                  : "扫描中…"
                : justRefreshed
                  ? isEn
                    ? "Updated"
                    : "已刷新"
                  : isEn
                    ? "Scan"
                    : "立即扫描"}
            </span>
          </button>
        </div>
      </div>

      {!daemonReady ? (
        <div
          role="alert"
          className="rounded-lg border border-warning/40 bg-warning-surface px-2.5 py-2 text-xs text-warning-foreground"
        >
          {isEn
            ? "Prismux Daemon is not ready yet. Wait for background startup or inspect Service Health."
            : "Prismux Daemon 未就绪，暂无法扫描本机监听端口。请等待后台服务启动或前往「服务体检」排查。"}
        </div>
      ) : null}

      {state.error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
        >
          <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {isEn
              ? `Port scan failed (${state.failureStreak} consecutive): ${state.error}`
              : `端口扫描失败（连续 ${state.failureStreak} 次）：${state.error}`}
          </span>
        </div>
      ) : null}

      {actionAlert ? (
        <div
          role="alert"
          className={cn(
            "rounded-lg border px-2.5 py-2 text-xs",
            actionAlert.tone === "error"
              ? "border-destructive/40 bg-destructive/10 text-destructive"
              : "border-success/40 bg-success/10 text-success",
          )}
        >
          {actionAlert.message}
        </div>
      ) : null}

      <div className="flex max-h-72 flex-col gap-2.5 overflow-y-auto pr-0.5">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-2xs font-medium text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <FolderGit2Icon aria-hidden className="size-3 shrink-0" />
              {isEn
                ? `Workspace Ports (${workspacePorts.length})`
                : `当前工作区端口（${workspacePorts.length}）`}
            </span>
            {activeWorkspaceRoot ? (
              <span className="max-w-44 truncate font-mono">
                {activeWorkspaceRoot.split(/[\\/]/).filter(Boolean).at(-1)}
              </span>
            ) : null}
          </div>
          {workspacePorts.length > 0 ? (
            workspacePorts.map(renderPortRow)
          ) : (
            <div className="rounded-md border border-dashed border-border/80 px-2.5 py-2 text-2xs text-muted-foreground">
              {isEn
                ? "No active TCP LISTEN ports in this workspace."
                : "当前工作区暂无活跃 TCP LISTEN 端口。"}
            </div>
          )}
        </div>

        {devicePorts.length > 0 ? (
          <div className="flex flex-col gap-1.5" data-testid="ports-device-section">
            <div className="flex items-center justify-between text-2xs font-medium text-foreground/85">
              <span className="inline-flex items-center gap-1">
                <SmartphoneIcon aria-hidden className="size-3 shrink-0 text-primary" />
                {isEn
                  ? `Emulator & Device Ports (${devicePorts.length})`
                  : `模拟器与设备端口（${devicePorts.length}）`}
              </span>
              <span className="text-3xs text-muted-foreground">
                {isEn ? "Auto-detected" : "自动识别"}
              </span>
            </div>
            {devicePorts.map(renderPortRow)}
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            aria-expanded={externalExpanded}
            onClick={() => setExternalExpanded((v) => !v)}
            className="flex cursor-pointer items-center justify-between rounded-md px-1 py-1 text-2xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <span className="inline-flex items-center gap-1">
              {externalExpanded ? (
                <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
              )}
              <GlobeIcon aria-hidden className="size-3 shrink-0" />
              {isEn
                ? `External Process Ports (${externalPorts.length})`
                : `外部进程端口（${externalPorts.length}）`}
            </span>
            <span>
              {externalExpanded ? (isEn ? "Collapse" : "折叠") : isEn ? "Expand" : "展开"}
            </span>
          </button>
          {externalExpanded ? (
            externalPorts.length > 0 ? (
              externalPorts.map(renderPortRow)
            ) : (
              <div className="rounded-md border border-dashed border-border/80 px-2.5 py-2 text-2xs text-muted-foreground">
                {isEn ? "No other external listening ports detected." : "未发现其他外部监听端口。"}
              </div>
            )
          ) : null}
        </div>
      </div>

      {/* Refresh strategy status & clear trigger conditions (>=4.5:1 contrast across Light/Dark/Glass) */}
      <div
        data-testid="ports-refresh-policy"
        className="flex flex-col gap-1 border-t border-border/70 pt-2 text-2xs leading-snug"
      >
        <div className="flex items-center justify-between gap-2">
          <span
            data-testid="ports-active-cadence"
            className="inline-flex items-center gap-1.5 font-medium text-foreground/85 tabular-nums"
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                isLiveCadence
                  ? "bg-success shadow-xs"
                  : isPausedCadence
                    ? "bg-warning"
                    : "bg-foreground/55",
              )}
            />
            <span>{isEn ? `Cadence: ${cadenceLabel}` : `当前策略：${cadenceLabel}`}</span>
          </span>
          {triggerLabel ? (
            <span
              data-testid="ports-last-trigger"
              className="shrink-0 rounded-sm bg-muted/70 px-1.5 py-0.5 text-3xs font-medium text-foreground/85"
            >
              {isEn ? `Trigger: ${triggerLabel}` : `来源：${triggerLabel}`}
            </span>
          ) : null}
        </div>
        <p data-testid="ports-policy-hint" className="m-0 text-2xs text-foreground/80">
          {PORTS_REFRESH_POLICY_COPY[resolvedLocale]}
        </p>
      </div>
    </div>
  );
}
