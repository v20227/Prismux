import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as http from "node:http";
import { promisify } from "node:util";
import type {
  NeroNetStatusProbe,
  QqEnvironmentReport,
  QqModeAvailability,
  QqProcessInfo,
  WslDependencyReport,
  WslDistroInfo,
} from "./types.js";
import { execWslBashScript, resolveNeutralWslCwd } from "./wslExec.js";
import { execLinuxBashScript, type LinuxWorkdirName } from "./linuxHostExec.js";
import { parseNeroNetStatusProbePayload } from "./winLaunch.js";

const execFileAsync = promisify(execFile);

const COMMON_WINDOWS_QQ_PATHS: readonly string[] = [
  "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
  "C:\\Program Files (x86)\\Tencent\\QQNT\\QQ.exe",
  "D:\\Program Files\\Tencent\\QQNT\\QQ.exe",
  "D:\\Tencent\\QQNT\\QQ.exe",
  "E:\\Program Files\\Tencent\\QQNT\\QQ.exe",
];

export function decodeWslOutput(buffer: Buffer): string {
  // wsl.exe on Windows outputs UTF-16LE with null bytes between ASCII chars.
  let zeroBytes = 0;
  const sampleLen = Math.min(buffer.byteLength, 200);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) zeroBytes += 1;
  }
  const text = zeroBytes > sampleLen * 0.2 ? buffer.toString("utf16le") : buffer.toString("utf8");
  return text.replace(/^\uFEFF/, "").replace(/\0/g, "");
}

export function parseWslListVerbose(rawText: string): WslDistroInfo[] {
  const distros: WslDistroInfo[] = [];
  const lines = rawText.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^NAME\s+STATE\s+VERSION$/i.test(trimmed)) continue;
    const isDefault = trimmed.startsWith("*");
    const normalized = isDefault ? trimmed.slice(1).trim() : trimmed;
    const match = /^(.+?)\s{2,}(\S+)\s{2,}(\d+)$/.exec(normalized);
    if (!match) continue;
    const name = match[1]!.trim();
    const state = match[2]!.trim();
    const version = Number.parseInt(match[3]!, 10);
    if (!name || !Number.isFinite(version)) continue;
    // Skip Docker Desktop internal helper distros
    if (name === "docker-desktop" || name === "docker-desktop-data") continue;
    distros.push({ name, state, version, isDefault });
  }
  return distros;
}

export async function detectWindowsQqExecutableFromRegistry(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const psScript = `
$keys = @(
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ',
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Tencent\\QQNT',
  'HKCU:\\SOFTWARE\\Tencent\\QQNT'
)
foreach ($k in $keys) {
  if (Test-Path $k) {
    $p = Get-ItemProperty -Path $k -ErrorAction SilentlyContinue
    foreach ($field in @('InstallLocation', 'Install', 'UninstallString', 'DisplayIcon')) {
      $val = $p.$field
      if ($val) {
        $clean = ($val -replace '"','').Split(',')[0].Trim()
        if ($clean -match 'QQ\\.exe$' -and (Test-Path $clean)) { Write-Output $clean; exit 0 }
        $dir = if (Test-Path $clean -PathType Container) { $clean } else { Split-Path -Parent $clean }
        if ($dir) {
          $exe = Join-Path $dir 'QQ.exe'
          if (Test-Path $exe) { Write-Output $exe; exit 0 }
        }
      }
    }
  }
}
`.trim();
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, timeout: 6_000 },
    );
    const found = stdout.trim().split(/\r?\n/)[0]?.trim();
    return found && existsSync(found) ? found : null;
  } catch {
    return null;
  }
}

export function detectWindowsQqExecutable(customPath?: string): string | null {
  if (customPath && customPath.trim().length > 0 && existsSync(customPath.trim())) {
    return customPath.trim();
  }
  if (process.platform !== "win32") {
    return null;
  }
  for (const candidate of COMMON_WINDOWS_QQ_PATHS) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  const localAppData = process.env["LOCALAPPDATA"];
  if (localAppData) {
    const localCandidate = `${localAppData}\\Tencent\\QQNT\\QQ.exe`;
    if (existsSync(localCandidate)) {
      return localCandidate;
    }
  }
  return null;
}

