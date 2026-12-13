#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { BRAND, DEFAULT_APP_VERSION } from "@prismux/protocol";
import { resolvePortableDataDir } from "@prismux/sync-vault";

function resolveDaemonPackageVersionFast(): string {
  let cursor = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 4; depth += 1) {
    const pkgPath = join(cursor, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as {
          name?: unknown;
          version?: unknown;
        };
        if (
          (parsed.name === "@prismux/daemon" || parsed.name === "prismux-daemon") &&
          typeof parsed.version === "string" &&
          parsed.version.trim().length > 0
        ) {
          return parsed.version.trim();
        }
      } catch {
        // continue walking up
      }
    }
    const parent = resolve(cursor, "..");
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return DEFAULT_APP_VERSION;
}

export interface DaemonCliParsedArgs {
  command: "start" | "help" | "version";
  headless: boolean;
  dataDir: string;
  isPortable: boolean;
  portableRoot?: string;
  host: string;
  port: number;
  coreUrl?: string;
  coreToken?: string;
  coreCommand?: string;
  coreArgs?: string[];
  authToken?: string;
}

export function resolveDefaultDataDir(): string {
  return join(homedir(), BRAND.dataDirName);
}

function readNextArg(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing value for CLI option ${flag}`);
  }
  return value;
}

export function parseDaemonCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  defaultExecutableDir: string = dirname(process.execPath),
): DaemonCliParsedArgs {
  let command: "start" | "help" | "version" = "start";
  let headless = false;
  let explicitDataDir: string | undefined;
  let explicitPortableRoot: string | undefined;
  let host = "127.0.0.1";
  let port = 0;
  let coreUrl: string | undefined;
  let coreToken: string | undefined;
  let coreCommand: string | undefined;
  let coreArgs: string[] | undefined;
  let authToken: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      command = "help";
    } else if (arg === "--version" || arg === "-v") {
      command = "version";
    } else if (arg === "start") {
      command = "start";
    } else if (arg === "--headless") {
      headless = true;
    } else if (arg === "--data-dir") {
      explicitDataDir = resolve(readNextArg(argv, i, "--data-dir"));
      i += 1;
    } else if (arg === "--portable-root") {
      explicitPortableRoot = resolve(readNextArg(argv, i, "--portable-root"));
      i += 1;
    } else if (arg === "--host") {
      host = readNextArg(argv, i, "--host");
      i += 1;
    } else if (arg === "--port") {
      const rawPort = readNextArg(argv, i, "--port");
      const parsedPort = Number.parseInt(rawPort, 10);
      if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
        throw new Error(`Invalid port number for --port: ${rawPort}`);
      }
      port = parsedPort;
      i += 1;
    } else if (arg === "--core-url" || arg === "--prismux-url") {
      coreUrl = readNextArg(argv, i, arg);
      i += 1;
    } else if (arg === "--core-token" || arg === "--prismux-token") {
      coreToken = readNextArg(argv, i, arg);
      i += 1;
    } else if (arg === "--core-command" || arg === "--prismux-command") {
      coreCommand = readNextArg(argv, i, arg);
      i += 1;
    } else if (arg === "--core-args" || arg === "--prismux-args") {
      const rawJson = readNextArg(argv, i, arg);
      const parsed: unknown = JSON.parse(rawJson);
      if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string")) {
        throw new Error(`${arg} must be a JSON array of strings.`);
      }
      coreArgs = parsed;
      i += 1;
    } else if (arg === "--auth-token") {
      authToken = readNextArg(argv, i, "--auth-token");
      i += 1;
    }
  }

  const envPortableDir = env.PRISMUX_PORTABLE_DIR?.trim();
  const hasExplicitPortableRoot =
    explicitPortableRoot !== undefined ||
    (envPortableDir !== undefined && envPortableDir.length > 0);
  const probeExecutableDir =
    explicitPortableRoot ??
    (envPortableDir !== undefined && envPortableDir.length > 0
      ? resolve(envPortableDir)
      : defaultExecutableDir);

  let dataDir: string;
  let isPortable = false;
  let portableRoot: string | undefined;

  if (explicitDataDir !== undefined) {
    dataDir = explicitDataDir;
  } else {
    const envDataDir = env.PRISMUX_DATA_DIR?.trim() || env.PRISMUX_HOME?.trim();
    const portable = resolvePortableDataDir({
      executableDir: probeExecutableDir,
      defaultDataDir: resolveDefaultDataDir(),
    });
    if (portable.isPortable && (hasExplicitPortableRoot || !envDataDir)) {
      dataDir = portable.dataDir;
      isPortable = true;
      portableRoot = probeExecutableDir;
    } else if (envDataDir && envDataDir.length > 0) {
      dataDir = resolve(envDataDir);
    } else {
      dataDir = portable.dataDir;
      isPortable = portable.isPortable;
      portableRoot = portable.isPortable ? probeExecutableDir : undefined;
    }
  }

  // Tokens normally arrive via child env (never argv); argv stays for manual launches.
  if (authToken === undefined) {
    const envAuthToken = env.PRISMUX_DAEMON_AUTH_TOKEN?.trim();
    if (envAuthToken) authToken = envAuthToken;
  }
  if (coreToken === undefined) {
    const envCoreToken = env.PRISMUX_CORE_TOKEN?.trim();
    if (envCoreToken) coreToken = envCoreToken;
  }

  return {
    command,
    headless,
    dataDir,
    isPortable,
    ...(portableRoot !== undefined ? { portableRoot } : {}),
    host,
    port,
    ...(coreUrl !== undefined ? { coreUrl } : {}),
    ...(coreToken !== undefined ? { coreToken } : {}),
    ...(coreCommand !== undefined ? { coreCommand } : {}),
    ...(coreArgs !== undefined ? { coreArgs } : {}),
    ...(authToken !== undefined ? { authToken } : {}),
  };
}

const TRANSIENT_PIPE_ERROR_CODES = new Set([
  "EPIPE",
  "ECONNRESET",
  "ERR_STREAM_DESTROYED",
  "ERR_STREAM_WRITE_AFTER_END",
]);

export function isTransientPipeError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && TRANSIENT_PIPE_ERROR_CODES.has(code)) {
    return true;
  }
  const message = (error as { message?: unknown }).message;
  if (typeof message === "string" && /\b(?:EPIPE|ECONNRESET)\b/.test(message)) {
    return true;
  }
  return false;
}

export async function runDaemonCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseDaemonCliArgs(argv);

  if (parsed.command === "help") {
    process.stdout.write(
      [
        `${BRAND.appName} Daemon CLI`,
        "",
        "Usage:",
        `  ${BRAND.appSlug} start [--headless] [--port <n>] [--host <h>] [--data-dir <dir>]`,
        "                 [--portable-root <dir>] [--core-url <url>] [--core-token <tok>]",
        "                 [--core-command <cmd>] [--core-args <json>] [--auth-token <tok>]",
        `  ${BRAND.appSlug} --help`,
        `  ${BRAND.appSlug} --version`,
        "",
      ].join("\n"),
    );
    return 0;
  }

  if (parsed.command === "version") {
    process.stdout.write(`${BRAND.appSlug} ${resolveDaemonPackageVersionFast()}\n`);
    return 0;
  }

  // Defer importing the full daemon runtime graph until `start` actually runs so
  // `--help` / `--version` stay on a zero-heavy-import fast path.
  const { PrismuxDaemon, sanitizeProviderEnv } = await import("./index.js");
  sanitizeProviderEnv(process.env);

  let resolveShutdown: (() => void) | undefined;
  const shutdownSignal = new Promise<void>((resolvePromise) => {
    resolveShutdown = resolvePromise;
  });

  const triggerShutdown = () => {
    resolveShutdown?.();
  };

  const daemon = new PrismuxDaemon({
    headless: parsed.headless,
    dataDir: parsed.dataDir,
    portableRoot: parsed.portableRoot,
    host: parsed.host,
    port: parsed.port,
    coreUrl: parsed.coreUrl,
    coreToken: parsed.coreToken,
    coreCommand: parsed.coreCommand,
    coreArgs: parsed.coreArgs,
    authToken: parsed.authToken,
    onShutdownRequested: () => {
      triggerShutdown();
    },
  });

  const handleUncaughtException = (error: unknown) => {
    if (isTransientPipeError(error)) {
      const msg = error instanceof Error ? error.message : String(error);
      process.stderr.write(`[prismux-daemon] ignored transient pipe error: ${msg}\n`);
      return;
    }
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`[prismux-daemon] fatal uncaughtException: ${detail}\n`);
    triggerShutdown();
  };

  const handleUnhandledRejection = (reason: unknown) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    process.stderr.write(`[prismux-daemon] unhandledRejection: ${msg}\n`);
  };

  process.on("SIGINT", triggerShutdown);
  process.on("SIGTERM", triggerShutdown);
  process.on("uncaughtException", handleUncaughtException);
  process.on("unhandledRejection", handleUnhandledRejection);

  try {
    const readyInfo = await daemon.start();
    process.stdout.write(`PRISMUX_DAEMON_READY ${JSON.stringify(readyInfo)}\n`);
    await shutdownSignal;
  } finally {
    process.off("SIGINT", triggerShutdown);
    process.off("SIGTERM", triggerShutdown);
    process.off("uncaughtException", handleUncaughtException);
    process.off("unhandledRejection", handleUnhandledRejection);
    await daemon.stop();
  }

  return 0;
}

const currentFile = fileURLToPath(import.meta.url);
const entryArg = process.argv[1];
if (entryArg !== undefined && resolve(entryArg) === resolve(currentFile)) {
  const exitCode = await runDaemonCli();
  process.exitCode = exitCode;
}
