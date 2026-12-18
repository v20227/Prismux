import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { resolveLinuxNativeWorkdirPath } from "./linuxHostExec.js";
import type { NeroNetStatusProbe, QqRuntimeMode } from "./types.js";
import { parseNeroNetStatusProbePayload } from "./winLaunch.js";
import { buildWslWorkdirGuardLines, execWslBashScript, spawnWslStdioPipe } from "./wslExec.js";

export const NERONET_WEBUI_DEFAULT_PORT = 5099;
export const NERONET_WEBUI_PROXY_PREFERRED_PORT = 15099;
export const NERONET_WEBUI_USERNAME_HINT = "无需用户名（仅需输入管理密码）";

export interface NeroNetMetadataReadResult {
  readonly webuiPort: number;
  readonly botUin: string | null;
  readonly localToken: string | null;
  /** Live runtime OneBot v11 WebSocket port from active NeroNet process env (`NERONET_ONEBOT_WS_PORT`) or `runtime/effective-ws-port`. Takes precedence over static `onebot_<uin>.json`. */
  readonly runtimeWsPort?: number | null;
  /** Static OneBot v11 WebSocket server port declared in `onebot_<uin>.json` (fallback candidate only; NeroNet env `NERONET_ONEBOT_WS_PORT` overrides it at runtime). */
  readonly onebotWsPort?: number | null;
  /** Actual OneBot v11 WebSocket `accessToken` discovered from `onebot_<uin>.json` (empty string means explicit no-token). */
  readonly onebotAccessToken?: string | null;
  readonly initialPassword: string | null;
  readonly passwordChanged: boolean;
  readonly passwordFilePath: string | null;
  readonly effectiveDisplay?: string | null;
}

export function buildWslTcpBridgeBashScript(targetPort: number): string {
  const safePort = Math.max(1, Math.min(65535, Math.floor(targetPort)));
  const nodeJs = [
    `const net = require("node:net");`,
    `const s = net.connect({ host: "127.0.0.1", port: ${safePort} });`,
    `s.setNoDelay(true);`,
    `s.setKeepAlive(true, 15000);`,
    `s.on("connect", () => { process.stdin.pipe(s); s.pipe(process.stdout); });`,
    `const done = () => { try { s.destroy(); } catch {} process.exit(0); };`,
    `s.on("error", (e) => { try { process.stderr.write(String((e && e.code) || e)); } catch {} process.exit(1); });`,
    `s.on("close", done);`,
    `process.stdin.on("end", () => { try { s.end(); } catch {} });`,
    `process.stdin.on("error", done);`,
    `process.stdout.on("error", done);`,
  ].join(" ");
  return [
    ...buildWslWorkdirGuardLines(),
    `NODE_BIN="node"`,
    `if [ -x "\${WORKDIR:?}/neronet/node" ]; then NODE_BIN="\${WORKDIR:?}/neronet/node"; fi`,
    `exec "$NODE_BIN" -e '${nodeJs.replace(/'/g, "'\\''")}'`,
  ].join("\n");
}

/**
 * Wraps a `wsl.exe` child process's stdio into a Node Duplex stream that acts as
 * a bidirectional TCP socket to `127.0.0.1:<targetPort>` inside the WSL2 distro.
 */
class WslStdioSocketDuplex extends Duplex {
  private readonly child: ChildProcess;
  private disposed = false;

  constructor(child: ChildProcess) {
    super();
    this.child = child;

    child.stdin?.on("error", () => {
      // Ignore EPIPE when the WSL bridge exits mid-write (e.g. large audio/image frame during teardown).
      if (!this.disposed) {
        this.destroy();
      }
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (!this.disposed) {
        if (!this.push(chunk)) {
          child.stdout?.pause();
        }
      }
    });
    child.stdout?.on("end", () => {
      if (!this.disposed) {
        this.push(null);
      }
    });
    child.on("error", (err) => {
      if (!this.disposed) {
        this.destroy(err);
      }
    });
    child.on("exit", () => {
      if (!this.disposed) {
        this.push(null);
      }
    });
  }

  override _read(): void {
    if (!this.disposed) {
      this.child.stdout?.resume();
    }
  }

  override _write(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    if (this.disposed || !this.child.stdin || this.child.stdin.destroyed) {
      callback(new Error("WSL tunnel stdin is closed."));
      return;
    }
    this.child.stdin.write(chunk, encoding, callback);
  }

  override _final(callback: (error?: Error | null) => void): void {
    try {
      this.child.stdin?.end();
    } catch {
      // ignore
    }
    callback();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.disposed = true;
    try {
      if (!this.child.killed) {
        this.child.kill("SIGTERM");
      }
    } catch {
      // ignore
    }
    callback(error);
  }
}

