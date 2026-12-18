import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  execWslBashScript,
  normalizeWslScript,
  resolveNeutralWslCwd,
  spawnWslBashScript,
  type ExecWslBashResult,
  type WslExecError,
} from "./wslExec.js";

export type LinuxWorkdirName = ".prismux-qq-wsl" | ".prismux-qq-linux";

export type LinuxScriptTransport =
  | {
      readonly kind: "wsl";
      readonly distro: string;
      readonly user?: string;
      readonly login?: boolean;
    }
  | {
      readonly kind: "native";
      readonly login?: boolean;
      readonly workdirName?: LinuxWorkdirName;
    };

export interface ExecLinuxBashScriptOptions {
  readonly transport: LinuxScriptTransport;
  readonly script: string;
  readonly timeoutMs?: number;
  readonly maxBufferBytes?: number;
  readonly onOutputLine?: (line: string, stream: "stdout" | "stderr") => void;
  /** Explicit opt-in ONLY for isolated read-only / syntax tests under `node --test`. */
  readonly allowInTest?: boolean;
}

/**
 * 防止单元测试在真实 Linux 宿主机（含 Ubuntu CI Runner）上误执行真实的原生托管启停或包安装脚本。
 * 如需在集成测试中显式调用原生 bash，可设置 `PRISMUX_QQ_ALLOW_LIVE_LINUX_IN_TESTS=1` 或传 `allowInTest: true`。
 */
export function isLiveLinuxNativeBlockedByTestGuard(): boolean {
  if (process.env["PRISMUX_QQ_DISABLE_LIVE_LINUX"] === "1") {
    return true;
  }
  const isNodeTestRunner =
    Boolean(process.env["NODE_TEST_CONTEXT"]) ||
    process.execArgv.some((arg) => arg === "--test" || arg.startsWith("--test-"));
  return isNodeTestRunner && process.env["PRISMUX_QQ_ALLOW_LIVE_LINUX_IN_TESTS"] !== "1";
}

function assertLiveLinuxNativeAllowed(allowInTest?: boolean): void {
  if (!allowInTest && isLiveLinuxNativeBlockedByTestGuard()) {
    throw new Error(
      "LIVE_LINUX_NATIVE_BLOCKED_IN_TEST: Live local bash execution is blocked under test runner (set PRISMUX_QQ_ALLOW_LIVE_LINUX_IN_TESTS=1 to opt in explicitly).",
    );
  }
}

export function resolveLinuxWorkdirName(transport: LinuxScriptTransport): LinuxWorkdirName {
  if (transport.kind === "native") {
    return transport.workdirName ?? ".prismux-qq-linux";
  }
  return ".prismux-qq-wsl";
}

export function resolveLinuxNativeWorkdirPath(
  workdirName: LinuxWorkdirName = ".prismux-qq-linux",
): string {
  return NodePath.join(NodeOS.homedir(), workdirName);
}

/**
 * Shared defensive prologue for Linux scripts operating on `$HOME/<workdirName>`
 * (`.prismux-qq-wsl` inside WSL2 or `.prismux-qq-linux` on native Linux).
 * Guarantees `HOME` and `WORKDIR` are non-empty, absolute, never `/`, and never symlinks.
 */
export function buildLinuxWorkdirGuardLines(
  workdirName: LinuxWorkdirName = ".prismux-qq-wsl",
): string[] {
  return [
    "set -eu",
    'HOME_CLEAN="${HOME:-}"',
    'HOME_CLEAN="${HOME_CLEAN%/}"',
    'if [ -z "$HOME_CLEAN" ] || [ "$HOME_CLEAN" = "/" ] || [ ! -d "$HOME_CLEAN" ]; then',
    "  echo '[prismux] Refusing unsafe HOME directory.' >&2",
    "  exit 31",
    "fi",
    `WORKDIR="$HOME_CLEAN/${workdirName}"`,
    `if [ -z "\${WORKDIR:-}" ] || [ "$WORKDIR" = "/" ] || [ "$WORKDIR" = "/${workdirName}" ]; then`,
    "  echo '[prismux] Refusing unsafe WORKDIR.' >&2",
    "  exit 32",
    "fi",
    'case "$WORKDIR" in',
    `  /*/${workdirName}) ;;`,
    "  *) echo '[prismux] Refusing unsafe WORKDIR.' >&2; exit 32 ;;",
    "esac",
    'if [ -L "$WORKDIR" ]; then',
    "  echo '[prismux] Refusing symlink WORKDIR.' >&2",
    "  exit 33",
    "fi",
  ];
}

export function buildNativeLinuxBashArgs(options?: { readonly login?: boolean }): string[] {
  const args: string[] = [];
  if (options?.login !== false) {
    args.push("-l");
  }
  args.push("-s");
  return args;
}

/**
 * Spawns a long-running bash process either inside WSL2 (`wsl.exe`) or directly
 * on a native Linux host (`bash -l -s`) by piping the normalized LF script over stdin.
 */
