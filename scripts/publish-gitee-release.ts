import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import * as https from "node:https";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  OFFICIAL_PLUGIN_IDS,
  RELEASE_CATALOG_FILENAME,
  formatPluginsSumsFilename,
  formatSoftwareSumsFilename,
  readRepoVersion,
  sha256File,
} from "./build-release-packages.ts";
import { formatPluginArchiveFilename } from "./pack-plugin.ts";

const OWNER = "Fish-under-sea";
const REPO = "Prismux";
const USER_AGENT = "prismux-gitee-release";
const GITEE_MAX_ASSET_BYTES = 100 * 1024 * 1024;

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

export function normalizeReleaseTag(rawVersionOrTag: string): {
  version: string;
  tag: string;
  isPrerelease: boolean;
} {
  const version = rawVersionOrTag.trim().replace(/^v/i, "");
  if (!version) {
    throw new Error("Version/tag cannot be empty.");
  }
  return {
    version,
    tag: `v${version}`,
    isPrerelease: version.includes("-"),
  };
}

export function extractGiteeTokenFromCredentialsText(content: string): string | undefined {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    try {
      const parsed = new URL(line);
      if (
        (parsed.hostname === "gitee.com" || parsed.hostname.endsWith(".gitee.com")) &&
        parsed.password
      ) {
        return decodeURIComponent(parsed.password);
      }
    } catch {
      // Ignore malformed lines
    }
  }
  return undefined;
}

export function resolveGiteeToken(
  env: NodeJS.ProcessEnv = process.env,
  credentialsPath = join(homedir(), ".git-credentials"),
): string {
  const fromEnv = env["GITEE_TOKEN"]?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  if (existsSync(credentialsPath)) {
    const extracted = extractGiteeTokenFromCredentialsText(readFileSync(credentialsPath, "utf8"));
    if (extracted) {
      return extracted;
    }
  }
  throw new Error(
    "Missing Gitee token: set GITEE_TOKEN or configure a gitee.com entry in ~/.git-credentials.",
  );
}

function requestHttps(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string | number>;
    body?: Buffer;
    timeoutMs?: number;
  } = {},
): Promise<HttpResponse> {
  return new Promise((resolvePromise, reject) => {
    const target = new URL(url);
    const req = https.request(
      {
        hostname: target.hostname,
        port: target.port || undefined,
        path: `${target.pathname}${target.search}`,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
        timeout: options.timeoutMs ?? 900_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers as Record<string, string | string[] | undefined>,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error(`HTTPS request timed out: ${url}`)));
    req.on("error", reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

async function downloadFollowingRedirects(
  url: string,
  headers: Record<string, string>,
  maxHops = 6,
): Promise<HttpResponse> {
  let current = url;
  for (let hop = 0; hop < maxHops; hop += 1) {
    const res = await requestHttps(current, { headers });
    const locationHeader = res.headers["location"];
    const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error(`Exceeded redirect limit (${maxHops}) downloading ${url}`);
}

function parseJsonSafe(buffer: Buffer): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(buffer.toString("utf8")) as unknown;
    if (typeof parsed === "object" && parsed !== null) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function parseJsonArraySafe(buffer: Buffer): Record<string, unknown>[] {
  try {
    const parsed = JSON.parse(buffer.toString("utf8")) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
      );
    }
    return [];
  } catch {
    return [];
  }
}

function buildMultipartFormData(
  fieldName: string,
  filePath: string,
): { boundary: string; body: Buffer } {
  const boundary = `----prismux${randomBytes(12).toString("hex")}`;
  const filename = basename(filePath);
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    boundary,
    body: Buffer.concat([head, readFileSync(filePath), tail]),
  };
}

function encodeFormBody(fields: Record<string, string>): Buffer {
  const encoded = Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return Buffer.from(encoded, "utf8");
}

function pushMainAndTagToGitee(repoRoot: string, tag: string, token: string): void {
  const tempAskPassDir = mkdtempSync(join(tmpdir(), "prismux-gitee-auth-"));
  try {
    const isWin = process.platform === "win32";
    const askpassScript = join(tempAskPassDir, isWin ? "askpass.cmd" : "askpass.sh");
    if (isWin) {
      writeFileSync(
        askpassScript,
        [
          "@echo off",
          'set "PROMPT=%~1"',
          'echo %PROMPT% | findstr /i "Username" >nul && (echo oauth2 & exit /b 0)',
          "echo %PRISMUX_GITEE_TOKEN%",
        ].join("\r\n"),
        "utf8",
      );
    } else {
      writeFileSync(
        askpassScript,
        [
          "#!/bin/sh",
          'case "$1" in',
          '  *Username*) printf "%s\\n" "oauth2" ;;',
          '  *) printf "%s\\n" "$PRISMUX_GITEE_TOKEN" ;;',
          "esac",
        ].join("\n"),
        { encoding: "utf8", mode: 0o700 },
      );
    }

    const gitEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: askpassScript,
      PRISMUX_GITEE_TOKEN: token,
    };
    const remoteUrl = `https://gitee.com/${OWNER}/${REPO}.git`;
    const gitFlags = [
      "-c",
      "core.longpaths=true",
      "-c",
      "http.sslBackend=openssl",
      "-c",
      "http.version=HTTP/1.1",
    ];

    execFileSync("git", [...gitFlags, "push", remoteUrl, "HEAD:refs/heads/main"], {
      cwd: repoRoot,
      env: gitEnv,
      stdio: "inherit",
    });

    execFileSync("git", [...gitFlags, "push", remoteUrl, `refs/tags/${tag}:refs/tags/${tag}`], {
      cwd: repoRoot,
      env: gitEnv,
      stdio: "inherit",
    });
  } finally {
    rmSync(tempAskPassDir, { recursive: true, force: true });
  }
}

export interface CollectReleaseArtifactOptions {
  splitDir?: string;
  pluginsDir?: string;
  maxAssetBytes?: number;
  preferSplitVolumes?: boolean;
}

export interface ReleaseNotesDesktopAsset {
  filename: string;
  bytes?: number;
  sha256?: string;
}

export interface ReleaseNotesPluginInfo {
  id: string;
  archiveFilename: string;
  bytes: number;
  sha256: string;
  description?: string;
  platformSupportSummaryZh?: string;
}

export interface ReleaseNotesSplitPart {
  name: string;
  bytes: number;
  sha256: string;
}

export interface ReleaseNotesTemplateInput {
  platform: "github" | "gitee";
  version: string;
  installerFilename: string;
  installerBytes: number;
  installerSha256: string;
  plugins: readonly ReleaseNotesPluginInfo[];
  splitParts?: readonly ReleaseNotesSplitPart[];
  crossPlatformAssets?: {
    macArm64?: ReleaseNotesDesktopAsset;
    macX64?: ReleaseNotesDesktopAsset;
    linuxAppImage?: ReleaseNotesDesktopAsset;
    linuxDeb?: ReleaseNotesDesktopAsset;
  };
  summaryLine?: string;
  highlightsMarkdown?: string;
  owner?: string;
  repo?: string;
}

const OFFICIAL_PLUGIN_SUMMARY_ZH: Record<string, string> = {
  qq: "QQBOT 主秘书调度 + 群聊物理隔离陪聊（OneBot v11、防注入沙箱、四向表情包工坊与个人订阅风控护栏）",
  "composer-mascots":
    "对话输入框顶部模型感知像素 AI 娘伴宠（12 位 AI 模型角色、6 帧原生季节像素动画、右键切换、纯宿主 0 Token）",
};

const OFFICIAL_PLUGIN_PLATFORM_ZH: Record<string, string> = {
  qq: "全平台外部 OneBot（Win / macOS / Linux）；一键内置托管支持 Windows（本机 QQ / 沙箱 / WSL2）与 Linux 原生托管",
  "composer-mascots": "全平台通用（Windows / macOS / Linux 桌面与 Web 工作台均完整适配）",
};

export function collectReleaseArtifactFiles(
  releaseDir: string,
  options: CollectReleaseArtifactOptions = {},
): string[] {
  const filesByName = new Map<string, string>();
  const addFile = (full: string): void => {
    if (!existsSync(full) || !statSync(full).isFile()) {
      return;
    }
    filesByName.set(basename(full), full);
  };

  for (const name of readdirSync(releaseDir)) {
    addFile(join(releaseDir, name));
  }

  const pluginsDir = options.pluginsDir ?? join(releaseDir, "plugins");
  if (existsSync(pluginsDir) && statSync(pluginsDir).isDirectory()) {
    for (const name of readdirSync(pluginsDir)) {
      if (name.endsWith(".wb-plugin")) {
        addFile(join(pluginsDir, name));
      }
    }
  }

  const splitDir = options.splitDir ?? join(releaseDir, ".gitee-split");
  const splitFiles: string[] = [];
  const splitSumsFiles: string[] = [];
  if (existsSync(splitDir) && statSync(splitDir).isDirectory()) {
    for (const name of readdirSync(splitDir).sort((a, b) => a.localeCompare(b))) {
      const full = join(splitDir, name);
      if (!statSync(full).isFile()) {
        continue;
      }
      if (/\.7z\.\d{3}$/i.test(name)) {
        splitFiles.push(full);
      } else if (/^Prismux-.*-SHA256SUMS\.txt$/i.test(name)) {
        splitSumsFiles.push(full);
      }
    }
  }

  const maxBytes = options.maxAssetBytes ?? Number.POSITIVE_INFINITY;
  const useSplitVolumes =
    splitFiles.length > 0 &&
    (options.preferSplitVolumes === true ||
      [...filesByName.values()].some(
        (f) => f.toLowerCase().endsWith(".exe") && statSync(f).size > maxBytes,
      ));

  if (useSplitVolumes) {
    for (const sumsFile of splitSumsFiles) {
      filesByName.set(basename(sumsFile), sumsFile);
    }
  }

  const hasConsolidatedSums = [...filesByName.keys()].some((name) =>
    /-SHA256SUMS\.txt$/i.test(name),
  );

  const collected: string[] = [];
  for (const [name, full] of filesByName.entries()) {
    if (name.endsWith(".sha256")) {
      // Never upload fragmented per-file *.sha256 checksums.
      continue;
    }
    if (name === "SHA256SUMS.txt" && hasConsolidatedSums) {
      continue;
    }
    if (/\.7z\.\d{3}$/i.test(name)) {
      if (useSplitVolumes) {
        collected.push(full);
      }
      continue;
    }
    if (name.endsWith(".exe")) {
      if (!useSplitVolumes && statSync(full).size <= maxBytes) {
        collected.push(full);
      }
      continue;
    }
    if (
      name.endsWith(".zip") ||
      name.endsWith(".wb-plugin") ||
      name === RELEASE_CATALOG_FILENAME ||
      /-SHA256SUMS\.txt$/i.test(name) ||
      name === "SHA256SUMS.txt"
    ) {
      collected.push(full);
    }
  }

  if (useSplitVolumes) {
    for (const part of splitFiles) {
      if (!filesByName.has(basename(part))) {
        collected.push(part);
      }
    }
  }

  const priority = (filePath: string): number => {
    const name = basename(filePath);
    if (name.endsWith(".exe")) return 0;
    if (/\.7z\.\d{3}$/i.test(name)) return 1;
    if (name.endsWith(".zip")) return 2;
    if (/^prismux-plugins?-.*-SHA256SUMS\.txt$/i.test(name)) return 6;
    if (/^Prismux-.*-SHA256SUMS\.txt$/i.test(name)) return 3;
    if (name.endsWith(".wb-plugin")) return 4;
    if (name === RELEASE_CATALOG_FILENAME) return 5;
    return 7;
  };

  return collected.sort(
    (a, b) => priority(a) - priority(b) || basename(a).localeCompare(basename(b)),
  );
}

export function formatReleaseTitle(rawVersion: string): string {
  const version = rawVersion.trim().replace(/^v/i, "");
  const match = /^(\d+\.\d+\.\d+)(?:-([a-zA-Z]+)\.(\d+))?(?:\+.*)?$/.exec(version);
  if (!match) {
    return `Prismux v${version}`;
  }
  const base = match[1];
  const channel = match[2]?.toLowerCase();
  const num = match[3];
  if ((channel === "preview" || channel === "alpha") && num) {
    return `Prismux v${base}-Preview.${num}`;
  }
  if (channel === "beta" && num) {
    return `Prismux v${base}-Beta.${num}`;
  }
  if (channel === "rc" && num) {
    return `Prismux v${base}-RC.${num}`;
  }
  return `Prismux v${version}`;
}

function formatBytesDisplay(bytes: number | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return null;
  }
  const mb = (bytes / (1024 * 1024)).toFixed(2);
  const grouped = bytes.toLocaleString("en-US");
  return `\`${mb} MB\`（\`${grouped} bytes\`）`;
}

