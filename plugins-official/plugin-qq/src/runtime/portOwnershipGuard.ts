import { execFile } from "node:child_process";
import * as net from "node:net";
import { basename } from "node:path";
import { promisify } from "node:util";
import { execLinuxBashScript } from "./linuxHostExec.js";
import type { QqPortReassignmentInfo } from "./types.js";
import { execWslBashScript } from "./wslExec.js";

const execFileAsync = promisify(execFile);

export type PortOwnerClassification = "free" | "same_kind" | "foreign" | "protected";

export interface WindowsProcessRecord {
  readonly pid: number;
  readonly parentPid: number;
  readonly name: string;
  readonly commandLine: string;
  readonly executablePath: string;
}

export interface LinuxProcessRecord {
  readonly pid: number;
  readonly parentPid: number;
  readonly comm: string;
  readonly args: string;
}

export type PortOwnershipScope = "windows" | "wsl" | "linux";

export interface PortOwnerProcessInfo {
  readonly port: number;
  readonly pid: number;
  readonly processName: string;
  readonly commandLine: string;
  readonly executablePath?: string;
  readonly scope: PortOwnershipScope;
}

export interface PortOwnershipInspection {
  readonly port: number;
  readonly occupied: boolean;
  readonly classification: PortOwnerClassification;
  readonly owner: PortOwnerProcessInfo | null;
  readonly reason: string;
}

export interface PortPreflightRequestItem {
  readonly name: string;
  readonly port: number;
  readonly configurable: boolean;
  readonly scope: PortOwnershipScope;
  readonly maxScanOffset?: number;
}

export interface PortPreflightItemResult {
  readonly name: string;
  readonly originalPort: number;
  readonly assignedPort: number;
  readonly reassigned: boolean;
  readonly releasedSameKind: boolean;
  readonly blocked: boolean;
  readonly foreignProcess: string | null;
  readonly owner: PortOwnerProcessInfo | null;
  readonly message: string | null;
}

export interface PortPreflightSummary {
  readonly ok: boolean;
  readonly items: readonly PortPreflightItemResult[];
  readonly reassignments: readonly QqPortReassignmentInfo[];
  readonly blockingErrors: readonly string[];
}

export interface ClassifyPortOwnerOptions {
  readonly currentPid?: number;
  readonly currentPpid?: number;
  readonly ancestorPids?: ReadonlySet<number>;
  readonly managedDataRoots?: readonly string[];
}

export interface PortPreflightOptions {
  readonly wslDistro?: string | null;
  readonly managedDataRoots?: readonly string[];
  readonly gracefulWaitTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly gracefulStopSameKind?: (scope: PortOwnershipScope) => Promise<void>;
  readonly inspectPort?: (
    port: number,
    scope: PortOwnershipScope,
  ) => Promise<PortOwnershipInspection>;
  readonly isPortAvailable?: (port: number, scope: PortOwnershipScope) => Promise<boolean>;
  readonly forceKillSameKindPid?: (pid: number, scope: PortOwnershipScope) => Promise<boolean>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (level: "info" | "warn" | "error", message: string) => void;
}

const PROTECTED_PROCESS_BASENAMES = new Set([
  "qq",
  "qq.exe",
  "qqnt",
  "qqnt.exe",
  "qqhelper",
  "qqhelper.exe",
  "qqprotect",
  "qqprotect.exe",
  "prismux",
  "prismux.exe",
  "system",
  "registry",
  "smss.exe",
  "csrss.exe",
  "wininit.exe",
  "services.exe",
  "lsass.exe",
  "svchost.exe",
  "systemd",
  "init",
]);

const SAME_KIND_RUNTIME_HOST_BASENAMES = new Set([
  "node",
  "node.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
  "bash",
  "sh",
  "neronet",
  "neronet.exe",
]);

function normalizePathForMatch(value: string): string {
  return value.replace(/\\/g, "/").toLowerCase();
}

function extractArgv0(commandLine: string): string {
  const trimmed = commandLine.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1);
    return endQuote > 1 ? trimmed.slice(1, endQuote) : trimmed.slice(1);
  }
  if (trimmed.startsWith("'")) {
    const endQuote = trimmed.indexOf("'", 1);
    return endQuote > 1 ? trimmed.slice(1, endQuote) : trimmed.slice(1);
  }
  return trimmed.split(/\s+/)[0] ?? "";
}

function extractPortFromEndpoint(endpoint: string): number | null {
  const trimmed = endpoint.trim();
  if (!trimmed) return null;
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon < 0) return null;
  const portRaw = trimmed.slice(lastColon + 1);
  if (!/^\d{1,5}$/.test(portRaw)) return null;
  const port = Number.parseInt(portRaw, 10);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * 纯函数解析 Windows `netstat -ano -p TCP` 输出，返回 `port -> listeningPids[]` 映射。
 */
