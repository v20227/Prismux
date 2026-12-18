// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  type DeviceHostId,
  DeviceOperationError,
  type DeviceSummary,
  type DeviceToolAppInput,
  type DeviceToolAppResult,
  type DeviceToolFileInput,
  type DeviceToolFileResult,
  type DeviceToolShellInput,
  type DeviceToolShellResult,
  type DeviceToolSystemInput,
  type DeviceToolSystemResult,
  DeviceToolUnavailableError,
  LOCAL_DEVICE_HOST_ID,
} from "@prismux/core-contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  findAndroidEmulatorGrpcEndpoint,
  getAndroidEmulatorClipboardViaGrpc,
  isAndroidShellClipboardUnsupported,
  parseAndroidEmulatorConsolePort,
  parseAndroidShellClipboardText,
  pickFreeLoopbackPort,
  setAndroidEmulatorClipboardViaGrpc,
  type EmulatorGrpcEndpoint,
} from "./AndroidClipboard.ts";
import {
  normalizeDeviceLocale,
  readDeviceDetail,
  restoreAndroidUserIme,
  runDeviceAction,
} from "./DeviceActions.ts";
import type { DeviceHostReady } from "./DeviceHost.ts";

const DEFAULT_SHELL_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_OUTPUT_BYTES = 65_536;
const MAX_BG_JOBS = 16;
const MAX_BG_BUFFER_BYTES = 256_000;

interface BackgroundJob {
  readonly id: string;
  readonly hostId: DeviceHostId;
  readonly deviceId: string;
  readonly usedRoot: boolean;
  readonly child: NodeChildProcess.ChildProcess;
  stdout: string;
  stderr: string;
  running: boolean;
  exitCode: number | null;
}

const backgroundJobs = new Map<string, BackgroundJob>();