function resolveReleaseChannelBadgeZh(version: string): string {
  const lower = version.trim().toLowerCase();
  if (!lower.includes("-")) {
    return "**正式版（Stable）** · 默认「正式版」更新通道自动推送";
  }
  if (lower.includes("-beta")) {
    return "**先行版（Beta 测试）** · 在「设置 → 关于与更新」切换为「先行版」通道接收";
  }
  return "**先行版（Prerelease）** · 在「设置 → 关于与更新」切换为「先行版」通道接收";
}

function formatCrossPlatformSizeAndSha(
  asset: ReleaseNotesDesktopAsset | undefined,
  softwareSums: string,
): string {
  const parts: string[] = [];
  const sizeText = formatBytesDisplay(asset?.bytes);
  if (sizeText) {
    parts.push(sizeText);
  }
  if (asset?.sha256 && asset.sha256.trim().length > 0) {
    parts.push(`SHA-256：\`${asset.sha256.trim().toLowerCase()}\``);
  } else {
    parts.push(`由 GitHub Actions 自动构建并合并写入 \`${softwareSums}\``);
  }
  return parts.join("<br>");
}

/**
 * Generates the canonical Prismux GitHub / Gitee Release Notes template:
 * 1. Highlights & Changelog FIRST (`## ✨ 更新亮点与变更摘要`)
 * 2. How to Download & Platform Matrix (`## 📦 下载指南：我应该怎么下、下哪个文件？`)
 * 3. Optional Official Plugins & Platform Support Matrix (`## 🧩 官方可选插件与平台适配矩阵（默认零预装）`)
 * 4. Integrity Verification & Split-Volume Restore Commands (`## 🔐 完整性校验与分卷还原命令`)
 */