export async function isLocalTcpPortOpen(
  port: number,
  host = "127.0.0.1",
  timeoutMs = 700,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const sock = net.createConnection({ host, port });
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      sock.removeAllListeners();
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });
}

function createUpstreamStream(options: {
  upstreamHost: string;
  upstreamPort: number;
  wslDistro?: string | null;
  preferWslTunnel?: boolean;
  directTimeoutMs?: number;
  trackChild?: (child: ChildProcess) => void;
}): Promise<Duplex> {
  const spawnTunnel = (): Duplex => {
    const distro = options.wslDistro?.trim();
    if (!distro) {
      throw new Error("WSL distro is required for WSL TCP tunnel.");
    }
    const child = spawnWslStdioPipe({
      distro,
      script: buildWslTcpBridgeBashScript(options.upstreamPort),
    });
    options.trackChild?.(child);
    return new WslStdioSocketDuplex(child);
  };

  if (options.preferWslTunnel && options.wslDistro) {
    try {
      return Promise.resolve(spawnTunnel());
    } catch (err) {
      return Promise.reject(err);
    }
  }

  return new Promise<Duplex>((resolve, reject) => {
    let settled = false;
    const sock = net.createConnection({
      host: options.upstreamHost,
      port: options.upstreamPort,
    });
    sock.setNoDelay(true);
    sock.setTimeout(options.directTimeoutMs ?? 700);

    const fallbackOrReject = (err: Error) => {
      if (settled) return;
      settled = true;
      sock.removeAllListeners();
      sock.destroy();
      if (options.wslDistro && process.platform === "win32") {
        try {
          resolve(spawnTunnel());
        } catch (tunnelErr) {
          reject(tunnelErr instanceof Error ? tunnelErr : err);
        }
        return;
      }
      reject(err);
    };

    sock.once("connect", () => {
      if (settled) return;
      settled = true;
      sock.setTimeout(0);
      resolve(sock);
    });
    sock.once("timeout", () =>
      fallbackOrReject(new Error("Direct upstream TCP connect timed out.")),
    );
    sock.once("error", (err) => fallbackOrReject(err));
  });
}

export interface WslWebUiOverlayBundle {
  readonly enabled: boolean;
  readonly css: string;
  readonly js: string;
  readonly stateJson: string;
}

export interface WslWebUiProxyOptions {
  readonly upstreamHost?: string;
  readonly upstreamPort: number;
  readonly preferredLocalPort?: number;
  readonly wslDistro?: string | null;
  readonly preferWslTunnel?: boolean;
  readonly overlayProvider?: () => WslWebUiOverlayBundle | null;
}

/**
 * Local Windows loopback (`127.0.0.1`) HTTP + WebSocket reverse proxy exposing
 * NeroNet's management console from inside WSL2 directly to the Windows browser.
 *
 * Uses fast direct `127.0.0.1:<upstreamPort>` when WSL2 localhostForwarding is active
 * and automatically penetrates into WSL via a stdio-TCP bridge whenever localhostForwarding
 * is disabled or disrupted (e.g. NAT mode or after Windows sleep). Rewrites Host/Origin
 * headers to satisfy NeroNet's `managementHosts` loopback security check.
 */
export class WslWebUiProxy {
  private readonly upstreamHost: string;
  private readonly upstreamPort: number;
  private readonly preferredLocalPort: number;
  private readonly wslDistro: string | null;
  private readonly preferWslTunnel: boolean;
  private readonly overlayProvider: (() => WslWebUiOverlayBundle | null) | null;
  private server: http.Server | null = null;
  private localPort: number | null = null;
  private readonly activeSockets = new Set<net.Socket | Duplex>();
  private readonly activeChildren = new Set<ChildProcess>();

  constructor(options: WslWebUiProxyOptions) {
    this.upstreamHost = options.upstreamHost?.trim() || "127.0.0.1";
    this.upstreamPort = options.upstreamPort;
    this.preferredLocalPort = options.preferredLocalPort ?? NERONET_WEBUI_PROXY_PREFERRED_PORT;
    this.wslDistro = options.wslDistro?.trim() || null;
    this.preferWslTunnel = options.preferWslTunnel === true;
    this.overlayProvider = options.overlayProvider ?? null;
  }

  getLocalPort(): number | null {
    return this.localPort;
  }

  getLocalUrl(): string | null {
    return this.localPort !== null ? `http://127.0.0.1:${this.localPort}` : null;
  }

  getUpstreamPort(): number {
    return this.upstreamPort;
  }

  getWslDistro(): string | null {
    return this.wslDistro;
  }

  isPreferWslTunnel(): boolean {
    return this.preferWslTunnel;
  }

  private trackSocket(sock: net.Socket | Duplex): void {
    this.activeSockets.add(sock);
    const remove = () => {
      this.activeSockets.delete(sock);
    };
    sock.once("close", remove);
    sock.once("end", remove);
  }