const androidShellWord = (value: string) =>
  /^[\w@%+=:,./-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

const resolveLocalEmulatorGrpcEndpoint = Effect.fn(
  "DeviceFullControl.resolveLocalEmulatorGrpcEndpoint",
)(function* (
  ready: DeviceHostReady,
  device: DeviceSummary,
): Effect.fn.Return<EmulatorGrpcEndpoint | null> {
  if (device.hostId !== LOCAL_DEVICE_HOST_ID || device.platform !== "android") {
    return null;
  }
  if (parseAndroidEmulatorConsolePort(device.id) === null) {
    return null;
  }
  const existing = findAndroidEmulatorGrpcEndpoint(device.id);
  if (existing !== null) {
    return existing;
  }
  const port = yield* Effect.promise(() => pickFreeLoopbackPort()).pipe(
    Effect.catchCause(() => Effect.succeed(null)),
  );
  if (port === null) {
    return null;
  }
  const res = yield* ready
    .run("adb", ["-s", device.id, "emu", "grpc", String(port)], { timeoutMs: 5_000 })
    .pipe(Effect.catchCause(() => Effect.succeed(null)));
  if (res === null || res.code !== 0 || `${res.stdout}\n${res.stderr}`.includes("KO:")) {
    return null;
  }
  for (let probe = 0; probe < 12; probe += 1) {
    const activated = findAndroidEmulatorGrpcEndpoint(device.id);
    if (activated !== null) {
      return activated;
    }
    yield* Effect.sleep("50 millis");
  }
  const reportedPort = Number(
    /["']?port["']?\s*:\s*["']?(\d+)/iu.exec(`${res.stdout}\n${res.stderr}`)?.[1] ??
      /\bport\s+(\d+)/iu.exec(`${res.stdout}\n${res.stderr}`)?.[1],
  );
  return {
    port:
      Number.isInteger(reportedPort) && reportedPort > 0 && reportedPort <= 65_535
        ? reportedPort
        : port,
    token: null,
  };
});

function capString(
  value: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } {
  const buf = Buffer.from(value, "utf8");
  if (buf.byteLength <= maxBytes) return { text: value, truncated: false };
  return {
    text: buf.subarray(0, maxBytes).toString("utf8"),
    truncated: true,
  };
}

/** Enforces the privilege boundary: local emulators allow full control; remote hosts require opt-in. */
export function assertPrivilegedControlAllowed(input: {
  readonly hostId: DeviceHostId;
  readonly allowRemotePrivileged: boolean;
  readonly operation: string;
}): Effect.Effect<void, DeviceToolUnavailableError> {
  if (input.hostId === LOCAL_DEVICE_HOST_ID) return Effect.void;
  if (input.allowRemotePrivileged) return Effect.void;
  return Effect.fail(
    new DeviceToolUnavailableError({
      reason:
        `Privileged device operation (${input.operation}) on remote/cloud host '${input.hostId}' is disabled by default. ` +
        `Ask the user to explicitly enable 'Allow privileged control on remote hosts' in Settings → Devices.`,
    }),
  );
}

const runAndroidShellCommand = Effect.fn("DeviceFullControl.runAndroidShellCommand")(function* (
  ready: DeviceHostReady,
  serial: string,
  command: string,
  options: {
    readonly preferRoot: boolean;
    readonly timeoutMs: number;
    readonly maxOutputBytes: number;
  },
) {
  let usedRoot = false;
  if (options.preferRoot) {
    const uidProbe = yield* ready.run("adb", ["-s", serial, "shell", "id", "-u"], {
      timeoutMs: 4_000,
    });
    if (uidProbe.code === 0 && uidProbe.stdout.trim() === "0") {
      usedRoot = true;
    } else {
      const rootRes = yield* ready.run("adb", ["-s", serial, "root"], { timeoutMs: 5_000 });
      if (
        rootRes.code === 0 &&
        !/cannot run as root/iu.test(`${rootRes.stdout}\n${rootRes.stderr}`)
      ) {
        yield* ready.run("adb", ["-s", serial, "wait-for-device"], { timeoutMs: 5_000 });
        const recheck = yield* ready.run("adb", ["-s", serial, "shell", "id", "-u"], {
          timeoutMs: 4_000,
        });
        if (recheck.code === 0 && recheck.stdout.trim() === "0") {
          usedRoot = true;
        }
      }
    }
  }

  // If adbd stayed non-root (e.g. su binary available on userdebug without restarting adbd), try `su 0 sh -c`.
  let args: ReadonlyArray<string>;
  if (options.preferRoot && !usedRoot) {
    const suProbe = yield* ready.run("adb", ["-s", serial, "shell", "su", "0", "id", "-u"], {
      timeoutMs: 4_000,
    });
    if (suProbe.code === 0 && suProbe.stdout.trim() === "0") {
      usedRoot = true;
      args = ["-s", serial, "shell", "su", "0", "sh", "-c", androidShellWord(command)];
    } else {
      args = ["-s", serial, "shell", command];
    }
  } else {
    args = ["-s", serial, "shell", command];
  }

  const res = yield* ready.run("adb", args, {
    timeoutMs: options.timeoutMs,
    maxOutputBytes: options.maxOutputBytes,
  });
  const outCapped = capString(res.stdout, options.maxOutputBytes);
  const errCapped = capString(res.stderr, options.maxOutputBytes);
  const uidMatch = /uid=(\d+)/u.exec(outCapped.text);
  const uid = uidMatch ? Number(uidMatch[1]) : usedRoot ? 0 : undefined;
  return {
    code: res.code,
    stdout: outCapped.text,
    stderr: errCapped.text,
    truncated: outCapped.truncated || errCapped.truncated,
    timedOut: res.code === 124,
    usedRoot,
    uid,
  };
});

export const executeDeviceShell = Effect.fn("DeviceFullControl.executeDeviceShell")(
  function* (input: {
    readonly ready: DeviceHostReady;
    readonly device: DeviceSummary;
    readonly params: DeviceToolShellInput;
    readonly allowRemotePrivileged: boolean;
  }): Effect.fn.Return<DeviceToolShellResult, DeviceToolUnavailableError | DeviceOperationError> {
    yield* assertPrivilegedControlAllowed({
      hostId: input.device.hostId,
      allowRemotePrivileged: input.allowRemotePrivileged,
      operation: "device_shell",
    });

    // Handle existing background job status/logs/stop.
    if (input.params.jobId) {
      const job = backgroundJobs.get(input.params.jobId);
      if (!job) {
        return yield* new DeviceToolUnavailableError({
          reason: `Background shell job '${input.params.jobId}' was not found or already cleaned up.`,
        });
      }
      const jobAction = input.params.jobAction ?? "logs";
      if (jobAction === "stop") {
        yield* Effect.sync(() => {
          try {
            job.child.kill("SIGTERM");
          } catch {}
        });
        job.running = false;
        backgroundJobs.delete(job.id);
      }
      const maxBytes = input.params.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
      const outCapped = capString(job.stdout, maxBytes);
      const errCapped = capString(job.stderr, maxBytes);
      return {
        device: input.device,
        ok: job.running || job.exitCode === 0,
        exitCode: job.exitCode ?? 0,
        usedRoot: job.usedRoot,
        stdout: outCapped.text,
        stderr: errCapped.text,
        truncated: outCapped.truncated || errCapped.truncated,
        timedOut: false,
        jobId: job.id,
        running: job.running,
      };
    }

    const command = input.params.command;
    if (!command) {
      return yield* new DeviceToolUnavailableError({
        reason: "device_shell requires `command` (or an existing `jobId` with `jobAction`).",
      });
    }

    const timeoutMs = input.params.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;
    const maxOutputBytes = input.params.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const preferRoot =
      input.params.root ??
      (input.device.hostId === LOCAL_DEVICE_HOST_ID &&
        input.device.platform === "android" &&
        input.device.supportsRoot !== false);

    if (input.params.background && input.device.hostId === LOCAL_DEVICE_HOST_ID) {
      if (backgroundJobs.size >= MAX_BG_JOBS) {
        const oldest = backgroundJobs.values().next().value;
        if (oldest) {
          yield* Effect.sync(() => {
            try {
              oldest.child.kill("SIGTERM");
            } catch {}
          });
          backgroundJobs.delete(oldest.id);
        }
      }
      const id = `devjob_${NodeCrypto.randomBytes(6).toString("hex")}`;
      const spawnCmd = input.device.platform === "android" ? "adb" : "xcrun";
      const spawnArgs =
        input.device.platform === "android"
          ? [
              "-s",
              input.device.id,
              "shell",
              ...(preferRoot ? ["su", "0", "sh", "-c", androidShellWord(command)] : [command]),
            ]
          : ["simctl", "spawn", input.device.id, "/bin/sh", "-c", command];
      const child = NodeChildProcess.spawn(spawnCmd, spawnArgs, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const job: BackgroundJob = {
        id,
        hostId: input.device.hostId,
        deviceId: input.device.id,
        usedRoot: preferRoot && input.device.platform === "android",
        child,
        stdout: "",
        stderr: "",
        running: true,
        exitCode: null,
      };
      child.stdout?.on("data", (chunk: Buffer) => {
        job.stdout = (job.stdout + chunk.toString("utf8")).slice(-MAX_BG_BUFFER_BYTES);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        job.stderr = (job.stderr + chunk.toString("utf8")).slice(-MAX_BG_BUFFER_BYTES);
      });
      child.on("close", (code) => {
        job.running = false;
        job.exitCode = code ?? 0;
      });
      child.on("error", (err) => {
        job.running = false;
        job.exitCode = 1;
        job.stderr += err.message;
      });
      backgroundJobs.set(id, job);
      return {
        device: input.device,
        ok: true,
        exitCode: 0,
        usedRoot: job.usedRoot,
        stdout: "",
        stderr: "",
        truncated: false,
        timedOut: false,
        jobId: id,
        running: true,
      };
    }

    if (input.device.platform === "ios") {
      const res = yield* input.ready.run(
        "xcrun",
        ["simctl", "spawn", input.device.id, "/bin/sh", "-c", command],
        { timeoutMs, maxOutputBytes },
      );
      const outCapped = capString(res.stdout, maxOutputBytes);
      const errCapped = capString(res.stderr, maxOutputBytes);
      return {
        device: input.device,
        ok: res.code === 0,
        exitCode: res.code,
        usedRoot: false,
        stdout: outCapped.text,
        stderr: errCapped.text,
        truncated: outCapped.truncated || errCapped.truncated,
        timedOut: res.code === 124,
      };
    }

    const res = yield* runAndroidShellCommand(input.ready, input.device.id, command, {
      preferRoot,
      timeoutMs,
      maxOutputBytes,
    });
    return {
      device: input.device,
      ok: res.code === 0,
      exitCode: res.code,
      ...(res.uid !== undefined ? { uid: res.uid } : {}),
      usedRoot: res.usedRoot,
      stdout: res.stdout,
      stderr: res.stderr,
      truncated: res.truncated,
      timedOut: res.timedOut,
    };
  },
);

async function resolveApkPath(apkPathOrUrl: string): Promise<{
  readonly localPath: string;
  readonly cleanup: () => Promise<void>;
}> {
  if (/^https?:\/\//iu.test(apkPathOrUrl)) {
    const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "prismux-apk-"));
    const targetPath = NodePath.join(tmpDir, "package.apk");
    // @effect-diagnostics-next-line globalFetch:off -- APK download runs in a Promise helper outside the Effect runtime.
    const response = await fetch(apkPathOrUrl, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) {
      await NodeFSP.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      throw new Error(`Failed to download package from URL (HTTP ${response.status}).`);
    }
    const buf = Buffer.from(await response.arrayBuffer());
    await NodeFSP.writeFile(targetPath, buf);
    return {
      localPath: targetPath,
      cleanup: () => NodeFSP.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined),
    };
  }
  return { localPath: apkPathOrUrl, cleanup: async () => undefined };
}