export function buildReleaseNotesTemplate(input: ReleaseNotesTemplateInput): string {
  const owner = input.owner ?? OWNER;
  const repo = input.repo ?? REPO;
  const tag = `v${input.version}`;
  const releaseTitle = formatReleaseTitle(input.version);
  const host = input.platform === "github" ? "github.com" : "gitee.com";
  const dlBase = `https://${host}/${owner}/${repo}/releases/download/${tag}`;
  const ghDlBase = `https://github.com/${owner}/${repo}/releases/download/${tag}`;
  const softwareSums = formatSoftwareSumsFilename(input.version);
  const pluginsSums = formatPluginsSumsFilename(input.version);
  const channelBadge = resolveReleaseChannelBadgeZh(input.version);
  const activePluginListText = OFFICIAL_PLUGIN_IDS.map((id) => `\`${id}\``).join(" / ");

  const hasGiteeSplits =
    input.platform === "gitee" && input.splitParts !== undefined && input.splitParts.length > 0;
  const installerSizeText =
    formatBytesDisplay(input.installerBytes) ?? `\`${input.installerBytes} bytes\``;

  const windowsDownloadCell = hasGiteeSplits
    ? input
        .splitParts!.map(
          (part, idx) => `[分卷 ${idx + 1}（\`${part.name}\`）](${dlBase}/${part.name})`,
        )
        .join("<br>")
    : `[${input.installerFilename}](${dlBase}/${input.installerFilename})`;

  const windowsGuideCell = hasGiteeSplits
    ? `因 Gitee 单文件 100 MB 上限拆分为 ${input.splitParts!.length} 卷，请先下载全部分卷至同一目录后执行 \`7z x ${input.splitParts![0]!.name}\` 无损还原；双击安装默认至 \`%LOCALAPPDATA%\\Programs\\Prismux\`，升级自动清理受管进程并完整保留 \`~/.prismux/\` 数据（支持 \`/D=<路径>\` 与便携 \`data/\` 模式）`
    : "双击 NSIS 安装包，默认装入 `%LOCALAPPDATA%\\Programs\\Prismux`，升级自动优雅清理受管进程并完整保留 `~/.prismux/` 数据（支持 `/D=<路径>` 与便携 `data/` 模式）";

  const windowsSizeShaCell = `${installerSizeText}<br>SHA-256：\`${input.installerSha256}\``;

  const macArm64Filename =
    input.crossPlatformAssets?.macArm64?.filename ?? `Prismux-${input.version}-mac-arm64.dmg`;
  const macX64Filename =
    input.crossPlatformAssets?.macX64?.filename ?? `Prismux-${input.version}-mac-x64.dmg`;
  const linuxAppImageFilename =
    input.crossPlatformAssets?.linuxAppImage?.filename ??
    `Prismux-${input.version}-linux-x64.AppImage`;
  const linuxDebFilename =
    input.crossPlatformAssets?.linuxDeb?.filename ?? `Prismux-${input.version}-linux-x64.deb`;

  const crossPlatformTag = input.platform === "gitee" ? "（由 GitHub Releases 提供）" : "";

  const pluginRows = OFFICIAL_PLUGIN_IDS.map((id) => {
    const info = input.plugins.find((p) => p.id === id);
    const archiveName = info?.archiveFilename ?? formatPluginArchiveFilename(id, input.version);
    const sha = info?.sha256 ?? "见插件校验清单";
    const sizeText = info ? (formatBytesDisplay(info.bytes) ?? `${info.bytes} bytes`) : "按需下载";
    const desc = info?.description ?? OFFICIAL_PLUGIN_SUMMARY_ZH[id] ?? "官方可选扩展插件";
    const platformText =
      info?.platformSupportSummaryZh ??
      OFFICIAL_PLUGIN_PLATFORM_ZH[id] ??
      "全平台（Win / macOS / Linux）";
    return `| \`${id}\` | ${desc} | ${platformText} | [${archiveName}](${dlBase}/${archiveName})<br>${sizeText}<br>SHA-256：\`${sha}\` | \`npm install prismux-plugin-${id}@${input.version}\`<br>\`npx prismux-plugin-${id} --out ./plugins-stage\` |`;
  });

  const highlightsBody =
    input.highlightsMarkdown && input.highlightsMarkdown.trim().length > 0
      ? input.highlightsMarkdown.trim()
      : `- 本次发布对应标准 Tag \`${tag}\`，完整变更请查看本版本提交记录与跨平台资产清单。`;

  const lines: string[] = [`# ${releaseTitle}`, ""];

  if (input.summaryLine && input.summaryLine.trim().length > 0) {
    lines.push(input.summaryLine.trim(), "");
  }

  lines.push(
    `> **发布通道**：${channelBadge} · **标准 Tag**：\`${tag}\` · **零预装红线**：桌面安装包严禁预装官方插件（当前活跃插件 ${activePluginListText} 均按需安装；原 \`pet\` / \`ssh\` / \`fishdock-hook\` 已停用移除）。`,
    "",
    "## ✨ 更新亮点与变更摘要",
    "",
    highlightsBody,
    "",
    "---",
    "",
    "## 📦 下载指南：我应该怎么下、下哪个文件？",
    "",
    "### 1. 推荐方式：软件内一键更新（免手动挑文件）",
    "",
    "- 已安装 Prismux 的用户请打开 **设置 → 关于与更新**（`/settings/about#prismux-updates`），软件会自动识别当前操作系统与 CPU 架构，按延迟 + 速率加权选源并完成 SHA-256 强验后一键升级。",
    "- 默认订阅 **正式版（Stable）**；如需体验新特性测试版，可在更新通道切换为 **先行版（Beta）**。国内网络推荐 **智能测速** 或 **国内优先（Gitee 镜像）**，海外网络可选 **国际优先（GitHub 直连）**。",
    "",
    "### 2. 手动下载：按操作系统与架构选择安装包",
    "",
    `> 桌面端合并校验清单：[${softwareSums}](${dlBase}/${softwareSums})（${input.platform === "gitee" ? `含 Windows 原包与逐卷 \`.exe.7z.001..N\` 摘要；macOS / Linux 摘要见 [GitHub \`${softwareSums}\`](${ghDlBase}/${softwareSums})` : "涵盖 Windows / macOS / Linux 三端全部安装包 SHA-256 摘要"}）`,
    "",
    "| 平台 / 架构 | 推荐下载文件 | 安装与首次启动说明 | 大小 / SHA-256 |",
    "| :--- | :--- | :--- | :--- |",
    `| **Windows（x64）** | ${windowsDownloadCell} | ${windowsGuideCell} | ${windowsSizeShaCell} |`,
    `| **macOS（Apple Silicon · M 系列）** | [${macArm64Filename}](${ghDlBase}/${macArm64Filename})${crossPlatformTag} | 拖入 \`/Applications\`；开源未签名构建首次启动若遇 Gatekeeper 提示「已损坏 / 无法验证开发者」，在终端执行一次 \`xattr -cr /Applications/Prismux.app\` 即可放行 | ${formatCrossPlatformSizeAndSha(input.crossPlatformAssets?.macArm64, softwareSums)} |`,
    `| **macOS（Intel · x64）** | [${macX64Filename}](${ghDlBase}/${macX64Filename})${crossPlatformTag} | Intel 芯片 Mac 专用，安装与放行方式同上（可在左上角  →「关于本机」确认芯片类型） | ${formatCrossPlatformSizeAndSha(input.crossPlatformAssets?.macX64, softwareSums)} |`,
    `| **Linux（x86_64 · 通用免安装）** | [${linuxAppImageFilename}](${ghDlBase}/${linuxAppImageFilename})${crossPlatformTag} | 赋予执行权限后直接运行：\`chmod +x ${linuxAppImageFilename} && ./${linuxAppImageFilename}\`（内置 FUSE 3 静态运行时，适配 Ubuntu 24.04 及 glibc 兼容发行版） | ${formatCrossPlatformSizeAndSha(input.crossPlatformAssets?.linuxAppImage, softwareSums)} |`,
    `| **Linux（Debian / Ubuntu x86_64）** | [${linuxDebFilename}](${ghDlBase}/${linuxDebFilename})${crossPlatformTag} | 执行 \`sudo apt install ./${linuxDebFilename}\` 自动安装并补齐桌面依赖 | ${formatCrossPlatformSizeAndSha(input.crossPlatformAssets?.linuxDeb, softwareSums)} |`,
    "",
    "---",
    "",
    "## 🧩 官方可选插件与平台适配矩阵（默认零预装）",
    "",
    `> 统一插件校验清单：[${pluginsSums}](${dlBase}/${pluginsSums}) · 官方插件目录：[${RELEASE_CATALOG_FILENAME}](${dlBase}/${RELEASE_CATALOG_FILENAME})`,
    "> 推荐在软件内打开 **设置 → 插件中心**（`/settings/plugins`）直接按需一键安装；离线或内网环境可下载下方 `.wb-plugin` 归档验签导入，或使用 npm / npmmirror 命令行导出（中国大陆镜像追加 `--registry=https://registry.npmmirror.com`）。",
    "",
    "| 插件 ID | 定位与核心能力 | 适配平台与运行面 | 独立归档包（直接下载） | npm 安装与导出命令 |",
    "| :--- | :--- | :--- | :--- | :--- |",
    ...pluginRows,
    "",
    "---",
    "",
    "## 🔐 完整性校验与分卷还原命令",
    "",
    "```powershell",
  );

  if (hasGiteeSplits) {
    lines.push(
      `# 1. Windows（Gitee 分卷）：解压前先逐卷校验全部 .7z.001..N SHA-256（对照 ${softwareSums}）：`,
      ...input.splitParts!.map(
        (part) =>
          `(Get-FileHash .\\${part.name} -Algorithm SHA256).Hash.ToLower()  # 期望值: ${part.sha256}`,
      ),
      "",
      "# 2. 分卷校验全部通过后，在同一目录无损合并还原安装包（只需指定 .001）：",
      `7z x ${input.splitParts![0]!.name}`,
      "",
      `# 3. 再次校验还原后的完整安装包（对照 ${softwareSums}）：`,
    );
  } else {
    lines.push(`# Windows（PowerShell）下载后校验安装包 SHA-256（对照 ${softwareSums}）：`);
  }

  lines.push(
    `(Get-FileHash .\\${input.installerFilename} -Algorithm SHA256).Hash.ToLower()`,
    `# 期望值: ${input.installerSha256}`,
    "```",
    "",
    "```bash",
    `# macOS（终端）校验 .dmg（对照 GitHub ${softwareSums}）：`,
    `shasum -a 256 ${macArm64Filename} ${macX64Filename}`,
    "",
    `# Linux（终端）校验 .AppImage / .deb（对照 GitHub ${softwareSums}）：`,
    `sha256sum ${linuxAppImageFilename} ${linuxDebFilename}`,
    "```",
  );

  return `${lines.join("\n")}\n`;
}

