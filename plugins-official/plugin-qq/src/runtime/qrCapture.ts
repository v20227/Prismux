import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { deflateSync, inflateSync } from "node:zlib";
import type { QqVirtualScreenBounds } from "./types.js";
import { execWslBashScript } from "./wslExec.js";
import { execLinuxBashScript, type LinuxWorkdirName } from "./linuxHostExec.js";

const execFileAsync = promisify(execFile);

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export interface XvfbPngAnalysis {
  readonly supported: boolean;
  readonly isBlank: boolean;
  readonly trimmed: boolean;
  readonly originalWidth: number;
  readonly originalHeight: number;
  readonly cropLeft: number;
  readonly cropTop: number;
  readonly width: number;
  readonly height: number;
  readonly pngBuffer: Buffer;
}

/**
 * Inspects an 8-bit RGB/RGBA PNG captured from Xvfb to:
 * 1. Detect completely solid-black blank frames (so callers never misreport a dead/unpainted screen as a QR code);
 * 2. Auto-trim vast pure-black Xvfb root margins around a centered Linux QQ login window (keeping a crisp dark frame).
 */
export function analyzeAndTrimXvfbPng(pngBuffer: Buffer, marginPx = 24): XvfbPngAnalysis {
  if (pngBuffer.length < 33 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return {
      supported: false,
      isBlank: false,
      trimmed: false,
      originalWidth: 0,
      originalHeight: 0,
      cropLeft: 0,
      cropTop: 0,
      width: 0,
      height: 0,
      pngBuffer,
    };
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuffer.length) break;
    if (type === "IHDR" && length >= 13) {
      width = pngBuffer.readUInt32BE(dataStart);
      height = pngBuffer.readUInt32BE(dataStart + 4);
      bitDepth = pngBuffer[dataStart + 8]!;
      colorType = pngBuffer[dataStart + 9]!;
      interlace = pngBuffer[dataStart + 12]!;
    } else if (type === "IDAT") {
      idatChunks.push(pngBuffer.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  const bpp = colorType === 2 ? 3 : colorType === 6 ? 4 : 0;
  if (
    width <= 0 ||
    height <= 0 ||
    bitDepth !== 8 ||
    bpp === 0 ||
    interlace !== 0 ||
    idatChunks.length === 0
  ) {
    return {
      supported: false,
      isBlank: false,
      trimmed: false,
      originalWidth: width,
      originalHeight: height,
      cropLeft: 0,
      cropTop: 0,
      width,
      height,
      pngBuffer,
    };
  }

  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idatChunks));
  } catch {
    return {
      supported: false,
      isBlank: false,
      trimmed: false,
      originalWidth: width,
      originalHeight: height,
      cropLeft: 0,
      cropTop: 0,
      width,
      height,
      pngBuffer,
    };
  }

  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) {
    return {
      supported: false,
      isBlank: false,
      trimmed: false,
      originalWidth: width,
      originalHeight: height,
      cropLeft: 0,
      cropTop: 0,
      width,
      height,
      pngBuffer,
    };
  }

  const pixels = Buffer.allocUnsafe(height * stride);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let i = 0; i < stride; i += 1) {
      const val = raw[srcRow + i]!;
      const left = i >= bpp ? pixels[dstRow + i - bpp]! : 0;
      const up = y > 0 ? pixels[prevRow + i]! : 0;
      const upLeft = y > 0 && i >= bpp ? pixels[prevRow + i - bpp]! : 0;
      let recon = val;
      if (filter === 1) recon = (val + left) & 0xff;
      else if (filter === 2) recon = (val + up) & 0xff;
      else if (filter === 3) recon = (val + ((left + up) >>> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
      pixels[dstRow + i] = recon;
    }

    for (let x = 0; x < width; x += 1) {
      const px = dstRow + x * bpp;
      if (pixels[px]! > 6 || pixels[px + 1]! > 6 || pixels[px + 2]! > 6) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      supported: true,
      isBlank: true,
      trimmed: false,
      originalWidth: width,
      originalHeight: height,
      cropLeft: 0,
      cropTop: 0,
      width,
      height,
      pngBuffer,
    };
  }

  const pad = Math.max(0, Math.min(64, Math.floor(marginPx)));
  const cropLeft = Math.max(0, minX - pad);
  const cropTop = Math.max(0, minY - pad);
  const cropRight = Math.min(width - 1, maxX + pad);
  const cropBottom = Math.min(height - 1, maxY + pad);
  const cropW = cropRight - cropLeft + 1;
  const cropH = cropBottom - cropTop + 1;
  const activeRatio = (cropW * cropH) / (width * height);

  if (cropW < 120 || cropH < 120 || activeRatio >= 0.72) {
    return {
      supported: true,
      isBlank: false,
      trimmed: false,
      originalWidth: width,
      originalHeight: height,
      cropLeft: 0,
      cropTop: 0,
      width,
      height,
      pngBuffer,
    };
  }

  const cropStride = cropW * bpp;
  const filtered = Buffer.allocUnsafe(cropH * (cropStride + 1));
  for (let y = 0; y < cropH; y += 1) {
    const dst = y * (cropStride + 1);
    filtered[dst] = 0; // Filter type 0 (None)
    const srcStart = (cropTop + y) * stride + cropLeft * bpp;
    pixels.copy(filtered, dst + 1, srcStart, srcStart + cropStride);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(cropW, 0);
  ihdr.writeUInt32BE(cropH, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(filtered, { level: 6 });
  const trimmedPng = Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);

  return {
    supported: true,
    isBlank: false,
    trimmed: true,
    originalWidth: width,
    originalHeight: height,
    cropLeft,
    cropTop,
    width: cropW,
    height: cropH,
    pngBuffer: trimmedPng,
  };
}

export const VALID_WSL_DISPLAY_RE = /^(?:127\.0\.0\.1)?:\d{1,3}$/;

export function sanitizeWslDisplay(display?: string): string {
  const trimmed = display?.trim() ?? "";
  return VALID_WSL_DISPLAY_RE.test(trimmed) ? trimmed : ":99";
}

function buildWslEffectiveDisplayLines(
  fallbackDisplay?: string,
  workdirName: LinuxWorkdirName = ".prismux-qq-wsl",
): string[] {
  const safeDisplay = sanitizeWslDisplay(fallbackDisplay);
  return [
    `export DISPLAY=${safeDisplay}`,
    `WORKDIR="\${HOME:-}/${workdirName}"`,
    'if [ -n "${HOME:-}" ] && [ -f "${WORKDIR}/runtime/effective-display" ]; then',
    "  PMX_EFF_DISP=$(tr -d ' \\r\\n' < \"${WORKDIR}/runtime/effective-display\" 2>/dev/null || true)",
    '  case "$PMX_EFF_DISP" in',
    '    :[0-9]*|127.0.0.1:[0-9]*) export DISPLAY="$PMX_EFF_DISP" ;;',
    "  esac",
    "fi",
  ];
}

export function buildWslXvfbBlankScreenDiagScript(
  workdirName: LinuxWorkdirName = ".prismux-qq-wsl",
): string {
  return [
    `WORKDIR="\${HOME:-}/${workdirName}"`,
    "EFF_DISP=''",
    'if [ -n "${HOME:-}" ] && [ -f "${WORKDIR}/runtime/effective-display" ]; then',
    "  EFF_DISP=$(tr -d ' \\r\\n' < \"${WORKDIR}/runtime/effective-display\" 2>/dev/null || true)",
    "fi",
    "XVFB_RUNNING=$(pgrep -x Xvfb >/dev/null 2>&1 && echo 1 || echo 0)",
    "QQ_BIN=$([ -x /opt/QQ/qq ] && echo /opt/QQ/qq || (command -v qq 2>/dev/null || true))",
    "MISSING_LIBS=''",
    'if [ -n "$QQ_BIN" ] && command -v ldd >/dev/null 2>&1; then',
    "  MISSING_LIBS=$(ldd \"$QQ_BIN\" 2>/dev/null | awk '/not found/{print $1}' | sort -u | paste -sd, - || true)",
    "fi",
    "QQ_RUNNING=$(pgrep -f '/opt/QQ/qq' >/dev/null 2>&1 && echo 1 || echo 0)",
    "LAST_ERR=''",
    'if [ -n "${HOME:-}" ] && [ -f "${WORKDIR}/neronet/data/qq-output.log" ]; then',
    "  LAST_ERR=$(grep -iE 'error|cannot open shared object|failed|ENOENT|EACCES|Missing X server' \"${WORKDIR}/neronet/data/qq-output.log\" 2>/dev/null | tail -n 1 | tr '|' ' ' | cut -c1-180 || true)",
    "fi",
    'if [ -z "$LAST_ERR" ] && [ -n "${HOME:-}" ] && [ -f "${WORKDIR}/logs/xvfb.log" ]; then',
    "  LAST_ERR=$(grep -iE 'error|failed|read-only|Cannot establish' \"${WORKDIR}/logs/xvfb.log\" 2>/dev/null | tail -n 1 | tr '|' ' ' | cut -c1-180 || true)",
    "fi",
    'printf \'%s|%s|%s|%s|%s\\n\' "$QQ_RUNNING" "$MISSING_LIBS" "$LAST_ERR" "$EFF_DISP" "$XVFB_RUNNING"',
  ].join("\n");
}

export interface QrCaptureResult {
  readonly ok: boolean;
  readonly imageDataUrl: string | null;
  readonly message: string;
  readonly screenBounds?: QqVirtualScreenBounds | null;
}

/**
 * Captures the target Windows QQ window (typically the QR login dialog) via Win32 PrintWindow
 * without forcing foreground focus, returning a PNG data URL suitable for rendering inside Prismux UI.
 */
export async function captureWindowsQqWindowQr(pid: number): Promise<QrCaptureResult> {
  if (process.platform !== "win32") {
    return { ok: false, imageDataUrl: null, message: "仅支持在 Windows 上捕获本地 QQ 窗口画面。" };
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, imageDataUrl: null, message: "未指定有效的目标 QQ 进程号。" };
  }

  const psScript = `
$targetPid = ${pid}
Add-Type -AssemblyName System.Drawing
$sig = @"
using System;
using System.Runtime.InteropServices;
public static class PmxWinCap {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
"@
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
$proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
if (-not $proc -or $proc.MainWindowHandle -eq 0) {
  Write-Output "NO_WINDOW"
  exit 0
}
$hwnd = $proc.MainWindowHandle
$rect = New-Object PmxWinCap+RECT
if (-not [PmxWinCap]::GetWindowRect($hwnd, [ref]$rect)) {
  Write-Output "NO_RECT"
  exit 0
}
$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
if ($w -lt 80 -or $h -lt 80) {
  Write-Output "TOO_SMALL"
  exit 0
}
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
$ok = [PmxWinCap]::PrintWindow($hwnd, $hdc, 2)
$g.ReleaseHdc($hdc)
$g.Dispose()
if (-not $ok) {
  $bmp.Dispose()
  Write-Output "CAPTURE_FAILED"
  exit 0
}
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$b64 = [Convert]::ToBase64String($ms.ToArray())
$ms.Dispose()
Write-Output ("DATA:" + $b64)
`.trim();

  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, timeout: 10_000, maxBuffer: 12 * 1024 * 1024 },
    );
    const trimmed = stdout.trim();
    if (trimmed.startsWith("DATA:")) {
      const b64 = trimmed.slice(5).trim();
      if (b64.length > 64) {
        return {
          ok: true,
          imageDataUrl: `data:image/png;base64,${b64}`,
          message: "已同步隔离 QQ 登录窗口二维码，请使用手机 QQ 扫描登录。",
        };
      }
    }
    return {
      ok: false,
      imageDataUrl: null,
      message:
        trimmed === "NO_WINDOW"
          ? "目标 QQ 登录窗口尚未就绪或已最小化到托盘。"
          : `未能捕获窗口画面（${trimmed || "empty"}），请确认 QQ 登录窗口已打开。`,
    };
  } catch (err) {
    return {
      ok: false,
      imageDataUrl: null,
      message: `捕获登录窗口失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Minimizes or hides the isolated Windows QQ window after login succeeds so it stays unobtrusive.
 */
export async function hideWindowsQqWindow(pid: number): Promise<boolean> {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  const psScript = `
$sig = @"
using System;
using System.Runtime.InteropServices;
public static class PmxWinHide {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
$proc = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
if ($proc -and $proc.MainWindowHandle -ne 0) {
  [void][PmxWinHide]::ShowWindow($proc.MainWindowHandle, 6)
  Write-Output "OK"
}
`.trim();
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, timeout: 5_000 },
    );
    return stdout.trim() === "OK";
  } catch {
    return false;
  }
}

export function buildWslXvfbQrCaptureScript(
  display = ":99",
  workdirName: LinuxWorkdirName = ".prismux-qq-wsl",
): string {
  return [
    ...buildWslEffectiveDisplayLines(display, workdirName),
    "if command -v import >/dev/null 2>&1; then",
    "  import -window root png:- | base64 -w 0",
    "elif command -v scrot >/dev/null 2>&1; then",
    "  TMP=$(mktemp /tmp/pmx-qq-qr-XXXXXX.png)",
    '  scrot -o "$TMP" && base64 -w 0 "$TMP" && rm -f "$TMP"',
    "else",
    "  echo 'NO_CAPTURE_TOOL'",
    "fi",
  ].join("\n");
}

/**
 * Captures the headless Xvfb virtual screen inside WSL2 so the user can scan the Linux QQ QR code directly in Prismux.
 */
export async function captureWslXvfbQr(distro: string, display = ":99"): Promise<QrCaptureResult> {
  if (process.platform !== "win32" || !distro.trim()) {
    return { ok: false, imageDataUrl: null, message: "未指定有效的 WSL 发行版。" };
  }
  const bashScript = buildWslXvfbQrCaptureScript(display);
  try {
    const { stdout } = await execWslBashScript({
      distro: distro.trim(),
      script: bashScript,
      timeoutMs: 12_000,
      maxBufferBytes: 12 * 1024 * 1024,
    });
    const trimmed = stdout.trim();
    if (!trimmed || trimmed === "NO_CAPTURE_TOOL") {
      return {
        ok: false,
        imageDataUrl: null,
        message:
          "WSL 中未检测到 imagemagick (import) 或 scrot，请安装后刷新二维码（sudo apt install -y imagemagick）。",
      };
    }
    const rawPng = Buffer.from(trimmed, "base64");
    const analyzed = analyzeAndTrimXvfbPng(rawPng);
    if (analyzed.isBlank) {
      let diagMessage =
        "WSL 虚拟屏当前为黑屏，正在等待 Linux QQ 绘制登录窗口，请稍候 3 秒或点击「刷新登录画面」。";
      try {
        const diagRes = await execWslBashScript({
          distro: distro.trim(),
          script: buildWslXvfbBlankScreenDiagScript(),
          timeoutMs: 6_000,
        });
        const line = diagRes.stdout.trim().split(/\r?\n/).pop() ?? "";
        const [qqRunningRaw, missingLibsRaw, lastErrRaw, effDispRaw, xvfbRunningRaw] =
          line.split("|");
        const missingLibs = (missingLibsRaw ?? "").trim();
        const lastErr = (lastErrRaw ?? "").trim();
        const effDisp = (effDispRaw ?? "").trim();
        if (xvfbRunningRaw === "0") {
          diagMessage = lastErr
            ? `WSL 虚拟屏 Xvfb 未在运行（${lastErr}），请查看日志或重新启动实例以自动启用 TCP 虚拟屏模式。`
            : "WSL 虚拟屏 Xvfb 未在运行，请重新点击「启动实例」。";
        } else if (missingLibs.length > 0) {
          diagMessage = `WSL 虚拟屏暂无画面：Linux QQ 缺少系统共享库（${missingLibs}），请点击顶部「补齐当前模式依赖」卡片重新一键补齐并重启实例。`;
        } else if (qqRunningRaw !== "1") {
          const dispHint = effDisp ? `（DISPLAY=${effDisp}）` : "";
          diagMessage = lastErr
            ? `WSL 虚拟屏暂无画面${dispHint}：Linux QQ 尚未正常运行（${lastErr}），请查看下方日志或重新启动实例。`
            : `WSL 虚拟屏暂无画面${dispHint}：Linux QQ 进程尚未就绪，请先点击「启动实例」或等待几秒后再刷新。`;
        }
      } catch {
        // Keep friendly default waiting message
      }
      return {
        ok: false,
        imageDataUrl: null,
        message: diagMessage,
      };
    }
    const finalB64 = analyzed.trimmed ? analyzed.pngBuffer.toString("base64") : trimmed;
    const screenBounds: QqVirtualScreenBounds | null =
      analyzed.supported && analyzed.width > 0 && analyzed.height > 0
        ? {
            fullWidth: analyzed.originalWidth,
            fullHeight: analyzed.originalHeight,
            cropLeft: analyzed.cropLeft,
            cropTop: analyzed.cropTop,
            width: analyzed.width,
            height: analyzed.height,
            trimmed: analyzed.trimmed,
          }
        : null;
    return {
      ok: true,
      imageDataUrl: `data:image/png;base64,${finalB64}`,
      message: "已同步 WSL Xvfb 虚拟屏幕，点击画面可放大并直接点击勾选「自动登录」或刷新二维码。",
      screenBounds,
    };
  } catch (err) {
    return {
      ok: false,
      imageDataUrl: null,
      message: `捕获 WSL 虚拟屏幕失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

const SAFE_X11_KEYS = new Set(["Return", "Escape", "Tab", "space", "BackSpace", "F5"]);

export function buildWslXvfbInteractScript(options: {
  display?: string;
  action: "click" | "double_click" | "key";
  x?: number;
  y?: number;
  key?: string;
  workdirName?: LinuxWorkdirName;
}): string {
  const lines = [
    ...buildWslEffectiveDisplayLines(options.display, options.workdirName ?? ".prismux-qq-wsl"),
    "unset WAYLAND_DISPLAY",
    "if ! command -v xdotool >/dev/null 2>&1; then",
    "  echo 'NO_XDOTOOL' >&2",
    "  exit 24",
    "fi",
  ];
  if (options.action === "key") {
    const key = options.key?.trim() ?? "";
    if (!SAFE_X11_KEYS.has(key)) {
      throw new Error(`Unsupported X11 key: ${key}`);
    }
    lines.push(`xdotool key --clearmodifiers ${key}`);
  } else {
    const x = Math.round(Number(options.x));
    const y = Math.round(Number(options.y));
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 4096 || y > 4096) {
      throw new Error(
        `Invalid Xvfb pointer coordinates: (${String(options.x)}, ${String(options.y)})`,
      );
    }
    if (options.action === "double_click") {
      lines.push(`xdotool mousemove --sync ${x} ${y} click --repeat 2 --delay 80 1`);
    } else {
      lines.push(`xdotool mousemove --sync ${x} ${y} click 1`);
    }
  }
  return lines.join("\n");
}

/**
 * Dispatches a safe mouse click or key press inside the headless WSL Xvfb virtual screen
 * (e.g. toggling Linux QQ's "自动登录" checkbox or clicking an expired QR reload button),
 * then returns a fresh virtual-screen capture.
 */
export async function interactWslXvfbScreen(options: {
  distro: string;
  display?: string;
  action: "click" | "double_click" | "key";
  x?: number;
  y?: number;
  key?: string;
}): Promise<QrCaptureResult> {
  if (process.platform !== "win32" || !options.distro.trim()) {
    return { ok: false, imageDataUrl: null, message: "未指定有效的 WSL 发行版。" };
  }
  const distro = options.distro.trim();
  const display = options.display ?? ":99";
  const script = buildWslXvfbInteractScript(options);

  const runInteract = async () =>
    execWslBashScript({
      distro,
      script,
      timeoutMs: 8_000,
    });

  try {
    await runInteract();
  } catch (err) {
    const errText =
      err && typeof err === "object"
        ? `${(err as { stderr?: string }).stderr ?? ""} ${(err as { message?: string }).message ?? ""}`
        : String(err);
    if (errText.includes("NO_XDOTOOL")) {
      // Auto-install tiny xdotool (42 KB) + lightweight CJK font (1.6 MB) on demand as root so
      // users upgrading from older versions get interactive clicking immediately without re-provisioning.
      try {
        await execWslBashScript({
          distro,
          user: "root",
          script: [
            "APT_OPTS='-o Acquire::ForceIPv4=true -o Acquire::Retries=2 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o DPkg::Lock::Timeout=60'",
            "apt-get update -y $APT_OPTS >/dev/null",
            "DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS xdotool >/dev/null",
            'if command -v fc-list >/dev/null 2>&1 && [ -z "$(fc-list :lang=zh 2>/dev/null | head -n 1)" ]; then DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $APT_OPTS fonts-wqy-microhei >/dev/null || true; fi',
            "apt-get clean >/dev/null",
          ].join("\n"),
          timeoutMs: 45_000,
        });
        await runInteract();
      } catch {
        return {
          ok: false,
          imageDataUrl: null,
          message:
            "WSL 尚未安装虚拟屏交互工具 xdotool，请点击顶部「补齐当前模式依赖」卡片重新校验补齐（仅 42 KB）后即可直接点击虚拟屏。",
        };
      }
    } else {
      return {
        ok: false,
        imageDataUrl: null,
        message: `虚拟屏点击交互失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // Wait briefly for Electron/Linux QQ to paint the click response before capturing.
  await new Promise((r) => setTimeout(r, 420));
  return captureWslXvfbQr(distro, display);
}

/**
 * Captures the headless Xvfb virtual screen directly on a native Linux host (`linux-native` mode).
 */
export async function captureLinuxNativeXvfbQr(display = ":99"): Promise<QrCaptureResult> {
  if (process.platform !== "linux") {
    return {
      ok: false,
      imageDataUrl: null,
      message: "原生 Linux 虚拟屏截图仅适用于 Linux 宿主机。",
    };
  }
  const bashScript = buildWslXvfbQrCaptureScript(display, ".prismux-qq-linux");
  try {
    const { stdout } = await execLinuxBashScript({
      transport: { kind: "native", workdirName: ".prismux-qq-linux" },
      script: bashScript,
      timeoutMs: 12_000,
      maxBufferBytes: 12 * 1024 * 1024,
    });
    const trimmed = stdout.trim();
    if (!trimmed || trimmed === "NO_CAPTURE_TOOL") {
      return {
        ok: false,
        imageDataUrl: null,
        message:
          "本机未检测到 imagemagick (import) 或 scrot，请安装后刷新二维码（sudo apt install -y scrot 或 imagemagick）。",
      };
    }
    const rawPng = Buffer.from(trimmed, "base64");
    const analyzed = analyzeAndTrimXvfbPng(rawPng);
    if (analyzed.isBlank) {
      let diagMessage =
        "Linux 虚拟屏当前为黑屏，正在等待 Linux QQ 绘制登录窗口，请稍候 3 秒或点击「刷新登录画面」。";
      try {
        const diagRes = await execLinuxBashScript({
          transport: { kind: "native", workdirName: ".prismux-qq-linux" },
          script: buildWslXvfbBlankScreenDiagScript(".prismux-qq-linux"),
          timeoutMs: 6_000,
        });
        const line = diagRes.stdout.trim().split(/\r?\n/).pop() ?? "";
        const [qqRunningRaw, missingLibsRaw, lastErrRaw, effDispRaw, xvfbRunningRaw] =
          line.split("|");
        const missingLibs = (missingLibsRaw ?? "").trim();
        const lastErr = (lastErrRaw ?? "").trim();
        const effDisp = (effDispRaw ?? "").trim();
        if (xvfbRunningRaw === "0") {
          diagMessage = lastErr
            ? `Linux 虚拟屏 Xvfb 未在运行（${lastErr}），请查看日志或重新启动实例。`
            : "Linux 虚拟屏 Xvfb 未在运行，请重新点击「启动实例」。";
        } else if (missingLibs.length > 0) {
          diagMessage = `Linux 虚拟屏暂无画面：Linux QQ 缺少系统共享库（${missingLibs}），请点击顶部「补齐当前模式依赖」后重启实例。`;
        } else if (qqRunningRaw !== "1") {
          const dispHint = effDisp ? `（DISPLAY=${effDisp}）` : "";
          diagMessage = lastErr
            ? `Linux 虚拟屏暂无画面${dispHint}：Linux QQ 尚未正常运行（${lastErr}），请查看下方日志或重新启动实例。`
            : `Linux 虚拟屏暂无画面${dispHint}：Linux QQ 进程尚未就绪，请先点击「启动实例」或等待几秒后再刷新。`;
        }
      } catch {
        // Keep friendly default waiting message
      }
      return { ok: false, imageDataUrl: null, message: diagMessage };
    }
    const finalB64 = analyzed.trimmed ? analyzed.pngBuffer.toString("base64") : trimmed;
    const screenBounds: QqVirtualScreenBounds | null =
      analyzed.supported && analyzed.width > 0 && analyzed.height > 0
        ? {
            fullWidth: analyzed.originalWidth,
            fullHeight: analyzed.originalHeight,
            cropLeft: analyzed.cropLeft,
            cropTop: analyzed.cropTop,
            width: analyzed.width,
            height: analyzed.height,
            trimmed: analyzed.trimmed,
          }
        : null;
    return {
      ok: true,
      imageDataUrl: `data:image/png;base64,${finalB64}`,
      message: "已同步 Linux Xvfb 虚拟屏幕，点击画面可放大并直接点击勾选「自动登录」或刷新二维码。",
      screenBounds,
    };
  } catch (err) {
    return {
      ok: false,
      imageDataUrl: null,
      message: `捕获 Linux 虚拟屏幕失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Dispatches a safe mouse click or key press inside the native Linux Xvfb virtual screen.
 */
export async function interactLinuxNativeXvfbScreen(options: {
  display?: string;
  action: "click" | "double_click" | "key";
  x?: number;
  y?: number;
  key?: string;
}): Promise<QrCaptureResult> {
  if (process.platform !== "linux") {
    return {
      ok: false,
      imageDataUrl: null,
      message: "原生 Linux 虚拟屏交互仅适用于 Linux 宿主机。",
    };
  }
  const display = options.display ?? ":99";
  const script = buildWslXvfbInteractScript({
    ...options,
    workdirName: ".prismux-qq-linux",
  });
  try {
    await execLinuxBashScript({
      transport: { kind: "native", workdirName: ".prismux-qq-linux" },
      script,
      timeoutMs: 8_000,
    });
  } catch (err) {
    const errText =
      err && typeof err === "object"
        ? `${(err as { stderr?: string }).stderr ?? ""} ${(err as { message?: string }).message ?? ""}`
        : String(err);
    if (errText.includes("NO_XDOTOOL")) {
      return {
        ok: false,
        imageDataUrl: null,
        message:
          "本机尚未安装虚拟屏交互工具 xdotool，请执行 sudo apt install -y xdotool 或点击顶部「补齐当前模式依赖」。",
      };
    }
    return {
      ok: false,
      imageDataUrl: null,
      message: `Linux 虚拟屏点击交互失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  await new Promise((r) => setTimeout(r, 420));
  return captureLinuxNativeXvfbQr(display);
}