export const executeDeviceApp = Effect.fn("DeviceFullControl.executeDeviceApp")(function* (input: {
  readonly ready: DeviceHostReady;
  readonly device: DeviceSummary;
  readonly params: DeviceToolAppInput;
  readonly allowRemotePrivileged: boolean;
}): Effect.fn.Return<DeviceToolAppResult, DeviceToolUnavailableError | DeviceOperationError> {
  yield* assertPrivilegedControlAllowed({
    hostId: input.device.hostId,
    allowRemotePrivileged: input.allowRemotePrivileged,
    operation: `device_app:${input.params.action}`,
  });

  const { ready, device, params } = input;
  const isAndroid = device.platform === "android";

  switch (params.action) {
    case "install": {
      if (!params.apkPathOrUrl) {
        return yield* new DeviceToolUnavailableError({
          reason: "action='install' requires `apkPathOrUrl` (local path or http/https URL).",
        });
      }
      const resolved = yield* Effect.tryPromise({
        try: () => resolveApkPath(params.apkPathOrUrl!),
        catch: (cause) =>
          new DeviceOperationError({ operation: "install app", reason: "request_failed", cause }),
      });
      return yield* Effect.gen(function* () {
        const res = isAndroid
          ? yield* ready.run(
              "adb",
              [
                "-s",
                device.id,
                "install",
                ...(params.reinstall !== false ? ["-r"] : []),
                ...(params.grantPermissions !== false ? ["-g"] : []),
                resolved.localPath,
              ],
              { timeoutMs: 120_000 },
            )
          : yield* ready.run("xcrun", ["simctl", "install", device.id, resolved.localPath], {
              timeoutMs: 120_000,
            });
        const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary:
            res.code === 0
              ? `Installed package from ${params.apkPathOrUrl}`
              : `Failed to install package (exit ${res.code})`,
          ...(output ? { output } : {}),
        };
      }).pipe(Effect.ensuring(Effect.promise(resolved.cleanup)));
    }
    case "uninstall": {
      if (!params.appId) {
        return yield* new DeviceToolUnavailableError({
          reason: "action='uninstall' requires `appId`.",
        });
      }
      const res = isAndroid
        ? yield* ready.run("adb", ["-s", device.id, "uninstall", params.appId], {
            timeoutMs: 30_000,
          })
        : yield* ready.run("xcrun", ["simctl", "uninstall", device.id, params.appId], {
            timeoutMs: 30_000,
          });
      const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      return {
        device,
        action: params.action,
        ok: res.code === 0,
        summary:
          res.code === 0 ? `Uninstalled ${params.appId}` : `Failed to uninstall ${params.appId}`,
        ...(output ? { output } : {}),
      };
    }
    case "clear_data": {
      if (!params.appId) {
        return yield* new DeviceToolUnavailableError({
          reason: "action='clear_data' requires `appId`.",
        });
      }
      if (!isAndroid) {
        return yield* new DeviceToolUnavailableError({
          reason: "action='clear_data' is currently supported on Android devices only.",
        });
      }
      const res = yield* ready.run(
        "adb",
        ["-s", device.id, "shell", "pm", "clear", androidShellWord(params.appId)],
        { timeoutMs: 15_000 },
      );
      const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      return {
        device,
        action: params.action,
        ok: res.code === 0,
        summary:
          res.code === 0
            ? `Cleared data for ${params.appId}`
            : `Failed to clear data for ${params.appId}`,
        ...(output ? { output } : {}),
      };
    }
    case "start": {
      if (!params.appId) {
        return yield* new DeviceToolUnavailableError({
          reason: "action='start' requires `appId`.",
        });
      }
      if (isAndroid && params.activity) {
        const res = yield* ready.run(
          "adb",
          [
            "-s",
            device.id,
            "shell",
            "am",
            "start",
            "-n",
            androidShellWord(`${params.appId}/${params.activity}`),
          ],
          { timeoutMs: 15_000 },
        );
        const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `Started ${params.appId}/${params.activity}`,
          ...(output ? { output } : {}),
        };
      }
      const res = isAndroid
        ? yield* ready.run(
            "adb",
            [
              "-s",
              device.id,
              "shell",
              "monkey",
              "-p",
              androidShellWord(params.appId),
              "-c",
              "android.intent.category.LAUNCHER",
              "1",
            ],
            { timeoutMs: 15_000 },
          )
        : yield* ready.run("xcrun", ["simctl", "launch", device.id, params.appId], {
            timeoutMs: 15_000,
          });
      const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      return {
        device,
        action: params.action,
        ok: res.code === 0,
        summary: `Started ${params.appId}`,
        ...(output ? { output } : {}),
      };
    }
    case "stop": {
      if (!params.appId) {
        return yield* new DeviceToolUnavailableError({ reason: "action='stop' requires `appId`." });
      }
      const res = isAndroid
        ? yield* ready.run(
            "adb",
            ["-s", device.id, "shell", "am", "force-stop", androidShellWord(params.appId)],
            { timeoutMs: 15_000 },
          )
        : yield* ready.run("xcrun", ["simctl", "terminate", device.id, params.appId], {
            timeoutMs: 15_000,
          });
      return {
        device,
        action: params.action,
        ok: res.code === 0,
        summary: `Stopped ${params.appId}`,
      };
    }
    case "list": {
      if (!isAndroid) {
        const res = yield* ready.run("xcrun", ["simctl", "listapps", device.id], {
          timeoutMs: 15_000,
        });
        const output = res.stdout.slice(0, 24_000);
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: "Listed iOS apps",
          output,
        };
      }
      const args = [
        "-s",
        device.id,
        "shell",
        "pm",
        "list",
        "packages",
        ...(params.thirdPartyOnly ? ["-3"] : []),
      ];
      const res = yield* ready.run("adb", args, { timeoutMs: 15_000 });
      const packages = res.stdout
        .split(/\r?\n/u)
        .map((line) => line.replace(/^package:/u, "").trim())
        .filter(Boolean)
        .sort();
      return {
        device,
        action: params.action,
        ok: res.code === 0,
        summary: `Found ${packages.length} packages`,
        packages,
      };
    }
    case "info":
    case "permissions": {
      if (!params.appId) {
        return yield* new DeviceToolUnavailableError({
          reason: `action='${params.action}' requires \`appId\`.`,
        });
      }
      if (!isAndroid) {
        const res = yield* ready.run(
          "xcrun",
          ["simctl", "get_app_container", device.id, params.appId],
          {
            timeoutMs: 10_000,
          },
        );
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `Inspected ${params.appId}`,
          output: [res.stdout, res.stderr].filter(Boolean).join("\n").trim(),
        };
      }
      const res = yield* ready.run(
        "adb",
        ["-s", device.id, "shell", "dumpsys", "package", androidShellWord(params.appId)],
        { timeoutMs: 15_000, maxOutputBytes: 128_000 },
      );
      if (params.action === "permissions") {
        const perms = [
          ...new Set(
            res.stdout
              .split(/\r?\n/u)
              .map((line) => line.trim())
              .filter((line) =>
                /^(?:android\.permission\.|com\.|[a-z0-9_.]+\.permission\.)/iu.test(line),
              )
              .slice(0, 200),
          ),
        ];
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `Read ${perms.length} permission entries for ${params.appId}`,
          permissions: perms,
        };
      }
      return {
        device,
        action: params.action,
        ok: res.code === 0,
        summary: `Inspected package ${params.appId}`,
        output: res.stdout.slice(0, 24_000),
      };
    }
    case "list_data": {
      if (!params.appId) {
        return yield* new DeviceToolUnavailableError({
          reason: "action='list_data' requires `appId`.",
        });
      }
      if (!isAndroid) {
        const res = yield* ready.run(
          "xcrun",
          ["simctl", "get_app_container", device.id, params.appId, "data"],
          { timeoutMs: 10_000 },
        );
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `Located iOS data container for ${params.appId}`,
          output: res.stdout.trim(),
        };
      }
      const sub = (params.subpath ?? "").replace(/^\/+/u, "");
      if (sub.includes("..")) {
        return yield* new DeviceToolUnavailableError({
          reason: "subpath must not contain '..'.",
        });
      }
      const targetDir = sub ? `/data/data/${params.appId}/${sub}` : `/data/data/${params.appId}`;
      const res = yield* runAndroidShellCommand(
        ready,
        device.id,
        `ls -la ${androidShellWord(targetDir)}`,
        {
          preferRoot: true,
          timeoutMs: 10_000,
          maxOutputBytes: 32_768,
        },
      );
      const entries = res.stdout
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean);
      return {
        device,
        action: params.action,
        ok: res.code === 0,
        summary:
          res.code === 0
            ? `Listed ${entries.length} entries in ${targetDir}`
            : `Failed to list ${targetDir} (${res.stderr.trim() || `exit ${res.code}`})`,
        entries,
      };
    }
  }
});