export async function listRunningWindowsQqProcesses(): Promise<QqProcessInfo[]> {
  if (process.platform !== "win32") {
    return [];
  }
  const psScript = `
$procs = Get-Process -Name 'QQ' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -match 'QQNT' -or $_.MainWindowHandle -ne 0) }
$grouped = $procs | Where-Object { $_.MainWindowTitle -ne '' -or $_.WorkingSet64 -gt 45MB } | Sort-Object -Property WorkingSet64 -Descending
$items = @()
foreach ($p in $grouped) {
  $items += [PSCustomObject]@{
    pid = [int]$p.Id
    name = [string]$p.ProcessName
    windowTitle = [string]$p.MainWindowTitle
    executablePath = [string]$p.Path
    memoryMb = [math]::Round($p.WorkingSet64 / 1MB, 1)
  }
}
if ($items.Count -eq 0) { '[]' } else { $items | ConvertTo-Json -Compress -AsArray }
`.trim();
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, timeout: 8_000 },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed) as unknown;
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const results: QqProcessInfo[] = [];
    for (const item of arr) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item as Record<string, unknown>;
      const pid = typeof rec["pid"] === "number" ? rec["pid"] : Number(rec["pid"]);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      results.push({
        pid,
        name: typeof rec["name"] === "string" ? rec["name"] : "QQ",
        windowTitle: typeof rec["windowTitle"] === "string" ? rec["windowTitle"] : "",
        executablePath: typeof rec["executablePath"] === "string" ? rec["executablePath"] : "",
        memoryMb: typeof rec["memoryMb"] === "number" ? rec["memoryMb"] : 0,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function listWslDistros(): Promise<{
  available: boolean;
  distros: WslDistroInfo[];
}> {
  if (process.platform !== "win32") {
    return { available: false, distros: [] };
  }
  try {
    const { stdout } = await execFileAsync("wsl.exe", ["-l", "-v"], {
      cwd: resolveNeutralWslCwd(),
      windowsHide: true,
      encoding: "buffer",
      timeout: 8_000,
    });
    const decoded = decodeWslOutput(stdout);
    const distros = parseWslListVerbose(decoded);
    return { available: distros.length > 0, distros };
  } catch {
    return { available: false, distros: [] };
  }
}

export function buildWslDependencyProbeScript(
  workdirName: LinuxWorkdirName = ".prismux-qq-wsl",
): string {
  return [
    'NODE_BIN=""',
    `if [ -n "\${HOME:-}" ] && [ -x "$HOME/${workdirName}/neronet/node" ]; then`,
    `  NODE_BIN="$HOME/${workdirName}/neronet/node"`,
    "elif command -v node >/dev/null 2>&1; then",
    "  NODE_BIN=$(command -v node)",
    "elif [ -x /usr/local/bin/node ]; then",
    "  NODE_BIN=/usr/local/bin/node",
    "fi",
    'NODE_VER=$([ -n "$NODE_BIN" ] && "$NODE_BIN" -v 2>/dev/null || true)',
    "HAS_XVFB=$(command -v Xvfb >/dev/null 2>&1 && echo 1 || echo 0)",
    "QQ_BIN=$([ -x /opt/QQ/qq ] && echo /opt/QQ/qq || (command -v qq 2>/dev/null || true))",
    "MISSING_QQ_LIBS=''",
    'if [ -n "$QQ_BIN" ] && command -v ldd >/dev/null 2>&1; then',
    "  MISSING_QQ_LIBS=$(ldd \"$QQ_BIN\" 2>/dev/null | awk '/not found/{print $1}' | sort -u | paste -sd, - || true)",
    "fi",
    'HAS_QQ=$([ -n "$QQ_BIN" ] && [ -z "$MISSING_QQ_LIBS" ] && echo 1 || echo 0)',
    "HAS_CAP=$( (command -v import >/dev/null 2>&1 || command -v xwd >/dev/null 2>&1 || command -v scrot >/dev/null 2>&1) && echo 1 || echo 0)",
    `HAS_NN=$([ -n "\${HOME:-}" ] && [ -f "$HOME/${workdirName}/neronet/app/index.mjs" ] && echo 1 || echo 0)`,
    'printf \'%s|%s|%s|%s|%s|%s\\n\' "$NODE_VER" "$HAS_XVFB" "$HAS_QQ" "$HAS_CAP" "$HAS_NN" "$MISSING_QQ_LIBS"',
  ].join("\n");
}

function parseLinuxDependencyProbeOutput(distro: string, stdout: string): WslDependencyReport {
  const line = stdout.trim().split(/\r?\n/).pop() ?? "";
  const [nodeVerRaw, xvfbRaw, qqRaw, capRaw, nnRaw, missingLibsRaw] = line.split("|");
  const nodeVersion = nodeVerRaw && nodeVerRaw.trim().length > 0 ? nodeVerRaw.trim() : null;
  const majorMatch = nodeVersion ? /^v(\d+)/.exec(nodeVersion) : null;
  const hasNode24 = majorMatch !== null && Number.parseInt(majorMatch[1]!, 10) >= 24;
  const linuxQqMissingLibs = (missingLibsRaw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return {
    distro,
    hasNode24,
    nodeVersion,
    hasXvfb: xvfbRaw === "1",
    hasLinuxQq: qqRaw === "1" && linuxQqMissingLibs.length === 0,
    hasCaptureTool: capRaw === "1",
    hasNeroNet: nnRaw === "1",
    ...(linuxQqMissingLibs.length > 0 ? { linuxQqMissingLibs } : {}),
  };
}

export async function inspectWslDistroDependencies(distro: string): Promise<WslDependencyReport> {
  const probeCmd = buildWslDependencyProbeScript(".prismux-qq-wsl");

  try {
    const { stdout } = await execWslBashScript({
      distro,
      script: probeCmd,
      timeoutMs: 20_000,
    });
    return parseLinuxDependencyProbeOutput(distro, stdout);
  } catch {
    return {
      distro,
      hasNode24: false,
      nodeVersion: null,
      hasXvfb: false,
      hasLinuxQq: false,
      hasCaptureTool: false,
      hasNeroNet: false,
    };
  }
}

export async function inspectLinuxNativeDependencies(): Promise<WslDependencyReport> {
  if (process.platform !== "linux") {
    return {
      distro: "linux-native",
      hasNode24: false,
      nodeVersion: null,
      hasXvfb: false,
      hasLinuxQq: false,
      hasCaptureTool: false,
      hasNeroNet: false,
    };
  }
  const probeCmd = buildWslDependencyProbeScript(".prismux-qq-linux");
  try {
    const { stdout } = await execLinuxBashScript({
      transport: { kind: "native", workdirName: ".prismux-qq-linux" },
      script: probeCmd,
      timeoutMs: 15_000,
    });
    return parseLinuxDependencyProbeOutput("linux-native", stdout);
  } catch {
    return {
      distro: "linux-native",
      hasNode24: false,
      nodeVersion: null,
      hasXvfb: false,
      hasLinuxQq: false,
      hasCaptureTool: false,
      hasNeroNet: false,
    };
  }
}

export async function probeNeroNetStatusEndpoint(
  port: number,
  host = "127.0.0.1",
  timeoutMs = 2500,
): Promise<NeroNetStatusProbe> {
  return new Promise<NeroNetStatusProbe>((resolveProbe) => {
    const req = http.get(
      {
        host,
        port,
        path: "/status?format=json",
        headers: { accept: "application/json" },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const statusCode = res.statusCode ?? 0;
          const raw = Buffer.concat(chunks).toString("utf8");
          resolveProbe(parseNeroNetStatusProbePayload(statusCode, raw));
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolveProbe({
        reachable: false,
        ready: false,
        waitingForLogin: false,
        state: "unreachable",
        reason: "status_timeout",
        selfId: null,
        rawStatusCode: null,
      });
    });
    req.on("error", () => {
      resolveProbe({
        reachable: false,
        ready: false,
        waitingForLogin: false,
        state: "unreachable",
        reason: null,
        selfId: null,
        rawStatusCode: null,
      });
    });
  });
}

export async function buildQqEnvironmentReport(options: {
  neronetWinInstalled: boolean;
  neronetWinDir: string;
  customQqPath?: string;
  preferredWslDistro?: string;
  platformOverride?: string;
  linuxNativeInspector?: () => Promise<WslDependencyReport>;
}): Promise<QqEnvironmentReport> {
  const hostPlatform = options.platformOverride ?? process.platform;
  const isWin = hostPlatform === "win32";
  const isLinux = hostPlatform === "linux";
  const [runningQqProcesses, wslInfo, registryQqExecutable, linuxNativeReport] = await Promise.all([
    isWin ? listRunningWindowsQqProcesses() : Promise.resolve([]),
    isWin ? listWslDistros() : Promise.resolve({ available: false, distros: [] }),
    isWin ? detectWindowsQqExecutableFromRegistry() : Promise.resolve(null),
    isLinux
      ? (options.linuxNativeInspector ?? inspectLinuxNativeDependencies)()
      : Promise.resolve(null),
  ]);

  const windowsQqExecutable =
    detectWindowsQqExecutable(options.customQqPath) ??
    registryQqExecutable ??
    runningQqProcesses.find((p) => p.executablePath.length > 0)?.executablePath ??
    null;

  const targetDistro =
    (options.preferredWslDistro &&
      wslInfo.distros.find((d) => d.name === options.preferredWslDistro)?.name) ||
    wslInfo.distros.find((d) => d.isDefault && d.version >= 2)?.name ||
    wslInfo.distros.find((d) => d.version >= 2)?.name ||
    wslInfo.distros[0]?.name ||
    null;

  const selectedWslReport = targetDistro ? await inspectWslDistroDependencies(targetDistro) : null;

  const winLocalBlockers: string[] = [];
  if (!isWin) winLocalBlockers.push("当前系统非 Windows，推荐直接使用「外部 OneBot v11 接入」模式");
  if (isWin && !windowsQqExecutable && runningQqProcesses.length === 0) {
    winLocalBlockers.push("未检测到本机 Windows NTQQ 客户端");
  }
  if (!options.neronetWinInstalled) {
    winLocalBlockers.push("尚未按需下载 NeroNet Windows 运行时");
  }

  const winIsolatedBlockers: string[] = [];
  if (!isWin) winIsolatedBlockers.push("当前系统非 Windows");
  if (isWin && !windowsQqExecutable) {
    winIsolatedBlockers.push("未找到 NTQQ 可执行文件（可手动指定便携版 QQ.exe 路径）");
  }
  if (!options.neronetWinInstalled) {
    winIsolatedBlockers.push("尚未按需下载 NeroNet Windows 运行时");
  }

  const wslBlockers: string[] = [];
  if (!isWin) {
    wslBlockers.push("WSL2 模式仅用于 Windows 宿主机");
  } else if (!wslInfo.available || !targetDistro) {
    wslBlockers.push("未检测到可用的 WSL2 Linux 发行版");
  } else if (selectedWslReport) {
    if (!selectedWslReport.hasLinuxQq) {
      const missingLibs = selectedWslReport.linuxQqMissingLibs ?? [];
      wslBlockers.push(
        missingLibs.length > 0
          ? `WSL (${targetDistro}) 的 Linux QQ 缺少系统运行库（${missingLibs.join(", ")}）`
          : `WSL (${targetDistro}) 尚未安装 Linux 版官方 QQ`,
      );
    }
    if (!selectedWslReport.hasXvfb || !selectedWslReport.hasCaptureTool) {
      wslBlockers.push(`WSL (${targetDistro}) 尚未安装 xvfb 或截图工具 (scrot / imagemagick)`);
    }
    if (!selectedWslReport.hasNeroNet)
      wslBlockers.push(`WSL (${targetDistro}) 尚未部署 NeroNet Linux 运行时`);
  }

  const winLocal: QqModeAvailability = {
    mode: "win-local",
    available: isWin,
    readiness: !isWin ? "unavailable" : winLocalBlockers.length === 0 ? "ready" : "needs_setup",
    summary: !isWin
      ? "仅限 Windows 宿主机"
      : runningQqProcesses.length > 0
        ? `检测到 ${runningQqProcesses.length} 个运行中的本机 QQ 进程`
        : windowsQqExecutable
          ? "已检测到本机 NTQQ，登录后可直接挂载"
          : "未检测到本机 NTQQ，请先安装官方 Windows QQ",
    blockers: winLocalBlockers,
  };

  const winIsolated: QqModeAvailability = {
    mode: "win-isolated",
    available: isWin,
    readiness: !isWin ? "unavailable" : winIsolatedBlockers.length === 0 ? "ready" : "needs_setup",
    summary: !isWin
      ? "仅限 Windows 宿主机"
      : windowsQqExecutable
        ? "无 WSL 沙箱独立数据目录，自动保护并排除个人主号 QQ"
        : "需要指定 NTQQ 程序路径以拉起独立隔离实例",
    blockers: winIsolatedBlockers,
  };

  const wslLinux: QqModeAvailability = {
    mode: "wsl-linux",
    available: isWin && wslInfo.available,
    readiness:
      !isWin || !wslInfo.available
        ? "unavailable"
        : wslBlockers.length === 0
          ? "ready"
          : "needs_setup",
    summary: !isWin
      ? "仅限 Windows 宿主机"
      : !wslInfo.available
        ? "未检测到 WSL2 发行版"
        : wslBlockers.length === 0
          ? `WSL2 (${targetDistro}) 环境就绪，支持 Xvfb 无头扫码与 24h 后台运行`
          : `已发现 WSL2 (${targetDistro})，还需补齐 ${wslBlockers.length} 项依赖`,
    blockers: wslBlockers,
  };

  const linuxNativeBlockers: string[] = [];
  if (!isLinux) {
    linuxNativeBlockers.push("原生 Linux 无头托管模式仅用于 Linux 宿主机");
  } else if (linuxNativeReport) {
    if (!linuxNativeReport.hasLinuxQq) {
      const missingLibs = linuxNativeReport.linuxQqMissingLibs ?? [];
      linuxNativeBlockers.push(
        missingLibs.length > 0
          ? `本机 Linux QQ 缺少系统运行库（${missingLibs.join(", ")}）`
          : "本机尚未安装 Linux 版官方 QQ",
      );
    }
    if (!linuxNativeReport.hasXvfb || !linuxNativeReport.hasCaptureTool) {
      linuxNativeBlockers.push("本机尚未安装 xvfb 或截图工具 (scrot / imagemagick)");
    }
    if (!linuxNativeReport.hasNeroNet) {
      linuxNativeBlockers.push("本机尚未部署 NeroNet Linux 运行时");
    }
  }

  const linuxNative: QqModeAvailability = {
    mode: "linux-native",
    available: isLinux,
    readiness: !isLinux
      ? "unavailable"
      : linuxNativeBlockers.length === 0
        ? "ready"
        : "needs_setup",
    summary: !isLinux
      ? "仅限 Linux 宿主机"
      : linuxNativeBlockers.length === 0
        ? "Linux 原生无头托管环境就绪，支持 Xvfb 交互扫码与 127.0.0.1 直连"
        : `检测到 Linux 宿主机，还需补齐 ${linuxNativeBlockers.length} 项依赖即可一键启动`,
    blockers: linuxNativeBlockers,
  };

  const externalOneBot: QqModeAvailability = {
    mode: "external-onebot",
    available: true,
    readiness: "ready",
    summary:
      isWin || isLinux
        ? "全平台通用 · 免本机托管，直接连接已有 NapCatQQ / Lagrange.Core / 远端 OneBot v11 服务"
        : "当前平台推荐 · 免本机 NeroNet 托管，直接连接 NapCatQQ (Docker) / Lagrange.Core 等 OneBot v11 服务",
    blockers: [],
  };

  return {
    platform: hostPlatform,
    checkedAt: Date.now(),
    nodeVersion: process.version,
    windowsQqExecutable,
    runningQqProcesses,
    neronetWinInstalled: options.neronetWinInstalled,
    neronetWinDir: options.neronetWinDir,
    wslAvailable: wslInfo.available,
    wslDistros: wslInfo.distros,
    selectedWslReport,
    linuxNativeReport,
    modes: {
      "win-local": winLocal,
      "win-isolated": winIsolated,
      "wsl-linux": wslLinux,
      "linux-native": linuxNative,
      "external-onebot": externalOneBot,
    },
  };
}