export interface SplitSha256SumsResult {
  readonly sumsPath: string;
  readonly installerFilename: string;
  readonly installerSha256: string;
  readonly splitVolumes: ReadonlyArray<{ readonly filename: string; readonly sha256: string }>;
}

function parseSha256SumsEntries(content: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match?.[1] || !match[2]) {
      continue;
    }
    entries.set(basename(match[2].trim()), match[1].toLowerCase());
  }
  return entries;
}

/**
 * Ensures the Gitee split-volume `Prismux-<version>-SHA256SUMS.txt` includes
 * BOTH the full installer `.exe` SHA-256 hash AND per-volume SHA-256 hashes
 * for EVERY `.7z.001..N` split archive volume so updaters can verify every
 * volume before invoking `7za.exe` extraction.
 */
export function ensureSplitVolumesSha256Sums(
  releaseDir: string,
  version: string,
  options: { readonly splitDir?: string } = {},
): SplitSha256SumsResult | null {
  const splitDir = options.splitDir ?? join(releaseDir, ".gitee-split");
  if (!existsSync(splitDir) || !statSync(splitDir).isDirectory()) {
    return null;
  }
  const splitFiles = readdirSync(splitDir)
    .filter((name) => /\.7z\.\d{3}$/i.test(name) && statSync(join(splitDir, name)).isFile())
    .sort((a, b) => a.localeCompare(b));
  if (splitFiles.length === 0) {
    return null;
  }

  const invalidSplitNames = splitFiles.filter((name) => !/\.exe\.7z\.\d{3}$/i.test(name));
  if (invalidSplitNames.length > 0) {
    throw new Error(
      `Invalid Gitee split volume filename(s) (must end with '.exe.7z.001..N' so AppUpdater matches them): ${invalidSplitNames.join(", ")}`,
    );
  }

  const sumsFilename = formatSoftwareSumsFilename(version);
  const rootSumsPath = join(releaseDir, sumsFilename);
  const splitSumsPath = join(splitDir, sumsFilename);

  const installerFiles = readdirSync(releaseDir)
    .filter(
      (name) => name.toLowerCase().endsWith(".exe") && statSync(join(releaseDir, name)).isFile(),
    )
    .sort((a, b) => a.localeCompare(b));

  let installerFilename: string | undefined;
  let installerSha256: string | undefined;
  if (installerFiles.length > 0) {
    installerFilename = installerFiles[0]!;
    installerSha256 = sha256File(join(releaseDir, installerFilename));
  } else {
    for (const candidateSums of [rootSumsPath, splitSumsPath]) {
      if (!existsSync(candidateSums)) continue;
      const parsed = parseSha256SumsEntries(readFileSync(candidateSums, "utf8"));
      for (const [name, digest] of parsed.entries()) {
        if (name.toLowerCase().endsWith(".exe")) {
          installerFilename = name;
          installerSha256 = digest;
          break;
        }
      }
      if (installerFilename && installerSha256) break;
    }
  }

  if (!installerFilename || !installerSha256) {
    throw new Error(
      `Cannot generate split-volume ${sumsFilename}: missing installer .exe hash in ${releaseDir} or ${rootSumsPath}.`,
    );
  }

  const mismatchedPrefix = splitFiles.filter(
    (name) => !name.toLowerCase().startsWith(`${installerFilename.toLowerCase()}.7z.`),
  );
  if (mismatchedPrefix.length > 0) {
    throw new Error(
      `Gitee split volume filename(s) do not match installer '${installerFilename}.7z.001..N': ${mismatchedPrefix.join(", ")}`,
    );
  }

  const splitVolumes = splitFiles.map((filename) => ({
    filename,
    sha256: sha256File(join(splitDir, filename)),
  }));

  const lines = [
    `${installerSha256}  ${installerFilename}`,
    ...splitVolumes.map((vol) => `${vol.sha256}  ${vol.filename}`),
  ];
  writeFileSync(splitSumsPath, `${lines.join("\n")}\n`, "utf8");

  return {
    sumsPath: splitSumsPath,
    installerFilename,
    installerSha256,
    splitVolumes,
  };
}

export interface CreateGiteeSplitVolumesOptions {
  readonly splitDir?: string;
  readonly volumeSize?: string;
  readonly installerFilename?: string;
  readonly sevenZipPath?: string;
  readonly cleanExisting?: boolean;
}

export interface CreateGiteeSplitVolumesResult {
  readonly splitDir: string;
  readonly installerFilename: string;
  readonly firstVolumePath: string;
  readonly volumes: readonly string[];
  readonly entryPath: string;
  readonly sumsPath: string | null;
}

const WINDOWS_RESERVED_FILENAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const FORBIDDEN_FILENAME_CHARS_RE = /[:*?"<>|]/;
const TRAILING_DOT_OR_SPACE_RE = /[. ]$/;
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function decodeSevenZipOutput(raw: Buffer | Uint8Array | string | null | undefined): string {
  if (raw === null || raw === undefined) {
    return "";
  }
  let text: string;
  if (typeof raw === "string") {
    text = raw;
  } else {
    let bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      bytes = bytes.subarray(3);
    }
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      try {
        text = new TextDecoder("gb18030", { fatal: false }).decode(bytes);
      } catch {
        text = Buffer.from(bytes).toString("utf8");
      }
    }
  }
  return text
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

/**
 * 解析本机可用的 7-Zip 可执行文件路径（优先显式参数 / 环境变量 / 内置 7za.exe / 系统安装路径 / PATH）。
 */