export const executeDeviceFile = Effect.fn("DeviceFullControl.executeDeviceFile")(
  function* (input: {
    readonly ready: DeviceHostReady;
    readonly device: DeviceSummary;
    readonly params: DeviceToolFileInput;
    readonly allowRemotePrivileged: boolean;
  }): Effect.fn.Return<DeviceToolFileResult, DeviceToolUnavailableError | DeviceOperationError> {
    yield* assertPrivilegedControlAllowed({
      hostId: input.device.hostId,
      allowRemotePrivileged: input.allowRemotePrivileged,
      operation: `device_file:${input.params.action}`,
    });

    const { ready, device, params } = input;
    if (device.platform !== "android") {
      return yield* new DeviceToolUnavailableError({
        reason:
          "device_file currently targets Android devices; use device_app(list_data) for iOS Simulator data container paths.",
      });
    }
    const preferRoot =
      params.root ?? (device.hostId === LOCAL_DEVICE_HOST_ID && device.supportsRoot !== false);
    const protectedPath =
      params.devicePath.startsWith("/data/data/") || params.devicePath.startsWith("/system/");

    switch (params.action) {
      case "push": {
        if (!params.localPath) {
          return yield* new DeviceToolUnavailableError({
            reason: "action='push' requires `localPath`.",
          });
        }
        if (protectedPath && preferRoot) {
          const stage = `/data/local/tmp/prismux-push-${NodeCrypto.randomBytes(6).toString("hex")}`;
          const pushRes = yield* ready.run(
            "adb",
            ["-s", device.id, "push", params.localPath, stage],
            {
              timeoutMs: 60_000,
            },
          );
          if (pushRes.code !== 0) {
            return {
              device,
              action: "push",
              ok: false,
              summary: `Failed to stage file: ${pushRes.stderr || pushRes.stdout}`,
            };
          }
          const moveRes = yield* runAndroidShellCommand(
            ready,
            device.id,
            `cp ${androidShellWord(stage)} ${androidShellWord(params.devicePath)} && rm -f ${androidShellWord(stage)}`,
            { preferRoot: true, timeoutMs: 15_000, maxOutputBytes: 16_384 },
          );
          return {
            device,
            action: "push",
            ok: moveRes.code === 0,
            summary:
              moveRes.code === 0
                ? `Pushed ${params.localPath} -> ${params.devicePath} (root)`
                : `Failed moving staged file to ${params.devicePath}: ${moveRes.stderr}`,
          };
        }
        const res = yield* ready.run(
          "adb",
          ["-s", device.id, "push", params.localPath, params.devicePath],
          {
            timeoutMs: 60_000,
          },
        );
        return {
          device,
          action: "push",
          ok: res.code === 0,
          summary:
            res.code === 0
              ? `Pushed ${params.localPath} -> ${params.devicePath}`
              : `Failed to push file: ${res.stderr || res.stdout}`,
        };
      }
      case "pull": {
        if (!params.localPath) {
          return yield* new DeviceToolUnavailableError({
            reason: "action='pull' requires `localPath`.",
          });
        }
        if (protectedPath && preferRoot) {
          const stage = `/data/local/tmp/prismux-pull-${NodeCrypto.randomBytes(6).toString("hex")}`;
          const stageRes = yield* runAndroidShellCommand(
            ready,
            device.id,
            `cp ${androidShellWord(params.devicePath)} ${androidShellWord(stage)} && chmod 644 ${androidShellWord(stage)}`,
            { preferRoot: true, timeoutMs: 15_000, maxOutputBytes: 16_384 },
          );
          if (stageRes.code !== 0) {
            return {
              device,
              action: "pull",
              ok: false,
              summary: `Failed staging protected file: ${stageRes.stderr}`,
            };
          }
          const pullRes = yield* ready
            .run("adb", ["-s", device.id, "pull", stage, params.localPath], { timeoutMs: 60_000 })
            .pipe(
              Effect.ensuring(
                ready
                  .run("adb", ["-s", device.id, "shell", "rm", "-f", stage], { timeoutMs: 5_000 })
                  .pipe(Effect.ignore),
              ),
            );
          return {
            device,
            action: "pull",
            ok: pullRes.code === 0,
            localPath: params.localPath,
            summary:
              pullRes.code === 0
                ? `Pulled ${params.devicePath} -> ${params.localPath} (root)`
                : `Failed to pull staged file: ${pullRes.stderr || pullRes.stdout}`,
          };
        }
        const res = yield* ready.run(
          "adb",
          ["-s", device.id, "pull", params.devicePath, params.localPath],
          {
            timeoutMs: 60_000,
          },
        );
        return {
          device,
          action: "pull",
          ok: res.code === 0,
          localPath: params.localPath,
          summary:
            res.code === 0
              ? `Pulled ${params.devicePath} -> ${params.localPath}`
              : `Failed to pull file: ${res.stderr || res.stdout}`,
        };
      }
      case "ls": {
        const res = yield* runAndroidShellCommand(
          ready,
          device.id,
          `ls -la ${androidShellWord(params.devicePath)}`,
          { preferRoot, timeoutMs: 10_000, maxOutputBytes: 65_536 },
        );
        const entries = res.stdout
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean);
        return {
          device,
          action: "ls",
          ok: res.code === 0,
          summary: res.code === 0 ? `Listed ${entries.length} entries` : `ls failed: ${res.stderr}`,
          entries,
        };
      }
      case "read": {
        const maxBytes = params.maxBytes ?? 32_768;
        const res = yield* runAndroidShellCommand(
          ready,
          device.id,
          `head -c ${maxBytes} ${androidShellWord(params.devicePath)}`,
          { preferRoot, timeoutMs: 10_000, maxOutputBytes: maxBytes + 1024 },
        );
        return {
          device,
          action: "read",
          ok: res.code === 0,
          summary: res.code === 0 ? `Read ${params.devicePath}` : `read failed: ${res.stderr}`,
          content: res.stdout,
          truncated: res.truncated || Buffer.byteLength(res.stdout, "utf8") >= maxBytes,
        };
      }
      case "rm": {
        const res = yield* runAndroidShellCommand(
          ready,
          device.id,
          `rm -rf ${androidShellWord(params.devicePath)}`,
          { preferRoot, timeoutMs: 10_000, maxOutputBytes: 16_384 },
        );
        return {
          device,
          action: "rm",
          ok: res.code === 0,
          summary: res.code === 0 ? `Removed ${params.devicePath}` : `rm failed: ${res.stderr}`,
        };
      }
    }
  },
);