export function parseWindowsNetstatListeningPids(
  stdout: string,
  targetPort?: number,
): Map<number, number[]> {
  const result = new Map<number, number[]>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !/^TCP\s+/i.test(line)) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 5) continue;
    const localAddr = cols[1]!;
    const state = cols[3]!;
    const pidRaw = cols[4]!;
    if (!/^(?:LISTENING|侦听)$/i.test(state)) continue;
    const port = extractPortFromEndpoint(localAddr);
    if (port === null) continue;
    if (targetPort !== undefined && port !== targetPort) continue;
    const pid = Number.parseInt(pidRaw, 10);
    if (!Number.isInteger(pid) || pid < 0) continue;
    const existing = result.get(port);
    if (existing) {
      if (!existing.includes(pid)) existing.push(pid);
    } else {
      result.set(port, [pid]);
    }
  }
  return result;
}

/**
 * 纯函数解析 PowerShell `Get-CimInstance Win32_Process | ConvertTo-Json` 输出。
 */
export function parseWindowsWin32ProcessJson(stdout: string): Map<number, WindowsProcessRecord> {
  const map = new Map<number, WindowsProcessRecord>();
  const trimmed = stdout.trim();
  if (!trimmed) return map;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const pid = Number(rec["ProcessId"] ?? rec["pid"]);
      const parentPid = Number(rec["ParentProcessId"] ?? rec["parentPid"] ?? 0);
      if (!Number.isInteger(pid) || pid < 0) continue;
      map.set(pid, {
        pid,
        parentPid: Number.isInteger(parentPid) && parentPid >= 0 ? parentPid : 0,
        name:
          typeof rec["Name"] === "string"
            ? rec["Name"]
            : typeof rec["name"] === "string"
              ? rec["name"]
              : "",
        commandLine:
          typeof rec["CommandLine"] === "string"
            ? rec["CommandLine"]
            : typeof rec["commandLine"] === "string"
              ? rec["commandLine"]
              : "",
        executablePath:
          typeof rec["ExecutablePath"] === "string"
            ? rec["ExecutablePath"]
            : typeof rec["executablePath"] === "string"
              ? rec["executablePath"]
              : "",
      });
    }
  } catch {
    // 忽略格式异常输出
  }
  return map;
}

/**
 * 纯函数解析 Linux / WSL `ss -ltnp` 输出，返回 `port -> { pid, processName }[]`。
 */
export function parseLinuxSsListeningOutput(
  stdout: string,
): Map<number, Array<{ readonly pid: number; readonly processName: string }>> {
  const result = new Map<number, Array<{ readonly pid: number; readonly processName: string }>>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^State\s+/i.test(line)) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 5) continue;
    const state = cols[0]!;
    if (!/^LISTEN$/i.test(state)) continue;
    const localAddr = cols[3]!;
    const port = extractPortFromEndpoint(localAddr);
    if (port === null) continue;
    const tail = cols.slice(5).join(" ");
    const entries: Array<{ readonly pid: number; readonly processName: string }> =
      result.get(port) ?? [];
    const userRe = /\("([^"]+)",pid=(\d+)/g;
    let match: RegExpExecArray | null = null;
    let foundAny = false;
    while ((match = userRe.exec(tail)) !== null) {
      foundAny = true;
      const processName = match[1]!;
      const pid = Number.parseInt(match[2]!, 10);
      if (Number.isInteger(pid) && pid > 0 && !entries.some((e) => e.pid === pid)) {
        entries.push({ pid, processName });
      }
    }
    if (!foundAny && !result.has(port)) {
      // 端口已被监听但无权查看进程信息（如其他用户/root 进程），标记 pid=-1 供分类为 foreign
      entries.push({ pid: -1, processName: "unknown" });
    }
    result.set(port, entries);
  }
  return result;
}

/**
 * 纯函数解析 Linux / WSL `ps -eo pid=,ppid=,comm=,args=` 输出。
 */
export function parseLinuxPsOutput(stdout: string): Map<number, LinuxProcessRecord> {
  const map = new Map<number, LinuxProcessRecord>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1]!, 10);
    const parentPid = Number.parseInt(match[2]!, 10);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    map.set(pid, {
      pid,
      parentPid: Number.isInteger(parentPid) && parentPid >= 0 ? parentPid : 0,
      comm: match[3]!,
      args: match[4]!.trim(),
    });
  }
  return map;
}

/**
 * 基于父进程映射向上回溯收集指定 PID 的全部祖先进程集合（含自身），防循环死锁。
 */
export function collectAncestorPids(
  startPid: number,
  parentMap: ReadonlyMap<number, number>,
  maxDepth = 64,
): Set<number> {
  const ancestors = new Set<number>();
  let cursor = startPid;
  let depth = 0;
  while (Number.isInteger(cursor) && cursor > 0 && depth < maxDepth) {
    if (ancestors.has(cursor)) break;
    ancestors.add(cursor);
    const parent = parentMap.get(cursor);
    if (parent === undefined || parent <= 0 || parent === cursor) break;
    cursor = parent;
    depth += 1;
  }
  return ancestors;
}

