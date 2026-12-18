// @effect-diagnostics nodeBuiltinImport:off globalTimers:off
import * as NodeFS from "node:fs";
import * as NodeHttp2 from "node:http2";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const EMULATOR_CONTROLLER_PREFIX = "/android.emulation.control.EmulatorController/";
const GRPC_CLIPBOARD_TIMEOUT_MS = 5_000;
const MAX_CLIPBOARD_GRPC_BYTES = 4 * 1024 * 1024;

export interface EmulatorGrpcEndpoint {
  readonly port: number;
  readonly token: string | null;
}

export interface EmulatorGrpcDiscoveryDeps {
  readonly discoveryDirs?: () => ReadonlyArray<string>;
  readonly readDirectory?: (dir: string) => ReadonlyArray<string>;
  readonly processIsAlive?: (fileName: string) => boolean;
  readonly readText?: (filePath: string) => string;
  readonly modifiedMs?: (filePath: string) => number;
}

function defaultDiscoveryDirs(): ReadonlyArray<string> {
  const home = NodeOS.homedir();
  const dirs = [
    NodePath.join(home, "Library", "Caches", "TemporaryItems", "avd", "running"),
    NodePath.join(NodeOS.tmpdir(), "avd", "running"),
    NodePath.join(home, ".android", "avd", "running"),
  ];
  if (process.env.XDG_RUNTIME_DIR) {
    dirs.push(NodePath.join(process.env.XDG_RUNTIME_DIR, "avd", "running"));
  }
  if (process.env.LOCALAPPDATA) {
    dirs.push(NodePath.join(process.env.LOCALAPPDATA, "Temp", "avd", "running"));
  }
  return dirs;
}

function defaultProcessIsAlive(fileName: string): boolean {
  const match = /^pid_(\d+)(?:_info)?\.ini$/u.exec(fileName);
  if (!match?.[1]) return false;
  try {
    process.kill(Number(match[1]), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === "EPERM";
  }
}

export function parseAndroidEmulatorConsolePort(serial: string): string | null {
  const match = /^emulator-(\d+)$/u.exec(serial.trim());
  return match?.[1] ?? null;
}

/**
 * Discovers the running Android Emulator's local gRPC endpoint (`grpc.port` + optional `grpc.token`)
 * from standard AVD `pid_<pid>.ini` runtime discovery files.
 */
export function findAndroidEmulatorGrpcEndpoint(
  serial: string,
  deps: EmulatorGrpcDiscoveryDeps = {},
): EmulatorGrpcEndpoint | null {
  const consolePort = parseAndroidEmulatorConsolePort(serial);
  if (!consolePort) return null;

  const dirs = (deps.discoveryDirs ?? defaultDiscoveryDirs)();
  const readDir = deps.readDirectory ?? ((dir: string) => NodeFS.readdirSync(dir));
  const isAlive = deps.processIsAlive ?? defaultProcessIsAlive;
  const readText = deps.readText ?? ((filePath: string) => NodeFS.readFileSync(filePath, "utf8"));
  const readMtime = deps.modifiedMs ?? ((filePath: string) => NodeFS.statSync(filePath).mtimeMs);

  const candidates: Array<{
    readonly port: number;
    readonly token: string | null;
    readonly modifiedMs: number;
  }> = [];

  for (const dir of dirs) {
    let files: ReadonlyArray<string>;
    try {
      files = readDir(dir).filter((file) => /^pid_\d+(?:_info)?\.ini$/u.test(file));
    } catch {
      continue;
    }
    for (const file of files) {
      if (!isAlive(file)) continue;
      const fullPath = NodePath.join(dir, file);
      let text: string;
      try {
        text = readText(fullPath);
      } catch {
        continue;
      }
      const values = new Map<string, string>();
      for (const rawLine of text.split(/\r?\n/u)) {
        const sep = rawLine.indexOf("=");
        if (sep <= 0) continue;
        values.set(rawLine.slice(0, sep).trim(), rawLine.slice(sep + 1).trim());
      }
      if (values.get("port.serial") !== consolePort) continue;
      const port = Number(values.get("grpc.port"));
      if (!Number.isInteger(port) || port <= 0 || port > 65_535) continue;
      let modifiedMs = 0;
      try {
        modifiedMs = readMtime(fullPath);
      } catch {
        // ignore stat errors
      }
      candidates.push({
        port,
        token: values.get("grpc.token") || null,
        modifiedMs,
      });
    }
  }

  candidates.sort((left, right) => right.modifiedMs - left.modifiedMs);
  const best = candidates[0];
  return best ? { port: best.port, token: best.token } : null;
}

function writeVarint(out: number[], value: number): void {
  let remaining = value >>> 0;
  while (remaining > 0x7f) {
    out.push((remaining & 0x7f) | 0x80);
    remaining >>>= 7;
  }
  out.push(remaining);
}

function readVarint(buf: Buffer, start: number): { readonly value: number; readonly next: number } {
  let result = 0;
  let shift = 0;
  let pos = start;
  while (pos < buf.length && shift <= 35) {
    const byte = buf[pos]!;
    result |= (byte & 0x7f) << shift;
    pos += 1;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, next: pos };
    }
    shift += 7;
  }
  throw new Error("Malformed protobuf varint in ClipData response");
}