export function resolveSevenZipExecutable(
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidates: string[] = [];
  if (explicitPath && explicitPath.trim().length > 0) {
    candidates.push(resolve(explicitPath.trim()));
  }
  const envPrismux7za = env["PRISMUX_7ZA_PATH"]?.trim();
  if (envPrismux7za) {
    candidates.push(resolve(envPrismux7za));
  }
  const envSevenZip = env["SEVEN_ZIP_PATH"]?.trim();
  if (envSevenZip) {
    candidates.push(resolve(envSevenZip));
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, "..");
  if (process.platform === "win32") {
    candidates.push(
      join(repoRoot, "apps", "desktop", "prod-resources", "tools", "7za.exe"),
      join(repoRoot, "resources", "tools", "7za.exe"),
      "C:\\Program Files\\7-Zip\\7z.exe",
      "C:\\Program Files (x86)\\7-Zip\\7z.exe",
    );
  } else {
    candidates.push(
      join(repoRoot, "resources", "tools", "7za"),
      "/usr/bin/7z",
      "/usr/bin/7za",
      "/usr/local/bin/7z",
      "/opt/homebrew/bin/7z",
    );
  }

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // 忽略无权访问路径
    }
  }

  for (const cmd of process.platform === "win32"
    ? ["7z.exe", "7za.exe", "7z", "7za"]
    : ["7z", "7za"]) {
    try {
      execFileSync(cmd, ["i"], { stdio: "ignore", windowsHide: true, timeout: 5_000 });
      return cmd;
    } catch {
      // 尝试下一个命令
    }
  }

  throw new Error(
    "Missing 7-Zip executable (7z / 7za): install 7-Zip or set PRISMUX_7ZA_PATH / SEVEN_ZIP_PATH.",
  );
}

/**
 * 强校验 `7z l -slt` 输出文本：断言归档内仅包含 1 个扁平 `.exe` 文件条目
 * （严禁任何目录前缀 `/` / `\`、`..`、多条目、目录、软硬链接或加密条目）。
 */
export function parseAndAssertFlat7zSltOutput(sltStdout: string): { readonly entryPath: string } {
  const normalized = sltStdout.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const sepIdx = lines.findIndex((line) => line.trim() === "----------");
  if (sepIdx === -1) {
    throw new Error("7z l -slt output is missing the entry separator (----------).");
  }

  const entries: Array<Map<string, string>> = [];
  let current = new Map<string, string>();
  const flushCurrent = (): void => {
    if (current.size > 0) {
      entries.push(current);
      current = new Map<string, string>();
    }
  };

  for (let i = sepIdx + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.trim().length === 0) {
      flushCurrent();
      continue;
    }
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const value = line.slice(eqIdx + 1).trim();
    if (key === "path" && current.has("path")) {
      flushCurrent();
    }
    current.set(key, value);
  }
  flushCurrent();

  const pathEntries = entries.filter((entry) => entry.has("path"));
  if (pathEntries.length !== 1) {
    throw new Error(
      `Gitee split 7z archive must contain exactly 1 flat .exe entry, found ${pathEntries.length}.`,
    );
  }

  const entry = pathEntries[0]!;
  const entryPath = entry.get("path") ?? "";
  if (entryPath.length === 0) {
    throw new Error("Gitee split 7z archive entry has an empty Path.");
  }
  if (entry.get("folder") === "+") {
    throw new Error(`Gitee split 7z archive entry "${entryPath}" must not be a directory.`);
  }
  if (entry.get("encrypted") === "+") {
    throw new Error(`Gitee split 7z archive entry "${entryPath}" must not be encrypted.`);
  }
  if (
    (entry.get("symbolic link") ?? "").length > 0 ||
    (entry.get("hard link") ?? "").length > 0 ||
    (entry.get("alternate streams") ?? "").length > 0
  ) {
    throw new Error(
      `Gitee split 7z archive entry "${entryPath}" contains forbidden symlink, hardlink, or alternate stream.`,
    );
  }

  const attrs = entry.get("attributes") ?? "";
  const mode = entry.get("mode") ?? "";
  for (const token of attrs.split(/\s+/).filter(Boolean)) {
    if (/^[-dlbcp]/i.test(token)) {
      if (/^[dlbcp]/i.test(token)) {
        throw new Error(
          `Gitee split 7z archive entry "${entryPath}" has forbidden POSIX attributes "${attrs}".`,
        );
      }
    } else if (/[DL]/i.test(token)) {
      throw new Error(
        `Gitee split 7z archive entry "${entryPath}" has forbidden Windows attributes "${attrs}".`,
      );
    }
  }
  if (mode.length > 0 && /^[dlbcp]/i.test(mode)) {
    throw new Error(`Gitee split 7z archive entry "${entryPath}" has forbidden mode "${mode}".`);
  }

  if (entryPath.includes("/") || entryPath.includes("\\") || entryPath.includes("..")) {
    throw new Error(
      `Gitee split 7z archive entry "${entryPath}" is NOT flat (contains path prefix or traversal). Repack with cwd set to releaseDir and a bare installer filename.`,
    );
  }
  if (
    entryPath.includes("\0") ||
    isAbsolute(entryPath) ||
    FORBIDDEN_FILENAME_CHARS_RE.test(entryPath) ||
    TRAILING_DOT_OR_SPACE_RE.test(entryPath) ||
    WINDOWS_RESERVED_FILENAME_RE.test(entryPath)
  ) {
    throw new Error(`Gitee split 7z archive entry "${entryPath}" is not a safe flat filename.`);
  }
  if (!entryPath.toLowerCase().endsWith(".exe")) {
    throw new Error(`Gitee split 7z archive entry "${entryPath}" must be a .exe installer.`);
  }

  return { entryPath };
}

/**
 * 强门禁：对 `.7z.001` 首卷执行 `7z l -slt`，断言归档内仅包含 1 个无 `/`、无 `\`、无 `..` 的扁平 `.exe` 条目。
 */