/**
 * 核心端口归属分类器：
 * 1. 永久硬排除：PID <= 4 系统进程、当前 Prismux 进程及其祖先进程、`QQ.exe`、`QQNT`、Prismux 宿主进程。
 * 2. 同类判定：仅当进程被精确核实为 NeroNet 或受管 `plugin-data/qq/runtime` / `.prismux-qq-wsl/neronet` 运行时进程时返回 `same_kind`。
 * 3. 其余全部归类为 `foreign`（绝不终止）。
 */
export function classifyPortOwnerProcess(
  owner: PortOwnerProcessInfo,
  options?: ClassifyPortOwnerOptions,
): { readonly classification: Exclude<PortOwnerClassification, "free">; readonly reason: string } {
  const currentPid = options?.currentPid ?? process.pid;
  const currentPpid = options?.currentPpid ?? process.ppid;

  // 1. 未知权限进程（无 PID）一律视为异类进程，严禁终止
  if (!Number.isInteger(owner.pid) || owner.pid < 0) {
    return { classification: "foreign", reason: "无权读取归属 PID，按异类进程保护处理" };
  }

  // 2. 系统核心进程（PID <= 4）永久硬排除
  if (owner.pid <= 4) {
    return { classification: "protected", reason: `系统核心进程 (PID ${owner.pid})，永久排除` };
  }

  // 3. 当前 Prismux 进程及其祖先进程永久硬排除
  if (
    owner.pid === currentPid ||
    (currentPpid > 0 && owner.pid === currentPpid) ||
    options?.ancestorPids?.has(owner.pid) === true
  ) {
    return {
      classification: "protected",
      reason: `当前 Prismux 进程或祖先进程 (PID ${owner.pid})，永久排除`,
    };
  }

  const procBase = basename(owner.processName.trim()).toLowerCase();
  const exeNormalized = normalizePathForMatch(owner.executablePath ?? "");
  const exeBase = exeNormalized ? basename(exeNormalized) : "";
  const argv0Normalized = normalizePathForMatch(extractArgv0(owner.commandLine));
  const argv0Base = argv0Normalized ? basename(argv0Normalized) : "";
  const cmdNormalized = normalizePathForMatch(owner.commandLine);

  // 4. 硬编码永久排除 QQ.exe / QQNT / Linux QQ 及系统/Prismux 宿主进程
  if (
    PROTECTED_PROCESS_BASENAMES.has(procBase) ||
    PROTECTED_PROCESS_BASENAMES.has(exeBase) ||
    PROTECTED_PROCESS_BASENAMES.has(argv0Base) ||
    exeNormalized.includes("/qqnt/") ||
    exeNormalized.includes("/opt/qq/qq") ||
    argv0Normalized.includes("/qqnt/") ||
    argv0Normalized.includes("/opt/qq/qq") ||
    procBase.includes("prismux") ||
    exeBase.includes("prismux") ||
    cmdNormalized.includes("/apps/daemon/") ||
    cmdNormalized.includes("/apps/desktop/") ||
    cmdNormalized.includes("prismux.exe")
  ) {
    return {
      classification: "protected",
      reason: `受保护进程 ${owner.processName || exeBase || argv0Base} (PID ${owner.pid})，永久排除绝不终止`,
    };
  }

  // 5. 同类 NeroNet / 受管 QQ 插件运行时进程精确判定
  const isRuntimeHost =
    SAME_KIND_RUNTIME_HOST_BASENAMES.has(procBase) ||
    SAME_KIND_RUNTIME_HOST_BASENAMES.has(exeBase) ||
    SAME_KIND_RUNTIME_HOST_BASENAMES.has(argv0Base);

  const normalizedRoots = (options?.managedDataRoots ?? [])
    .map((r) => normalizePathForMatch(r).replace(/\/+$/, ""))
    .filter((r) => r.length > 0);

  const matchesManagedRoot = normalizedRoots.some(
    (root) => cmdNormalized.includes(root) || exeNormalized.includes(root),
  );
  const matchesNeroNetSignature =
    cmdNormalized.includes("neronet") ||
    exeNormalized.includes("neronet") ||
    cmdNormalized.includes("plugin-data/qq/runtime") ||
    exeNormalized.includes("plugin-data/qq/runtime") ||
    cmdNormalized.includes(".prismux-qq-wsl/neronet") ||
    exeNormalized.includes(".prismux-qq-wsl/neronet") ||
    cmdNormalized.includes(".prismux-qq-linux/neronet") ||
    exeNormalized.includes(".prismux-qq-linux/neronet") ||
    cmdNormalized.includes("start-neronet.ps1");

  if (isRuntimeHost && (matchesNeroNetSignature || matchesManagedRoot)) {
    return {
      classification: "same_kind",
      reason: `已核实为同类 NeroNet / 受管 QQ 运行时进程 (${owner.processName || exeBase}, PID ${owner.pid})`,
    };
  }

  return {
    classification: "foreign",
    reason: `异类进程 ${owner.processName || exeBase || "unknown"} (PID ${owner.pid})，严禁终止`,
  };
}