/** Encodes `android.emulation.control.ClipData { string text = 1; }`. */
export function encodeEmulatorClipData(text: string): Buffer {
  if (text.length === 0) return Buffer.alloc(0);
  const utf8 = Buffer.from(text, "utf8");
  const header: number[] = [0x0a]; // field 1, wire type 2 (length-delimited)
  writeVarint(header, utf8.length);
  return Buffer.concat([Buffer.from(header), utf8]);
}

/** Decodes `android.emulation.control.ClipData { string text = 1; }`. */
export function decodeEmulatorClipData(payload: Buffer): string {
  let pos = 0;
  let text = "";
  while (pos < payload.length) {
    const key = readVarint(payload, pos);
    pos = key.next;
    const fieldNumber = key.value >>> 3;
    const wireType = key.value & 0x07;
    if (wireType === 0) {
      const skipped = readVarint(payload, pos);
      pos = skipped.next;
    } else if (wireType === 1) {
      pos += 8;
    } else if (wireType === 2) {
      const len = readVarint(payload, pos);
      pos = len.next;
      const end = pos + len.value;
      if (end > payload.length) {
        throw new Error("Truncated length-delimited field in ClipData response");
      }
      if (fieldNumber === 1) {
        text = payload.subarray(pos, end).toString("utf8");
      }
      pos = end;
    } else if (wireType === 5) {
      pos += 4;
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType} in ClipData response`);
    }
  }
  return text;
}

function frameGrpcMessage(payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(5 + payload.length);
  frame[0] = 0; // uncompressed
  frame.writeUInt32BE(payload.length, 1);
  payload.copy(frame, 5);
  return frame;
}

function unframeGrpcMessage(buffer: Buffer): Buffer {
  if (buffer.length === 0) return Buffer.alloc(0);
  if (buffer.length < 5) {
    throw new Error("Truncated gRPC response frame");
  }
  const compressed = buffer[0]!;
  if (compressed !== 0) {
    throw new Error("Compressed gRPC clipboard responses are unsupported");
  }
  const messageLength = buffer.readUInt32BE(1);
  if (messageLength > MAX_CLIPBOARD_GRPC_BYTES || buffer.length < 5 + messageLength) {
    throw new Error("Incomplete or oversized gRPC clipboard response frame");
  }
  return buffer.subarray(5, 5 + messageLength);
}

/** Executes a single unary HTTP/2 gRPC call against `EmulatorController`. */
export function callEmulatorGrpcUnary(input: {
  readonly endpoint: EmulatorGrpcEndpoint;
  readonly method: "getClipboard" | "setClipboard";
  readonly payload: Buffer;
  readonly timeoutMs?: number;
}): Promise<Buffer> {
  const timeoutMs = input.timeoutMs ?? GRPC_CLIPBOARD_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const client = NodeHttp2.connect(`http://127.0.0.1:${input.endpoint.port}`);
    let settled = false;
    let grpcStatus: string | null = null;
    let grpcMessage = "";
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    const finish = (error: Error | null, body?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.close();
      } catch {
        // ignore
      }
      if (error) reject(error);
      else resolve(body ?? Buffer.alloc(0));
    };

    const timer = setTimeout(() => {
      finish(new Error(`Emulator gRPC ${input.method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    client.on("error", (error) => {
      finish(error instanceof Error ? error : new Error(String(error)));
    });

    const headers: NodeHttp2.OutgoingHttpHeaders = {
      ":method": "POST",
      ":path": `${EMULATOR_CONTROLLER_PREFIX}${input.method}`,
      "content-type": "application/grpc",
      te: "trailers",
    };
    if (input.endpoint.token) {
      headers.authorization = `Bearer ${input.endpoint.token}`;
    }

    const stream = client.request(headers);
    const captureGrpcHeaders = (hdrs: NodeHttp2.IncomingHttpHeaders) => {
      if (hdrs["grpc-status"] !== undefined) {
        grpcStatus = String(hdrs["grpc-status"]);
      }
      if (hdrs["grpc-message"] !== undefined) {
        try {
          grpcMessage = decodeURIComponent(String(hdrs["grpc-message"]));
        } catch {
          grpcMessage = String(hdrs["grpc-message"]);
        }
      }
    };

    stream.on("response", captureGrpcHeaders);
    stream.on("trailers", captureGrpcHeaders);
    stream.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_CLIPBOARD_GRPC_BYTES + 16) {
        stream.close(NodeHttp2.constants.NGHTTP2_CANCEL);
        finish(new Error(`Emulator gRPC ${input.method} response exceeded size limit`));
        return;
      }
      chunks.push(buf);
    });
    stream.on("error", (error) => {
      finish(error instanceof Error ? error : new Error(String(error)));
    });
    stream.on("end", () => {
      if (grpcStatus !== null && grpcStatus !== "0") {
        finish(
          new Error(
            `Emulator gRPC ${input.method} failed (status=${grpcStatus}${grpcMessage ? `: ${grpcMessage}` : ""})`,
          ),
        );
        return;
      }
      try {
        const raw = Buffer.concat(chunks);
        finish(null, unframeGrpcMessage(raw));
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });

    stream.end(frameGrpcMessage(input.payload));
  });
}

export async function pickFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not allocate local loopback port"));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

export async function getAndroidEmulatorClipboardViaGrpc(
  endpoint: EmulatorGrpcEndpoint,
  timeoutMs?: number,
): Promise<string> {
  const payload = await callEmulatorGrpcUnary({
    endpoint,
    method: "getClipboard",
    payload: Buffer.alloc(0),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  return decodeEmulatorClipData(payload);
}

export async function setAndroidEmulatorClipboardViaGrpc(
  endpoint: EmulatorGrpcEndpoint,
  text: string,
  timeoutMs?: number,
): Promise<void> {
  await callEmulatorGrpcUnary({
    endpoint,
    method: "setClipboard",
    payload: encodeEmulatorClipData(text),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
}

/**
 * Android's `cmd clipboard` often prints `"No shell command implementation."` to stderr while still
 * returning exit code 0 on stock AOSP Android 14/15 builds. Detect this explicitly before trusting exit code 0.
 */
export function isAndroidShellClipboardUnsupported(stdout: string, stderr: string): boolean {
  const combined = `${stdout}\n${stderr}`.toLowerCase();
  return (
    combined.includes("no shell command implementation") ||
    combined.includes("unknown command") ||
    combined.includes("can't find service: clipboard")
  );
}

export function parseAndroidShellClipboardText(stdout: string): string {
  const normalized = stdout.replaceAll("\r\n", "\n").replace(/\n$/u, "");
  const prefixed = /^clipboard text:\s*(.*)$/iu.exec(normalized);
  if (prefixed) {
    return prefixed[1] ?? "";
  }
  if (normalized.trim().toLowerCase() === "null") {
    return "";
  }
  return normalized;
}
