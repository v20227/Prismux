import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
} from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import { join, resolve } from "node:path";
import { inspectLinuxNativeDependencies, inspectWslDistroDependencies } from "./environment.js";
import {
  buildLinuxWorkdirGuardLines,
  execLinuxBashScript,
  type LinuxWorkdirName,
} from "./linuxHostExec.js";
import {
  isNonSymlinkDirectory,
  isPathStrictlyInside,
  isRegularNonSymlinkFile,
} from "./fsSecurity.js";
import type { QqLogRingBuffer } from "./logRingBuffer.js";
import {
  downloadFileAccelerated,
  formatMegabytes,
  formatTransferSpeed,
  type NeroNetRuntimeManager,
} from "./neronetManager.js";
import type { NeroNetInstallProgress, WslDependencyReport } from "./types.js";
import {
  buildWslWorkdirGuardLines,
  execWslBashScript,
  shellQuotePosix,
  validateWslDistroName,
} from "./wslExec.js";
import { PLUGIN_QQ_USER_AGENT } from "../version.js";

/**
 * Lightweight, durable upstream metadata endpoints bundled inside @prismux/plugin-qq.
 * Large binaries (Windows NTQQ, Linux QQ .deb, NeroNet archives) are always fetched on-demand
 * from official upstream sources rather than bloated into the plugin package.
 */
export const QQ_UPSTREAM_SOURCES = {
  pcConfigUrl: "https://qq-web.cdn-go.cn/im.qq.com_new/latest/rainbow/pcConfig.json",
  windowsRainbowConfigUrl: "https://cdn-go.cn/qq-web/im.qq.com_new/latest/rainbow/windowsConfig.js",
  linuxRainbowConfigUrl: "https://cdn-go.cn/qq-web/im.qq.com_new/latest/rainbow/linuxConfig.js",
  urlSignEndpoint: "https://im.qq.com/http2rpc/gotrpc/noauth/trpc.qqntv2.urlsign.UrlSign/GetSign",
  officialDownloadPageUrl: "https://im.qq.com/pcqq/index.shtml",
  officialLinuxDownloadPageUrl: "https://im.qq.com/linuxqq/index.shtml",
} as const;

const TENCENT_URL_SIGN_OIDB = JSON.stringify({
  uint32_command: "0x9b8e",
  uint32_service_type: 1,
});

export interface OfficialQqDownloadInfo {
  readonly platform: "windows-x64" | "linux-x64-deb";
  readonly version: string | null;
  readonly downloadUrl: string;
  readonly fallbackPageUrl: string;
}

export function urlHasFileExtension(rawUrl: string | null | undefined, ext: string): boolean {
  if (!rawUrl) return false;
  const normalizedExt = ext.toLowerCase();
  try {
    return new URL(rawUrl).pathname.toLowerCase().endsWith(normalizedExt);
  } catch {
    return rawUrl.split(/[?#]/, 1)[0]!.toLowerCase().endsWith(normalizedExt);
  }
}

async function fetchSmallText(url: string, timeoutMs = 15_000, maxRedirects = 6): Promise<string> {
  return new Promise<string>((resolveText, rejectText) => {
    const go = (current: string, left: number) => {
      const parsed = new URL(current);
      const transport = parsed.protocol === "http:" ? http : https;
      const req = transport.get(
        parsed,
        {
          ...(parsed.hostname.includes(":") ? {} : { family: 4 }),
          headers: { "user-agent": PLUGIN_QQ_USER_AGENT },
          timeout: timeoutMs,
        },
        (res) => {
          const code = res.statusCode ?? 0;
          if (code >= 300 && code < 400 && res.headers.location) {
            res.resume();
            if (left <= 0) {
              rejectText(new Error("Too many redirects."));
              return;
            }
            go(new URL(res.headers.location, current).toString(), left - 1);
            return;
          }
          if (code !== 200) {
            res.resume();
            rejectText(new Error(`HTTP ${code} fetching ${current}`));
            return;
          }
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => resolveText(Buffer.concat(chunks).toString("utf8")));
          res.on("error", rejectText);
        },
      );
      req.on("timeout", () => req.destroy(new Error(`Timed out fetching ${current}`)));
      req.on("error", rejectText);
    };
    go(url, maxRedirects);
  });
}

async function postSmallJson(
  url: string,
  payload: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
  timeoutMs = 10_000,
): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolveJson, rejectJson) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === "http:" ? http : https;
    const body = JSON.stringify(payload);
    const req = transport.request(
      parsed,
      {
        method: "POST",
        ...(parsed.hostname.includes(":") ? {} : { family: 4 }),
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
          "user-agent": PLUGIN_QQ_USER_AGENT,
          ...extraHeaders,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const code = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          if (code < 200 || code >= 300) {
            rejectJson(new Error(`HTTP ${code} posting ${url}`));
            return;
          }
          try {
            const parsedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
            if (
              typeof parsedBody === "object" &&
              parsedBody !== null &&
              !Array.isArray(parsedBody)
            ) {
              resolveJson(parsedBody as Record<string, unknown>);
              return;
            }
            rejectJson(new Error("Unexpected non-object JSON response."));
          } catch (err) {
            rejectJson(err);
          }
        });
        res.on("error", rejectJson);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`Timed out posting ${url}`)));
    req.on("error", rejectJson);
    req.end(body);
  });
}

export async function signTencentQqDownloadUrl(rawUrl: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "qqdl.gtimg.cn") {
    return rawUrl;
  }
  if (parsed.searchParams.has("sign")) {
    return rawUrl;
  }
  try {
    const res = await postSmallJson(
      QQ_UPSTREAM_SOURCES.urlSignEndpoint,
      { url: rawUrl },
      { "x-oidb": TENCENT_URL_SIGN_OIDB },
      10_000,
    );
    const data = res["data"];
    const signedUrl =
      res["retcode"] === 0 &&
      typeof data === "object" &&
      data !== null &&
      typeof (data as Record<string, unknown>)["url"] === "string"
        ? String((data as Record<string, unknown>)["url"]).trim()
        : "";
    if (signedUrl && /^https:\/\//i.test(signedUrl)) {
      return signedUrl;
    }
  } catch {
    // Fall back to unsigned URL if signing endpoint is temporarily unavailable
  }
  return rawUrl;
}

function extractBalancedJsonObject(text: string, openBraceIndex: number): string | null {
  if (openBraceIndex < 0 || text[openBraceIndex] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(openBraceIndex, i + 1);
      }
    }
  }
  return null;
}

export function extractExecErrorDetail(err: unknown): string {
  if (err && typeof err === "object") {
    const record = err as { stderr?: unknown; stdout?: unknown; message?: unknown; code?: unknown };
    const stderrText = typeof record.stderr === "string" ? record.stderr.trim() : "";
    if (stderrText.length > 0) {
      return stderrText.replace(/^(?:WSL 依赖部署失败[：:]\s*)+/u, "").trim() || stderrText;
    }
    const stdoutText = typeof record.stdout === "string" ? record.stdout.trim() : "";
    if (stdoutText.length > 0) {
      return stdoutText.replace(/^(?:WSL 依赖部署失败[：:]\s*)+/u, "").trim() || stdoutText;
    }
    const msgText = typeof record.message === "string" ? record.message.trim() : "";
    if (msgText.length > 0) {
      return msgText.replace(/^(?:WSL 依赖部署失败[：:]\s*)+/u, "").trim() || msgText;
    }
    if (record.code !== undefined && record.code !== null) {
      return `退出码 ${String(record.code)}`;
    }
  }
  const fallback = String(err ?? "").trim();
  return fallback.replace(/^(?:WSL 依赖部署失败[：:]\s*)+/u, "").trim() || "未知错误";
}