export function assertFlat7zSplitArchive(
  firstVolumePath: string,
  sevenZipPath?: string,
): { readonly entryPath: string } {
  const resolvedFirst = resolve(firstVolumePath);
  if (!existsSync(resolvedFirst) || !statSync(resolvedFirst).isFile()) {
    throw new Error(`Split 7z first volume not found: ${resolvedFirst}`);
  }
  const sevenZip = resolveSevenZipExecutable(sevenZipPath);
  const rawOutput = execFileSync(sevenZip, ["l", "-slt", resolvedFirst], {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  const sltStdout = decodeSevenZipOutput(rawOutput);
  return parseAndAssertFlat7zSltOutput(sltStdout);
}

/**
 * 在 `cwd: releaseDir` 下以纯裸文件名执行 `7z a -t7z -mx=0 -v80m <outDir>/<installer>.7z <installerFilename>`，
 * 严禁把 `.work\release-*\` 等父目录路径带入归档，并在打包后立即通过 `assertFlat7zSplitArchive` 强校验。
 */
export function createGiteeSplitVolumes(
  releaseDir: string,
  version: string,
  options: CreateGiteeSplitVolumesOptions = {},
): CreateGiteeSplitVolumesResult {
  const resolvedReleaseDir = resolve(releaseDir);
  if (!existsSync(resolvedReleaseDir) || !statSync(resolvedReleaseDir).isDirectory()) {
    throw new Error(`Release directory does not exist: ${resolvedReleaseDir}`);
  }

  const normalizedVersion = version.trim().replace(/^v/i, "");
  const splitDir = resolve(options.splitDir ?? join(resolvedReleaseDir, ".gitee-split"));
  const volumeSize = (options.volumeSize ?? "80m").trim();
  if (!/^\d+[bkmg]$/i.test(volumeSize)) {
    throw new Error(`Invalid 7z split volumeSize "${volumeSize}" (expected e.g. "80m").`);
  }

  let installerFilename: string;
  if (options.installerFilename !== undefined) {
    const candidate = options.installerFilename.trim();
    if (
      candidate.length === 0 ||
      candidate.includes("/") ||
      candidate.includes("\\") ||
      candidate.includes("..") ||
      !candidate.toLowerCase().endsWith(".exe")
    ) {
      throw new Error(
        `installerFilename must be a bare .exe filename inside releaseDir, got "${options.installerFilename}".`,
      );
    }
    const fullExePath = join(resolvedReleaseDir, candidate);
    if (!existsSync(fullExePath) || !statSync(fullExePath).isFile()) {
      throw new Error(`Installer file not found in releaseDir: ${fullExePath}`);
    }
    installerFilename = candidate;
  } else {
    const exeFiles = readdirSync(resolvedReleaseDir)
      .filter(
        (name) =>
          name.toLowerCase().endsWith(".exe") && statSync(join(resolvedReleaseDir, name)).isFile(),
      )
      .sort((a, b) => a.localeCompare(b));
    if (exeFiles.length === 0) {
      throw new Error(`No .exe installer found in release directory: ${resolvedReleaseDir}`);
    }
    const versionMatched =
      normalizedVersion.length > 0
        ? exeFiles.find((name) => name.toLowerCase().includes(normalizedVersion.toLowerCase()))
        : undefined;
    installerFilename = versionMatched ?? exeFiles[0]!;
  }

  const sevenZip = resolveSevenZipExecutable(options.sevenZipPath);
  mkdirSync(splitDir, { recursive: true });
  if (options.cleanExisting !== false) {
    for (const existing of readdirSync(splitDir)) {
      if (/\.7z\.\d{3}$/i.test(existing) || existing.toLowerCase().endsWith(".7z")) {
        rmSync(join(splitDir, existing), { force: true });
      }
    }
  }

  const archiveBasePath = join(splitDir, `${installerFilename}.7z`);
  execFileSync(
    sevenZip,
    ["a", "-t7z", "-mx=0", `-v${volumeSize}`, archiveBasePath, installerFilename],
    {
      cwd: resolvedReleaseDir,
      stdio: "pipe",
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    },
  );

  const prefixLower = `${installerFilename}.7z.`.toLowerCase();
  const volumeNames = readdirSync(splitDir)
    .filter(
      (name) =>
        name.toLowerCase().startsWith(prefixLower) &&
        /\.7z\.\d{3}$/i.test(name) &&
        statSync(join(splitDir, name)).isFile(),
    )
    .sort((a, b) => a.localeCompare(b));

  const firstName = volumeNames.find((name) => /\.7z\.001$/i.test(name));
  if (!firstName || volumeNames.length === 0) {
    throw new Error(`7-Zip finished without producing ${installerFilename}.7z.001 in ${splitDir}.`);
  }

  const firstVolumePath = join(splitDir, firstName);
  const { entryPath } = assertFlat7zSplitArchive(firstVolumePath, sevenZip);
  const sumsResult = ensureSplitVolumesSha256Sums(
    resolvedReleaseDir,
    normalizedVersion || version,
    {
      splitDir,
    },
  );

  return {
    splitDir,
    installerFilename,
    firstVolumePath,
    volumes: volumeNames.map((name) => join(splitDir, name)),
    entryPath,
    sumsPath: sumsResult?.sumsPath ?? null,
  };
}

/**
 * Validates that a consolidated software `SHA256SUMS` file covers the installer
 * `.exe` hash as well as every `.exe.7z.001..N` split volume present in `splitVolumeNames`.
 */
export function assertSplitSha256SumsCoversAllVolumes(
  sumsContent: string,
  expectedSplitVolumeNames: readonly string[],
): void {
  const invalidNames = expectedSplitVolumeNames
    .map((name) => basename(name))
    .filter((name) => !/\.exe\.7z\.\d{3}$/i.test(name));
  if (invalidNames.length > 0) {
    throw new Error(
      `Invalid Gitee split volume filename(s) (must end with '.exe.7z.001..N'): ${invalidNames.join(", ")}`,
    );
  }
  const entries = parseSha256SumsEntries(sumsContent);
  const hasExe = [...entries.keys()].some((name) => name.toLowerCase().endsWith(".exe"));
  if (!hasExe) {
    throw new Error("SHA256SUMS is missing the full installer .exe SHA-256 entry.");
  }
  const missingVolumes = expectedSplitVolumeNames.filter((name) => !entries.has(basename(name)));
  if (missingVolumes.length > 0) {
    throw new Error(
      `SHA256SUMS is missing per-volume SHA-256 entries for split volumes: ${missingVolumes.join(", ")}`,
    );
  }
}

export const GITEE_REPO_ATTACHMENT_BUDGET_BYTES = 900 * 1024 * 1024;

export interface GiteeReleaseAttachmentSummary {
  id: string;
  tagName: string;
  isPrerelease: boolean;
  createdAtMs: number;
  attachmentBytes: number;
}

export interface SelectGiteePruneOptions {
  currentTag: string;
  plannedUploadBytes: number;
  maxTotalBytes?: number;
  keepOldReleases?: number;
}

/**
 * Selects older Gitee releases whose binary attachments should be deleted before
 * uploading the new release so the repository stays safely under Gitee's 1 GB
 * free attachment quota while preserving all historical Release notes pages.
 *
 * Priority when retaining older attachments within budget:
 * 1. The single newest stable (non-prerelease) release so default 「正式版」
 *    channel users never lose their stable download during prerelease testing.
 * 2. Remaining releases newest-first up to `keepOldReleases`.
 */
export function selectGiteeReleasesToPruneAttachments(
  releases: readonly GiteeReleaseAttachmentSummary[],
  options: SelectGiteePruneOptions,
): GiteeReleaseAttachmentSummary[] {
  const maxTotalBytes = options.maxTotalBytes ?? GITEE_REPO_ATTACHMENT_BUDGET_BYTES;
  const keepOldReleases = Math.max(0, options.keepOldReleases ?? 1);
  let remainingBudget = Math.max(0, maxTotalBytes - Math.max(0, options.plannedUploadBytes));

  const candidates = releases
    .filter((rel) => rel.tagName !== options.currentTag && rel.attachmentBytes > 0)
    .toSorted((a, b) => b.createdAtMs - a.createdAtMs);

  const keptIds = new Set<string>();

  if (keepOldReleases > 0) {
    const newestStable = candidates.find((rel) => !rel.isPrerelease);
    if (newestStable && newestStable.attachmentBytes <= remainingBudget) {
      keptIds.add(newestStable.id);
      remainingBudget -= newestStable.attachmentBytes;
    }

    for (const rel of candidates) {
      if (keptIds.size >= keepOldReleases) break;
      if (keptIds.has(rel.id)) continue;
      if (rel.attachmentBytes <= remainingBudget) {
        keptIds.add(rel.id);
        remainingBudget -= rel.attachmentBytes;
      }
    }
  }

  return candidates.filter((rel) => !keptIds.has(rel.id));
}

async function pruneOldGiteeReleaseAttachments(options: {
  apiBase: string;
  authHeaders: Record<string, string>;
  currentTag: string;
  plannedUploadBytes: number;
  keepOldReleases: number;
}): Promise<{ prunedReleases: number; deletedFiles: number; freedBytes: number }> {
  const allReleases: Array<Record<string, unknown>> = [];
  for (let page = 1; page <= 5; page += 1) {
    const listRes = await requestHttps(
      `${options.apiBase}/releases?page=${page}&per_page=100&direction=desc`,
      { headers: options.authHeaders },
    );
    if (listRes.status < 200 || listRes.status >= 300) {
      console.warn(
        `Warning: could not list Gitee releases for quota pruning (HTTP ${listRes.status}); continuing upload.`,
      );
      return { prunedReleases: 0, deletedFiles: 0, freedBytes: 0 };
    }
    const batch = parseJsonArraySafe(listRes.body);
    if (batch.length === 0) break;
    allReleases.push(...batch);
    if (batch.length < 100) break;
  }

  // Inspect recent releases (up to 30) plus any older releases whose list payload already signals assets.
  const summaries: GiteeReleaseAttachmentSummary[] = [];
  const filesByReleaseId = new Map<string, Array<{ id: string; name: string; size: number }>>();

  for (let idx = 0; idx < allReleases.length; idx += 1) {
    const rel = allReleases[idx]!;
    const id = rel["id"] !== undefined ? String(rel["id"]) : "";
    const tagName = typeof rel["tag_name"] === "string" ? rel["tag_name"] : "";
    if (!id || !tagName || tagName === options.currentTag) continue;

    // Gitee /releases response includes source zip/tarball in assets; real attach_files live under /attach_files.
    // Query attach_files for the newest 25 releases so we stay fast and well under Gitee rate limits.
    if (idx >= 25) continue;

    const attachRes = await requestHttps(`${options.apiBase}/releases/${id}/attach_files`, {
      headers: options.authHeaders,
    });
    if (attachRes.status < 200 || attachRes.status >= 300) continue;
    const files = parseJsonArraySafe(attachRes.body)
      .map((entry) => ({
        id: entry["id"] !== undefined ? String(entry["id"]) : "",
        name: typeof entry["name"] === "string" ? entry["name"] : "",
        size: Number(entry["size"]) || 0,
      }))
      .filter((entry) => entry.id.length > 0);
    if (files.length === 0) continue;

    filesByReleaseId.set(id, files);
    const parsedTag = (() => {
      try {
        return normalizeReleaseTag(tagName);
      } catch {
        return null;
      }
    })();
    const isPrerelease =
      rel["prerelease"] === true ||
      (parsedTag ? parsedTag.isPrerelease : /-(alpha|beta|rc|preview)/i.test(tagName));
    const createdAtMs =
      typeof rel["created_at"] === "string" ? Date.parse(rel["created_at"]) || 0 : 0;
    const attachmentBytes = files.reduce((sum, f) => sum + f.size, 0);
    summaries.push({ id, tagName, isPrerelease, createdAtMs, attachmentBytes });
  }

  const toPrune = selectGiteeReleasesToPruneAttachments(summaries, {
    currentTag: options.currentTag,
    plannedUploadBytes: options.plannedUploadBytes,
    keepOldReleases: options.keepOldReleases,
  });

  let deletedFiles = 0;
  let freedBytes = 0;
  for (const rel of toPrune) {
    const files = filesByReleaseId.get(rel.id) ?? [];
    if (files.length === 0) continue;
    console.log(
      `Pruning ${files.length} old Gitee attachment(s) from ${rel.tagName} (${(rel.attachmentBytes / 1_048_576).toFixed(1)} MB; release notes page preserved)...`,
    );
    for (const file of files) {
      const delRes = await requestHttps(
        `${options.apiBase}/releases/${rel.id}/attach_files/${file.id}`,
        {
          method: "DELETE",
          headers: options.authHeaders,
        },
      );
      if (delRes.status >= 200 && delRes.status < 300) {
        deletedFiles += 1;
        freedBytes += file.size;
      } else {
        console.warn(
          `Warning: failed to delete old Gitee attachment ${rel.tagName}/${file.name} (HTTP ${delRes.status})`,
        );
      }
    }
  }

  if (deletedFiles > 0) {
    console.log(
      `Pruned ${deletedFiles} attachment(s) across ${toPrune.length} old Gitee release(s), freeing ${(freedBytes / 1_048_576).toFixed(1)} MB.`,
    );
  }
  return { prunedReleases: toPrune.length, deletedFiles, freedBytes };
}

export async function publishGiteeRelease(options: {
  repoRoot?: string;
  releaseDir: string;
  versionOrTag?: string;
  notesPath?: string;
  forceUpload?: boolean;
  latest?: boolean;
  pruneOldAttachments?: boolean;
  keepOldAttachments?: number;
}): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(options.repoRoot ?? resolve(here, ".."));
  const releaseDir = resolve(options.releaseDir);
  const { version, tag, isPrerelease } = normalizeReleaseTag(
    options.versionOrTag ?? readRepoVersion(repoRoot),
  );
  const markPrerelease = options.latest === true ? false : isPrerelease;
  const token = resolveGiteeToken();

  const authHeaders = {
    Authorization: `token ${token}`,
    "User-Agent": USER_AGENT,
  };
  const apiBase = `https://gitee.com/api/v5/repos/${OWNER}/${REPO}`;

  // 1. Check / auto-create public Gitee repo
  const repoCheck = await requestHttps(apiBase, { headers: authHeaders });
  if (repoCheck.status === 404) {
    console.log(`Creating public Gitee repo ${OWNER}/${REPO}...`);
    const createPayload = encodeFormBody({
      name: REPO,
      description:
        "你的纯本地 SuperAgent 24h Loop 编排工作台——原生驱动 Claude / Codex / AGY / DSH / OpenCode / Pi。",
      private: "false",
    });
    const created = await requestHttps("https://gitee.com/api/v5/user/repos", {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        "Content-Length": createPayload.length,
      },
      body: createPayload,
    });
    if (created.status < 200 || created.status >= 300) {
      throw new Error(`Failed to create Gitee repository: HTTP ${created.status}`);
    }
  } else if (repoCheck.status < 200 || repoCheck.status >= 300) {
    throw new Error(`Failed to check Gitee repository: HTTP ${repoCheck.status}`);
  }

  // 2. Ensure tag exists locally & push main + tag to Gitee
  const headCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();

  const existingTagCheck = execFileSync("git", ["tag", "-l", tag], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
  if (!existingTagCheck) {
    execFileSync("git", ["tag", tag, headCommit], { cwd: repoRoot, stdio: "inherit" });
  }
  pushMainAndTagToGitee(repoRoot, tag, token);

  // 3. Create or reuse Gitee release
  const defaultNotesPath = join(repoRoot, "docs", "releases", `${tag}.md`);
  const notesFile = options.notesPath ? resolve(options.notesPath) : defaultNotesPath;
  const releaseBody = existsSync(notesFile)
    ? readFileSync(notesFile, "utf8")
    : `Prismux ${tag} release`;

  const relRes = await requestHttps(`${apiBase}/releases/tags/${encodeURIComponent(tag)}`, {
    headers: authHeaders,
  });
  let release = relRes.status === 200 ? parseJsonSafe(relRes.body) : null;
  if (!release || !release["id"]) {
    const formPayload = encodeFormBody({
      tag_name: tag,
      name: formatReleaseTitle(version),
      body: releaseBody,
      prerelease: markPrerelease ? "true" : "false",
      target_commitish: headCommit,
    });
    const createRel = await requestHttps(`${apiBase}/releases`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        "Content-Length": formPayload.length,
      },
      body: formPayload,
    });
    release = parseJsonSafe(createRel.body);
    if (createRel.status < 200 || createRel.status >= 300 || !release?.["id"]) {
      throw new Error(`Failed to create Gitee release ${tag}: HTTP ${createRel.status}`);
    }
    console.log(`Created Gitee release ${tag} (id=${String(release["id"])})`);
  } else {
    console.log(`Using existing Gitee release ${tag} (id=${String(release["id"])})`);
    if (options.notesPath && existsSync(notesFile)) {
      const patchPayload = encodeFormBody({
        tag_name: tag,
        name: formatReleaseTitle(version),
        body: releaseBody,
        prerelease: markPrerelease ? "true" : "false",
      });
      const patchRel = await requestHttps(`${apiBase}/releases/${String(release["id"])}`, {
        method: "PATCH",
        headers: {
          ...authHeaders,
          "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
          "Content-Length": patchPayload.length,
        },
        body: patchPayload,
      });
      if (patchRel.status < 200 || patchRel.status >= 300) {
        throw new Error(`Failed to update Gitee release notes for ${tag}: HTTP ${patchRel.status}`);
      }
      console.log(`Updated Gitee release notes for ${tag}`);
    }
  }

  const releaseId = String(release["id"]);

  // 4. Upload assets (automatically using split volumes if .exe exceeds 100 MB limit)
  const attachListRes = await requestHttps(`${apiBase}/releases/${releaseId}/attach_files`, {
    headers: authHeaders,
  });
  const existingFiles = new Map<string, string>();
  for (const item of parseJsonArraySafe(attachListRes.body)) {
    if (typeof item["name"] === "string" && item["id"] !== undefined) {
      existingFiles.set(item["name"], String(item["id"]));
    }
  }

  const splitDir = join(releaseDir, ".gitee-split");
  const existingSplitParts =
    existsSync(splitDir) && statSync(splitDir).isDirectory()
      ? readdirSync(splitDir)
          .filter((name) => /\.7z\.\d{3}$/i.test(name) && statSync(join(splitDir, name)).isFile())
          .sort((a, b) => a.localeCompare(b))
      : [];
  const hasOversizedExe = readdirSync(releaseDir).some((name) => {
    if (!name.toLowerCase().endsWith(".exe")) return false;
    const full = join(releaseDir, name);
    return statSync(full).isFile() && statSync(full).size > GITEE_MAX_ASSET_BYTES;
  });
  if (existingSplitParts.length === 0 && hasOversizedExe) {
    console.log(
      `Installer exceeds 100 MB Gitee limit; creating flat 80m 7z split volumes in ${splitDir}...`,
    );
    createGiteeSplitVolumes(releaseDir, version, { splitDir });
  }

  const splitSumsResult = ensureSplitVolumesSha256Sums(releaseDir, version, { splitDir });
  if (splitSumsResult) {
    assertSplitSha256SumsCoversAllVolumes(
      readFileSync(splitSumsResult.sumsPath, "utf8"),
      splitSumsResult.splitVolumes.map((vol) => vol.filename),
    );
    const firstVolume = splitSumsResult.splitVolumes.find((vol) =>
      /\.7z\.001$/i.test(vol.filename),
    );
    if (!firstVolume) {
      throw new Error(
        `Missing .7z.001 first volume in ${splitDir}; aborting Gitee release upload.`,
      );
    }
    const verifiedArchive = assertFlat7zSplitArchive(join(splitDir, firstVolume.filename));
    console.log(`Verified flat Gitee 7z split archive entry: ${verifiedArchive.entryPath}`);
  }

  const artifacts = collectReleaseArtifactFiles(releaseDir, {
    maxAssetBytes: GITEE_MAX_ASSET_BYTES,
    preferSplitVolumes: true,
  });
  if (artifacts.length === 0) {
    throw new Error(`No release artifacts found in ${releaseDir}`);
  }

  // Defense-in-depth gate: verify every .7z.001 volume scheduled for upload is strictly flat.
  for (const filePath of artifacts) {
    if (/\.7z\.001$/i.test(basename(filePath))) {
      assertFlat7zSplitArchive(filePath);
    }
  }

  // 4a. Automatically prune older Gitee release attachments before upload to stay within Gitee's 1 GB quota
  //     while keeping all historical Release notes pages intact and protecting the newest stable release.
  if (options.pruneOldAttachments !== false) {
    const plannedUploadBytes = artifacts.reduce((sum, filePath) => {
      const leaf = basename(filePath);
      if (existingFiles.has(leaf) && !options.forceUpload) return sum;
      return sum + statSync(filePath).size;
    }, 0);
    await pruneOldGiteeReleaseAttachments({
      apiBase,
      authHeaders,
      currentTag: tag,
      plannedUploadBytes,
      keepOldReleases: options.keepOldAttachments ?? 1,
    });
  }

  for (const filePath of artifacts) {
    const leaf = basename(filePath);
    const existingId = existingFiles.get(leaf);
    if (existingId !== undefined) {
      if (!options.forceUpload) {
        console.log(`Already attached on Gitee: ${leaf}`);
        continue;
      }
      await requestHttps(`${apiBase}/releases/${releaseId}/attach_files/${existingId}`, {
        method: "DELETE",
        headers: authHeaders,
      });
    }

    const { boundary, body } = buildMultipartFormData("file", filePath);
    const sizeMb = (statSync(filePath).size / 1_048_576).toFixed(2);
    console.log(`Uploading ${leaf} (${sizeMb} MB) to Gitee...`);
    const up = await requestHttps(`${apiBase}/releases/${releaseId}/attach_files`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length,
      },
      body,
    });
    if (up.status < 200 || up.status >= 300) {
      const detail = up.body.toString("utf8").replace(/\s+/g, " ").trim().slice(0, 280);
      throw new Error(
        `Upload failed for ${leaf}: HTTP ${up.status}${detail ? ` (${detail})` : ""}`,
      );
    }
    console.log(`Uploaded ${leaf}`);
  }

  // 5. Anonymous download-back verification for consolidated checksums, catalog & small plugins
  const verifyFiles = artifacts.filter((p) => {
    const n = basename(p);
    return (
      /-SHA256SUMS\.txt$/i.test(n) || n === RELEASE_CATALOG_FILENAME || n.endsWith(".wb-plugin")
    );
  });
  for (const filePath of verifyFiles) {
    const leaf = basename(filePath);
    const expectedSha = sha256File(filePath);
    const dlUrl = `https://gitee.com/${OWNER}/${REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(leaf)}`;
    const anonHeaders = { "User-Agent": USER_AGENT };

    let back: HttpResponse | undefined;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      back = await downloadFollowingRedirects(dlUrl, anonHeaders);
      if (back.status === 200) break;
      if (back.status !== 404) {
        throw new Error(`Anonymous download failed for ${leaf}: HTTP ${back.status}`);
      }
      await new Promise((r) => setTimeout(r, 10_000));
    }
    if (!back || back.status !== 200) {
      throw new Error(`Gitee did not serve ${leaf} for anonymous verification`);
    }
    const downloadedSha = createHash("sha256").update(back.body).digest("hex");
    if (downloadedSha !== expectedSha) {
      throw new Error(
        `Gitee downloaded ${leaf} SHA-256 mismatch: expected ${expectedSha}, got ${downloadedSha}`,
      );
    }
    console.log(`Verified Gitee anonymous download for ${leaf}: ${downloadedSha}`);
  }

  console.log(`Gitee release ready: https://gitee.com/${OWNER}/${REPO}/releases/tag/${tag}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      dir: { type: "string" },
      tag: { type: "string" },
      notes: { type: "string" },
      force: { type: "boolean", default: false },
      latest: { type: "boolean", default: false },
      "no-prune": { type: "boolean", default: false },
      "keep-old-attachments": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: false,
  });

  if (values.help || !values.dir) {
    console.log(
      "Usage: node scripts/publish-gitee-release.ts --dir <release-dir> [--tag v1.0.0] [--notes <md-path>] [--force] [--latest] [--keep-old-attachments 1] [--no-prune]",
    );
    if (!values.help) {
      process.exitCode = 1;
    }
    return;
  }

  const parsedKeep =
    values["keep-old-attachments"] !== undefined
      ? Number.parseInt(values["keep-old-attachments"], 10)
      : undefined;
  const keepOldAttachments =
    parsedKeep !== undefined && Number.isFinite(parsedKeep) && parsedKeep >= 0
      ? parsedKeep
      : undefined;

  await publishGiteeRelease({
    releaseDir: values.dir,
    versionOrTag: values.tag,
    notesPath: values.notes,
    forceUpload: values.force,
    latest: values.latest,
    pruneOldAttachments: !values["no-prune"],
    ...(keepOldAttachments !== undefined ? { keepOldAttachments } : {}),
  });
}

const isMainModule =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Gitee publish failed: ${msg}`);
    process.exit(1);
  });
}