export const executeDeviceSystem = Effect.fn("DeviceFullControl.executeDeviceSystem")(
  function* (input: {
    readonly ready: DeviceHostReady;
    readonly device: DeviceSummary;
    readonly params: DeviceToolSystemInput;
    readonly allowRemotePrivileged: boolean;
  }): Effect.fn.Return<DeviceToolSystemResult, DeviceToolUnavailableError | DeviceOperationError> {
    yield* assertPrivilegedControlAllowed({
      hostId: input.device.hostId,
      allowRemotePrivileged: input.allowRemotePrivileged,
      operation: `device_system:${input.params.action}`,
    });

    const { ready, device, params } = input;
    const isAndroid = device.platform === "android";

    switch (params.action) {
      case "settings_get": {
        if (!isAndroid || !params.namespace || !params.key) {
          return yield* new DeviceToolUnavailableError({
            reason: "settings_get requires Android device with `namespace` and `key`.",
          });
        }
        const res = yield* ready.run(
          "adb",
          [
            "-s",
            device.id,
            "shell",
            "settings",
            "get",
            params.namespace,
            androidShellWord(params.key),
          ],
          { timeoutMs: 10_000 },
        );
        const val = res.stdout.trim();
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `${params.namespace}.${params.key} = ${val}`,
          value: val === "null" ? null : val,
        };
      }
      case "settings_put": {
        if (!isAndroid || !params.namespace || !params.key || params.value === undefined) {
          return yield* new DeviceToolUnavailableError({
            reason: "settings_put requires Android device with `namespace`, `key`, and `value`.",
          });
        }
        const res = yield* ready.run(
          "adb",
          [
            "-s",
            device.id,
            "shell",
            "settings",
            "put",
            params.namespace,
            androidShellWord(params.key),
            androidShellWord(params.value),
          ],
          { timeoutMs: 10_000 },
        );
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `Set ${params.namespace}.${params.key} = ${params.value}`,
        };
      }
      case "ime_list": {
        if (!isAndroid) {
          return yield* new DeviceToolUnavailableError({ reason: "ime_list is Android-only." });
        }
        const res = yield* ready.run("adb", ["-s", device.id, "shell", "ime", "list", "-s"], {
          timeoutMs: 10_000,
        });
        const items = res.stdout
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean);
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `Found ${items.length} IMEs`,
          items,
        };
      }
      case "ime_set": {
        if (!params.imeId) {
          return yield* new DeviceToolUnavailableError({ reason: "ime_set requires `imeId`." });
        }
        yield* runDeviceAction(ready, device.platform, {
          hostId: device.hostId,
          deviceId: device.id,
          type: "setIme",
          imeId: params.imeId,
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "DeviceOperationError"
              ? cause
              : new DeviceToolUnavailableError({ reason: cause.message, cause }),
          ),
        );
        return { device, action: params.action, ok: true, summary: `Set IME to ${params.imeId}` };
      }
      case "ime_restore": {
        if (!isAndroid) {
          return yield* new DeviceToolUnavailableError({ reason: "ime_restore is Android-only." });
        }
        const restored = yield* restoreAndroidUserIme(ready.run, device.id);
        return {
          device,
          action: params.action,
          ok: restored !== null,
          summary: restored
            ? `Restored IME to ${restored}`
            : "No non-helper IME available to restore",
          value: restored,
        };
      }
      case "input_text": {
        if (params.text === undefined) {
          return yield* new DeviceToolUnavailableError({ reason: "input_text requires `text`." });
        }
        yield* runDeviceAction(ready, device.platform, {
          hostId: device.hostId,
          deviceId: device.id,
          type: "inputText",
          text: params.text,
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "DeviceOperationError"
              ? cause
              : new DeviceToolUnavailableError({ reason: cause.message, cause }),
          ),
        );
        return {
          device,
          action: params.action,
          ok: true,
          summary: "Injected text without hijacking IME",
        };
      }
      case "input_key": {
        if (!isAndroid || !params.keycode) {
          return yield* new DeviceToolUnavailableError({
            reason: "input_key requires Android device and `keycode` (e.g. KEYCODE_HOME or 66).",
          });
        }
        const res = yield* ready.run(
          "adb",
          ["-s", device.id, "shell", "input", "keyevent", androidShellWord(params.keycode)],
          { timeoutMs: 10_000 },
        );
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `Sent keyevent ${params.keycode}`,
        };
      }
      case "clipboard_get": {
        if (!isAndroid) {
          const res = yield* ready.run("xcrun", ["simctl", "pbpaste", device.id], {
            timeoutMs: 10_000,
          });
          return {
            device,
            action: params.action,
            ok: res.code === 0,
            summary: res.code === 0 ? "Read device clipboard" : `pbpaste failed: ${res.stderr}`,
            value: res.stdout,
          };
        }
        const grpcEndpoint = yield* resolveLocalEmulatorGrpcEndpoint(ready, device);
        if (grpcEndpoint) {
          const grpcText = yield* Effect.tryPromise({
            try: () => getAndroidEmulatorClipboardViaGrpc(grpcEndpoint),
            catch: (cause) =>
              new DeviceToolUnavailableError({
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
          }).pipe(Effect.option);
          if (Option.isSome(grpcText)) {
            return {
              device,
              action: params.action,
              ok: true,
              summary: "Read device clipboard (emulator gRPC)",
              value: grpcText.value,
            };
          }
        }
        const res = yield* ready.run(
          "adb",
          ["-s", device.id, "shell", "cmd", "clipboard", "get", "text"],
          { timeoutMs: 10_000 },
        );
        if (isAndroidShellClipboardUnsupported(res.stdout, res.stderr)) {
          return {
            device,
            action: params.action,
            ok: false,
            summary:
              "Android shell `cmd clipboard` is unavailable on this build and emulator gRPC clipboard was unreachable.",
          };
        }
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary:
            res.code === 0
              ? "Read device clipboard"
              : `clipboard_get failed: ${res.stderr.trim() || res.stdout.trim()}`,
          value: parseAndroidShellClipboardText(res.stdout),
        };
      }
      case "clipboard_set": {
        if (params.text === undefined) {
          return yield* new DeviceToolUnavailableError({
            reason: "clipboard_set requires `text`.",
          });
        }
        if (!isAndroid) {
          const res = yield* ready.run("xcrun", ["simctl", "pbcopy", device.id], {
            stdin: params.text,
            timeoutMs: 10_000,
          });
          return {
            device,
            action: params.action,
            ok: res.code === 0,
            summary: res.code === 0 ? "Updated device clipboard" : `pbcopy failed: ${res.stderr}`,
          };
        }
        const grpcEndpoint = yield* resolveLocalEmulatorGrpcEndpoint(ready, device);
        if (grpcEndpoint) {
          const grpcOk = yield* Effect.tryPromise({
            try: () => setAndroidEmulatorClipboardViaGrpc(grpcEndpoint, params.text!),
            catch: (cause) =>
              new DeviceToolUnavailableError({
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
          }).pipe(
            Effect.as(true),
            Effect.catchCause(() => Effect.succeed(false)),
          );
          if (grpcOk) {
            return {
              device,
              action: params.action,
              ok: true,
              summary: "Updated device clipboard (emulator gRPC)",
            };
          }
        }
        const res = yield* ready.run(
          "adb",
          [
            "-s",
            device.id,
            "shell",
            "cmd",
            "clipboard",
            "set",
            "text",
            androidShellWord(params.text),
          ],
          { timeoutMs: 10_000 },
        );
        if (isAndroidShellClipboardUnsupported(res.stdout, res.stderr)) {
          return {
            device,
            action: params.action,
            ok: false,
            summary:
              "Android shell `cmd clipboard` is unavailable on this build and emulator gRPC clipboard was unreachable.",
          };
        }
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary:
            res.code === 0
              ? "Updated device clipboard"
              : `clipboard_set failed: ${res.stderr.trim() || res.stdout.trim()}`,
        };
      }
      case "permission_grant":
      case "permission_revoke": {
        if (!isAndroid || !params.appId || !params.permission) {
          return yield* new DeviceToolUnavailableError({
            reason: `${params.action} requires Android device with \`appId\` and \`permission\`.`,
          });
        }
        const verb = params.action === "permission_grant" ? "grant" : "revoke";
        const res = yield* ready.run(
          "adb",
          [
            "-s",
            device.id,
            "shell",
            "pm",
            verb,
            androidShellWord(params.appId),
            androidShellWord(params.permission),
          ],
          { timeoutMs: 10_000 },
        );
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `${verb} ${params.permission} for ${params.appId}`,
          output: [res.stdout, res.stderr].filter(Boolean).join("\n").trim(),
        };
      }
      case "appops": {
        if (!isAndroid || !params.appId || !params.appopsOp || !params.appopsMode) {
          return yield* new DeviceToolUnavailableError({
            reason: "appops requires Android device with `appId`, `appopsOp`, and `appopsMode`.",
          });
        }
        const res = yield* ready.run(
          "adb",
          [
            "-s",
            device.id,
            "shell",
            "cmd",
            "appops",
            "set",
            androidShellWord(params.appId),
            androidShellWord(params.appopsOp),
            params.appopsMode,
          ],
          { timeoutMs: 10_000 },
        );
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `appops set ${params.appId} ${params.appopsOp} ${params.appopsMode}`,
        };
      }
      case "proxy_set": {
        yield* runDeviceAction(ready, device.platform, {
          hostId: device.hostId,
          deviceId: device.id,
          type: "setProxy",
          proxy: params.proxy ?? null,
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "DeviceOperationError"
              ? cause
              : new DeviceToolUnavailableError({ reason: cause.message, cause }),
          ),
        );
        return {
          device,
          action: params.action,
          ok: true,
          summary: params.proxy ? `Set proxy to ${params.proxy}` : "Cleared HTTP proxy",
        };
      }
      case "proxy_sync": {
        yield* runDeviceAction(ready, device.platform, {
          hostId: device.hostId,
          deviceId: device.id,
          type: "syncHostProxy",
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "DeviceOperationError"
              ? cause
              : new DeviceToolUnavailableError({ reason: cause.message, cause }),
          ),
        );
        const detail = yield* readDeviceDetail(ready, device.platform, device.id);
        return {
          device,
          action: params.action,
          ok: true,
          summary: detail.settings.networkDiagnostics?.httpProxy
            ? `Synced host proxy (${detail.settings.networkDiagnostics.httpProxy})`
            : "No active host proxy detected; cleared emulator proxy",
          ...(detail.settings.networkDiagnostics
            ? { network: detail.settings.networkDiagnostics }
            : {}),
        };
      }
      case "port_reverse": {
        if (params.devicePort === undefined) {
          return yield* new DeviceToolUnavailableError({
            reason: "port_reverse requires `devicePort`.",
          });
        }
        yield* runDeviceAction(ready, device.platform, {
          hostId: device.hostId,
          deviceId: device.id,
          type: "reversePort",
          devicePort: params.devicePort,
          ...(params.hostPort !== undefined ? { hostPort: params.hostPort } : {}),
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "DeviceOperationError"
              ? cause
              : new DeviceToolUnavailableError({ reason: cause.message, cause }),
          ),
        );
        return {
          device,
          action: params.action,
          ok: true,
          summary: `Forwarded emulator localhost:${params.devicePort} -> host:${params.hostPort ?? params.devicePort}`,
        };
      }
      case "port_reverse_remove": {
        if (params.devicePort === undefined) {
          return yield* new DeviceToolUnavailableError({
            reason: "port_reverse_remove requires `devicePort`.",
          });
        }
        yield* runDeviceAction(ready, device.platform, {
          hostId: device.hostId,
          deviceId: device.id,
          type: "removeReversePort",
          devicePort: params.devicePort,
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "DeviceOperationError"
              ? cause
              : new DeviceToolUnavailableError({ reason: cause.message, cause }),
          ),
        );
        return {
          device,
          action: params.action,
          ok: true,
          summary: `Removed port reverse tcp:${params.devicePort}`,
        };
      }
      case "locale_set": {
        if (!params.locale) {
          return yield* new DeviceToolUnavailableError({ reason: "locale_set requires `locale`." });
        }
        const normalized = normalizeDeviceLocale(params.locale);
        yield* runDeviceAction(ready, device.platform, {
          hostId: device.hostId,
          deviceId: device.id,
          type: "setLocale",
          locale: normalized.bcp47,
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "DeviceOperationError"
              ? cause
              : new DeviceToolUnavailableError({ reason: cause.message, cause }),
          ),
        );
        return {
          device,
          action: params.action,
          ok: true,
          summary: `Set device locale to ${normalized.bcp47}`,
          value: normalized.bcp47,
        };
      }
      case "network_diagnostics": {
        const detail = yield* readDeviceDetail(ready, device.platform, device.id);
        return {
          device,
          action: params.action,
          ok: true,
          summary: `Active network: ${detail.settings.networkDiagnostics?.activeNetwork ?? "unknown"}`,
          ...(detail.settings.networkDiagnostics
            ? { network: detail.settings.networkDiagnostics }
            : {}),
        };
      }
      case "broadcast": {
        if (!isAndroid || !params.broadcastAction) {
          return yield* new DeviceToolUnavailableError({
            reason: "broadcast requires Android device and `broadcastAction`.",
          });
        }
        const extraArgs: Array<string> = [];
        for (const [key, value] of Object.entries(params.broadcastExtras ?? {})) {
          extraArgs.push("--es", androidShellWord(key), androidShellWord(value));
        }
        const res = yield* ready.run(
          "adb",
          [
            "-s",
            device.id,
            "shell",
            "am",
            "broadcast",
            "-a",
            androidShellWord(params.broadcastAction),
            ...extraArgs,
          ],
          { timeoutMs: 15_000 },
        );
        return {
          device,
          action: params.action,
          ok: res.code === 0,
          summary: `Broadcast ${params.broadcastAction}`,
          output: [res.stdout, res.stderr].filter(Boolean).join("\n").trim(),
        };
      }
    }
  },
);

export function resolveDevicePlatformCapability(device: DeviceSummary): {
  readonly supportsRoot: boolean;
  readonly hasPlayStore: boolean;
} {
  return {
    supportsRoot:
      device.supportsRoot ??
      (device.hostId === LOCAL_DEVICE_HOST_ID &&
        device.platform === "android" &&
        !device.physical &&
        device.hasPlayStore !== true),
    hasPlayStore: device.hasPlayStore ?? false,
  };
}