export async function canBindLocalTcpPort(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise<boolean>((resolveBind) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => {
      resolveBind(false);
    });
    server.once("listening", () => {
      server.close(() => resolveBind(true));
    });
    server.listen(port, host);
  });
}

async function queryWindowsNetstatMap(): Promise<Map<number, number[]>> {
  if (process.platform !== "win32") return new Map();
  try {
    const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "TCP"], {
      windowsHide: true,
      timeout: 6_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return parseWindowsNetstatListeningPids(stdout);
  } catch {
    return new Map();
  }
}

async function queryWindowsProcessTable(): Promise<Map<number, WindowsProcessRecord>> {
  if (process.platform !== "win32") return new Map();
  const psScript =
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,ExecutablePath | ConvertTo-Json -Compress";
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, timeout: 10_000, maxBuffer: 16 * 1024 * 1024 },
    );
    return parseWindowsWin32ProcessJson(stdout);
  } catch {
    return new Map();
  }
}

export async function inspectWindowsPortOwnership(
  port: number,
  options?: {
    readonly managedDataRoots?: readonly string[];
    readonly netstatCache?: Map<number, number[]>;
    readonly processTableCache?: Map<number, WindowsProcessRecord>;
  },
): Promise<PortOwnershipInspection> {
  const netstatMap = options?.netstatCache ?? (await queryWindowsNetstatMap());
  const pids = netstatMap.get(port) ?? [];
  if (pids.length === 0) {
    const bindable = await canBindLocalTcpPort(port);
    if (bindable) {
      return { port, occupied: false, classification: "free", owner: null, reason: "端口空闲" };
    }
    return {
      port,
      occupied: true,
      classification: "foreign",
      owner: {
        port,
        pid: -1,
        processName: "unknown",
        commandLine: "",
        scope: "windows",
      },
      reason: "端口无法绑定但 netstat 未返回监听 PID，按异类进程保护处理",
    };
  }

  const procTable = options?.processTableCache ?? (await queryWindowsProcessTable());
  const parentMap = new Map<number, number>();
  for (const [pid, rec] of procTable.entries()) {
    parentMap.set(pid, rec.parentPid);
  }
  const ancestorPids = collectAncestorPids(process.pid, parentMap);

  const primaryPid = pids[0]!;
  const rec = procTable.get(primaryPid);
  const owner: PortOwnerProcessInfo = {
    port,
    pid: primaryPid,
    processName: rec?.name || `PID-${primaryPid}`,
    commandLine: rec?.commandLine || "",
    executablePath: rec?.executablePath || "",
    scope: "windows",
  };
  const classified = classifyPortOwnerProcess(owner, {
    currentPid: process.pid,
    currentPpid: process.ppid,
    ancestorPids,
    managedDataRoots: options?.managedDataRoots,
  });
  return {
    port,
    occupied: true,
    classification: classified.classification,
    owner,
    reason: classified.reason,
  };
}

export function buildWslPortSnapshotScript(): string {
  return [
    "if command -v ss >/dev/null 2>&1; then",
    "  ss -ltnpH 2>/dev/null || ss -ltnp 2>/dev/null || true",
    "fi",
    "echo '===PMX_PS==='",
    "ps -eo pid=,ppid=,comm=,args= 2>/dev/null || true",
  ].join("\n");
}

async function queryWslPortSnapshot(distro: string): Promise<{
  readonly ssMap: Map<number, Array<{ readonly pid: number; readonly processName: string }>>;
  readonly psMap: Map<number, LinuxProcessRecord>;
}> {
  if (process.platform !== "win32" || !distro.trim()) {
    return { ssMap: new Map(), psMap: new Map() };
  }
  try {
    const { stdout } = await execWslBashScript({
      distro: distro.trim(),
      login: false,
      script: buildWslPortSnapshotScript(),
      timeoutMs: 8_000,
    });
    const parts = stdout.split("===PMX_PS===");
    const ssMap = parseLinuxSsListeningOutput(parts[0] ?? "");
    const psMap = parseLinuxPsOutput(parts[1] ?? "");
    return { ssMap, psMap };
  } catch {
    return { ssMap: new Map(), psMap: new Map() };
  }
}

