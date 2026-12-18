import {
  DeviceBootError,
  type DeviceHostId,
  DeviceOperationError,
  type DevicePlatform,
} from "@prismux/core-contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

import type {
  DeviceHostReady,
  DeviceOpenContext,
  DeviceOperations,
  HostDevice,
} from "./DeviceHost.ts";

const BOOT_TIMEOUT = Duration.minutes(3);
const ANDROID_BOOTANIM_READY_TIMEOUT_MS = 10_000;
const ANDROID_STREAM_PROBE_TIMEOUT_MS = 12_000;
const ANDROID_READY_POLL_MS = 800;
const SCREENSHOT_TIMEOUT = Duration.seconds(20);
// Let the hub's 30 s simctl timeout report its cause first.
const LIST_TIMEOUT_SECONDS = 40;
// expo-device-hub 0.19.1 reports a failed simulator listing only as text; its error ids are hashes.
const SIMULATOR_LIST_FAILED =
  /^\[apple-utils\] (?:Failed to (?:run `xcrun simctl list devices|parse JSON output:|list devices:)|`xcrun simctl list devices --json` did not respond within )/;
// The hub passes numeric display IDs that Xcode 26 rejects; iOS 27 needs them for multiple displays.
// expo-device-hub 0.22.1 returns no Android devices when avdmanager fails, before it runs adb.
const AVDMANAGER_LIST_FAILED = "[android-utils] Failed to run `avdmanager list avd`";
const GETPROP_LINE = /^\[([^\]]+)\]: \[(.*)\]$/;
const runsOnXcode26Runtime = (version: string) => Number(/^iOS (\d+)/.exec(version)?.[1]) <= 26;
const DEFAULT_DISPLAY_SCREENSHOT = `f=$(mktemp -t prismux-screenshot) || exit 1
trap 'rm -f "$f"' 0
xcrun simctl io "$1" screenshot --type=png "$f" >/dev/null && base64 -i "$f"`;

const HubDevice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  platform: Schema.Literals(["ios", "android"]),
  booted: Schema.Boolean,
  physical: Schema.Boolean,
});
const HubDeviceList = Schema.Struct({
  simulators: Schema.Array(HubDevice),
  emulators: Schema.Array(HubDevice),
  errors: Schema.optional(
    Schema.Array(Schema.Struct({ message: Schema.String, error: Schema.optional(Schema.String) })),
  ),
});
const HubActionResult = Schema.Struct({
  ok: Schema.Boolean,
  id: Schema.optional(Schema.String),
  serial: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  errors: Schema.optional(
    Schema.Array(Schema.Struct({ message: Schema.String, error: Schema.optional(Schema.String) })),
  ),
});

// Hub diagnostics can carry a whole stderr dump.
const boundDiagnostics = (text: string) =>
  text.length > 2_000 ? `${text.slice(0, 1_999)}…` : text;

// The hub's `error` is a util.inspect of Node's exec error; the stack and the
// inspected fields follow the first frame, so keep the lines before it.
const errorHead = (error: string) => {
  const lines = error.split(/\r?\n/);
  const firstFrame = lines.findIndex((line) => /^\s+at /.test(line));
  return (firstFrame === -1 ? lines : lines.slice(0, firstFrame))
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
};

const vendorPrefix = (platform: DevicePlatform) =>
  platform === "ios" ? "/vendor/serve-sim" : "/vendor/serve-emu";

/** Device operations for a host that runs expo-device-hub at `origin`. */
export const makeDeviceHubOperations = (options: {
  readonly hostId: DeviceHostId;
  readonly origin: string;
  readonly http: HttpClient.HttpClient;
  readonly run: DeviceHostReady["run"];
  /** Android gates listing AVDs, which the hub does not report until they boot. */
  readonly platformAvailable: (platform: DevicePlatform) => Effect.Effect<boolean>;
  /**
   * Optional platform-native Android emulator launcher (used on Windows so
   * `emulator.exe` / `qemu` / `netsimd` run under `CREATE_NO_WINDOW` with zero console popups).
   */
  readonly bootAndroidEmulator?: (
    device: HostDevice,
    context?: DeviceOpenContext,
  ) => Effect.Effect<string, DeviceOperationError | DeviceBootError>;
  /** Optional cleanup hook invoked after shutting down an Android emulator. */
  readonly afterShutdownAndroidEmulator?: (deviceId: string) => Effect.Effect<void>;
}): DeviceOperations => {
  const { hostId, origin, run } = options;
  const httpClient = options.http.pipe(HttpClient.withScope);

  const fetchJson = Effect.fn("DeviceHubOperations.fetchJson")(function* <A, I>(
    request: HttpClientRequest.HttpClientRequest,
    schema: Schema.Codec<A, I>,
  ) {
    return yield* httpClient
      .execute(request)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.scoped,
      );
  });

  const hubJson = <A, I>(
    request: HttpClientRequest.HttpClientRequest,
    schema: Schema.Codec<A, I>,
    operation: string,
    timeout: Duration.Input = Duration.seconds(15),
  ) =>
    fetchJson(request, schema).pipe(
      Effect.timeout(timeout),
      Effect.mapError(
        (cause) => new DeviceOperationError({ operation, reason: "request_failed", cause }),
      ),
    );

  const postJson = (path: string, body: Record<string, string>, operation: string) =>
    HttpClientRequest.post(`${origin}${path}`).pipe(
      HttpClientRequest.bodyJson(body),
      Effect.mapError(
        (cause) => new DeviceOperationError({ operation, reason: "invalid_payload", cause }),
      ),
    );

  // Booting alone does not attach a serve-sim helper; the grid start does both
  // and is idempotent for a booted simulator.
  const attachIosStream = (udid: string, operation: string) =>
    postJson(`${vendorPrefix("ios")}/grid/api/start`, { udid }, operation).pipe(
      Effect.flatMap((request) => hubJson(request, HubActionResult, "attach stream", BOOT_TIMEOUT)),
    );

  // Mirrors the hub's own adb discovery for when it skips it.
  const listAdbDevices = Effect.gen(function* () {
    const listed = yield* run("adb", ["devices", "-l"]);
    if (listed.code !== 0) return undefined;
    const serials = listed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .flatMap(([serial, state]) => (serial && state === "device" ? [serial] : []));
    return yield* Effect.forEach(serials, (serial) =>
      Effect.gen(function* () {
        const getprop = yield* run("adb", ["-s", serial, "shell", "getprop"]);
        const props = new Map(
          getprop.stdout.split(/\r?\n/).flatMap((line) => {
            const match = GETPROP_LINE.exec(line.trim());
            return match ? [[match[1]!, match[2]!] as const] : [];
          }),
        );
        const emulator = props.get("ro.kernel.qemu") === "1" || props.get("ro.boot.qemu") === "1";
        const avdName = emulator
          ? (yield* run("adb", ["-s", serial, "emu", "avd", "name"])).stdout
              .split(/\r?\n/)
              .map((line) => line.trim())
              .find((line) => line && line !== "OK" && !line.startsWith("KO"))
          : undefined;
        const model = props.get("ro.product.model");
        const manufacturer = props.get("ro.product.manufacturer");
        const release = props.get("ro.build.version.release");
        return {
          id: serial,
          name: emulator
            ? (avdName ?? serial)
            : model
              ? [manufacturer, model].filter(Boolean).join(" ")
              : serial,
          platform: "android",
          version: release
            ? `Android ${/^\d+$/.test(release) ? `${release}.0` : release}`
            : "Android",
          booted: true,
          physical: !emulator,
        } satisfies HostDevice;
      }),
    );
  });

  const list: DeviceOperations["list"] = Effect.gen(function* () {
    const listed = yield* fetchJson(
      HttpClientRequest.get(`${origin}/api/devices`),
      HubDeviceList,
    ).pipe(
      Effect.mapError(
        (cause) => new DeviceOperationError({ operation: "list", reason: "request_failed", cause }),
      ),
      Effect.timeoutOption(Duration.seconds(LIST_TIMEOUT_SECONDS)),
    );
    if (Option.isNone(listed)) {
      const incompletePlatforms = yield* Effect.filter(["ios", "android"] as const, (platform) =>
        options.platformAvailable(platform),
      );
      // Even when the hub times out (e.g. a stalled adb transport), keep local offline AVDs visible.
      const fallbackDevices: Array<HostDevice> = [];
      if (incompletePlatforms.includes("android")) {
        const avds = yield* run("emulator", ["-list-avds"], { timeoutMs: 5_000 }).pipe(
          Effect.orElseSucceed(() => ({ stdout: "", stderr: "", code: 1 })),
        );
        if (avds.code === 0) {
          for (const name of avds.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && !/^(?:INFO|WARNING|ERROR)\b/u.test(line))) {
            fallbackDevices.push({
              id: name,
              name,
              platform: "android",
              version: "Android",
              booted: false,
              physical: false,
            });
          }
        }
      }
      return {
        devices: fallbackDevices,
        detail: `The device hub did not answer within ${LIST_TIMEOUT_SECONDS} seconds.`,
        incompletePlatforms,
      };
    }
    const hubList = listed.value;
    const devices: Array<HostDevice> = [...hubList.simulators, ...hubList.emulators];
    const androidAvailable = yield* options.platformAvailable("android");
    const warnings = hubList.errors?.filter(
      (error) =>
        // The host summary already explains a missing Android SDK; the hub's failed probes are noise.
        !(!androidAvailable && error.message.startsWith("[android-utils] ")) &&
        // CoreSimulator can retain deleted devices; their optional usage timestamps are absent.
        !(
          error.message.startsWith("[apple-utils] Failed to read CoreSimulator plist at ") &&
          /\/CoreSimulator\/Devices\/[^/]+\/device\.plist:$/.test(error.message) &&
          /(?:^Error:\s*ENOENT:|\bcode:\s*['"]ENOENT['"])/.test(error.error ?? "")
        ),
    );
    const details =
      warnings?.map((error) => {
        const head = errorHead(error.error ?? "");
        return boundDiagnostics(head ? `${error.message} ${head}` : error.message);
      }) ?? [];
    let androidDiscoveryIncomplete = false;
    if (androidAvailable) {
      if (hubList.errors?.some((error) => error.message.startsWith(AVDMANAGER_LIST_FAILED))) {
        const adbDevices = yield* listAdbDevices;
        if (adbDevices === undefined) {
          androidDiscoveryIncomplete = true;
          details.push("Could not list Android devices (adb devices -l).");
        } else {
          devices.push(...adbDevices);
        }
      }
      const avds = yield* run("emulator", ["-list-avds"]);
      // Discovered devices stay listed; the AVDs that could not be listed are a warning.
      if (avds.code !== 0) {
        androidDiscoveryIncomplete = true;
        details.push(
          `Could not list Android virtual devices (emulator -list-avds, exit code ${avds.code}). Discovered devices remain available.`,
        );
      }
      for (const name of (avds.code === 0 ? avds.stdout : "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)) {
        if (!devices.some((device) => device.platform === "android" && device.name === name)) {
          devices.push({
            id: name,
            name,
            platform: "android",
            version: "Android",
            booted: false,
            physical: false,
          });
        }
      }
    }
    const simulatorsUnlisted =
      hubList.simulators.length === 0 &&
      (hubList.errors ?? []).some((error) => SIMULATOR_LIST_FAILED.test(error.message));
    return {
      devices,
      detail: details.join("\n") || undefined,
      androidDiscoveryIncomplete,
      ...(simulatorsUnlisted ? { incompletePlatforms: ["ios"] as const } : {}),
    };
  }).pipe(Effect.withSpan("DeviceHubOperations.list"));

  /**
   * Best-effort cold-boot readiness barrier after Android `boot` succeeds:
   * waits briefly for boot animation dismissal and probes `serve-emu`'s `/api`
   * endpoint so the first WebSocket video handshake succeeds without manual refresh.
   */
  const waitForAndroidStreamReady = Effect.fn("DeviceHubOperations.waitForAndroidStreamReady")(
    function* (serial: string) {
      if (!serial.startsWith("emulator-")) return;
      const bootanimAttempts = Math.max(
        1,
        Math.ceil(ANDROID_BOOTANIM_READY_TIMEOUT_MS / ANDROID_READY_POLL_MS),
      );
      for (let attempt = 0; attempt < bootanimAttempts; attempt++) {
        const anim = yield* run("adb", ["-s", serial, "shell", "getprop", "init.svc.bootanim"], {
          timeoutMs: 3_000,
        }).pipe(Effect.orElseSucceed(() => ({ stdout: "", stderr: "", code: 1 })));
        if (anim.code === 0 && anim.stdout.trim() === "stopped") break;
        yield* Effect.sleep(Duration.millis(ANDROID_READY_POLL_MS));
      }
      const probeAttempts = Math.max(
        1,
        Math.ceil(ANDROID_STREAM_PROBE_TIMEOUT_MS / ANDROID_READY_POLL_MS),
      );
      for (let attempt = 0; attempt < probeAttempts; attempt++) {
        const ready = yield* httpClient
          .execute(
            HttpClientRequest.get(
              `${origin}${vendorPrefix("android")}/api?device=${encodeURIComponent(serial)}`,
            ),
          )
          .pipe(
            Effect.flatMap((response) =>
              response.arrayBuffer.pipe(Effect.as(response.status >= 200 && response.status < 300)),
            ),
            Effect.scoped,
            Effect.timeout(Duration.seconds(3)),
            Effect.orElseSucceed(() => false),
          );
        if (ready) break;
        yield* Effect.sleep(Duration.millis(ANDROID_READY_POLL_MS));
      }
    },
  );

  const boot: DeviceOperations["boot"] = Effect.fn("DeviceHubOperations.boot")(
    function* (device, context) {
      if (device.platform === "android" && !device.physical && options.bootAndroidEmulator) {
        const serial = yield* options.bootAndroidEmulator(device, context);
        yield* waitForAndroidStreamReady(serial).pipe(Effect.ignore);
        return serial;
      }
      const result = yield* postJson(
        "/api/devices/boot",
        { platform: device.platform, id: device.id, name: device.name },
        "boot",
      ).pipe(Effect.flatMap((request) => hubJson(request, HubActionResult, "boot", BOOT_TIMEOUT)));
      if (!result.ok) {
        // Keep the hub's launch command and nested failure available to agents for recovery.
        const diagnostics = [
          result.error,
          ...(result.errors ?? []).flatMap((error) => [error.message, error.error]),
        ]
          .filter((text) => text?.trim())
          .join("\n\n");
        return yield* new DeviceBootError({
          hostId,
          deviceId: device.id,
          reason: /insufficient.*(?:disk|space)|not enough.*(?:disk|space)|no space left/i.test(
            diagnostics,
          )
            ? "disk_space"
            : /timed? out|timeout/i.test(diagnostics)
              ? "timeout"
              : "launch_failed",
          ...(diagnostics ? { diagnostics: boundDiagnostics(diagnostics) } : {}),
          cause: result,
        });
      }
      if (device.platform === "ios") yield* attachIosStream(device.id, "boot");
      return result.serial ?? result.id ?? device.id;
    },
  );

  const attach: DeviceOperations["attach"] = (device) =>
    device.platform === "ios"
      ? attachIosStream(device.id, "open").pipe(Effect.asVoid)
      : Effect.void;

  const shutdown: DeviceOperations["shutdown"] = Effect.fn("DeviceHubOperations.shutdown")(
    function* (device) {
      const postShutdown = (path: string, body: Record<string, string>) =>
        postJson(path, body, "shutdown").pipe(
          Effect.flatMap((request) => hubJson(request, HubActionResult, "shutdown")),
          Effect.flatMap((result) =>
            result.ok
              ? Effect.void
              : Effect.fail(
                  new DeviceOperationError({
                    operation: "shutdown",
                    reason: "hub_rejected",
                    cause: result,
                  }),
                ),
          ),
        );
      // serve-sim's shutdown closes its in-process capture session before it
      // runs `simctl shutdown`; the hub's generic shutdown can leave that
      // session cached across a reboot. serve-sim runs simctl bare, though, so
      // a simulator that is already off fails there.
      yield* device.platform === "ios"
        ? postShutdown(`${vendorPrefix("ios")}/grid/api/shutdown`, { udid: device.id }).pipe(
            Effect.catch((cause) =>
              list.pipe(
                Effect.flatMap(({ devices }) =>
                  devices.find((candidate) => candidate.id === device.id)?.booted === false
                    ? Effect.logInfo("iOS simulator was already shut down", { deviceId: device.id })
                    : Effect.fail(cause),
                ),
              ),
            ),
          )
        : postShutdown("/api/devices/shutdown", { platform: device.platform, id: device.id }).pipe(
            Effect.catch((cause) =>
              options.afterShutdownAndroidEmulator && device.id.startsWith("emulator-")
                ? run("adb", ["-s", device.id, "emu", "kill"], { timeoutMs: 8_000 }).pipe(
                    Effect.flatMap((killRes) =>
                      killRes.code === 0 ? Effect.void : Effect.fail(cause),
                    ),
                  )
                : Effect.fail(cause),
            ),
            Effect.ensuring(
              options.afterShutdownAndroidEmulator
                ? options.afterShutdownAndroidEmulator(device.id).pipe(Effect.ignore)
                : Effect.void,
            ),
          );
    },
  );

  const defaultDisplayScreenshot = Effect.fn("DeviceHubOperations.defaultDisplayScreenshot")(
    function* (udid: string) {
      const capture = yield* run("sh", ["-c", DEFAULT_DISPLAY_SCREENSHOT, "sh", udid], {
        timeoutMs: Duration.toMillis(SCREENSHOT_TIMEOUT),
        maxOutputBytes: 64 * 1024 * 1024,
      });
      if (capture.code !== 0) {
        return yield* new DeviceOperationError({
          operation: "screenshot",
          reason: "command_failed",
          exitCode: capture.code,
          cause: capture.stderr.trim(),
        });
      }
      return new Uint8Array(Buffer.from(capture.stdout, "base64"));
    },
  );

  const screenshot: DeviceOperations["screenshot"] = (device) =>
    httpClient
      .execute(
        HttpClientRequest.post(
          `${origin}${vendorPrefix(device.platform)}/api/screenshot?device=${encodeURIComponent(device.id)}`,
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.arrayBuffer),
        Effect.map((buffer) => new Uint8Array(buffer)),
        Effect.scoped,
        Effect.timeout(SCREENSHOT_TIMEOUT),
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({
              operation: "screenshot",
              reason:
                HttpClientError.isHttpClientError(cause) && cause.reason._tag === "StatusCodeError"
                  ? "hub_rejected"
                  : "request_failed",
              cause,
            }),
        ),
        Effect.catchIf(
          (error) =>
            device.platform === "ios" &&
            runsOnXcode26Runtime(device.version) &&
            error.reason === "hub_rejected",
          () => defaultDisplayScreenshot(device.id),
        ),
        Effect.withSpan("DeviceHubOperations.screenshot"),
      );

  return { list, boot, attach, shutdown, screenshot };
};
