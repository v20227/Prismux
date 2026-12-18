// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DeviceHostId,
  DeviceId,
  type DeviceSummary,
  LOCAL_DEVICE_HOST_ID,
  ThreadId,
} from "@prismux/core-contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import { appendDeviceAuditLog, deviceAuditLogPath } from "./DeviceAuditLog.ts";
import {
  assertPrivilegedControlAllowed,
  executeDeviceApp,
  executeDeviceFile,
  executeDeviceShell,
  executeDeviceSystem,
} from "./DeviceFullControl.ts";
import type { DeviceHostReady } from "./DeviceHost.ts";

const localAndroid: DeviceSummary = {
  hostId: LOCAL_DEVICE_HOST_ID,
  id: DeviceId.make("emulator-5554"),
  platform: "android",
  name: "prismux_pixel",
  version: "Android 15",
  booted: true,
  physical: false,
  isDefault: true,
  supportsRoot: true,
  hasPlayStore: false,
};

const remoteAndroid: DeviceSummary = {
  ...localAndroid,
  hostId: DeviceHostId.make("ssh-mac-mini"),
};

function makeReady(
  handler: (
    command: string,
    args: ReadonlyArray<string>,
  ) => { readonly code: number; readonly stdout: string; readonly stderr: string },
): DeviceHostReady {
  const unused = Effect.die("unused");
  return {
    nodePath: process.execPath,
    hub: { origin: "http://127.0.0.1:0" },
    devices: {
      list: unused,
      boot: () => unused,
      attach: () => unused,
      shutdown: () => unused,
      screenshot: () => unused,
    },
    helpers: { serveSimAxSettings: null, serveSimCli: null },
    run: (command, args) => Effect.sync(() => handler(command, args)),
  };
}

describe("DeviceFullControl", () => {
  it.effect("allows local root execution by default and blocks remote hosts without opt-in", () =>
    Effect.gen(function* () {
      yield* assertPrivilegedControlAllowed({
        hostId: LOCAL_DEVICE_HOST_ID,
        allowRemotePrivileged: false,
        operation: "device_shell",
      });

      const blocked = yield* assertPrivilegedControlAllowed({
        hostId: remoteAndroid.hostId,
        allowRemotePrivileged: false,
        operation: "device_shell",
      }).pipe(Effect.flip);
      expect(blocked._tag).toBe("DeviceToolUnavailableError");
      expect(blocked.reason).toContain("disabled by default");

      yield* assertPrivilegedControlAllowed({
        hostId: remoteAndroid.hostId,
        allowRemotePrivileged: true,
        operation: "device_shell",
      });
    }),
  );

  it.effect("runs local Android shell commands as uid 0 via adb root", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      let rooted = false;
      const ready = makeReady((command, args) => {
        const line = `${command} ${args.join(" ")}`;
        calls.push(line);
        if (args.includes("root")) {
          rooted = true;
          return { code: 0, stdout: "restarting adbd as root\n", stderr: "" };
        }
        if (args.includes("wait-for-device")) {
          return { code: 0, stdout: "", stderr: "" };
        }
        if (args.at(-2) === "id" && args.at(-1) === "-u") {
          return { code: 0, stdout: rooted ? "0\n" : "2000\n", stderr: "" };
        }
        if (args.at(-1) === "id") {
          return { code: 0, stdout: "uid=0(root) gid=0(root)\n", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      });

      const res = yield* executeDeviceShell({
        ready,
        device: localAndroid,
        params: { command: "id" },
        allowRemotePrivileged: false,
      });
      expect(res.ok).toBe(true);
      expect(res.usedRoot).toBe(true);
      expect(res.uid).toBe(0);
      expect(res.stdout).toContain("uid=0(root)");
      expect(calls.some((line) => line.includes("adb -s emulator-5554 root"))).toBe(true);
    }),
  );

  it.effect("manages apps, protected /data/data files, and system settings cleanly", () =>
    Effect.gen(function* () {
      const commands: Array<string> = [];
      const ready = makeReady((command, args) => {
        commands.push(`${command} ${args.join(" ")}`);
        if (args.includes("id") && args.includes("-u")) {
          return { code: 0, stdout: "0\n", stderr: "" };
        }
        if (args.includes("packages")) {
          return {
            code: 0,
            stdout: "package:com.example.demo\npackage:com.android.settings\n",
            stderr: "",
          };
        }
        if (args.includes("settings") && args.includes("get")) {
          return { code: 0, stdout: "10.0.2.2:7890\n", stderr: "" };
        }
        return { code: 0, stdout: "total 4\ndrwxrwx--x shared_prefs\n", stderr: "" };
      });

      const listed = yield* executeDeviceApp({
        ready,
        device: localAndroid,
        params: { action: "list", thirdPartyOnly: true },
        allowRemotePrivileged: false,
      });
      expect(listed.ok).toBe(true);
      expect(listed.packages).toEqual(["com.android.settings", "com.example.demo"]);

      const dataDir = yield* executeDeviceApp({
        ready,
        device: localAndroid,
        params: { action: "list_data", appId: "com.example.demo" },
        allowRemotePrivileged: false,
      });
      expect(dataDir.ok).toBe(true);
      expect(dataDir.entries?.some((line) => line.includes("shared_prefs"))).toBe(true);

      const pulled = yield* executeDeviceFile({
        ready,
        device: localAndroid,
        params: {
          action: "pull",
          devicePath: "/data/data/com.example.demo/shared_prefs/app.xml",
          localPath: "/tmp/app.xml",
        },
        allowRemotePrivileged: false,
      });
      expect(pulled.ok).toBe(true);
      expect(pulled.summary).toContain("(root)");
      expect(
        commands.some((line) => line.includes("adb -s emulator-5554 pull /data/local/tmp/")),
      ).toBe(true);

      const got = yield* executeDeviceSystem({
        ready,
        device: localAndroid,
        params: { action: "settings_get", namespace: "global", key: "http_proxy" },
        allowRemotePrivileged: false,
      });
      expect(got.ok).toBe(true);
      expect(got.value).toBe("10.0.2.2:7890");
    }),
  );

  it.effect("appends structured audit entries to <stateDir>/device/audit.jsonl", () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "prismux-audit-test-")),
      );
      try {
        yield* Effect.promise(() =>
          appendDeviceAuditLog(tmp, {
            timestamp: "2026-12-18T00:00:00.000Z",
            threadId: ThreadId.make("thread-1"),
            hostId: LOCAL_DEVICE_HOST_ID,
            deviceId: localAndroid.id,
            tool: "device_shell",
            action: "exec",
            ok: true,
            root: true,
            durationMs: 0,
            summary: "id",
          }),
        );
        const content = yield* Effect.promise(() =>
          NodeFSP.readFile(deviceAuditLogPath(tmp), "utf8"),
        );
        const parsed = JSON.parse(content.trim()) as { tool: string; root: boolean };
        expect(parsed).toMatchObject({ tool: "device_shell", root: true });
      } finally {
        yield* Effect.promise(() =>
          NodeFSP.rm(tmp, { recursive: true, force: true }).catch(() => undefined),
        );
      }
    }),
  );
});