  private trackChild(child: ChildProcess): void {
    this.activeChildren.add(child);
    child.once("exit", () => {
      this.activeChildren.delete(child);
    });
  }

  private rewriteRequestHeaders(
    incoming: http.IncomingHttpHeaders,
  ): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    const targetHost = `${this.upstreamHost}:${this.upstreamPort}`;
    const targetOrigin = `http://${targetHost}`;
    for (const [key, value] of Object.entries(incoming)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      if (lower === "host") {
        out[key] = targetHost;
        continue;
      }
      if (lower === "origin" && typeof value === "string") {
        out[key] = targetOrigin;
        continue;
      }
      if (lower === "referer" && typeof value === "string" && this.localPort !== null) {
        out[key] = value.replace(
          new RegExp(`^https?://(?:127\\.0\\.0\\.1|localhost):${this.localPort}`, "i"),
          targetOrigin,
        );
        continue;
      }
      out[key] = value;
    }
    out["host"] = targetHost;
    return out;
  }

  private rewriteResponseHeaders(
    incoming: http.IncomingHttpHeaders,
  ): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    const localOrigin = this.localPort !== null ? `http://127.0.0.1:${this.localPort}` : null;
    for (const [key, value] of Object.entries(incoming)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      if (lower === "location" && typeof value === "string" && localOrigin) {
        out[key] = value.replace(
          new RegExp(`^http://(?:127\\.0\\.0\\.1|localhost):${this.upstreamPort}`, "i"),
          localOrigin,
        );
        continue;
      }
      out[key] = value;
    }
    return out;
  }

  async start(): Promise<string> {
    if (this.server !== null && this.localPort !== null) {
      return `http://127.0.0.1:${this.localPort}`;
    }

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    server.on("upgrade", (req, clientSocket, head) => {
      void this.handleUpgrade(req, clientSocket as net.Socket, head);
    });

    const listenOn = (port: number): Promise<number> =>
      new Promise<number>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.removeListener("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener("error", onError);
          const addr = server.address();
          if (addr && typeof addr === "object") {
            resolve(addr.port);
          } else {
            reject(new Error("WebUI proxy failed to bind local loopback address."));
          }
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, "127.0.0.1");
      });

    let boundPort: number;
    try {
      boundPort = await listenOn(this.preferredLocalPort);
    } catch {
      boundPort = await listenOn(0);
    }

    this.server = server;
    this.localPort = boundPort;
    return `http://127.0.0.1:${boundPort}`;
  }

  private readOverlayBundle(): WslWebUiOverlayBundle | null {
    if (!this.overlayProvider) return null;
    try {
      return this.overlayProvider();
    } catch {
      return null;
    }
  }

  private tryServeOverlayAsset(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    overlay: WslWebUiOverlayBundle | null,
  ): boolean {
    if (!overlay) return false;
    const method = (req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") return false;
    let body: string | null = null;
    let contentType = "text/plain; charset=utf-8";
    if (pathname === "/prismux-panel-overlay.css") {
      body = overlay.css;
      contentType = "text/css; charset=utf-8";
    } else if (pathname === "/prismux-panel-overlay.js") {
      body = overlay.js;
      contentType = "application/javascript; charset=utf-8";
    } else if (pathname === "/prismux-pack-state.json") {
      body = overlay.stateJson;
      contentType = "application/json; charset=utf-8";
    }
    if (body === null) return false;
    const buf = Buffer.from(body, "utf8");
    res.writeHead(200, {
      "content-type": contentType,
      "content-length": String(buf.byteLength),
      "cache-control": "no-store",
    });
    if (method === "HEAD") {
      res.end();
    } else {
      res.end(buf);
    }
    return true;
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const rawUrl = req.url ?? "/";
    const pathname = rawUrl.split("?", 1)[0] || "/";
    const overlay = this.readOverlayBundle();
    if (this.tryServeOverlayAsset(req, res, pathname, overlay)) {
      return;
    }

    let upstream: Duplex;
    try {
      upstream = await createUpstreamStream({
        upstreamHost: this.upstreamHost,
        upstreamPort: this.upstreamPort,
        wslDistro: this.wslDistro,
        preferWslTunnel: this.preferWslTunnel,
        trackChild: (child) => this.trackChild(child),
      });
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end(
          `NeroNet 控制台穿透代理暂未连通上游 (${this.upstreamHost}:${this.upstreamPort})：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      return;
    }

    this.trackSocket(upstream);
    const headers = this.rewriteRequestHeaders(req.headers);
    const method = (req.method ?? "GET").toUpperCase();
    const acceptHeader = typeof req.headers.accept === "string" ? req.headers.accept : "";
    const mayRewriteHtml =
      Boolean(overlay?.enabled) &&
      method === "GET" &&
      (pathname === "/" || pathname.endsWith(".html") || acceptHeader.includes("text/html"));
    if (mayRewriteHtml) {
      headers["accept-encoding"] = "identity";
    }

    const proxyReq = http.request(
      {
        method: req.method ?? "GET",
        path: rawUrl,
        headers,
        createConnection: () => upstream as unknown as net.Socket,
      },
      (proxyRes) => {
        const respHeaders = this.rewriteResponseHeaders(proxyRes.headers);
        const contentType = String(proxyRes.headers["content-type"] ?? "").toLowerCase();
        const contentEncoding = String(proxyRes.headers["content-encoding"] ?? "")
          .trim()
          .toLowerCase();
        const canInjectHtml =
          mayRewriteHtml &&
          (proxyRes.statusCode ?? 0) === 200 &&
          contentType.includes("text/html") &&
          (contentEncoding === "" || contentEncoding === "identity");

        if (!canInjectHtml) {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.statusMessage, respHeaders);
          proxyRes.pipe(res);
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        const maxHtmlBytes = 2 * 1024 * 1024;
        let overflow = false;

        proxyRes.on("data", (chunk: Buffer) => {
          if (overflow) {
            res.write(chunk);
            return;
          }
          totalBytes += chunk.byteLength;
          if (totalBytes > maxHtmlBytes) {
            overflow = true;
            res.writeHead(proxyRes.statusCode ?? 200, proxyRes.statusMessage, respHeaders);
            for (const prev of chunks) res.write(prev);
            chunks.length = 0;
            res.write(chunk);
            return;
          }
          chunks.push(chunk);
        });

        proxyRes.on("end", () => {
          if (overflow) {
            res.end();
            return;
          }
          const rawHtml = Buffer.concat(chunks).toString("utf8");
          const startMarker = "<!-- prismux-panel-overlay:start -->";
          const endMarker = "<!-- prismux-panel-overlay:end -->";
          const block = [
            startMarker,
            '    <link rel="stylesheet" href="/prismux-panel-overlay.css" />',
            '    <script defer src="/prismux-panel-overlay.js"></script>',
            `    ${endMarker}`,
          ].join("\n");
          let nextHtml = rawHtml;
          if (!rawHtml.includes(startMarker)) {
            const bodyClose = rawHtml.lastIndexOf("</body>");
            nextHtml =
              bodyClose >= 0
                ? `${rawHtml.slice(0, bodyClose)}${block}\n  ${rawHtml.slice(bodyClose)}`
                : `${rawHtml}\n${block}\n`;
          }
          const outBuf = Buffer.from(nextHtml, "utf8");
          const outHeaders: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(respHeaders)) {
            const lower = k.toLowerCase();
            if (lower === "content-length" || lower === "etag" || lower === "transfer-encoding") {
              continue;
            }
            outHeaders[k] = v;
          }
          outHeaders["content-length"] = String(outBuf.byteLength);
          outHeaders["cache-control"] = "no-store";
          res.writeHead(200, proxyRes.statusMessage, outHeaders);
          res.end(outBuf);
        });
      },
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end(`NeroNet 控制台请求转发失败：${err.message}`);
      } else {
        res.destroy();
      }
    });

    res.on("close", () => {
      if (!proxyReq.destroyed) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  }

  private async handleUpgrade(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer,
  ): Promise<void> {
    this.trackSocket(clientSocket);
    let upstream: Duplex;
    try {
      upstream = await createUpstreamStream({
        upstreamHost: this.upstreamHost,
        upstreamPort: this.upstreamPort,
        wslDistro: this.wslDistro,
        preferWslTunnel: this.preferWslTunnel,
        trackChild: (child) => this.trackChild(child),
      });
    } catch {
      clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      clientSocket.destroy();
      return;
    }

    this.trackSocket(upstream);
    const headers = this.rewriteRequestHeaders(req.headers);
    const headerLines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1`];
    for (const [k, v] of Object.entries(headers)) {
      if (Array.isArray(v)) {
        for (const item of v) headerLines.push(`${k}: ${item}`);
      } else {
        headerLines.push(`${k}: ${v}`);
      }
    }
    headerLines.push("", "");
    upstream.write(headerLines.join("\r\n"));
    if (head.length > 0) {
      upstream.write(head);
    }

    clientSocket.pipe(upstream);
    upstream.pipe(clientSocket);

    const teardown = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };
    clientSocket.once("error", teardown);
    clientSocket.once("close", teardown);
    upstream.once("error", teardown);
    upstream.once("close", teardown);
  }

  async close(): Promise<void> {
    this.localPort = null;
    for (const sock of Array.from(this.activeSockets)) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.activeSockets.clear();

    for (const child of Array.from(this.activeChildren)) {
      try {
        if (!child.killed) child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    this.activeChildren.clear();

    if (this.server !== null) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }
}

/**
 * Raw loopback TCP tunnel penetrating directly into a WSL2 distro port
 * (used as an automatic fallback for OneBot WebSocket when WSL2 localhostForwarding fails).
 */
export class WslRawTcpTunnel {
  private readonly distro: string;
  private readonly targetPort: number;
  private server: net.Server | null = null;
  private localPort: number | null = null;
  private readonly activeSockets = new Set<net.Socket | Duplex>();
  private readonly activeChildren = new Set<ChildProcess>();

  constructor(distro: string, targetPort: number) {
    this.distro = distro.trim();
    this.targetPort = targetPort;
  }

  getLocalPort(): number | null {
    return this.localPort;
  }

  getDistro(): string {
    return this.distro;
  }

  getTargetPort(): number {
    return this.targetPort;
  }

  async start(): Promise<number> {
    if (this.server !== null && this.localPort !== null) {
      return this.localPort;
    }
    const server = net.createServer((clientSocket) => {
      this.activeSockets.add(clientSocket);
      clientSocket.setNoDelay(true);
      clientSocket.setKeepAlive(true, 15_000);
      const child = spawnWslStdioPipe({
        distro: this.distro,
        script: buildWslTcpBridgeBashScript(this.targetPort),
      });
      this.activeChildren.add(child);
      const upstream = new WslStdioSocketDuplex(child);
      this.activeSockets.add(upstream);

      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);

      const cleanup = () => {
        this.activeSockets.delete(clientSocket);
        this.activeSockets.delete(upstream);
        this.activeChildren.delete(child);
        if (!clientSocket.destroyed) clientSocket.destroy();
        if (!upstream.destroyed) upstream.destroy();
      };
      clientSocket.once("close", cleanup);
      clientSocket.once("error", cleanup);
      upstream.once("close", cleanup);
      upstream.once("error", cleanup);
      child.once("exit", cleanup);
    });

    const boundPort = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          resolve(addr.port);
        } else {
          reject(new Error("WSL raw TCP tunnel failed to bind local port."));
        }
      });
    });

    this.server = server;
    this.localPort = boundPort;
    return boundPort;
  }

  async close(): Promise<void> {
    this.localPort = null;
    for (const sock of Array.from(this.activeSockets)) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.activeSockets.clear();
    for (const child of Array.from(this.activeChildren)) {
      try {
        if (!child.killed) child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    this.activeChildren.clear();
    if (this.server !== null) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }
}

export function buildWslNeroNetStatusProbeScript(port: number): string {
  const safePort = Math.max(1, Math.min(65535, Math.floor(port)));
  const js = [
    `const http = require("node:http");`,
    `const req = http.get({ host: "127.0.0.1", port: ${safePort}, path: "/status?format=json", headers: { accept: "application/json" }, timeout: 2200 }, (res) => {`,
    `  let body = ""; res.on("data", c => body += c); res.on("end", () => { process.stdout.write(JSON.stringify({ statusCode: res.statusCode || 0, body })); });`,
    `});`,
    `req.on("timeout", () => { req.destroy(); process.exit(2); });`,
    `req.on("error", () => process.exit(1));`,
  ].join(" ");
  return [
    ...buildWslWorkdirGuardLines(),
    `NODE_BIN="node"`,
    `if [ -x "\${WORKDIR:?}/neronet/node" ]; then NODE_BIN="\${WORKDIR:?}/neronet/node"; fi`,
    `"$NODE_BIN" -e '${js.replace(/'/g, "'\\''")}'`,
  ].join("\n");
}

/**
 * Fallback NeroNet status probe executed directly inside WSL2 when Windows
 * `127.0.0.1:<port>` is unreachable due to WSL2 NAT/localhostForwarding issues.
 */
export async function probeNeroNetStatusInsideWsl(
  distro: string,
  port: number,
): Promise<NeroNetStatusProbe> {
  try {
    const { stdout } = await execWslBashScript({
      distro,
      script: buildWslNeroNetStatusProbeScript(port),
      timeoutMs: 6_000,
    });
    const wrapper = JSON.parse(stdout.trim()) as { statusCode?: number; body?: string };
    const statusCode = typeof wrapper.statusCode === "number" ? wrapper.statusCode : 0;
    const raw = typeof wrapper.body === "string" ? wrapper.body : "";
    return parseNeroNetStatusProbePayload(statusCode, raw);
  } catch {
    return {
      reachable: false,
      ready: false,
      waitingForLogin: false,
      state: "unreachable",
      reason: null,
      selfId: null,
      rawStatusCode: null,
    };
  }
}

/**
 * Checks whether a loopback TCP port is actively listening inside the given WSL2 distro.
 * Used before falling back from an authoritative runtime OneBot port (e.g. 3021) to a static
 * config port (e.g. 3001) so transient handshake errors never switch onto a dead port.
 */
export async function probeWslTcpPortListening(distro: string, port: number): Promise<boolean> {
  const safePort = Math.max(1, Math.min(65535, Math.floor(port)));
  const js = [
    `const net = require("node:net");`,
    `const s = net.connect({ host: "127.0.0.1", port: ${safePort} });`,
    `s.setTimeout(600);`,
    `s.on("connect", () => { s.destroy(); process.exit(0); });`,
    `s.on("timeout", () => { s.destroy(); process.exit(2); });`,
    `s.on("error", () => process.exit(1));`,
  ].join(" ");
  const script = [
    ...buildWslWorkdirGuardLines(),
    `NODE_BIN="node"`,
    `if [ -x "\${WORKDIR:?}/neronet/node" ]; then NODE_BIN="\${WORKDIR:?}/neronet/node"; fi`,
    `"$NODE_BIN" -e '${js.replace(/'/g, "'\\''")}'`,
  ].join("\n");
  try {
    await execWslBashScript({
      distro,
      script,
      timeoutMs: 4_000,
    });
    return true;
  } catch {
    return false;
  }
}

export function buildWslNeroNetMetadataScript(): string {
  const js = [
    `const fs = require("node:fs");`,
    `const path = require("node:path");`,
    `const dataDir = path.join(process.env.WORKDIR, "neronet", "data");`,
    `const cfgDir = path.join(dataDir, "config");`,
    `const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };`,
    `const readTrim = (p) => { try { const s = fs.readFileSync(p, "utf8").trim(); return s.length > 0 ? s : null; } catch { return null; } };`,
    `const rt = readJson(path.join(cfgDir, "runtime.json"));`,
    `const webuiPort = rt && Number.isInteger(rt.webuiPort) && rt.webuiPort >= 1 && rt.webuiPort <= 65535 ? rt.webuiPort : 5099;`,
    `const binding = readJson(path.join(dataDir, "account-binding.json"));`,
    `let botUin = binding && (typeof binding.uin === "string" || typeof binding.uin === "number") ? String(binding.uin).trim() : null;`,
    `let localToken = readTrim(path.join(cfgDir, "local-token"));`,
    `let onebotWsPort = null;`,
    `let onebotAccessToken = null;`,
    `if (fs.existsSync(cfgDir)) {`,
    `  const obFiles = fs.readdirSync(cfgDir).filter((f) => /^onebot_\\d+\\.json$/.test(f));`,
    `  const obFile = (botUin ? obFiles.find((f) => f === "onebot_" + botUin + ".json") : null) || obFiles[0];`,
    `  if (obFile) {`,
    `    if (!botUin) { const m = /^onebot_(\\d+)\\.json$/.exec(obFile); if (m) botUin = m[1]; }`,
    `    const ob = readJson(path.join(cfgDir, obFile));`,
    `    const netCfg = ob?.networks ?? ob?.network ?? {};`,
    `    const rawServers = Array.isArray(netCfg?.wsServers) ? netCfg.wsServers : (Array.isArray(netCfg?.ws_servers) ? netCfg.ws_servers : (Array.isArray(netCfg?.websocketServers) ? netCfg.websocketServers : []));`,
    `    const wsSrv = rawServers.find((s) => s && typeof s === "object" && s.enable !== false && s.enabled !== false) || rawServers[0];`,
    `    if (wsSrv && typeof wsSrv === "object") {`,
    `      const p = Number(wsSrv.port);`,
    `      if (Number.isInteger(p) && p >= 1 && p <= 65535) onebotWsPort = p;`,
    `      const rawTok = typeof wsSrv.accessToken === "string" ? wsSrv.accessToken : (typeof wsSrv.token === "string" ? wsSrv.token : null);`,
    `      if (rawTok !== null) { onebotAccessToken = rawTok.trim(); if (onebotAccessToken && !localToken) localToken = onebotAccessToken; }`,
    `    }`,
    `  }`,
    `}`,
    `const pwPath = path.join(dataDir, "webui-initial-password.txt");`,
    `const initialPassword = readTrim(pwPath);`,
    `const webuiJsonExists = fs.existsSync(path.join(cfgDir, "webui.json"));`,
    `const effectiveDisplay = readTrim(path.join(process.env.WORKDIR, "runtime", "effective-display"));`,
    `let runtimeWsPort = null;`,
    `try {`,
    `  const selfPid = String(process.pid);`,
    `  const nul = String.fromCharCode(0);`,
    `  for (const entry of fs.readdirSync("/proc")) {`,
    `    if (entry === selfPid || !/^\\d+$/.test(entry)) continue;`,
    `    try {`,
    `      const cmd = fs.readFileSync("/proc/" + entry + "/cmdline", "utf8");`,
    `      if (!cmd.includes("neronet") || !cmd.includes("gateway")) continue;`,
    `      const envRaw = fs.readFileSync("/proc/" + entry + "/environ", "utf8");`,
    `      const hit = envRaw.split(nul).find((kv) => kv.startsWith("NERONET_ONEBOT_WS_PORT="));`,
    `      if (hit) { const p = Number(hit.slice("NERONET_ONEBOT_WS_PORT=".length)); if (Number.isInteger(p) && p >= 1 && p <= 65535) { runtimeWsPort = p; break; } }`,
    `    } catch {}`,
    `  }`,
    `} catch {}`,
    `if (runtimeWsPort === null) {`,
    `  const savedPort = readTrim(path.join(process.env.WORKDIR, "runtime", "effective-ws-port"));`,
    `  if (savedPort) { const p = Number(savedPort); if (Number.isInteger(p) && p >= 1 && p <= 65535) runtimeWsPort = p; }`,
    `}`,
    `process.stdout.write(JSON.stringify({ webuiPort, botUin, localToken, runtimeWsPort, onebotWsPort, onebotAccessToken, initialPassword, passwordChanged: !initialPassword && webuiJsonExists, passwordFilePath: pwPath, effectiveDisplay }));`,
  ].join(" ");
  return [
    ...buildWslWorkdirGuardLines(),
    `export WORKDIR`,
    `NODE_BIN="node"`,
    `if [ -x "\${WORKDIR:?}/neronet/node" ]; then NODE_BIN="\${WORKDIR:?}/neronet/node"; fi`,
    `"$NODE_BIN" -e '${js.replace(/'/g, "'\\''")}'`,
  ].join("\n");
}

function readLocalNeroNetMetadata(
  dataDir: string,
  fallbackWebUiPort: number,
): NeroNetMetadataReadResult {
  const cfgDir = join(dataDir, "config");
  const readJson = (p: string): Record<string, unknown> | null => {
    try {
      if (!existsSync(p)) return null;
      const parsed = JSON.parse(readFileSync(p, "utf8")) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const readTrim = (p: string): string | null => {
    try {
      if (!existsSync(p)) return null;
      const s = readFileSync(p, "utf8").trim();
      return s.length > 0 ? s : null;
    } catch {
      return null;
    }
  };

  const rt = readJson(join(cfgDir, "runtime.json"));
  const rtPort = rt?.["webuiPort"];
  const webuiPort =
    typeof rtPort === "number" && Number.isInteger(rtPort) && rtPort >= 1 && rtPort <= 65535
      ? rtPort
      : fallbackWebUiPort;

  const binding = readJson(join(dataDir, "account-binding.json"));
  const rawUin = binding?.["uin"];
  let botUin: string | null =
    typeof rawUin === "string" || typeof rawUin === "number" ? String(rawUin).trim() || null : null;

  let localToken = readTrim(join(cfgDir, "local-token"));
  let onebotWsPort: number | null = null;
  let onebotAccessToken: string | null = null;
  if (existsSync(cfgDir)) {
    try {
      const obFiles = readdirSync(cfgDir).filter((f) => /^onebot_\d+\.json$/.test(f));
      const obFile =
        (botUin ? obFiles.find((f) => f === `onebot_${botUin}.json`) : null) ?? obFiles[0];
      if (obFile) {
        if (!botUin) {
          const m = /^onebot_(\d+)\.json$/.exec(obFile);
          if (m?.[1]) botUin = m[1];
        }
        const ob = readJson(join(cfgDir, obFile));
        const networks = (ob?.["networks"] ?? ob?.["network"]) as
          | Record<string, unknown>
          | undefined;
        const rawServers = Array.isArray(networks?.["wsServers"])
          ? (networks["wsServers"] as Array<Record<string, unknown>>)
          : Array.isArray(networks?.["ws_servers"])
            ? (networks["ws_servers"] as Array<Record<string, unknown>>)
            : Array.isArray(networks?.["websocketServers"])
              ? (networks["websocketServers"] as Array<Record<string, unknown>>)
              : [];
        const wsSrv =
          rawServers.find((s) => s && s["enable"] !== false && s["enabled"] !== false) ??
          rawServers[0];
        if (wsSrv) {
          const parsedPort = Number(wsSrv["port"]);
          if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
            onebotWsPort = parsedPort;
          }
          const rawTok =
            typeof wsSrv["accessToken"] === "string"
              ? wsSrv["accessToken"]
              : typeof wsSrv["token"] === "string"
                ? wsSrv["token"]
                : null;
          if (rawTok !== null) {
            onebotAccessToken = rawTok.trim();
            if (onebotAccessToken.length > 0 && !localToken) {
              localToken = onebotAccessToken;
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const pwPath = join(dataDir, "webui-initial-password.txt");
  const initialPassword = readTrim(pwPath);
  const webuiJsonExists = existsSync(join(cfgDir, "webui.json"));

  return {
    webuiPort,
    botUin,
    localToken,
    runtimeWsPort: null,
    onebotWsPort,
    onebotAccessToken,
    initialPassword,
    passwordChanged: !initialPassword && webuiJsonExists,
    passwordFilePath: pwPath,
  };
}

export async function readNeroNetMetadataAndSecrets(options: {
  readonly mode: QqRuntimeMode;
  readonly wslDistro?: string | null;
  readonly winDataDir?: string | null;
  readonly fallbackWebUiPort?: number;
}): Promise<NeroNetMetadataReadResult> {
  const fallbackPort = options.fallbackWebUiPort ?? NERONET_WEBUI_DEFAULT_PORT;
  if (options.mode === "wsl-linux") {
    const distro = options.wslDistro?.trim();
    if (!distro) {
      return {
        webuiPort: fallbackPort,
        botUin: null,
        localToken: null,
        initialPassword: null,
        passwordChanged: false,
        passwordFilePath: null,
      };
    }
    try {
      const { stdout } = await execWslBashScript({
        distro,
        script: buildWslNeroNetMetadataScript(),
        timeoutMs: 8_000,
      });
      const parsed = JSON.parse(stdout.trim()) as Partial<NeroNetMetadataReadResult>;
      return {
        webuiPort:
          typeof parsed.webuiPort === "number" &&
          Number.isInteger(parsed.webuiPort) &&
          parsed.webuiPort >= 1 &&
          parsed.webuiPort <= 65535
            ? parsed.webuiPort
            : fallbackPort,
        botUin:
          typeof parsed.botUin === "string" && parsed.botUin.trim() ? parsed.botUin.trim() : null,
        localToken:
          typeof parsed.localToken === "string" && parsed.localToken.trim()
            ? parsed.localToken.trim()
            : null,
        runtimeWsPort:
          typeof parsed.runtimeWsPort === "number" &&
          Number.isInteger(parsed.runtimeWsPort) &&
          parsed.runtimeWsPort >= 1 &&
          parsed.runtimeWsPort <= 65535
            ? parsed.runtimeWsPort
            : null,
        onebotWsPort:
          typeof parsed.onebotWsPort === "number" &&
          Number.isInteger(parsed.onebotWsPort) &&
          parsed.onebotWsPort >= 1 &&
          parsed.onebotWsPort <= 65535
            ? parsed.onebotWsPort
            : null,
        onebotAccessToken:
          typeof parsed.onebotAccessToken === "string" ? parsed.onebotAccessToken.trim() : null,
        initialPassword:
          typeof parsed.initialPassword === "string" && parsed.initialPassword.trim()
            ? parsed.initialPassword.trim()
            : null,
        passwordChanged: parsed.passwordChanged === true,
        passwordFilePath:
          typeof parsed.passwordFilePath === "string" && parsed.passwordFilePath.trim()
            ? parsed.passwordFilePath.trim()
            : null,
        effectiveDisplay:
          typeof parsed.effectiveDisplay === "string" && parsed.effectiveDisplay.trim()
            ? parsed.effectiveDisplay.trim()
            : null,
      };
    } catch {
      return {
        webuiPort: fallbackPort,
        botUin: null,
        localToken: null,
        initialPassword: null,
        passwordChanged: false,
        passwordFilePath: null,
      };
    }
  }

  if (options.mode === "linux-native") {
    const workdir = resolveLinuxNativeWorkdirPath(".prismux-qq-linux");
    const dataDir = options.winDataDir?.trim() || join(workdir, "neronet", "data");
    const base = readLocalNeroNetMetadata(dataDir, fallbackPort);
    const readTrim = (p: string): string | null => {
      try {
        if (!existsSync(p)) return null;
        const s = readFileSync(p, "utf8").trim();
        return s.length > 0 ? s : null;
      } catch {
        return null;
      }
    };
    const effectiveDisplay = readTrim(join(workdir, "runtime", "effective-display"));
    const savedWsPortRaw = readTrim(join(workdir, "runtime", "effective-ws-port"));
    const savedWsPort = savedWsPortRaw ? Number.parseInt(savedWsPortRaw, 10) : Number.NaN;
    const runtimeWsPort =
      Number.isInteger(savedWsPort) && savedWsPort >= 1 && savedWsPort <= 65535
        ? savedWsPort
        : null;
    return {
      ...base,
      runtimeWsPort,
      effectiveDisplay,
    };
  }

  if (!options.winDataDir) {
    return {
      webuiPort: fallbackPort,
      botUin: null,
      localToken: null,
      initialPassword: null,
      passwordChanged: false,
      passwordFilePath: null,
    };
  }
  return readLocalNeroNetMetadata(options.winDataDir, fallbackPort);
}