export function spawnLinuxBashScript(options: {
  readonly transport: LinuxScriptTransport;
  readonly script: string;
}): NodeChildProcess.ChildProcess {
  if (options.transport.kind === "wsl") {
    return spawnWslBashScript({
      distro: options.transport.distro,
      ...(options.transport.user !== undefined ? { user: options.transport.user } : {}),
      ...(options.transport.login !== undefined ? { login: options.transport.login } : {}),
      script: options.script,
    });
  }
  if (process.platform !== "linux") {
    throw new Error("原生 Linux 托管运行仅适用于 Linux 宿主机。");
  }
  assertLiveLinuxNativeAllowed();
  const args = buildNativeLinuxBashArgs({ login: options.transport.login });
  const child = NodeChildProcess.spawn("bash", args, {
    cwd: resolveNeutralWslCwd(),
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin?.on("error", () => {
    // Ignore EPIPE when child exits before consuming all stdin.
  });
  child.stdin?.end(normalizeWslScript(options.script), "utf8");
  return child;
}

/**
 * Executes a bash script either inside WSL2 (`wsl.exe`) or directly on a native
 * Linux host (`bash -l -s`) via stdin and resolves with captured stdout/stderr.
 */
export async function execLinuxBashScript(
  options: ExecLinuxBashScriptOptions,
): Promise<ExecWslBashResult> {
  if (options.transport.kind === "wsl") {
    return execWslBashScript({
      distro: options.transport.distro,
      ...(options.transport.user !== undefined ? { user: options.transport.user } : {}),
      ...(options.transport.login !== undefined ? { login: options.transport.login } : {}),
      script: options.script,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.maxBufferBytes !== undefined ? { maxBufferBytes: options.maxBufferBytes } : {}),
      ...(options.onOutputLine !== undefined ? { onOutputLine: options.onOutputLine } : {}),
      ...(options.allowInTest !== undefined ? { allowInTest: options.allowInTest } : {}),
    });
  }

  assertLiveLinuxNativeAllowed(options.allowInTest);
  if (process.platform !== "linux" && !options.allowInTest) {
    throw new Error("原生 Linux 脚本执行仅适用于 Linux 宿主机。");
  }

  const args = buildNativeLinuxBashArgs({ login: options.transport.login });
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxBufferBytes = options.maxBufferBytes ?? 10 * 1024 * 1024;
  const scriptPayload = normalizeWslScript(options.script);

  return new Promise<ExecWslBashResult>((resolveExec, rejectExec) => {
    const child = NodeChildProcess.spawn("bash", args, {
      cwd: resolveNeutralWslCwd(),
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutPendingLine = "";
    let stderrPendingLine = "";
    let settled = false;

    const emitBufferedLines = (
      chunkText: string,
      stream: "stdout" | "stderr",
      flush = false,
    ): void => {
      if (!options.onOutputLine) return;
      const combined = (stream === "stdout" ? stdoutPendingLine : stderrPendingLine) + chunkText;
      const parts = combined.split(/\r?\n/);
      const tail = flush ? "" : (parts.pop() ?? "");
      if (stream === "stdout") {
        stdoutPendingLine = tail;
      } else {
        stderrPendingLine = tail;
      }
      for (const line of parts) {
        if (line.trim().length > 0) {
          options.onOutputLine(line, stream);
        }
      }
      if (flush && tail.trim().length > 0) {
        options.onOutputLine(tail, stream);
      }
    };

    const finishReject = (err: WslExecError) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      emitBufferedLines("", "stdout", true);
      emitBufferedLines("", "stderr", true);
      rejectExec(err);
    };

    const finishResolve = (res: ExecWslBashResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      emitBufferedLines("", "stdout", true);
      emitBufferedLines("", "stderr", true);
      resolveExec(res);
    };

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // Best-effort termination
            }
            const err: WslExecError = new Error(`Linux bash script timed out after ${timeoutMs}ms`);
            err.code = "ETIMEDOUT";
            err.stdout = Buffer.concat(stdoutChunks).toString("utf8");
            err.stderr = Buffer.concat(stderrChunks).toString("utf8");
            finishReject(err);
          }, timeoutMs)
        : null;
    timer?.unref();

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > maxBufferBytes) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Best-effort termination
        }
        const err: WslExecError = new Error("Linux bash stdout exceeded maxBufferBytes.");
        err.code = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        err.stdout = Buffer.concat(stdoutChunks).toString("utf8");
        err.stderr = Buffer.concat(stderrChunks).toString("utf8");
        finishReject(err);
        return;
      }
      stdoutChunks.push(chunk);
      emitBufferedLines(chunk.toString("utf8"), "stdout");
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > maxBufferBytes) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Best-effort termination
        }
        const err: WslExecError = new Error("Linux bash stderr exceeded maxBufferBytes.");
        err.code = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        err.stdout = Buffer.concat(stdoutChunks).toString("utf8");
        err.stderr = Buffer.concat(stderrChunks).toString("utf8");
        finishReject(err);
        return;
      }
      stderrChunks.push(chunk);
      emitBufferedLines(chunk.toString("utf8"), "stderr");
    });

    child.on("error", (spawnErr) => {
      const err: WslExecError = spawnErr instanceof Error ? spawnErr : new Error(String(spawnErr));
      err.stdout = Buffer.concat(stdoutChunks).toString("utf8");
      err.stderr = Buffer.concat(stderrChunks).toString("utf8");
      finishReject(err);
    });

    child.on("close", (code, signal) => {
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code === 0) {
        finishResolve({ stdout, stderr });
        return;
      }
      const detail = stderr.trim() || stdout.trim() || `exit code ${code ?? signal ?? "unknown"}`;
      const err: WslExecError = new Error(detail);
      err.code = code ?? signal ?? null;
      err.stdout = stdout;
      err.stderr = stderr;
      finishReject(err);
    });

    child.stdin?.on("error", () => {
      // Ignore EPIPE if child exits early.
    });
    child.stdin?.end(scriptPayload, "utf8");
  });
}