export async function inspectWslPortOwnership(
  distro: string,
  port: number,
  options?: {
    readonly managedDataRoots?: readonly string[];
    readonly snapshotCache?: {
      readonly ssMap: Map<number, Array<{ readonly pid: number; readonly processName: string }>>;
      readonly psMap: Map<number, LinuxProcessRecord>;
    };
  },
): Promise<PortOwnershipInspection> {
  const snap = options?.snapshotCache ?? (await queryWslPortSnapshot(distro));
  const listeners = snap.ssMap.get(port) ?? [];
  if (listeners.length === 0) {
    return { port, occupied: false, classification: "free", owner: null, reason: "WSL 端口空闲" };
  }
  const primary = listeners[0]!;
  const psRec = primary.pid > 0 ? snap.psMap.get(primary.pid) : undefined;
  const owner: PortOwnerProcessInfo = {
    port,
    pid: primary.pid,
    processName: psRec?.comm || primary.processName || "unknown",
    commandLine: psRec?.args || primary.processName || "",
    scope: "wsl",
  };
  const classified = classifyPortOwnerProcess(owner, {
    // WSL 内进程 PID 空间独立于 Windows 宿主，不与 Windows process.pid 冲突
    currentPid: -1,
    currentPpid: -1,
    managedDataRoots: options?.managedDataRoots,
  });
  return {
    port,
    occupied: true,
    classification: classified.classification,
    owner,
    reason: classified.reason,
  };
}