export function parseRainbowConfigJson(jsText: string): Record<string, unknown> | null {
  const trimmed = jsText.trim();
  if (!trimmed) return null;

  // 1. Direct JSON payload (e.g. pcConfig.json)
  if (trimmed.startsWith("{")) {
    try {
      const direct = JSON.parse(trimmed) as unknown;
      if (typeof direct === "object" && direct !== null && !Array.isArray(direct)) {
        return direct as Record<string, unknown>;
      }
    } catch {
      // May be wrapped in an IIFE like ;(function(){var params= {...}; ...})()
    }
  }

  // 2. Rainbow JS wrapper: `;(function(){var params= {...}; ...})()` or `var params = {...};`
  const paramsMatch = /\bparams\s*=\s*\{/.exec(trimmed);
  if (paramsMatch) {
    const braceIdx = trimmed.indexOf("{", paramsMatch.index);
    const slice = extractBalancedJsonObject(trimmed, braceIdx);
    if (slice) {
      try {
        const parsed = JSON.parse(slice) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Fall through to generic scan
      }
    }
  }

  // 3. Generic balanced JSON object scan starting at `{"`
  let searchFrom = 0;
  while (searchFrom < trimmed.length) {
    const idx = trimmed.indexOf("{", searchFrom);
    if (idx < 0) break;
    const afterBrace = trimmed.slice(idx + 1).trimStart();
    if (afterBrace.startsWith('"')) {
      const slice = extractBalancedJsonObject(trimmed, idx);
      if (slice) {
        try {
          const parsed = JSON.parse(slice) as unknown;
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // Try next `{`
        }
      }
    }
    searchFrom = idx + 1;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export async function resolveOfficialWindowsQqDownload(): Promise<OfficialQqDownloadInfo> {
  const sources = [
    { url: QQ_UPSTREAM_SOURCES.pcConfigUrl, section: "Windows" as const },
    { url: QQ_UPSTREAM_SOURCES.windowsRainbowConfigUrl, section: null },
  ];
  for (const src of sources) {
    try {
      const text = await fetchSmallText(src.url);
      const root = parseRainbowConfigJson(text);
      const json = src.section ? asRecord(root?.[src.section]) : root;
      const urlCandidate =
        (typeof json?.["ntDownloadX64Url"] === "string" && json["ntDownloadX64Url"]) ||
        (typeof json?.["ntDownloadUrl"] === "string" && json["ntDownloadUrl"]) ||
        (typeof json?.["downloadUrl"] === "string" && json["downloadUrl"]);
      const version =
        typeof json?.["ntVersion"] === "string"
          ? json["ntVersion"]
          : typeof json?.["version"] === "string"
            ? json["version"]
            : null;
      if (urlCandidate && /^https:\/\//i.test(urlCandidate)) {
        const signedUrl = await signTencentQqDownloadUrl(urlCandidate);
        return {
          platform: "windows-x64",
          version,
          downloadUrl: signedUrl,
          fallbackPageUrl: QQ_UPSTREAM_SOURCES.officialDownloadPageUrl,
        };
      }
    } catch {
      // Try next upstream metadata source
    }
  }
  return {
    platform: "windows-x64",
    version: null,
    downloadUrl: QQ_UPSTREAM_SOURCES.officialDownloadPageUrl,
    fallbackPageUrl: QQ_UPSTREAM_SOURCES.officialDownloadPageUrl,
  };
}

export async function resolveOfficialLinuxQqDebDownload(): Promise<OfficialQqDownloadInfo> {
  const sources = [
    { url: QQ_UPSTREAM_SOURCES.pcConfigUrl, section: "Linux" as const },
    { url: QQ_UPSTREAM_SOURCES.linuxRainbowConfigUrl, section: null },
  ];
  for (const src of sources) {
    try {
      const text = await fetchSmallText(src.url);
      const root = parseRainbowConfigJson(text);
      const json = src.section ? asRecord(root?.[src.section]) : root;
      const x64 = asRecord(json?.["x64DownloadUrl"]);
      const debUrl = typeof x64?.["deb"] === "string" ? x64["deb"] : null;
      const version = typeof json?.["version"] === "string" ? json["version"] : null;
      if (debUrl && /^https:\/\//i.test(debUrl)) {
        const signedUrl = await signTencentQqDownloadUrl(debUrl);
        return {
          platform: "linux-x64-deb",
          version,
          downloadUrl: signedUrl,
          fallbackPageUrl: QQ_UPSTREAM_SOURCES.officialLinuxDownloadPageUrl,
        };
      }
    } catch {
      // Try next upstream metadata source
    }
  }
  return {
    platform: "linux-x64-deb",
    version: null,
    downloadUrl: QQ_UPSTREAM_SOURCES.officialLinuxDownloadPageUrl,
    fallbackPageUrl: QQ_UPSTREAM_SOURCES.officialLinuxDownloadPageUrl,
  };
}

const WIN_QQ_INSTALLER_NAME_RE = /^QQNT-Setup-[0-9A-Za-z._-]*\.exe(?:\.part)?$/i;

function removeDirIfEmpty(dirPath: string, boundaryDir: string): void {
  if (!isPathStrictlyInside(dirPath, boundaryDir) || !isNonSymlinkDirectory(dirPath)) {
    return;
  }
  try {
    // rmdirSync is kernel-atomic and refuses non-empty directories, eliminating TOCTOU deletion risk.
    rmdirSync(dirPath);
  } catch {
    // Non-empty or already removed
  }
}

export function pruneStaleWindowsInstallers(runtimeDataDir: string): void {
  const safeRoot = resolve(runtimeDataDir);
  if (!isNonSymlinkDirectory(safeRoot)) return;
  const candidateDirs = [resolve(safeRoot, "tmp", "installers"), resolve(safeRoot, "downloads")];
  for (const dir of candidateDirs) {
    if (!isPathStrictlyInside(dir, safeRoot) || !isNonSymlinkDirectory(dir)) continue;
    try {
      for (const name of readdirSync(dir)) {
        if (!WIN_QQ_INSTALLER_NAME_RE.test(name)) {
          continue;
        }
        const full = resolve(dir, name);
        if (isPathStrictlyInside(full, dir) && isRegularNonSymlinkFile(full)) {
          rmSync(full, { force: true });
        }
      }
      removeDirIfEmpty(dir, safeRoot);
    } catch {
      // Best-effort cleanup
    }
  }
  removeDirIfEmpty(resolve(safeRoot, "tmp"), safeRoot);
}

export async function downloadAndLaunchWindowsQqInstaller(options: {
  runtimeDataDir: string;
  logs: QqLogRingBuffer;
  launchInstaller?: boolean;
  onProgress?: (percent: number, message: string) => void;
  onInstallerExited?: () => void;
}): Promise<{
  ok: boolean;
  installerPath: string | null;
  downloadUrl: string;
  version: string | null;
  launched: boolean;
  message: string;
}> {
  const info = await resolveOfficialWindowsQqDownload();
  if (!urlHasFileExtension(info.downloadUrl, ".exe")) {
    return {
      ok: true,
      installerPath: null,
      downloadUrl: info.fallbackPageUrl,
      version: info.version,
      launched: false,
      message: `请从官方页面下载安装 Windows NTQQ：${info.fallbackPageUrl}`,
    };
  }

  // Sweep any leftover installers or partial files before downloading a fresh copy.
  pruneStaleWindowsInstallers(options.runtimeDataDir);

  const tmpRoot = resolve(options.runtimeDataDir, "tmp");
  const installersDir = resolve(tmpRoot, "installers");
  mkdirSync(installersDir, { recursive: true });
  const fileName = info.version ? `QQNT-Setup-${info.version}-x64.exe` : "QQNT-Setup-x64.exe";
  const destPath = join(installersDir, fileName);
  const tmpPath = `${destPath}.part`;

  options.logs.push(
    "info",
    "provision",
    `开始多线程下载官方 Windows NTQQ 安装包：${info.downloadUrl}`,
  );
  try {
    await downloadFileAccelerated(info.downloadUrl, tmpPath, {
      onProgress: ({ downloadedBytes, totalBytes, speedBytesPerSec }) => {
        const pct =
          totalBytes > 0
            ? Math.min(95, Math.max(5, Math.round((downloadedBytes / totalBytes) * 95)))
            : 40;
        const speedStr = formatTransferSpeed(speedBytesPerSec);
        const sizeStr =
          totalBytes > 0
            ? `${formatMegabytes(downloadedBytes)} / ${formatMegabytes(totalBytes)}`
            : formatMegabytes(downloadedBytes);
        options.onProgress?.(
          pct,
          `正在下载官方 Windows QQ（${sizeStr}${speedStr ? ` · ${speedStr}` : ""}）…`,
        );
      },
    });
    if (existsSync(destPath)) rmSync(destPath, { force: true });
    renameSync(tmpPath, destPath);
    const sizeMb = (statSync(destPath).size / 1024 / 1024).toFixed(1);
    options.logs.push(
      "info",
      "provision",
      `官方 Windows NTQQ 下载完成 (${sizeMb} MB): ${destPath}`,
    );

    let launched = false;
    if (options.launchInstaller !== false && process.platform === "win32") {
      const child = spawn(destPath, [], { detached: true, stdio: "ignore" });
      const cleanupInstallerArtifact = () => {
        try {
          if (isPathStrictlyInside(destPath, installersDir) && isRegularNonSymlinkFile(destPath)) {
            rmSync(destPath, { force: true });
          }
          removeDirIfEmpty(installersDir, options.runtimeDataDir);
          removeDirIfEmpty(tmpRoot, options.runtimeDataDir);
          options.logs.push("info", "provision", "已自动清理临时 Windows QQ 安装程序文件。");
        } catch {
          // Installer may still hold a brief handle; next run will sweep it.
        }
        options.onInstallerExited?.();
      };
      child.once("exit", () => {
        // Delay briefly so Windows releases the installer executable lock before unlinking.
        const timer = setTimeout(cleanupInstallerArtifact, 1_500);
        timer.unref();
      });
      child.unref();
      launched = true;
      options.logs.push(
        "info",
        "provision",
        "已自动唤起官方 Windows QQ 安装向导，安装完成后将自动清理临时安装包。",
      );
    }

    return {
      ok: true,
      installerPath: destPath,
      downloadUrl: info.downloadUrl,
      version: info.version,
      launched,
      message: launched
        ? `已下载官方 Windows QQ (${sizeMb} MB) 并启动安装程序，完成后会自动清理临时安装包。`
        : `已下载官方 Windows QQ 安装包至 ${destPath}`,
    };
  } catch (err) {
    if (isPathStrictlyInside(tmpPath, installersDir) && isRegularNonSymlinkFile(tmpPath)) {
      rmSync(tmpPath, { force: true });
    }
    removeDirIfEmpty(installersDir, options.runtimeDataDir);
    removeDirIfEmpty(tmpRoot, options.runtimeDataDir);
    throw err;
  }
}

export function buildWslProvisionScript(options: {
  wslNeroNetTarballPath: string | null;
  linuxQqDebUrl: string | null;
  wslLinuxQqDebPath?: string | null;
  installXvfb: boolean;
  installLinuxQq: boolean;
  repairLinuxQqLibs?: boolean;
  installNeroNet: boolean;
  workdirName?: LinuxWorkdirName;
}): string {
  const workdirName: LinuxWorkdirName = options.workdirName ?? ".prismux-qq-wsl";
  const guardLines =
    workdirName === ".prismux-qq-wsl"
      ? buildWslWorkdirGuardLines()
      : buildLinuxWorkdirGuardLines(workdirName);
  const lines: string[] = [
    ...guardLines,
    'mkdir -p "${WORKDIR:?}/neronet" "${WORKDIR:?}/data" "${WORKDIR:?}/logs" "${WORKDIR:?}/downloads"',
  ];

  // Always stage user-space NeroNet runtime FIRST so even if system apt/dpkg
  // requires manual sudo later, NeroNet is already extracted and ready.
  if (options.installNeroNet && options.wslNeroNetTarballPath) {
    const quotedTar = shellQuotePosix(options.wslNeroNetTarballPath);
    lines.push(
      "echo '[prismux] Extracting verified NeroNet Linux runtime...'",
      'if [ -L "${WORKDIR:?}/neronet.staging" ] || [ -L "${WORKDIR:?}/neronet" ]; then',
      "  echo '[prismux] Refusing symlink inside WORKDIR.' >&2",
      "  exit 34",
      "fi",
      'rm -rf "${WORKDIR:?}/neronet.staging" && mkdir -p "${WORKDIR:?}/neronet.staging"',
      `tar -xzf ${quotedTar} -C "\${WORKDIR:?}/neronet.staging"`,
      "SUB=$(find \"${WORKDIR:?}/neronet.staging\" -mindepth 1 -maxdepth 4 -name 'index.mjs' -path '*/app/index.mjs' | head -n 1)",
      'if [ -z "$SUB" ]; then',
      "  echo '[prismux] NeroNet tarball did not contain expected app/index.mjs entry.' >&2",
      '  rm -rf "${WORKDIR:?}/neronet.staging"',
      "  exit 35",
      "fi",
      'SRC_ROOT=$(dirname "$(dirname "$SUB")")',
      'rm -rf "${WORKDIR:?}/neronet" && mv "$SRC_ROOT" "${WORKDIR:?}/neronet"',
      'rm -rf "${WORKDIR:?}/neronet.staging"',
      'if [ ! -f "${WORKDIR:?}/neronet/app/index.mjs" ]; then',
      "  echo '[prismux] NeroNet app/index.mjs missing after extraction.' >&2",
      "  exit 35",
      "fi",
      'chmod +x "${WORKDIR:?}/neronet/start.sh" "${WORKDIR:?}/neronet/stop.sh" 2>/dev/null || true',
      `echo '[prismux] NeroNet Linux runtime verified at ~/${workdirName}/neronet.'`,
    );
  }

  const hasLocalDeb = Boolean(
    options.wslLinuxQqDebPath && options.wslLinuxQqDebPath.trim().length > 0,
  );
  const hasRemoteDeb = urlHasFileExtension(options.linuxQqDebUrl, ".deb");
  const shouldRepairQqLibs =
    options.repairLinuxQqLibs === true || (options.installLinuxQq && (hasLocalDeb || hasRemoteDeb));
  const needsApt =
    options.installXvfb ||
    (options.installLinuxQq && (hasLocalDeb || hasRemoteDeb)) ||
    shouldRepairQqLibs;

  // Auto-probe APT mirror reachability with IPv4 + bounded timeouts via temporary APT_CONFIG
  // so dead/throttled default Ubuntu archive mirrors never hang apt-get for 4+ minutes,
  // without mutating the user's permanent /etc/apt/sources.list(.d).
  if (needsApt) {
    lines.push(
      "PMX_APT_TMP_DIR=$(mktemp -d /tmp/prismux-apt-XXXXXX)",
      "trap 'rm -rf \"$PMX_APT_TMP_DIR\"' EXIT",
      'PMX_APT_CONF="$PMX_APT_TMP_DIR/apt.conf"',
      "cat > \"$PMX_APT_CONF\" <<'__PMX_APT_CONF__'",
      'Acquire::ForceIPv4 "true";',
      'Acquire::Retries "2";',
      'Acquire::http::Timeout "15";',
      'Acquire::https::Timeout "15";',
      'DPkg::Lock::Timeout "60";',
      "__PMX_APT_CONF__",
      "if command -v apt-get >/dev/null 2>&1 && command -v curl >/dev/null 2>&1 && [ -r /etc/os-release ]; then",
      "  PMX_OS_ID=$(. /etc/os-release && printf '%s' \"${ID:-}\")",
      "  PMX_CODENAME=$(. /etc/os-release && printf '%s' \"${VERSION_CODENAME:-}\")",
      '  if [ "$PMX_OS_ID" = "ubuntu" ] && [ -n "$PMX_CODENAME" ]; then',
      "    if grep -qsE 'archive\\.ubuntu\\.com|security\\.ubuntu\\.com' /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources 2>/dev/null; then",
      '      if ! curl -4 -sfI --connect-timeout 2 --max-time 2 "http://archive.ubuntu.com/ubuntu/dists/${PMX_CODENAME}/InRelease" >/dev/null 2>&1; then',
      "        PMX_FAST_MIRROR=''",
      "        for _pmx_cand in https://mirrors.aliyun.com/ubuntu https://mirrors.tuna.tsinghua.edu.cn/ubuntu http://mirrors.aliyun.com/ubuntu http://mirrors.tuna.tsinghua.edu.cn/ubuntu; do",
      '          if curl -4 -sfI --connect-timeout 3 --max-time 5 "${_pmx_cand}/dists/${PMX_CODENAME}/InRelease" >/dev/null 2>&1; then',
      '            PMX_FAST_MIRROR="$_pmx_cand"',
      "            break",
      "          fi",
      "        done",
      '        if [ -n "$PMX_FAST_MIRROR" ]; then',
      '          echo "[prismux] Default archive.ubuntu.com unreachable; temporarily accelerating apt via ${PMX_FAST_MIRROR}"',
      '          mkdir -p "$PMX_APT_TMP_DIR/empty.d"',
      '          cat > "$PMX_APT_TMP_DIR/sources.list" <<__PMX_SRC__',
      "deb ${PMX_FAST_MIRROR} ${PMX_CODENAME} main restricted universe multiverse",
      "deb ${PMX_FAST_MIRROR} ${PMX_CODENAME}-updates main restricted universe multiverse",
      "deb ${PMX_FAST_MIRROR} ${PMX_CODENAME}-security main restricted universe multiverse",
      "deb ${PMX_FAST_MIRROR} ${PMX_CODENAME}-backports main restricted universe multiverse",
      "__PMX_SRC__",
      '          printf \'Dir::Etc::sourcelist "%s/sources.list";\\nDir::Etc::sourceparts "%s/empty.d";\\n\' "$PMX_APT_TMP_DIR" "$PMX_APT_TMP_DIR" >> "$PMX_APT_CONF"',
      "        fi",
      "      fi",
      "    fi",
      '  elif [ "$PMX_OS_ID" = "debian" ] && [ -n "$PMX_CODENAME" ]; then',
      "    if grep -qsE 'deb\\.debian\\.org' /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources 2>/dev/null; then",
      '      if ! curl -4 -sfI --connect-timeout 2 --max-time 2 "http://deb.debian.org/debian/dists/${PMX_CODENAME}/InRelease" >/dev/null 2>&1; then',
      "        PMX_FAST_MIRROR=''",
      "        for _pmx_cand in https://mirrors.aliyun.com/debian https://mirrors.tuna.tsinghua.edu.cn/debian http://mirrors.aliyun.com/debian; do",
      '          if curl -4 -sfI --connect-timeout 3 --max-time 5 "${_pmx_cand}/dists/${PMX_CODENAME}/InRelease" >/dev/null 2>&1; then',
      '            PMX_FAST_MIRROR="$_pmx_cand"',
      "            break",
      "          fi",
      "        done",
      '        if [ -n "$PMX_FAST_MIRROR" ]; then',
      '          echo "[prismux] Default deb.debian.org unreachable; temporarily accelerating apt via ${PMX_FAST_MIRROR}"',
      '          mkdir -p "$PMX_APT_TMP_DIR/empty.d"',
      '          cat > "$PMX_APT_TMP_DIR/sources.list" <<__PMX_SRC__',
      "deb ${PMX_FAST_MIRROR} ${PMX_CODENAME} main contrib non-free non-free-firmware",
      "deb ${PMX_FAST_MIRROR} ${PMX_CODENAME}-updates main contrib non-free non-free-firmware",
      "__PMX_SRC__",
      '          printf \'Dir::Etc::sourcelist "%s/sources.list";\\nDir::Etc::sourceparts "%s/empty.d";\\n\' "$PMX_APT_TMP_DIR" "$PMX_APT_TMP_DIR" >> "$PMX_APT_CONF"',
      "        fi",
      "      fi",
      "    fi",
      "  fi",
      "fi",
      'export APT_CONFIG="$PMX_APT_CONF"',
    );
  }

  if (options.installXvfb) {
    lines.push(
      "echo '[prismux] Checking xvfb & capture tool (scrot/imagemagick)...'",
      "HAS_CAP_CMD=0",
      "if command -v import >/dev/null 2>&1 || command -v xwd >/dev/null 2>&1 || command -v scrot >/dev/null 2>&1; then HAS_CAP_CMD=1; fi",
      'if ! command -v Xvfb >/dev/null 2>&1 || [ "$HAS_CAP_CMD" -eq 0 ]; then',
      "  if command -v apt-get >/dev/null 2>&1; then",
      "    APT_OPTS='-o Acquire::ForceIPv4=true -o Acquire::Retries=2 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o DPkg::Lock::Timeout=60'",
      '    if [ "$(id -u)" -eq 0 ]; then',
      "      apt-get update -y $APT_OPTS && (DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS xvfb scrot curl ca-certificates xdotool || DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS xvfb imagemagick curl ca-certificates xdotool) && apt-get clean",
      "    elif sudo -n true 2>/dev/null; then",
      '      sudo env APT_CONFIG="$APT_CONFIG" apt-get update -y $APT_OPTS && (sudo env APT_CONFIG="$APT_CONFIG" DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS xvfb scrot curl ca-certificates xdotool || sudo env APT_CONFIG="$APT_CONFIG" DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS xvfb imagemagick curl ca-certificates xdotool) && sudo env APT_CONFIG="$APT_CONFIG" apt-get clean',
      "    else",
      "      echo 'NEED_SUDO_FOR_APT: 请在 WSL 终端执行 sudo apt-get update && sudo apt-get install -y --no-install-recommends xvfb scrot xdotool' >&2",
      "      exit 21",
      "    fi",
      "  fi",
      "fi",
    );
  }

  if (options.installLinuxQq && (hasLocalDeb || hasRemoteDeb)) {
    lines.push(
      "echo '[prismux] Installing official Linux QQ (.deb)...'",
      "if [ ! -x /opt/QQ/qq ] && ! command -v qq >/dev/null 2>&1; then",
      "  APT_OPTS='-o Acquire::ForceIPv4=true -o Acquire::Retries=2 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o DPkg::Lock::Timeout=60'",
    );
    if (hasLocalDeb) {
      const quotedLocalDeb = shellQuotePosix(options.wslLinuxQqDebPath!.trim());
      lines.push(
        `  DEB_TARGET=${quotedLocalDeb}`,
        '  if [ ! -f "$DEB_TARGET" ]; then',
        "    echo '[prismux] Pre-downloaded Linux QQ .deb not found inside WSL mount.' >&2",
        "    exit 36",
        "  fi",
      );
    } else {
      const quotedUrl = shellQuotePosix(options.linuxQqDebUrl!);
      lines.push(
        '  DEB_TARGET="${WORKDIR:?}/downloads/linuxqq.deb"',
        '  if [ "$(id -u)" -eq 0 ]; then DEB_TARGET="/tmp/prismux-linuxqq.deb"; fi',
        `  curl -fL --retry 2 --connect-timeout 20 ${quotedUrl} -o "$DEB_TARGET"`,
      );
    }
    const cleanupDebLine = hasLocalDeb ? "apt-get clean" : 'rm -f "$DEB_TARGET" && apt-get clean';
    const sudoCleanupDebLine = hasLocalDeb
      ? 'sudo env APT_CONFIG="$APT_CONFIG" apt-get clean'
      : 'rm -f "$DEB_TARGET" && sudo env APT_CONFIG="$APT_CONFIG" apt-get clean';
    lines.push(
      '  if [ "$(id -u)" -eq 0 ]; then',
      '    dpkg -i "$DEB_TARGET" || (apt-get update -y && DEBIAN_FRONTEND=noninteractive apt-get install -f -y --no-install-recommends $APT_OPTS)',
      `    ${cleanupDebLine}`,
      "  elif sudo -n true 2>/dev/null; then",
      '    sudo dpkg -i "$DEB_TARGET" || (sudo env APT_CONFIG="$APT_CONFIG" apt-get update -y && sudo env APT_CONFIG="$APT_CONFIG" DEBIAN_FRONTEND=noninteractive apt-get install -f -y --no-install-recommends $APT_OPTS)',
      `    ${sudoCleanupDebLine}`,
      "  else",
      "    echo 'NEED_SUDO_FOR_QQ: Linux QQ .deb 已就绪，请在 WSL 终端执行 sudo apt install -y \"'\"$DEB_TARGET\"'\"' >&2",
      "    exit 22",
      "  fi",
      "fi",
    );
  }

  if (shouldRepairQqLibs) {
    // Tencent's official linuxqq .deb omits libasound2t64 / libasound2 from its Depends header,
    // causing `/opt/QQ/qq` to fail immediately with "libasound.so.2: cannot open shared object file"
    // and leaving Xvfb completely black. Also install lightweight CJK font (fonts-wqy-microhei)
    // best-effort so Chinese prompts on the QR login window render cleanly.
    lines.push(
      "echo '[prismux] Ensuring Linux QQ shared runtime libraries (libasound) & CJK font...'",
      "QQ_CHECK_BIN=$([ -x /opt/QQ/qq ] && echo /opt/QQ/qq || (command -v qq 2>/dev/null || true))",
      "PMX_NEED_QQ_RUNTIME=0",
      'if [ -n "$QQ_CHECK_BIN" ] && command -v ldd >/dev/null 2>&1 && ldd "$QQ_CHECK_BIN" 2>/dev/null | grep -q \'not found\'; then PMX_NEED_QQ_RUNTIME=1; fi',
      "if ! ldconfig -p 2>/dev/null | grep -q 'libasound\\.so\\.2'; then PMX_NEED_QQ_RUNTIME=1; fi",
      "PMX_NEED_CJK_FONT=0",
      'if command -v fc-list >/dev/null 2>&1 && [ -z "$(fc-list :lang=zh 2>/dev/null | head -n 1)" ]; then PMX_NEED_CJK_FONT=1; fi',
      "PMX_NEED_XDOTOOL=0",
      "if ! command -v xdotool >/dev/null 2>&1; then PMX_NEED_XDOTOOL=1; fi",
      'if [ "$PMX_NEED_QQ_RUNTIME" -eq 1 ] || [ "$PMX_NEED_CJK_FONT" -eq 1 ] || [ "$PMX_NEED_XDOTOOL" -eq 1 ]; then',
      "  if command -v apt-get >/dev/null 2>&1; then",
      "    APT_OPTS='-o Acquire::ForceIPv4=true -o Acquire::Retries=2 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o DPkg::Lock::Timeout=60'",
      '    if [ "$(id -u)" -eq 0 ]; then',
      "      apt-get update -y $APT_OPTS",
      '      if [ "$PMX_NEED_QQ_RUNTIME" -eq 1 ]; then',
      "        (DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS libasound2t64 || DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS libasound2)",
      "        DEBIAN_FRONTEND=noninteractive apt-get install -f -y --no-install-recommends $APT_OPTS || true",
      "      fi",
      '      if [ "$PMX_NEED_XDOTOOL" -eq 1 ]; then',
      "        DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS xdotool || true",
      "      fi",
      '      if [ "$PMX_NEED_CJK_FONT" -eq 1 ]; then',
      "        DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS fonts-wqy-microhei || true",
      "      fi",
      "      apt-get clean",
      "    elif sudo -n true 2>/dev/null; then",
      '      sudo env APT_CONFIG="$APT_CONFIG" apt-get update -y $APT_OPTS',
      '      if [ "$PMX_NEED_QQ_RUNTIME" -eq 1 ]; then',
      '        (sudo env APT_CONFIG="$APT_CONFIG" DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS libasound2t64 || sudo env APT_CONFIG="$APT_CONFIG" DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS libasound2)',
      '        sudo env APT_CONFIG="$APT_CONFIG" DEBIAN_FRONTEND=noninteractive apt-get install -f -y --no-install-recommends $APT_OPTS || true',
      "      fi",
      '      if [ "$PMX_NEED_XDOTOOL" -eq 1 ]; then',
      '        sudo env APT_CONFIG="$APT_CONFIG" DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS xdotool || true',
      "      fi",
      '      if [ "$PMX_NEED_CJK_FONT" -eq 1 ]; then',
      '        sudo env APT_CONFIG="$APT_CONFIG" DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS fonts-wqy-microhei || true',
      "      fi",
      '      sudo env APT_CONFIG="$APT_CONFIG" apt-get clean',
      "    else",
      "      echo 'NEED_SUDO_FOR_QQ: Linux QQ 缺少系统运行库，请在 WSL 终端执行 sudo apt-get update && (sudo apt-get install -y --no-install-recommends libasound2t64 || sudo apt-get install -y --no-install-recommends libasound2) && sudo apt-get install -y --no-install-recommends xdotool fonts-wqy-microhei' >&2",
      "      exit 22",
      "    fi",
      "  fi",
      "fi",
    );
  }

  lines.push('rmdir "${WORKDIR:?}/downloads" 2>/dev/null || true');
  lines.push("echo '[prismux] WSL QQBOT provisioning finished.'");
  return lines.join("\n");
}

export async function provisionWslDependencies(options: {
  distro: string;
  runtimeDataDir?: string;
  neronet: NeroNetRuntimeManager;
  logs: QqLogRingBuffer;
  hasNode24InWsl: boolean;
  hasXvfb: boolean;
  hasCaptureTool?: boolean;
  hasLinuxQq: boolean;
  linuxQqMissingLibs?: readonly string[];
  hasNeroNet: boolean;
  toWslPath: (winPath: string) => string | null;
  onProgress?: (percent: number, message: string, phase?: NeroNetInstallProgress["phase"]) => void;
}): Promise<{
  ok: boolean;
  message: string;
  manualHint?: string;
  wslReport?: WslDependencyReport;
}> {
  if (process.platform !== "win32") {
    throw new Error("WSL2 一键部署仅适用于 Windows 宿主机。");
  }
  const distro = validateWslDistroName(options.distro);

  // 1. Ensure verified NeroNet Linux tarball is cached on Windows (pick -with-node if WSL lacks Node 24)
  let wslTarballPath: string | null = null;
  let windowsTarballArchivePath: string | null = null;
  if (!options.hasNeroNet) {
    const platformKey = options.hasNode24InWsl ? "linux-x64" : "linux-x64-with-node";
    options.logs.push(
      "info",
      "wsl-provision",
      `正在加速下载并 SHA-256 校验 NeroNet (${platformKey})…`,
    );
    const installed = await options.neronet.installPlatformRuntime(platformKey, {
      skipExtract: true,
      keepActiveOnFinish: true,
      progressScale: { minPercent: 5, maxPercent: 42 },
    });
    windowsTarballArchivePath = installed.archivePath;
    wslTarballPath = options.toWslPath(installed.archivePath);
  }

  const runWslBash = async (script: string, user?: string, timeoutMs = 480_000) => {
    const { stdout, stderr } = await execWslBashScript({
      distro,
      ...(user ? { user } : {}),
      script,
      timeoutMs,
      maxBufferBytes: 10 * 1024 * 1024,
      onOutputLine: (line, stream) => {
        options.logs.push(stream === "stderr" ? "warn" : "info", "wsl-provision", line);
        if (line.includes("[prismux]")) {
          options.onProgress?.(
            line.includes("Installing official Linux QQ")
              ? 82
              : line.includes("Checking xvfb")
                ? 76
                : 88,
            line.replace(/^\[prismux\]\s*/, ""),
            "extracting",
          );
        }
      },
    });
    return { stdout, stderr };
  };

  // Phase A: Extract user-space NeroNet as the default WSL user so $HOME/.prismux-qq-wsl stays user-owned.
  if (!options.hasNeroNet && wslTarballPath) {
    options.onProgress?.(46, `正在解压并校验 NeroNet 至 WSL (${distro})…`, "extracting");
    const userScript = buildWslProvisionScript({
      wslNeroNetTarballPath: wslTarballPath,
      linuxQqDebUrl: null,
      installXvfb: false,
      installLinuxQq: false,
      installNeroNet: true,
    });
    await runWslBash(userScript, undefined, 180_000);
    if (windowsTarballArchivePath) {
      options.neronet.cleanupConsumedArchive(windowsTarballArchivePath);
      options.logs.push("info", "wsl-provision", "已验证 NeroNet 解压成功并自动清理临时压缩包。");
    }
  }

  // 2. Resolve & pre-download official Linux QQ .deb on Windows host with multi-connection Range acceleration
  let linuxQqDebUrl: string | null = null;
  let localDebPath: string | null = null;
  let wslLinuxQqDebPath: string | null = null;
  const wslDepsTmpDir = options.runtimeDataDir
    ? resolve(options.runtimeDataDir, "tmp", "wsl-deps")
    : resolve(options.neronet.getRuntimeRoot(), "downloads");

  const onlyMissingQqSharedLibs =
    !options.hasLinuxQq && (options.linuxQqMissingLibs?.length ?? 0) > 0;

  try {
    if (!options.hasLinuxQq && !onlyMissingQqSharedLibs) {
      options.onProgress?.(50, "正在解析官方 Linux QQ (.deb) 下载地址…", "downloading");
      const debInfo = await resolveOfficialLinuxQqDebDownload();
      linuxQqDebUrl = urlHasFileExtension(debInfo.downloadUrl, ".deb") ? debInfo.downloadUrl : null;
      if (!linuxQqDebUrl) {
        options.logs.push(
          "warn",
          "wsl-provision",
          `未能自动解析到官方 Linux QQ (.deb) 直链（官方页面：${debInfo.fallbackPageUrl}），将跳过 Linux QQ 安装并在复核阶段提示。`,
        );
      } else {
        options.logs.push(
          "info",
          "wsl-provision",
          `已解析最新官方 Linux QQ${debInfo.version ? ` v${debInfo.version}` : ""} (.deb) 下载地址。`,
        );
        try {
          mkdirSync(wslDepsTmpDir, { recursive: true });
          const targetDeb = resolve(wslDepsTmpDir, "linuxqq-x64.deb");
          const partDeb = `${targetDeb}.part`;
          rmSync(partDeb, { force: true });
          options.logs.push(
            "info",
            "wsl-provision",
            "开始在 Windows 侧多线程预下载官方 Linux QQ (.deb)…",
          );
          await downloadFileAccelerated(linuxQqDebUrl, partDeb, {
            onProgress: ({ downloadedBytes, totalBytes, speedBytesPerSec }) => {
              const frac = totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0.4;
              const pct = Math.round(52 + frac * 22);
              const speedStr = formatTransferSpeed(speedBytesPerSec);
              const sizeStr =
                totalBytes > 0
                  ? `${formatMegabytes(downloadedBytes)} / ${formatMegabytes(totalBytes)}`
                  : formatMegabytes(downloadedBytes);
              options.onProgress?.(
                pct,
                `正在加速下载官方 Linux QQ（${sizeStr}${speedStr ? ` · ${speedStr}` : ""}）…`,
                "downloading",
              );
            },
          });
          if (existsSync(targetDeb)) rmSync(targetDeb, { force: true });
          renameSync(partDeb, targetDeb);
          localDebPath = targetDeb;
          wslLinuxQqDebPath = options.toWslPath(targetDeb);
          options.logs.push(
            "info",
            "wsl-provision",
            `Linux QQ (.deb) 预下载完成 (${formatMegabytes(statSync(targetDeb).size)})，将直接挂入 WSL 安装。`,
          );
        } catch (dlErr) {
          options.logs.push(
            "warn",
            "wsl-provision",
            `Windows 侧预下载 Linux QQ 失败，回退至 WSL 内 curl 下载：${extractExecErrorDetail(dlErr)}`,
          );
          localDebPath = null;
          wslLinuxQqDebPath = null;
        }
      }
    }

    // Phase B: Install system packages (xvfb, scrot/imagemagick, Linux QQ .deb, and missing Linux QQ shared libs / CJK font).
    // Prefer `wsl.exe -d <distro> -u root` so standard Ubuntu WSL2 installs finish
    // cleanly in one click without blocking on interactive sudo password prompts.
    const needXvfbOrCapture = !options.hasXvfb || options.hasCaptureTool === false;
    const needLinuxQqInstall =
      !options.hasLinuxQq &&
      !onlyMissingQqSharedLibs &&
      Boolean(wslLinuxQqDebPath || linuxQqDebUrl);
    // Always verify Linux QQ runtime libraries (libasound2t64/libasound2) & CJK font when repairing
    // or installing Linux QQ, and also when user explicitly re-checks WSL deps.
    const needLinuxQqLibRepair =
      onlyMissingQqSharedLibs || needLinuxQqInstall || options.hasLinuxQq;
    if (needXvfbOrCapture || needLinuxQqInstall || needLinuxQqLibRepair) {
      options.onProgress?.(
        76,
        onlyMissingQqSharedLibs
          ? `正在 WSL (${distro}) 内补齐 Linux QQ 缺失运行库（${options.linuxQqMissingLibs!.join(", ")}）…`
          : `正在 WSL (${distro}) 内安装与校验 Xvfb / 截图组件${needLinuxQqInstall ? "与官方 Linux QQ" : "及 Linux QQ 运行库"}…`,
        "extracting",
      );
      const sysScript = buildWslProvisionScript({
        wslNeroNetTarballPath: null,
        linuxQqDebUrl,
        wslLinuxQqDebPath,
        installXvfb: needXvfbOrCapture,
        installLinuxQq: needLinuxQqInstall,
        repairLinuxQqLibs: needLinuxQqLibRepair,
        installNeroNet: false,
      });
      try {
        await runWslBash(sysScript, "root", 300_000);
      } catch (rootErr) {
        const rootMsg = extractExecErrorDetail(rootErr);
        const rootCode =
          rootErr && typeof rootErr === "object" ? (rootErr as { code?: unknown }).code : undefined;
        const isTimeout = rootCode === "ETIMEDOUT" || /timed out/i.test(rootMsg);
        const shouldTryNonRootFallback =
          !isTimeout &&
          /invalid user|unknown user|permission denied|not allowed|operation not permitted|NEED_SUDO/i.test(
            rootMsg,
          );
        if (!shouldTryNonRootFallback) {
          options.logs.push("error", "wsl-provision", `WSL 系统包安装失败：${rootMsg}`);
          throw new Error(rootMsg);
        }
        options.logs.push(
          "warn",
          "wsl-provision",
          `WSL root 权限受限，尝试普通用户 sudo 回退：${rootMsg}`,
        );
        try {
          await runWslBash(sysScript, undefined, 300_000);
        } catch (err) {
          const combined = extractExecErrorDetail(err);
          options.logs.push("warn", "wsl-provision", combined);
          if (combined.includes("NEED_SUDO_FOR_APT") || combined.includes("NEED_SUDO_FOR_QQ")) {
            const debCmd = linuxQqDebUrl
              ? ` && curl -fL ${shellQuotePosix(linuxQqDebUrl)} -o /tmp/prismux-linuxqq.deb && (dpkg -i /tmp/prismux-linuxqq.deb || apt-get install -f -y --no-install-recommends) && rm -f /tmp/prismux-linuxqq.deb`
              : "";
            const cmdHint = `wsl -d ${distro} -u root --exec bash -lc "apt-get update && apt-get install -y --no-install-recommends xvfb scrot curl ca-certificates && (apt-get install -y --no-install-recommends libasound2t64 || apt-get install -y --no-install-recommends libasound2)${debCmd}"`;
            const postReport = await inspectWslDistroDependencies(distro);
            return {
              ok: false,
              message:
                "NeroNet 已部署完成；安装系统级软件包需要 WSL root/sudo 权限，请复制下方命令在终端执行一次即可。",
              manualHint: cmdHint,
              wslReport: postReport,
            };
          }
          throw new Error(combined);
        }
      }
    }
  } finally {
    if (localDebPath && existsSync(localDebPath)) {
      rmSync(localDebPath, { force: true });
      rmSync(`${localDebPath}.part`, { force: true });
      if (options.runtimeDataDir) {
        removeDirIfEmpty(wslDepsTmpDir, options.runtimeDataDir);
        removeDirIfEmpty(resolve(options.runtimeDataDir, "tmp"), options.runtimeDataDir);
      }
    }
  }

  // Phase C: Re-inspect WSL right away to guarantee all components truly exist on disk.
  options.onProgress?.(96, `正在复核 WSL (${distro}) 依赖就绪状态…`, "verifying");
  const verified = await inspectWslDistroDependencies(distro);
  const missing: string[] = [];
  if (!verified.hasNeroNet) missing.push("NeroNet Linux 运行时");
  if (!verified.hasXvfb || !verified.hasCaptureTool) missing.push("Xvfb 虚拟屏幕 / 截图组件");
  if (!verified.hasLinuxQq) missing.push("官方 Linux QQ");

  if (missing.length > 0) {
    return {
      ok: false,
      message: `WSL (${distro}) 部署流程已结束，但复核仍缺少：${missing.join("、")}。请查看下方运行日志并重试。`,
      wslReport: verified,
    };
  }

  return {
    ok: true,
    message: `WSL (${distro}) 全部依赖已补齐并复核通过，可直接启动 WSL2 实例！`,
    wslReport: verified,
  };
}

export async function provisionLinuxNativeDependencies(options: {
  runtimeDataDir?: string;
  neronet: NeroNetRuntimeManager;
  logs: QqLogRingBuffer;
  hasNode24: boolean;
  hasXvfb: boolean;
  hasCaptureTool?: boolean;
  hasLinuxQq: boolean;
  linuxQqMissingLibs?: readonly string[];
  hasNeroNet: boolean;
  onProgress?: (percent: number, message: string, phase?: NeroNetInstallProgress["phase"]) => void;
}): Promise<{
  ok: boolean;
  message: string;
  manualHint?: string;
  linuxReport?: WslDependencyReport;
}> {
  if (process.platform !== "linux") {
    throw new Error("原生 Linux 一键依赖部署仅适用于 Linux 宿主机。");
  }

  let localTarballPath: string | null = null;
  if (!options.hasNeroNet) {
    const platformKey = options.hasNode24 ? "linux-x64" : "linux-x64-with-node";
    options.logs.push(
      "info",
      "linux-provision",
      `正在加速下载并 SHA-256 校验 NeroNet (${platformKey})…`,
    );
    const installed = await options.neronet.installPlatformRuntime(platformKey, {
      skipExtract: true,
      keepActiveOnFinish: true,
      progressScale: { minPercent: 5, maxPercent: 42 },
    });
    localTarballPath = installed.archivePath;
  }

  const runNativeBash = async (script: string, timeoutMs = 480_000) => {
    const { stdout, stderr } = await execLinuxBashScript({
      transport: { kind: "native", workdirName: ".prismux-qq-linux" },
      script,
      timeoutMs,
      maxBufferBytes: 10 * 1024 * 1024,
      onOutputLine: (line, stream) => {
        options.logs.push(stream === "stderr" ? "warn" : "info", "linux-provision", line);
        if (line.includes("[prismux]")) {
          options.onProgress?.(
            line.includes("Installing official Linux QQ")
              ? 82
              : line.includes("Checking xvfb")
                ? 76
                : 88,
            line.replace(/^\[prismux\]\s*/, ""),
            "extracting",
          );
        }
      },
    });
    return { stdout, stderr };
  };

  if (!options.hasNeroNet && localTarballPath) {
    options.onProgress?.(46, "正在解压并校验 NeroNet 至 ~/.prismux-qq-linux…", "extracting");
    const userScript = buildWslProvisionScript({
      wslNeroNetTarballPath: localTarballPath,
      linuxQqDebUrl: null,
      installXvfb: false,
      installLinuxQq: false,
      installNeroNet: true,
      workdirName: ".prismux-qq-linux",
    });
    await runNativeBash(userScript, 180_000);
    options.neronet.cleanupConsumedArchive(localTarballPath);
    options.logs.push("info", "linux-provision", "已验证 NeroNet 解压成功并自动清理临时压缩包。");
  }

  let linuxQqDebUrl: string | null = null;
  let localDebPath: string | null = null;
  const linuxDepsTmpDir = options.runtimeDataDir
    ? resolve(options.runtimeDataDir, "tmp", "linux-deps")
    : resolve(options.neronet.getRuntimeRoot(), "downloads");
  const onlyMissingQqSharedLibs =
    !options.hasLinuxQq && (options.linuxQqMissingLibs?.length ?? 0) > 0;

  try {
    if (!options.hasLinuxQq && !onlyMissingQqSharedLibs) {
      options.onProgress?.(50, "正在解析官方 Linux QQ (.deb) 下载地址…", "downloading");
      const debInfo = await resolveOfficialLinuxQqDebDownload();
      linuxQqDebUrl = urlHasFileExtension(debInfo.downloadUrl, ".deb") ? debInfo.downloadUrl : null;
      if (linuxQqDebUrl) {
        try {
          mkdirSync(linuxDepsTmpDir, { recursive: true });
          const targetDeb = resolve(linuxDepsTmpDir, "linuxqq-x64.deb");
          const partDeb = `${targetDeb}.part`;
          rmSync(partDeb, { force: true });
          await downloadFileAccelerated(linuxQqDebUrl, partDeb, {
            onProgress: ({ downloadedBytes, totalBytes, speedBytesPerSec }) => {
              const frac = totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0.4;
              const pct = Math.round(52 + frac * 22);
              const speedStr = formatTransferSpeed(speedBytesPerSec);
              const sizeStr =
                totalBytes > 0
                  ? `${formatMegabytes(downloadedBytes)} / ${formatMegabytes(totalBytes)}`
                  : formatMegabytes(downloadedBytes);
              options.onProgress?.(
                pct,
                `正在加速下载官方 Linux QQ（${sizeStr}${speedStr ? ` · ${speedStr}` : ""}）…`,
                "downloading",
              );
            },
          });
          if (existsSync(targetDeb)) rmSync(targetDeb, { force: true });
          renameSync(partDeb, targetDeb);
          localDebPath = targetDeb;
        } catch (dlErr) {
          options.logs.push(
            "warn",
            "linux-provision",
            `预下载 Linux QQ 失败，将回退至 curl 下载：${extractExecErrorDetail(dlErr)}`,
          );
          localDebPath = null;
        }
      }
    }

    const needXvfbOrCapture = !options.hasXvfb || options.hasCaptureTool === false;
    const needLinuxQqInstall =
      !options.hasLinuxQq && !onlyMissingQqSharedLibs && Boolean(localDebPath || linuxQqDebUrl);
    const needLinuxQqLibRepair =
      onlyMissingQqSharedLibs || needLinuxQqInstall || options.hasLinuxQq;

    if (needXvfbOrCapture || needLinuxQqInstall || needLinuxQqLibRepair) {
      options.onProgress?.(
        76,
        `正在本机安装与校验 Xvfb / 截图组件${needLinuxQqInstall ? "与官方 Linux QQ" : "及 Linux QQ 运行库"}…`,
        "extracting",
      );
      const sysScript = buildWslProvisionScript({
        wslNeroNetTarballPath: null,
        linuxQqDebUrl,
        wslLinuxQqDebPath: localDebPath,
        installXvfb: needXvfbOrCapture,
        installLinuxQq: needLinuxQqInstall,
        repairLinuxQqLibs: needLinuxQqLibRepair,
        installNeroNet: false,
        workdirName: ".prismux-qq-linux",
      });
      try {
        await runNativeBash(sysScript, 300_000);
      } catch (err) {
        const combined = extractExecErrorDetail(err);
        options.logs.push("warn", "linux-provision", combined);
        if (combined.includes("NEED_SUDO_FOR_APT") || combined.includes("NEED_SUDO_FOR_QQ")) {
          const debCmd = linuxQqDebUrl
            ? ` && curl -fL ${shellQuotePosix(linuxQqDebUrl)} -o /tmp/prismux-linuxqq.deb && (sudo dpkg -i /tmp/prismux-linuxqq.deb || sudo apt-get install -f -y --no-install-recommends) && rm -f /tmp/prismux-linuxqq.deb`
            : "";
          const cmdHint = `sudo apt-get update && sudo apt-get install -y --no-install-recommends xvfb scrot xdotool curl ca-certificates && (sudo apt-get install -y --no-install-recommends libasound2t64 || sudo apt-get install -y --no-install-recommends libasound2)${debCmd}`;
          const postReport = await inspectLinuxNativeDependencies();
          return {
            ok: false,
            message:
              "NeroNet 已部署至 ~/.prismux-qq-linux；安装系统级软件包（Xvfb / Linux QQ）需要 sudo 权限，请复制下方命令在终端执行一次即可。",
            manualHint: cmdHint,
            linuxReport: postReport,
          };
        }
        throw new Error(combined);
      }
    }
  } finally {
    if (localDebPath && existsSync(localDebPath)) {
      rmSync(localDebPath, { force: true });
      rmSync(`${localDebPath}.part`, { force: true });
      if (options.runtimeDataDir) {
        removeDirIfEmpty(linuxDepsTmpDir, options.runtimeDataDir);
        removeDirIfEmpty(resolve(options.runtimeDataDir, "tmp"), options.runtimeDataDir);
      }
    }
  }

  options.onProgress?.(96, "正在复核本机 Linux 依赖就绪状态…", "verifying");
  const verified = await inspectLinuxNativeDependencies();
  const missing: string[] = [];
  if (!verified.hasNeroNet) missing.push("NeroNet Linux 运行时");
  if (!verified.hasXvfb || !verified.hasCaptureTool) missing.push("Xvfb 虚拟屏幕 / 截图组件");
  if (!verified.hasLinuxQq) missing.push("官方 Linux QQ");

  if (missing.length > 0) {
    return {
      ok: false,
      message: `Linux 原生依赖部署已结束，但复核仍缺少：${missing.join("、")}。请查看日志或使用上方手动命令补齐。`,
      linuxReport: verified,
    };
  }

  return {
    ok: true,
    message: "本机 Linux 全部依赖已补齐并复核通过，可直接启动原生无头实例！",
    linuxReport: verified,
  };
}