export async function forceKillVerifiedWindowsSameKindPid(
  pid: number,
  options?: { readonly managedDataRoots?: readonly string[] },
): Promise<boolean> {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 4 || pid === process.pid) {
    return false;
  }
  // 终止前再次核查 Win32_Process，防止 PID 复导致误杀异类/受保护进程
  const procTable = await queryWindowsProcessTable();
  const rec = procTable.get(pid);
  if (!rec) return true;
  const parentMap = new Map<number, number>();
  for (const [p, r] of procTable.entries()) {
    parentMap.set(p, r.parentPid);
  }
  const ancestorPids = collectAncestorPids(process.pid, parentMap);
  const verdict = classifyPortOwnerProcess(
    {
      port: 0,
      pid,
      processName: rec.name,
      commandLine: rec.commandLine,
      executablePath: rec.executablePath,
      scope: "windows",
    },
    {
      currentPid: process.pid,
      currentPpid: process.ppid,
      ancestorPids,
      managedDataRoots: options?.managedDataRoots,
    },
  );
  if (verdict.classification !== "same_kind") {
    return false;
  }
  try {
    await execFileAsync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

async function queryNativeLinuxPortSnapshot(): Promise<{
  readonly ssMap: Map<number, Array<{ readonly pid: number; readonly processName: string }>>;
  readonly psMap: Map<number, LinuxProcessRecord>;
}> {
  if (process.platform !== "linux") {
    return { ssMap: new Map(), psMap: new Map() };
  }
  try {
    const { stdout } = await execLinuxBashScript({
      transport: { kind: "native", login: false },
      script: buildWslPortSnapshotScript(),
      timeoutMs: 8_000,
    });
    const parts = stdout.split("===PMX_PS===");
    const ssMap = parseLinuxSsListeningOutput(parts[0] ?? "");
    const psMap = parseLinuxPsOutput(parts[1] ?? "");
    return { ssMap, psMap };
  } catch {
    return { ssMap: new Map(), psMap: new Map() };
  }
}

export async function inspectNativeLinuxPortOwnership(
  port: number,
  options?: {
    readonly managedDataRoots?: readonly string[];
    readonly snapshotCache?: {
      readonly ssMap: Map<number, Array<{ readonly pid: number; readonly processName: string }>>;
      readonly psMap: Map<number, LinuxProcessRecord>;
    };
  },
): Promise<PortOwnershipInspection> {
  const snap = options?.snapshotCache ?? (await queryNativeLinuxPortSnapshot());
  const listeners = snap.ssMap.get(port) ?? [];
  if (listeners.length === 0) {
    const bindable = await canBindLocalTcpPort(port);
    if (bindable) {
      return {
        port,
        occupied: false,
        classification: "free",
        owner: null,
        reason: "Linux 端口空闲",
      };
    }
    return {
      port,
      occupied: true,
      classification: "foreign",
      owner: {
        port,
        pid: -1,
        processName: "unknown",
        commandLine: "",
        scope: "linux",
      },
      reason: "端口无法绑定但 ss 未返回监听 PID，按异类进程保护处理",
    };
  }
  const primary = listeners[0]!;
  const psRec = primary.pid > 0 ? snap.psMap.get(primary.pid) : undefined;
  const parentMap = new Map<number, number>();
  for (const [pid, rec] of snap.psMap.entries()) {
    parentMap.set(pid, rec.parentPid);
  }
  const ancestorPids = collectAncestorPids(process.pid, parentMap);
  const owner: PortOwnerProcessInfo = {
    port,
    pid: primary.pid,
    processName: psRec?.comm || primary.processName || "unknown",
    commandLine: psRec?.args || primary.processName || "",
    scope: "linux",
  };
  const classified = classifyPortOwnerProcess(owner, {
    currentPid: process.pid,
    currentPpid: process.ppid,
    ancestorPids,
    managedDataRoots: options?.managedDataRoots,
  });
  return {
    port,
    occupied: true,
    classification: classified.classification,
    owner,
    reason: classified.reason,
  };
}

export async function forceKillVerifiedNativeLinuxSameKindPid(
  pid: number,
  options?: { readonly managedDataRoots?: readonly string[] },
): Promise<boolean> {
  if (process.platform !== "linux" || !Number.isInteger(pid) || pid <= 4 || pid === process.pid) {
    return false;
  }
  const snap = await queryNativeLinuxPortSnapshot();
  const rec = snap.psMap.get(pid);
  if (!rec) return true;
  const parentMap = new Map<number, number>();
  for (const [p, r] of snap.psMap.entries()) {
    parentMap.set(p, r.parentPid);
  }
  const ancestorPids = collectAncestorPids(process.pid, parentMap);
  const verdict = classifyPortOwnerProcess(
    {
      port: 0,
      pid,
      processName: rec.comm,
      commandLine: rec.args,
      scope: "linux",
    },
    {
      currentPid: process.pid,
      currentPpid: process.ppid,
      ancestorPids,
      managedDataRoots: options?.managedDataRoots,
    },
  );
  if (verdict.classification !== "same_kind") {
    return false;
  }
  try {
    await execLinuxBashScript({
      transport: { kind: "native", login: false },
      script: `kill -TERM ${pid} 2>/dev/null || true; sleep 0.6; if kill -0 ${pid} 2>/dev/null; then kill -KILL ${pid} 2>/dev/null || true; fi`,
      timeoutMs: 6_000,
    });
    return true;
  } catch {
    return false;
  }
}

export async function forceKillVerifiedWslSameKindPid(
  distro: string,
  pid: number,
  options?: { readonly managedDataRoots?: readonly string[] },
): Promise<boolean> {
  if (process.platform !== "win32" || !distro.trim() || !Number.isInteger(pid) || pid <= 4) {
    return false;
  }
  const snap = await queryWslPortSnapshot(distro);
  const rec = snap.psMap.get(pid);
  if (!rec) return true;
  const verdict = classifyPortOwnerProcess(
    {
      port: 0,
      pid,
      processName: rec.comm,
      commandLine: rec.args,
      scope: "wsl",
    },
    {
      currentPid: -1,
      currentPpid: -1,
      managedDataRoots: options?.managedDataRoots,
    },
  );
  if (verdict.classification !== "same_kind") {
    return false;
  }
  try {
    await execWslBashScript({
      distro: distro.trim(),
      login: false,
      script: `kill -TERM ${pid} 2>/dev/null || true; sleep 0.6; if kill -0 ${pid} 2>/dev/null; then kill -KILL ${pid} 2>/dev/null || true; fi`,
      timeoutMs: 6_000,
    });
    return true;
  } catch {
    return false;
  }
}

function formatOwnerLabel(owner: PortOwnerProcessInfo | null): string {
  if (!owner) return "未知外部进程";
  const name = owner.processName?.trim() || "未知进程";
  return owner.pid > 0 ? `${name} (PID ${owner.pid})` : name;
}

/**
 * 启动前端口归属预检编排：
 * - 空闲端口直接放行；
 * - 同类残留进程：先执行优雅停止（最多等待 5s），超时仅精准终止二次核实后的同类 PID；
 * - 异类 / 受保护进程：**绝不终止**！可配置端口自动向上寻址首个空闲端口并回报重分配信息；
 *   固定端口（如 Windows 模式下 NeroNet 5100）被异类占用时返回带进程名与 PID 的清晰阻塞报错。
 */
export async function preflightPorts(
  items: readonly PortPreflightRequestItem[],
  options: PortPreflightOptions = {},
): Promise<PortPreflightSummary> {
  const gracefulWaitTimeoutMs = options.gracefulWaitTimeoutMs ?? 5_000;
  const pollIntervalMs = options.pollIntervalMs ?? 350;
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((r) => {
        const t = setTimeout(r, ms);
        if (typeof t.unref === "function") t.unref();
      }));

  // 批处理缓存同一轮探测的系统快照，避免重复拉起 PowerShell / wsl.exe
  let winNetstatCache: Map<number, number[]> | undefined;
  let winProcTableCache: Map<number, WindowsProcessRecord> | undefined;
  let wslSnapCache:
    | {
        readonly ssMap: Map<number, Array<{ readonly pid: number; readonly processName: string }>>;
        readonly psMap: Map<number, LinuxProcessRecord>;
      }
    | undefined;
  let linuxSnapCache:
    | {
        readonly ssMap: Map<number, Array<{ readonly pid: number; readonly processName: string }>>;
        readonly psMap: Map<number, LinuxProcessRecord>;
      }
    | undefined;

  const invalidateCache = (scope: PortOwnershipScope) => {
    if (scope === "windows") {
      winNetstatCache = undefined;
      winProcTableCache = undefined;
    } else if (scope === "linux") {
      linuxSnapCache = undefined;
    } else {
      wslSnapCache = undefined;
    }
  };

  const inspectPort = async (
    port: number,
    scope: PortOwnershipScope,
  ): Promise<PortOwnershipInspection> => {
    if (options.inspectPort) {
      return options.inspectPort(port, scope);
    }
    if (scope === "linux") {
      if (!linuxSnapCache) {
        linuxSnapCache = await queryNativeLinuxPortSnapshot();
      }
      return inspectNativeLinuxPortOwnership(port, {
        managedDataRoots: options.managedDataRoots,
        snapshotCache: linuxSnapCache,
      });
    }
    if (scope === "wsl") {
      const distro = options.wslDistro?.trim() ?? "";
      if (!distro) {
        return {
          port,
          occupied: false,
          classification: "free",
          owner: null,
          reason: "未指定 WSL 发行版",
        };
      }
      if (!wslSnapCache) {
        wslSnapCache = await queryWslPortSnapshot(distro);
      }
      return inspectWslPortOwnership(distro, port, {
        managedDataRoots: options.managedDataRoots,
        snapshotCache: wslSnapCache,
      });
    }
    if (!winNetstatCache) {
      winNetstatCache = await queryWindowsNetstatMap();
    }
    const pids = winNetstatCache.get(port);
    if (pids && pids.length > 0 && !winProcTableCache) {
      winProcTableCache = await queryWindowsProcessTable();
    }
    return inspectWindowsPortOwnership(port, {
      managedDataRoots: options.managedDataRoots,
      netstatCache: winNetstatCache,
      processTableCache: winProcTableCache,
    });
  };

  const isPortAvailable = async (port: number, scope: PortOwnershipScope): Promise<boolean> => {
    if (options.isPortAvailable) {
      return options.isPortAvailable(port, scope);
    }
    if (options.inspectPort) {
      const res = await options.inspectPort(port, scope);
      return !res.occupied;
    }
    if (scope === "linux") {
      if (!linuxSnapCache) {
        linuxSnapCache = await queryNativeLinuxPortSnapshot();
      }
      if ((linuxSnapCache.ssMap.get(port)?.length ?? 0) > 0) {
        return false;
      }
      return canBindLocalTcpPort(port);
    }
    if (scope === "wsl") {
      const distro = options.wslDistro?.trim() ?? "";
      if (!distro) return true;
      if (!wslSnapCache) {
        wslSnapCache = await queryWslPortSnapshot(distro);
      }
      return !wslSnapCache.ssMap.get(port)?.length;
    }
    if (!winNetstatCache) {
      winNetstatCache = await queryWindowsNetstatMap();
    }
    if ((winNetstatCache.get(port)?.length ?? 0) > 0) {
      return false;
    }
    return canBindLocalTcpPort(port);
  };

  const forceKillSameKind = async (pid: number, scope: PortOwnershipScope): Promise<boolean> => {
    if (options.forceKillSameKindPid) {
      return options.forceKillSameKindPid(pid, scope);
    }
    if (scope === "linux") {
      return forceKillVerifiedNativeLinuxSameKindPid(pid, {
        managedDataRoots: options.managedDataRoots,
      });
    }
    if (scope === "wsl") {
      const distro = options.wslDistro?.trim() ?? "";
      return distro
        ? forceKillVerifiedWslSameKindPid(distro, pid, {
            managedDataRoots: options.managedDataRoots,
          })
        : false;
    }
    return forceKillVerifiedWindowsSameKindPid(pid, { managedDataRoots: options.managedDataRoots });
  };

  const reserved = new Set<string>();
  const gracefulStopRan = new Set<PortOwnershipScope>();
  const results: PortPreflightItemResult[] = [];
  const reassignments: QqPortReassignmentInfo[] = [];
  const blockingErrors: string[] = [];

  for (const item of items) {
    const scopeKey = (p: number) => `${item.scope}:${p}`;
    let inspection = await inspectPort(item.port, item.scope);
    let releasedSameKind = false;

    if (inspection.occupied && inspection.classification === "same_kind" && inspection.owner) {
      const ownerLabel = formatOwnerLabel(inspection.owner);
      options.log?.(
        "info",
        `检测到同类残留进程 ${ownerLabel} 占用 ${item.name} 端口 ${item.port}，先执行优雅释放（最多等待 ${Math.round(gracefulWaitTimeoutMs / 1000)}s）…`,
      );
      if (!gracefulStopRan.has(item.scope)) {
        gracefulStopRan.add(item.scope);
        try {
          await options.gracefulStopSameKind?.(item.scope);
        } catch (err) {
          options.log?.(
            "warn",
            `调用优雅停止脚本释放端口 ${item.port} 时出现告警：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const deadline = Date.now() + gracefulWaitTimeoutMs;
      while (Date.now() < deadline) {
        invalidateCache(item.scope);
        inspection = await inspectPort(item.port, item.scope);
        if (!inspection.occupied) {
          releasedSameKind = true;
          break;
        }
        await sleep(pollIntervalMs);
      }

      if (inspection.occupied && inspection.classification === "same_kind" && inspection.owner) {
        options.log?.(
          "warn",
          `优雅释放超时，精准终止核实后的同类残留进程 ${formatOwnerLabel(inspection.owner)} 以释放端口 ${item.port}。`,
        );
        await forceKillSameKind(inspection.owner.pid, item.scope);
        await sleep(Math.min(600, pollIntervalMs * 2));
        invalidateCache(item.scope);
        inspection = await inspectPort(item.port, item.scope);
        if (!inspection.occupied) {
          releasedSameKind = true;
        }
      }
    }

    if (!inspection.occupied && !reserved.has(scopeKey(item.port))) {
      reserved.add(scopeKey(item.port));
      results.push({
        name: item.name,
        originalPort: item.port,
        assignedPort: item.port,
        reassigned: false,
        releasedSameKind,
        blocked: false,
        foreignProcess: null,
        owner: null,
        message: releasedSameKind ? `已释放同类残留占用的端口 ${item.port} (${item.name})。` : null,
      });
      continue;
    }

    // 端口仍被异类 / 受保护进程占用（或已被同批另一服务预留）-> 绝不终止异类进程！
    const foreignProcess = formatOwnerLabel(inspection.owner);
    if (item.configurable) {
      const maxOffset = Math.max(1, item.maxScanOffset ?? 64);
      let foundPort: number | null = null;
      for (let offset = 1; offset <= maxOffset; offset += 1) {
        const candidate = item.port + offset;
        if (candidate > 65535) break;
        if (reserved.has(scopeKey(candidate))) continue;
        if (await isPortAvailable(candidate, item.scope)) {
          foundPort = candidate;
          break;
        }
      }
      if (foundPort !== null) {
        reserved.add(scopeKey(foundPort));
        const msg = `端口 ${item.port} (${item.name}) 被外部进程 ${foreignProcess} 占用，已自动规避至空闲端口 ${foundPort}（未终止外部进程）。`;
        options.log?.("warn", msg);
        reassignments.push({
          name: item.name,
          originalPort: item.port,
          assignedPort: foundPort,
          foreignProcess,
        });
        results.push({
          name: item.name,
          originalPort: item.port,
          assignedPort: foundPort,
          reassigned: true,
          releasedSameKind,
          blocked: false,
          foreignProcess,
          owner: inspection.owner,
          message: msg,
        });
        continue;
      }

      const failMsg = `端口 ${item.port} (${item.name}) 被外部进程 ${foreignProcess} 占用，且在 ${item.port + 1}..${Math.min(65535, item.port + maxOffset)} 范围内未找到空闲端口。`;
      blockingErrors.push(failMsg);
      results.push({
        name: item.name,
        originalPort: item.port,
        assignedPort: item.port,
        reassigned: false,
        releasedSameKind,
        blocked: true,
        foreignProcess,
        owner: inspection.owner,
        message: failMsg,
      });
      continue;
    }

    // 不可配置固定端口（例如 NeroNet 固定状态端口 5100）被异类占用：给出清晰诊断报错
    const blockMsg =
      item.scope === "windows"
        ? `NeroNet 固定状态端口 ${item.port} 已被外部进程 ${foreignProcess} 占用（为保障安全绝不终止异类进程）。请先关闭或迁移占用端口 ${item.port} 的程序，或切换至「WSL2 Linux 隔离运行」模式（WSL 独立命名空间完全免疫 Windows 5100 端口冲突）。`
        : item.scope === "linux"
          ? `本机 NeroNet 固定状态端口 ${item.port} 已被外部进程 ${foreignProcess} 占用（为保障安全绝不终止异类进程）。请先释放端口 ${item.port} 后重试，或切换至「外部 OneBot v11」模式。`
          : `WSL 内 NeroNet 固定状态端口 ${item.port} 已被外部进程 ${foreignProcess} 占用（为保障安全绝不终止异类进程）。请在 WSL 中释放端口 ${item.port} 后重试。`;
    options.log?.("error", blockMsg);
    blockingErrors.push(blockMsg);
    results.push({
      name: item.name,
      originalPort: item.port,
      assignedPort: item.port,
      reassigned: false,
      releasedSameKind,
      blocked: true,
      foreignProcess,
      owner: inspection.owner,
      message: blockMsg,
    });
  }

  return {
    ok: blockingErrors.length === 0,
    items: results,
    reassignments,
    blockingErrors,
  };
}

export const portOwnershipGuard = {
  preflightPorts,
  classifyPortOwnerProcess,
  inspectWindowsPortOwnership,
  inspectWslPortOwnership,
  inspectNativeLinuxPortOwnership,
  parseWindowsNetstatListeningPids,
  parseWindowsWin32ProcessJson,
  parseLinuxSsListeningOutput,
  parseLinuxPsOutput,
  collectAncestorPids,
};
