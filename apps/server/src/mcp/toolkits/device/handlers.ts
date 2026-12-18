import {
  DEFAULT_ANDROID_AVD_NAME,
  DeviceControlInterruptedError,
  type DeviceError,
  type DeviceHostId,
  type DeviceHostSummary,
  type DeviceId,
  type DeviceImageVariant,
  DeviceOperationError,
  type DevicePlatform,
  type DeviceServiceState,
  type DeviceSummary,
  DeviceToolUnavailableError,
  LOCAL_DEVICE_HOST_ID,
} from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as ServerConfig from "../../../config.ts";
import { defaultAvdNameForVariant } from "../../../device/AndroidAvdManager.ts";
import {
  filterDeviceLogEntries,
  persistDeviceScreenshotPng,
} from "../../../device/DeviceBootstrapService.ts";
import {
  executeDeviceApp,
  executeDeviceFile,
  executeDeviceShell,
  executeDeviceSystem,
  resolveDevicePlatformCapability,
} from "../../../device/DeviceFullControl.ts";
import * as DeviceService from "../../../device/DeviceService.ts";
import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
import {
  prepareThreadDevicePullPath,
  prepareThreadRecordingOutputPath,
} from "../../../workspaceArtifactsDirectory.ts";
import { resolveThreadManagedArtifactLocation } from "../../threadArtifactLocation.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DeviceScreenshotToolkit, DeviceStandardToolkit, DeviceToolkit } from "./tools.ts";

const activeDeviceRecordingPaths = new Map<string, string>();

function deviceRecordingKey(threadId: string, hostId: string, deviceId: string): string {
  return `${threadId}\u0000${hostId}\u0000${deviceId}`;
}

function agentDeviceTargetArgs(device: DeviceSummary): ReadonlyArray<string> {
  return device.platform === "ios"
    ? ["--platform", "ios", "--udid", device.id]
    : ["--platform", "android", "--serial", device.id];
}

const shellWord = (value: string) =>
  /^[a-zA-Z0-9_./:-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\"'\"'") + "'";

const shellWordWin = (value: string) =>
  /^[a-zA-Z0-9_./:\\-]+$/.test(value) ? value : `"${value.replaceAll('"', '`"')}"`;

function isWindowsLauncherCommand(command: string, platform?: NodeJS.Platform): boolean {
  if (platform !== undefined) return platform === "win32";
  return /\.(?:cmd|bat|exe)$/iu.test(command) || /^[A-Za-z]:[\\/]/u.test(command);
}

/** `targetArgs` are the flags the command still needs; a bound launcher needs none. */
export function agentDeviceQuickStart(
  device: DeviceSummary,
  targetArgs = agentDeviceTargetArgs(device),
  command = "agent-device",
  host?:
    | { readonly kind: "eas" }
    | { readonly kind: "simlock"; readonly installDirectory?: string },
  options?: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly otherDevices?: ReadonlyArray<DeviceSummary> | undefined;
  },
): string {
  const isWindows = isWindowsLauncherCommand(command, options?.platform);
  const quoteArg = isWindows ? shellWordWin : shellWord;
  const executable = isWindows ? `& "${command.replaceAll('"', '`"')}"` : shellWord(command);
  const target = targetArgs.map(quoteArg).join(" ");
  const run = (args: string) => [executable, args, target].filter(Boolean).join(" ");
  const shotPath = isWindows ? "$env:TEMP\\shot.png" : "/tmp/shot.png";
  const recordPath = isWindows ? "$env:TEMP\\run.mp4" : "/tmp/run.mp4";
  const cap = resolveDevicePlatformCapability(device);
  const editionLine = (() => {
    if (device.platform !== "android") return "";
    if (cap.hasPlayStore || !cap.supportsRoot) {
      const rootAvd = options?.otherDevices?.find(
        (candidate) =>
          candidate.hostId === device.hostId &&
          candidate.platform === "android" &&
          candidate.id !== device.id &&
          candidate.supportsRoot !== false &&
          candidate.hasPlayStore !== true,
      );
      const switchHint = rootAvd
        ? ` Switch to '${rootAvd.name}' (deviceId: '${rootAvd.id}') or call device_open(preferredVariant: 'root') if you need adb root or /data/data access.`
        : " Call device_open(preferredVariant: 'root') or create a google_apis AVD via device_manage if you need adb root or /data/data access.";
      return `Edition: Google Play (release-signed, non-root; supports Google Play Store testing).${switchHint}`;
    }
    return "Edition: Root Dev (google_apis; supports adb root shell and /data/data/* access).";
  })();
  const platformNotes =
    host?.kind === "simlock"
      ? [
          "This device is leased from a Simlock pool (alpha in Prismux). The lease returns it to the pool, wiped, when it ends, so call device_close with shutdown: true when you are done. It starts with no apps installed.",
          host.installDirectory
            ? `agent-device accepts install for this lease only when run from ${host.installDirectory}.`
            : "",
        ]
          .filter(Boolean)
          .join(" ")
      : host?.kind === "eas"
        ? "This is an Expo Simulators session in the cloud. It bills the Expo account per minute until it stops, so call device_close with shutdown: true when you are done. It starts with no apps installed: install-from-source <url> installs a build from a URL (iOS needs a .tar.gz containing a .app), and install uploads one from this machine."
        : device.platform === "ios"
          ? "First use builds an XCTest runner and can take a couple of minutes; later commands are fast."
          : "The Android snapshot helper installs itself on first use.";
  return [
    `The user is watching ${device.name} (${device.version}) in the right-sidebar Device panel.`,
    ...(editionLine ? [editionLine] : []),
    "Prefer the structured Prismux MCP tools first (they run server-side without shell or localhost sandbox issues and stream live status to the user):",
    "  - device_status()  # check control owner (agent/human), generation, root & Play Store capabilities, and live settings",
    "  - device_inspect(mode: 'snapshot' | 'logs' | 'apps' | 'window_stack' | 'processes' | 'network')  # inspect @eN refs, filtered logs (level/hideSystemNoise), apps, stacks, processes, network/proxy",
    "  - device_act(action: 'launch_app' | 'open_url' | 'tap' | 'type' | 'swipe' | 'press_key' | 'alert' | 'appearance', ...)  # fast by default (settle: false); pass settle: true only when waiting for a transition",
    device.platform === "android" && !cap.supportsRoot
      ? "  - device_shell(command)  # non-root shell on this Google Play image (call device_open(preferredVariant: 'root') for root shell)"
      : "  - device_shell(command, root?)  # root-capable shell on Root Dev local emulators (supports background jobs)",
    "  - device_app(action: 'install' | 'uninstall' | 'clear_data' | 'start' | 'stop' | 'list' | 'info' | 'permissions' | 'list_data', ...)",
    "  - device_file(action: 'push' | 'pull' | 'ls' | 'read' | 'rm', ...)  # supports root /data/data/* staging on Root Dev emulators",
    "  - device_system(action: 'settings_get' | 'settings_put' | 'ime_list' | 'ime_set' | 'ime_restore' | 'input_text' | 'input_key' | 'clipboard_get' | 'clipboard_set' | 'permission_grant' | 'permission_revoke' | 'appops' | 'proxy_set' | 'proxy_sync' | 'port_reverse' | 'port_reverse_remove' | 'locale_set' | 'network_diagnostics' | 'broadcast', ...)",
    "  - device_manage(action: 'list_avds' | 'create' | 'clone' | 'rename' | 'delete' | 'reboot' | 'shutdown' | 'upgrade_image', ...)",
    "  - device_screenshot()  # inspect pixels visually (returns MCP image + local filePath)",
    "  - device_record(action: 'start' | 'stop')  # capture a video clip",
    target === ""
      ? `For advanced flows${isWindows ? " (Windows PowerShell syntax)" : ""}, drive it with ${executable}. It is bound to this device and session, so it needs no --platform, --udid, --serial, --config or --session flags. Use this exact path; login shells may reset PATH.`
      : `For advanced flows${isWindows ? " (Windows PowerShell syntax)" : ""}, drive it with ${executable}. Use this exact path; login shells may reset PATH. Always pass ${target}.`,
    "Every app launch, deep link, tap, text entry, alert, setting, screenshot and recording on this device goes through Prismux device MCP tools or this CLI. Run open <bundle-or-package-id> (apps lists them) before snapshots, CLI screenshots or input; it starts the session they need. Use device_screenshot just to look.",
    `  ${run("open <bundle-or-package-id> --relaunch")}  # restarts the app; Expo dev clients connect to their Metro, --metro-port <port> picks it`,
    `  ${run("open <bundle-or-package-id> <deep-link-url>")}`,
    `  ${run("snapshot -i")}  # accessibility tree with @eN refs`,
    `  ${run("press @e3")}`,
    `  ${run('fill @e5 "text"')}`,
    `  ${run("alert accept")}`,
    `  ${run("settings appearance dark")}  # also text-size, permission grant <name>`,
    `  ${run(`screenshot ${shotPath}`)}  # ${device.platform === "ios" ? "iOS saves 1x points; add --pixel-density <n> (3 on most iPhones) for device resolution, " : ""}or call device_screenshot to look`,
    `  ${run(`record start --scope device ${recordPath}`)}  # then record stop`,
    `  ${run("install <app> <path-to-.app-or-.apk>")}`,
    `Prefer snapshot refs over coordinates. Run ${executable} help <command> for flags and ${executable} help workflow for guides.`,
    "Do not use simctl, idb, adb or ssh for those actions. Come back to device_act / device_inspect / device_screenshot or this command so the user can watch live and take over control when needed.",
    "Each device_open returns its own command; opening another device does not retarget this one.",
    ...(target === ""
      ? [
          "The command is removed when the device closes or Prismux restarts. If it is missing, call device_open again.",
        ]
      : []),
    platformNotes,
  ].join("\n");
}

const requireDeviceAccess = McpInvocationContext.requireThreadMcpCapability("device").pipe(
  Effect.mapError(
    () =>
      new DeviceToolUnavailableError({
        reason:
          "Agent device access is turned off for this environment. Ask the user to turn on the Device hub and Agent device access in Settings > Integrations > Devices; it applies when the agent session next starts, such as in a new thread.",
      }),
  ),
);

export const resolveHostId = Effect.fn("handlers.resolveHostId")(function* (
  hosts: ReadonlyArray<DeviceHostSummary>,
  hostId: string | undefined,
): Effect.fn.Return<DeviceHostId | undefined, DeviceToolUnavailableError> {
  if (!hostId) return undefined;
  const exact = hosts.find((host) => host.id === hostId);
  if (exact) return exact.id;
  const labelMatches = hosts.filter((host) => host.label.toLowerCase() === hostId.toLowerCase());
  if (labelMatches.length === 1) return labelMatches[0]!.id;
  const candidates = labelMatches.length > 1 ? labelMatches : hosts;
  const listed = [
    ...candidates.slice(0, 10).map((host) => `${host.label.slice(0, 64)} (${host.id})`),
    ...(candidates.length > 10 ? [`${candidates.length - 10} more`] : []),
  ].join(", ");
  const selector = hostId.slice(0, 128);
  return yield* new DeviceToolUnavailableError({
    reason:
      labelMatches.length > 1
        ? `Several device hosts are named ${selector}; pass one id: ${listed}.`
        : `No device host ${selector}. Known hosts: ${listed || "none"}.`,
  });
});

const hostName = (host: { readonly id: DeviceHostId; readonly label?: string | undefined }) =>
  host.label === undefined ? `hostId ${host.id}` : `'${host.label}' (hostId ${host.id})`;

const mapLocateErrors = <A, R>(
  effect: Effect.Effect<
    A,
    DeviceService.DeviceHostAmbiguousError | DeviceService.DeviceOnOtherHostError,
    R
  >,
) =>
  effect.pipe(
    Effect.catchTags({
      DeviceHostAmbiguousError: (error) =>
        Effect.fail(
          new DeviceToolUnavailableError({
            reason: `Device ${error.deviceId} is on more than one host: ${error.hosts.map(hostName).join(", ")}. Pass hostId.`,
          }),
        ),
      DeviceOnOtherHostError: (error) =>
        Effect.fail(
          new DeviceToolUnavailableError({
            reason: `Device ${error.deviceId} is not on ${hostName(error.host)}. It is on ${error.hosts.map(hostName).join(", ")}; pass that hostId.`,
          }),
        ),
    }),
  );

const failedHosts = <H extends { readonly id: DeviceHostId }>(
  state: { readonly hostStatuses: DeviceServiceState["hostStatuses"] },
  hosts: ReadonlyArray<H>,
) =>
  hosts.flatMap((host) => {
    const status = state.hostStatuses[host.id];
    return status?.status === "failed" && status.detail ? [{ host, detail: status.detail }] : [];
  });

const matchesImageVariant = (device: DeviceSummary, variant: DeviceImageVariant): boolean => {
  if (device.platform !== "android") return false;
  const cap = resolveDevicePlatformCapability(device);
  return variant === "playstore" ? cap.hasPlayStore : cap.supportsRoot && !cap.hasPlayStore;
};

const normalizeWorkspaceKey = (root: string | undefined): string | undefined => {
  if (!root) return undefined;
  const trimmed = root.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  if (!trimmed) return undefined;
  return /^[A-Za-z]:/u.test(trimmed) ? trimmed.toLowerCase() : trimmed;
};

const deviceKeyOf = (hostId: DeviceHostId, deviceId: DeviceId) => `${hostId}\u0000${deviceId}`;

/**
 * Classifies currently open/booted devices relative to the calling thread & workspace so
 * `device_open` reuses already-booted emulators whenever they are free or belong to the same
 * workspace, while avoiding hijacking an emulator actively driven by another workspace's AI.
 */
const resolveDeviceReuseSets = Effect.fn("handlers.resolveDeviceReuseSets")(function* (
  state: Pick<DeviceServiceState, "sessions" | "sessionActivities" | "controlStates">,
  callerThreadId: McpInvocationContext.McpThreadCaller["threadId"],
  callerWorkspaceRoot: string | undefined,
) {
  const callerWs = normalizeWorkspaceKey(callerWorkspaceRoot);
  const openInCallerThread = new Set<string>();
  const otherThreadIds = new Set<McpInvocationContext.McpThreadCaller["threadId"]>();
  for (const session of state.sessions) {
    if (session.threadId === callerThreadId) {
      openInCallerThread.add(deviceKeyOf(session.hostId, session.deviceId));
    } else {
      otherThreadIds.add(session.threadId);
    }
  }
  for (const activity of state.sessionActivities ?? []) {
    if (activity.threadId !== callerThreadId && activity.aiActive) {
      otherThreadIds.add(activity.threadId);
    }
  }
  for (const control of state.controlStates ?? []) {
    if (
      control.owner === "agent" &&
      control.controllerThreadId !== undefined &&
      control.controllerThreadId !== callerThreadId
    ) {
      otherThreadIds.add(control.controllerThreadId);
    }
  }

  const workspaceByThread = new Map<string, string | undefined>();
  for (const otherThreadId of otherThreadIds) {
    const root = yield* threadWorkspaceRoot(otherThreadId).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    workspaceByThread.set(otherThreadId, normalizeWorkspaceKey(root));
  }

  const isDifferentWorkspace = (otherWs: string | undefined): boolean => {
    if (callerWs === undefined || otherWs === undefined) return true;
    return otherWs !== callerWs;
  };

  const occupiedByOtherWorkspaceAi = new Set<string>();
  for (const control of state.controlStates ?? []) {
    if (
      control.owner === "agent" &&
      control.controllerThreadId !== undefined &&
      control.controllerThreadId !== callerThreadId
    ) {
      if (isDifferentWorkspace(workspaceByThread.get(control.controllerThreadId))) {
        occupiedByOtherWorkspaceAi.add(deviceKeyOf(control.hostId, control.deviceId));
      }
    }
  }
  for (const activity of state.sessionActivities ?? []) {
    if (activity.threadId !== callerThreadId && activity.aiActive) {
      if (isDifferentWorkspace(workspaceByThread.get(activity.threadId))) {
        occupiedByOtherWorkspaceAi.add(deviceKeyOf(activity.hostId, activity.deviceId));
      }
    }
  }

  const openInSameWorkspace = new Set<string>();
  if (callerWs !== undefined) {
    for (const session of state.sessions) {
      if (
        session.threadId !== callerThreadId &&
        workspaceByThread.get(session.threadId) === callerWs
      ) {
        openInSameWorkspace.add(deviceKeyOf(session.hostId, session.deviceId));
      }
    }
  }

  return { openInCallerThread, openInSameWorkspace, occupiedByOtherWorkspaceAi };
});

const pickDevice = Effect.fn("handlers.pickDevice")(function* (
  state: {
    readonly hosts: ReadonlyArray<DeviceHostSummary>;
    readonly hostStatuses: DeviceServiceState["hostStatuses"];
    readonly devices: ReadonlyArray<DeviceSummary>;
    readonly sessions?: DeviceServiceState["sessions"] | undefined;
    readonly sessionActivities?: DeviceServiceState["sessionActivities"] | undefined;
    readonly controlStates?: DeviceServiceState["controlStates"] | undefined;
  },
  input: {
    readonly deviceId?: DeviceId | undefined;
    readonly platform?: DevicePlatform | undefined;
    readonly hostId?: DeviceHostId | undefined;
    readonly preferredVariant?: DeviceImageVariant | undefined;
    readonly reuse?:
      | {
          readonly openInCallerThread: ReadonlySet<string>;
          readonly openInSameWorkspace: ReadonlySet<string>;
          readonly occupiedByOtherWorkspaceAi: ReadonlySet<string>;
        }
      | undefined;
  },
): Effect.fn.Return<DeviceSummary, DeviceToolUnavailableError, DeviceService.DeviceService> {
  if (input.deviceId !== undefined) {
    const { deviceId, hostId } = input;
    const devices = yield* DeviceService.DeviceService;
    const located = yield* devices.locateDevice({ deviceId, hostId }).pipe(mapLocateErrors);
    if (Option.isSome(located)) return located.value;
    const target =
      hostId === undefined
        ? undefined
        : (state.hosts.find((host) => host.id === hostId) ?? { id: hostId });
    const failures = failedHosts(state, target === undefined ? state.hosts : [target]).map(
      ({ host, detail }) => `${hostName(host)} failed to start: ${detail}`,
    );
    return yield* new DeviceToolUnavailableError({
      reason: [
        `No device ${deviceId} on ${target === undefined ? "any host" : hostName(target)}.`,
        ...failures,
        "Call device_list for current ids.",
      ].join(" "),
    });
  }
  const hostId = input.hostId ?? LOCAL_DEVICE_HOST_ID;
  const candidates = state.devices.filter(
    (device) =>
      device.hostId === hostId &&
      (input.platform === undefined || device.platform === input.platform),
  );
  if (candidates.length === 0) {
    const [failure] = failedHosts(state, [{ id: hostId }]);
    return yield* new DeviceToolUnavailableError({
      reason:
        failure !== undefined
          ? failure.detail
          : input.platform === undefined
            ? "No simulators or emulators were found. Call device_list to see why."
            : `No ${input.platform} devices were found on host ${hostId}. Call device_list to see why.`,
    });
  }
  const platforms = new Set(candidates.map((device) => device.platform));
  if (input.platform === undefined && input.preferredVariant === undefined && platforms.size > 1) {
    return yield* new DeviceToolUnavailableError({
      reason: "Both iOS and Android devices are available; pass platform or deviceId.",
    });
  }
  const pool =
    input.preferredVariant !== undefined
      ? candidates.filter((device) => matchesImageVariant(device, input.preferredVariant!))
      : candidates;
  if (pool.length === 0 && input.preferredVariant !== undefined) {
    return yield* new DeviceToolUnavailableError({
      reason: `No Android emulator matching preferredVariant='${input.preferredVariant}' was found on host ${hostId}. Call device_list or device_manage(action: 'create', imageVariant: '${input.preferredVariant}') first.`,
    });
  }
  const preferredAvdName =
    input.preferredVariant !== undefined
      ? defaultAvdNameForVariant(input.preferredVariant)
      : DEFAULT_ANDROID_AVD_NAME;
  const isPreferredDefault = (device: DeviceSummary) =>
    device.isDefault === true ||
    device.avdName === preferredAvdName ||
    device.name === preferredAvdName;

  // Reuse an already-booted compatible emulator before booting a second one,
  // skipping only those actively controlled by an AI thread in another workspace.
  const reuse = input.reuse;
  const reusableBooted = pool.filter(
    (device) =>
      device.booted &&
      !(reuse?.occupiedByOtherWorkspaceAi.has(deviceKeyOf(device.hostId, device.id)) ?? false),
  );
  if (reusableBooted.length > 0) {
    return (
      reusableBooted.find((device) =>
        reuse?.openInCallerThread.has(deviceKeyOf(device.hostId, device.id)),
      ) ??
      reusableBooted.find((device) =>
        reuse?.openInSameWorkspace.has(deviceKeyOf(device.hostId, device.id)),
      ) ??
      reusableBooted.find(isPreferredDefault) ??
      reusableBooted[0]!
    );
  }
  const unbooted = pool.filter((device) => !device.booted);
  return (
    unbooted.find(isPreferredDefault) ?? unbooted[0] ?? pool.find(isPreferredDefault) ?? pool[0]!
  );
});

const toolError = (error: DeviceError | DeviceToolUnavailableError) => error;

const enforceAgentControl = Effect.fn("handlers.enforceAgentControl")(function* (input: {
  readonly devices: DeviceService.DeviceService["Service"];
  readonly threadId: McpInvocationContext.McpThreadCaller["threadId"];
  readonly hostId: DeviceHostId;
  readonly deviceId: DeviceId;
  readonly requiresFreshSnapshot?: boolean | undefined;
}): Effect.fn.Return<void, DeviceControlInterruptedError> {
  if (typeof input.devices.assertAgentControl === "function") {
    yield* input.devices.assertAgentControl({
      hostId: input.hostId,
      deviceId: input.deviceId,
      threadId: input.threadId,
      requiresFreshSnapshot: input.requiresFreshSnapshot,
    });
    return;
  }
  if (typeof input.devices.getSessionControlMode === "function") {
    const mode = yield* input.devices.getSessionControlMode({
      threadId: input.threadId,
      hostId: input.hostId,
      deviceId: input.deviceId,
    });
    if (mode === "user") {
      return yield* new DeviceControlInterruptedError({
        hostId: input.hostId,
        deviceId: input.deviceId,
        reason: "humanControl",
      });
    }
  }
});

const resolveDeviceSummary = (
  state: DeviceServiceState,
  target: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
    readonly platform: DevicePlatform;
  },
): DeviceSummary =>
  state.devices.find(
    (candidate) => candidate.hostId === target.hostId && candidate.id === target.deviceId,
  ) ?? {
    hostId: target.hostId,
    id: target.deviceId,
    name: target.deviceId,
    platform: target.platform,
    booted: true,
    physical: false,
    version: "",
  };

const readPrivilegedConfig = (devices: DeviceService.DeviceService["Service"]) =>
  devices.getPrivilegedConfig !== undefined
    ? devices.getPrivilegedConfig
    : Effect.succeed({
        allowRemoteDevicePrivilegedControl: false,
        preferredDeviceLocale: null,
      });

const recordAudit = (
  devices: DeviceService.DeviceService["Service"],
  entry: Omit<
    Parameters<DeviceService.DeviceService["Service"]["appendAudit"]>[0],
    "root" | "durationMs"
  > & {
    readonly root?: boolean | undefined;
    readonly durationMs?: number | undefined;
  },
) =>
  typeof devices.appendAudit === "function"
    ? devices
        .appendAudit({
          ...entry,
          root: entry.root ?? false,
          durationMs: entry.durationMs ?? 0,
        })
        .pipe(Effect.ignore)
    : Effect.void;

const resolveOpenSession = Effect.fn("handlers.resolveOpenSession")(function* (input: {
  readonly threadId: McpInvocationContext.McpThreadCaller["threadId"];
  readonly hostId?: string | undefined;
  readonly deviceId?: DeviceId | undefined;
}) {
  const devices = yield* DeviceService.DeviceService;
  const hostId =
    input.hostId === undefined
      ? undefined
      : yield* resolveHostId((yield* devices.state).hosts, input.hostId);
  const target =
    input.deviceId === undefined
      ? (yield* devices.sessionsForThread(input.threadId)).findLast(
          (session) => hostId === undefined || session.hostId === hostId,
        )
      : Option.getOrUndefined(
          yield* devices
            .locateSession({ threadId: input.threadId, deviceId: input.deviceId, hostId })
            .pipe(mapLocateErrors),
        );
  if (!target) {
    return yield* new DeviceToolUnavailableError({
      reason:
        input.deviceId === undefined
          ? "No device is open in this thread. Call device_open first."
          : `Device ${input.deviceId} is not open in this thread. Call device_open first.`,
    });
  }
  return target;
});

const ACTION_LABELS: Record<string, string> = {
  launch_app: "启动应用",
  terminate_app: "关闭应用",
  open_url: "打开深链",
  tap: "点击元素",
  type: "输入文本",
  swipe: "滑动屏幕",
  press_key: "按下按键",
  alert: "处理弹窗",
  appearance: "切换外观主题",
};

const handlers = {
  device_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const state = yield* devices.list;
      if (state.hostStatus === "disabled") {
        return yield* new DeviceToolUnavailableError({
          reason:
            "Device support is off. Ask the user to enable it in the Device panel before installing or starting device tools.",
        });
      }
      const hostId = yield* resolveHostId(state.hosts, input?.hostId);
      const open = state.sessions
        .filter((session) => session.threadId === scope.thread.threadId)
        .map((session) => ({ hostId: session.hostId, deviceId: session.deviceId }));
      return {
        hostStatuses: Object.fromEntries(
          Object.entries(state.hostStatuses).filter(([id]) => !hostId || id === hostId),
        ),
        hosts: hostId ? state.hosts.filter((host) => host.id === hostId) : state.hosts,
        devices: hostId
          ? state.devices.filter((device) => device.hostId === hostId)
          : state.devices,
        open,
      };
    }).pipe(Effect.mapError(toolError)),
  ),
  device_open: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      let state = yield* devices.list;
      if (state.hostStatus === "disabled") {
        return yield* new DeviceToolUnavailableError({
          reason:
            "Device support is off. Ask the user to enable it in the Device panel before installing or starting device tools.",
        });
      }
      const hostId = yield* resolveHostId(state.hosts, input.hostId);
      const callerWorkspaceRoot = yield* threadWorkspaceRoot(scope.thread.threadId);
      const reuse = yield* resolveDeviceReuseSets(
        state,
        scope.thread.threadId,
        callerWorkspaceRoot,
      );
      let target: DeviceSummary;
      const picked = yield* Effect.result(pickDevice(state, { ...input, hostId, reuse }));
      if (Result.isSuccess(picked)) {
        target = picked.success;
      } else if (
        input.deviceId === undefined &&
        input.autoCreateAvd !== false &&
        (hostId === undefined || hostId === LOCAL_DEVICE_HOST_ID) &&
        (input.platform === undefined || input.platform === "android") &&
        typeof devices.bootstrapInspect === "function" &&
        typeof devices.bootstrap === "function"
      ) {
        // Attempt auto-creating an Android AVD when local Android SDK is present but no AVDs exist.
        const inspected = yield* Effect.suspend(() => devices.bootstrapInspect({})).pipe(
          Effect.catchCause(() => Effect.succeed(null)),
        );
        const hasSdk = Boolean(inspected?.sdkRoot);
        const avdStep = inspected?.steps.find(
          (step) => step.id === "avd" || step.id === "android-avd",
        );
        if (
          hasSdk &&
          (input.preferredVariant !== undefined || !avdStep || avdStep.status !== "done")
        ) {
          const desiredVariant = input.preferredVariant ?? "root";
          const bootOutcome = yield* Effect.suspend(() =>
            devices.bootstrap({
              platform: "android",
              avdName: defaultAvdNameForVariant(desiredVariant),
              imageVariant: desiredVariant,
              autoCreateAvd: true,
              enableAgentAccess: true,
            }),
          ).pipe(
            Effect.map((bootState) =>
              bootState.error
                ? { ok: false as const, error: bootState.error }
                : { ok: true as const },
            ),
            Effect.catchCause((cause) =>
              Effect.succeed({ ok: false as const, error: String(cause) }),
            ),
          );
          if (!bootOutcome.ok) {
            return yield* new DeviceToolUnavailableError({
              reason: `Auto-creating the default Android emulator failed: ${bootOutcome.error}`,
            });
          }
          state = yield* devices.list;
          const postBootReuse = yield* resolveDeviceReuseSets(
            state,
            scope.thread.threadId,
            callerWorkspaceRoot,
          );
          target = yield* pickDevice(state, { ...input, hostId, reuse: postBootReuse });
        } else {
          return yield* picked.failure;
        }
      } else {
        return yield* picked.failure;
      }
      // Resolve consent and agent connectivity before booting or registering a session.
      if (!(yield* devices.agentReadinessIfSupported(target.hostId))) {
        return yield* new DeviceToolUnavailableError({
          reason:
            "Agent device access requires enabled device support, agent access, and an available simulator platform on this host.",
        });
      }
      const session = yield* devices.open(
        {
          threadId: scope.thread.threadId,
          hostId: target.hostId,
          deviceId: target.id,
          platform: target.platform,
          reveal: input.reveal ?? true,
        },
        { workspaceRoot: callerWorkspaceRoot },
      );
      if (typeof devices.reportAgentActivity === "function") {
        yield* Effect.suspend(() =>
          devices.reportAgentActivity({
            threadId: scope.thread.threadId,
            hostId: session.hostId,
            deviceId: session.deviceId,
            aiActive: true,
            agentName: String(scope.thread.providerInstanceId),
            lastAction: `已打开 ${target.name}`,
          }),
        ).pipe(Effect.catchCause(() => Effect.void));
      }
      const after = yield* devices.state;
      const device =
        after.devices.find(
          (candidate) => candidate.hostId === session.hostId && candidate.id === session.deviceId,
        ) ?? target;
      // Target the opened device: an Expo device and its agent-device daemon
      // exist only once its session runs, and Android ids change on boot.
      const opened = {
        threadId: scope.thread.threadId,
        hostId: session.hostId,
        deviceId: session.deviceId,
      };
      const agent = yield* devices.agentTarget(opened);
      const hostKind = after.hosts.find((host) => host.id === device.hostId)?.kind;
      const targetArgs = [
        ...(agent.agentDeviceId === null
          ? []
          : agentDeviceTargetArgs({ ...device, id: agent.agentDeviceId })),
        ...agent.args,
      ];
      const launcher = yield* devices.agentLauncher({ ...opened, targetArgs });
      if (Option.isNone(launcher)) {
        return yield* new DeviceToolUnavailableError({
          reason:
            "The device was closed while device_open was preparing it. Call device_open again only if you still need it.",
        });
      }
      const command = launcher.value;
      return {
        device,
        agentDevice: { command, targetArgs, session: agent.session },
        quickStart: agentDeviceQuickStart(
          device,
          [],
          command,
          hostKind === "simlock"
            ? {
                kind: "simlock",
                ...(agent.installDirectory ? { installDirectory: agent.installDirectory } : {}),
              }
            : hostKind === "eas"
              ? { kind: "eas" }
              : undefined,
          { otherDevices: after.devices },
        ),
      };
    }).pipe(Effect.mapError(toolError)),
  ),
  device_status: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      const currentState = yield* devices.state;
      const deviceSummary = resolveDeviceSummary(currentState, target);
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const controlState =
        typeof devices.getControlState === "function"
          ? yield* devices.getControlState({ hostId: target.hostId, deviceId: target.deviceId })
          : {
              hostId: target.hostId,
              deviceId: target.deviceId,
              owner: "unclaimed" as const,
              generation: 0,
              updatedAt: nowIso,
            };
      const priv = yield* readPrivilegedConfig(devices);
      const cap = resolveDevicePlatformCapability(deviceSummary);
      const isLocalHost = target.hostId === LOCAL_DEVICE_HOST_ID;
      const detail =
        typeof devices.detail === "function"
          ? yield* devices
              .detail({ hostId: target.hostId, deviceId: target.deviceId })
              .pipe(Effect.orElseSucceed(() => undefined))
          : undefined;
      return {
        device: deviceSummary,
        control: {
          owner: controlState.owner,
          ownedByCaller:
            controlState.owner === "agent" &&
            controlState.controllerThreadId === scope.thread.threadId,
          ...(controlState.controllerThreadId !== undefined
            ? { controllerThreadId: controlState.controllerThreadId }
            : {}),
          ...(controlState.controllerAgentName !== undefined
            ? { controllerAgentName: controlState.controllerAgentName }
            : {}),
          generation: controlState.generation,
          ...(controlState.lastAction !== undefined ? { lastAction: controlState.lastAction } : {}),
          updatedAt: controlState.updatedAt,
        },
        capabilities: {
          supportsRoot: cap.supportsRoot,
          hasPlayStore: cap.hasPlayStore,
          privilegedControlAllowed: isLocalHost || priv.allowRemoteDevicePrivilegedControl,
          isLocalHost,
        },
        ...(detail ? { settings: detail.settings } : {}),
      };
    }).pipe(Effect.mapError(toolError)),
  ),
  device_inspect: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      const mode = input.mode ?? "snapshot";
      const currentState = yield* devices.state;
      const deviceSummary = resolveDeviceSummary(currentState, target);

      if (mode === "logs") {
        const requestedLimit = input.limit ?? 120;
        const hideSystemNoise = input.hideSystemNoise ?? true;
        const shouldOverFetch = input.level !== undefined || hideSystemNoise;
        const fetchLimit = shouldOverFetch
          ? Math.min(500, Math.max(requestedLimit * 3, 240))
          : requestedLimit;
        const logResult = yield* devices.logs({
          hostId: target.hostId,
          deviceId: target.deviceId,
          platform: target.platform,
          limit: fetchLimit,
          ...(input.filter !== undefined ? { filter: input.filter } : {}),
        });
        const filteredEntries = filterDeviceLogEntries(logResult.entries, {
          minLevel: input.level,
          hideSystemNoise,
          explicitFilter: input.filter,
          limit: requestedLimit,
        });
        return {
          device: deviceSummary,
          mode,
          logs: [...filteredEntries],
          ...(input.raw === true ? { logsRaw: logResult.raw.slice(-12_000) } : {}),
        };
      }

      if (mode === "apps") {
        const res = yield* devices.runAgentDeviceCommand({
          threadId: scope.thread.threadId,
          hostId: target.hostId,
          deviceId: target.deviceId,
          platform: target.platform,
          args: ["apps"],
        });
        const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
        if (res.code !== 0) {
          return yield* new DeviceOperationError({
            operation: "device_inspect(apps)",
            reason: "command_failed",
            exitCode: res.code,
            cause: output || `agent-device apps exited with code ${res.code}`,
          });
        }
        const apps = output
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean);
        return {
          device: deviceSummary,
          mode,
          apps,
        };
      }

      if (mode === "window_stack") {
        const ready = yield* devices.readiness(target.hostId);
        const res =
          target.platform === "android"
            ? yield* ready.run(
                "adb",
                ["-s", target.deviceId, "shell", "dumpsys", "activity", "activities"],
                { timeoutMs: 12_000, maxOutputBytes: 65_536 },
              )
            : yield* ready.run("xcrun", ["simctl", "spawn", target.deviceId, "launchctl", "list"], {
                timeoutMs: 12_000,
                maxOutputBytes: 65_536,
              });
        const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
        if (res.code !== 0) {
          return yield* new DeviceOperationError({
            operation: "device_inspect(window_stack)",
            reason: "command_failed",
            exitCode: res.code,
            cause: output || `window_stack command exited with code ${res.code}`,
          });
        }
        return {
          device: deviceSummary,
          mode,
          windowStack: output.slice(0, 24_000),
        };
      }

      if (mode === "processes") {
        const ready = yield* devices.readiness(target.hostId);
        const res =
          target.platform === "android"
            ? yield* ready.run("adb", ["-s", target.deviceId, "shell", "ps", "-A"], {
                timeoutMs: 12_000,
                maxOutputBytes: 65_536,
              })
            : yield* ready.run("xcrun", ["simctl", "spawn", target.deviceId, "ps", "aux"], {
                timeoutMs: 12_000,
                maxOutputBytes: 65_536,
              });
        const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
        if (res.code !== 0) {
          return yield* new DeviceOperationError({
            operation: "device_inspect(processes)",
            reason: "command_failed",
            exitCode: res.code,
            cause: output || `processes command exited with code ${res.code}`,
          });
        }
        return {
          device: deviceSummary,
          mode,
          processes: output.slice(0, 24_000),
        };
      }

      if (mode === "network") {
        const detail = yield* devices.detail({ hostId: target.hostId, deviceId: target.deviceId });
        return {
          device: deviceSummary,
          mode,
          ...(detail.settings.networkDiagnostics
            ? { network: detail.settings.networkDiagnostics }
            : {}),
        };
      }

      // Default: snapshot (interactive accessibility tree + foreground app + optional screenshot)
      const detail = yield* devices
        .detail({ hostId: target.hostId, deviceId: target.deviceId })
        .pipe(Effect.orElseSucceed(() => undefined));
      const snapRes = yield* devices.runAgentDeviceCommand({
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        platform: target.platform,
        args: ["snapshot", "-i"],
      });
      const snapshotText = [snapRes.stdout, snapRes.stderr].filter(Boolean).join("\n").trim();
      if (snapRes.code !== 0) {
        return yield* new DeviceOperationError({
          operation: "device_inspect(snapshot)",
          reason: "command_failed",
          exitCode: snapRes.code,
          cause: snapshotText || `snapshot command exited with code ${snapRes.code}`,
        });
      }
      const generation =
        typeof devices.recordAgentSnapshot === "function"
          ? yield* devices
              .recordAgentSnapshot({
                hostId: target.hostId,
                deviceId: target.deviceId,
                threadId: scope.thread.threadId,
              })
              .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
          : undefined;
      let screenshot:
        | {
            readonly mimeType: "image/png";
            readonly data: string;
            readonly width: number;
            readonly height: number;
            readonly filePath?: string | undefined;
          }
        | undefined;
      if (input.includeScreenshot) {
        const shot = yield* devices.screenshot(target);
        const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
        const baseDir = Option.isSome(serverConfigOpt) ? serverConfigOpt.value.baseDir : undefined;
        const { location } = yield* resolveThreadManagedArtifactLocation(scope.thread.threadId);
        const filePath = yield* Effect.promise(() =>
          persistDeviceScreenshotPng(shot.png, target.deviceId, baseDir, location.screenshotsDir),
        );
        screenshot = {
          mimeType: "image/png",
          data: Buffer.from(shot.png).toString("base64"),
          ...pngDimensions(shot.png),
          ...(filePath ? { filePath } : {}),
        };
      }
      return {
        device: deviceSummary,
        mode,
        ...(detail ? { foregroundApp: detail.foregroundApp } : {}),
        ...(generation !== undefined ? { generation } : {}),
        snapshot: snapshotText.slice(0, 24_000),
        ...(screenshot ? { screenshot } : {}),
      };
    }).pipe(Effect.mapError(toolError)),
  ),
  device_act: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      yield* enforceAgentControl({
        devices,
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        requiresFreshSnapshot: Boolean(input.ref),
      });

      const currentState = yield* devices.state;
      const deviceSummary = resolveDeviceSummary(currentState, target);
      const agentName = String(scope.thread.providerInstanceId);

      const actionLabel = ACTION_LABELS[input.action] ?? input.action;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const touchIndicator =
        input.action === "tap" && input.x !== undefined && input.y !== undefined
          ? {
              x: input.x,
              y: input.y,
              at: nowIso,
            }
          : undefined;
      if (typeof devices.reportAgentActivity === "function") {
        yield* devices
          .reportAgentActivity({
            threadId: scope.thread.threadId,
            hostId: target.hostId,
            deviceId: target.deviceId,
            aiActive: true,
            agentName,
            lastAction: `AI 正在${actionLabel}${input.ref ? ` (${input.ref})` : ""}`,
            ...(touchIndicator ? { lastTouch: touchIndicator } : {}),
          })
          .pipe(Effect.ignore);
      }

      const finishActivity = (summaryLabel: string, ok = true) =>
        Effect.all([
          typeof devices.reportAgentActivity === "function"
            ? devices
                .reportAgentActivity({
                  threadId: scope.thread.threadId,
                  hostId: target.hostId,
                  deviceId: target.deviceId,
                  aiActive: true,
                  agentName,
                  lastAction: summaryLabel,
                })
                .pipe(Effect.ignore)
            : Effect.void,
          recordAudit(devices, {
            threadId: scope.thread.threadId,
            hostId: target.hostId,
            deviceId: target.deviceId,
            tool: "device_act",
            action: input.action,
            ok,
            summary: summaryLabel,
          }),
        ]).pipe(Effect.asVoid);

      // Direct hub-supported actions
      if (input.action === "open_url") {
        if (!input.url) {
          return yield* new DeviceToolUnavailableError({
            reason: "action='open_url' requires the `url` parameter.",
          });
        }
        yield* devices.action({
          hostId: target.hostId,
          deviceId: target.deviceId,
          type: "openUrl",
          url: input.url,
        });
        yield* finishActivity(`已打开链接 ${input.url}`);
        return {
          device: deviceSummary,
          action: input.action,
          ok: true,
          summary: `已打开链接 ${input.url}`,
        };
      }
      if (input.action === "appearance") {
        const appearance = input.appearance ?? "dark";
        yield* devices.action({
          hostId: target.hostId,
          deviceId: target.deviceId,
          type: "setAppearance",
          value: appearance,
        });
        yield* finishActivity(`已切换${appearance === "dark" ? "深色" : "浅色"}外观`);
        return {
          device: deviceSummary,
          action: input.action,
          ok: true,
          summary: `已切换${appearance === "dark" ? "深色" : "浅色"}外观`,
        };
      }
      if (input.action === "launch_app") {
        if (!input.appId) {
          return yield* new DeviceToolUnavailableError({
            reason: "action='launch_app' requires `appId` (bundleId or packageName).",
          });
        }
        const cliArgs = ["open", input.appId, ...(input.url ? [input.url] : [])];
        const res = yield* devices.runAgentDeviceCommand({
          threadId: scope.thread.threadId,
          hostId: target.hostId,
          deviceId: target.deviceId,
          platform: target.platform,
          args: cliArgs,
        });
        if (res.code !== 0) {
          yield* devices.action({
            hostId: target.hostId,
            deviceId: target.deviceId,
            type: "launchApp",
            appId: input.appId,
          });
          yield* finishActivity(`已启动 ${input.appId}`);
          return {
            device: deviceSummary,
            action: input.action,
            ok: true,
            summary: `已启动应用 ${input.appId}`,
          };
        }
        yield* finishActivity(`已启动 ${input.appId}`);
        const output = (res.stdout || "").trim();
        return {
          device: deviceSummary,
          action: input.action,
          ok: true,
          summary: `已启动应用 ${input.appId}`,
          ...(output ? { output } : {}),
        };
      }
      if (input.action === "terminate_app") {
        if (!input.appId) {
          return yield* new DeviceToolUnavailableError({
            reason: "action='terminate_app' requires `appId`.",
          });
        }
        yield* devices.action({
          hostId: target.hostId,
          deviceId: target.deviceId,
          type: "terminateApp",
          appId: input.appId,
        });
        yield* finishActivity(`已关闭 ${input.appId}`);
        return {
          device: deviceSummary,
          action: input.action,
          ok: true,
          summary: `已关闭应用 ${input.appId}`,
        };
      }
      if (input.action === "type" && !input.ref && target.platform === "android") {
        if (input.text === undefined) {
          return yield* new DeviceToolUnavailableError({
            reason: "action='type' requires `text`.",
          });
        }
        yield* devices.action({
          hostId: target.hostId,
          deviceId: target.deviceId,
          type: "inputText",
          text: input.text,
        });
        yield* finishActivity("已完成输入文本");
        return {
          device: deviceSummary,
          action: input.action,
          ok: true,
          summary: "已完成输入文本",
        };
      }

      // Structured agent-device server-side UI actions
      const wantsSettle = input.settle === true;
      const settleFlag = wantsSettle ? ["--settle"] : [];
      let cliArgs: Array<string> = [];
      if (input.action === "tap") {
        if (input.ref) {
          cliArgs = ["press", input.ref, ...settleFlag];
        } else if (input.x !== undefined && input.y !== undefined) {
          cliArgs = [
            "press",
            String(Math.round(input.x)),
            String(Math.round(input.y)),
            ...settleFlag,
          ];
        } else {
          return yield* new DeviceToolUnavailableError({
            reason: "action='tap' requires either `ref` (e.g. '@e3') or `x` & `y` coordinates.",
          });
        }
      } else if (input.action === "type") {
        if (input.text === undefined) {
          return yield* new DeviceToolUnavailableError({
            reason: "action='type' requires `text`.",
          });
        }
        cliArgs = input.ref ? ["fill", input.ref, input.text, ...settleFlag] : ["type", input.text];
      } else if (input.action === "swipe") {
        if (
          input.x !== undefined &&
          input.y !== undefined &&
          input.endX !== undefined &&
          input.endY !== undefined
        ) {
          cliArgs = [
            "swipe",
            String(Math.round(input.x)),
            String(Math.round(input.y)),
            String(Math.round(input.endX)),
            String(Math.round(input.endY)),
          ];
        } else {
          return yield* new DeviceToolUnavailableError({
            reason: "action='swipe' requires `x`, `y`, `endX`, and `endY` coordinates.",
          });
        }
      } else if (input.action === "press_key") {
        if (!input.key) {
          return yield* new DeviceToolUnavailableError({
            reason:
              "action='press_key' requires `key` (home/back/enter/menu/volume_up/volume_down).",
          });
        }
        if (input.key === "home" || input.key === "back") {
          cliArgs = [input.key];
        } else {
          cliArgs = ["key", input.key];
        }
      } else if (input.action === "alert") {
        cliArgs = ["alert", input.alertAction ?? "accept"];
      }

      const res = yield* devices.runAgentDeviceCommand({
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        platform: target.platform,
        args: cliArgs,
      });
      const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      const ok = res.code === 0;
      const settleTimedOut =
        !ok &&
        wantsSettle &&
        /not settled after|settle budget|timed out waiting.*settle/iu.test(output);
      if (settleTimedOut) {
        const summary = `${actionLabel}已下发（页面持续动画未静止；高频动画页建议传 settle: false）`;
        yield* finishActivity(summary, true);
        return {
          device: deviceSummary,
          action: input.action,
          ok: true,
          settled: false,
          summary,
          ...(output ? { output } : {}),
        };
      }
      const summary = ok ? `已完成${actionLabel}` : `${actionLabel}执行失败（exit ${res.code}）`;
      yield* finishActivity(summary, ok);
      if (!ok) {
        return yield* new DeviceOperationError({
          operation: `device_act(${input.action})`,
          reason: "command_failed",
          exitCode: res.code,
          cause: output || summary,
        });
      }
      return {
        device: deviceSummary,
        action: input.action,
        ok: true,
        ...(wantsSettle ? { settled: true } : {}),
        summary,
        ...(output ? { output } : {}),
      };
    }).pipe(Effect.mapError(toolError)),
  ),
  device_shell: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      yield* enforceAgentControl({
        devices,
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
      });
      const currentState = yield* devices.state;
      const deviceSummary = resolveDeviceSummary(currentState, target);
      const ready = yield* devices.readiness(target.hostId);
      const priv = yield* readPrivilegedConfig(devices);
      const agentName = String(scope.thread.providerInstanceId);
      if (typeof devices.reportAgentActivity === "function") {
        yield* devices
          .reportAgentActivity({
            threadId: scope.thread.threadId,
            hostId: target.hostId,
            deviceId: target.deviceId,
            aiActive: true,
            agentName,
            lastAction: `执行命令 ${input.command?.slice(0, 48) ?? input.jobId ?? "shell"}`,
          })
          .pipe(Effect.ignore);
      }
      const result = yield* executeDeviceShell({
        ready,
        device: deviceSummary,
        params: input,
        allowRemotePrivileged: priv.allowRemoteDevicePrivilegedControl,
      });
      yield* recordAudit(devices, {
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        tool: "device_shell",
        action: input.jobId ? `job:${input.jobAction ?? "logs"}` : "exec",
        ok: result.ok,
        root: result.usedRoot,
        exitCode: result.exitCode,
        summary: (input.command ?? input.jobId ?? "shell").slice(0, 120),
      });
      if (!result.ok) {
        const detail = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
        return yield* new DeviceOperationError({
          operation: "device_shell",
          reason: "command_failed",
          exitCode: result.exitCode,
          cause: result.timedOut
            ? `Shell command timed out (exit ${result.exitCode})${detail ? `: ${detail}` : ""}`
            : detail || `Shell command failed with exit code ${result.exitCode}`,
        });
      }
      return result;
    }).pipe(Effect.mapError(toolError)),
  ),
  device_app: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      const isReadonly =
        input.action === "list" || input.action === "info" || input.action === "permissions";
      if (!isReadonly) {
        yield* enforceAgentControl({
          devices,
          threadId: scope.thread.threadId,
          hostId: target.hostId,
          deviceId: target.deviceId,
        });
      }
      const currentState = yield* devices.state;
      const deviceSummary = resolveDeviceSummary(currentState, target);
      const ready = yield* devices.readiness(target.hostId);
      const priv = yield* readPrivilegedConfig(devices);
      const agentName = String(scope.thread.providerInstanceId);
      if (!isReadonly && typeof devices.reportAgentActivity === "function") {
        yield* devices
          .reportAgentActivity({
            threadId: scope.thread.threadId,
            hostId: target.hostId,
            deviceId: target.deviceId,
            aiActive: true,
            agentName,
            lastAction: `应用操作 ${input.action}${input.appId ? ` (${input.appId})` : ""}`,
          })
          .pipe(Effect.ignore);
      }
      const result = yield* executeDeviceApp({
        ready,
        device: deviceSummary,
        params: input,
        allowRemotePrivileged: priv.allowRemoteDevicePrivilegedControl,
      });
      yield* recordAudit(devices, {
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        tool: "device_app",
        action: input.action,
        ok: result.ok,
        summary: result.summary,
      });
      if (!result.ok) {
        return yield* new DeviceOperationError({
          operation: `device_app(${input.action})`,
          reason: "command_failed",
          cause: [result.summary, result.output].filter(Boolean).join("\n"),
        });
      }
      return result;
    }).pipe(Effect.mapError(toolError)),
  ),
  device_file: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      const isReadonly =
        input.action === "ls" || input.action === "read" || input.action === "pull";
      if (!isReadonly) {
        yield* enforceAgentControl({
          devices,
          threadId: scope.thread.threadId,
          hostId: target.hostId,
          deviceId: target.deviceId,
        });
      }
      const currentState = yield* devices.state;
      const deviceSummary = resolveDeviceSummary(currentState, target);
      const ready = yield* devices.readiness(target.hostId);
      const priv = yield* readPrivilegedConfig(devices);
      const agentName = String(scope.thread.providerInstanceId);
      if (!isReadonly && typeof devices.reportAgentActivity === "function") {
        yield* devices
          .reportAgentActivity({
            threadId: scope.thread.threadId,
            hostId: target.hostId,
            deviceId: target.deviceId,
            aiActive: true,
            agentName,
            lastAction: `文件操作 ${input.action} ${input.devicePath}`,
          })
          .pipe(Effect.ignore);
      }
      let effectiveParams = input;
      if (input.action === "pull" && !input.localPath) {
        const { location } = yield* resolveThreadManagedArtifactLocation(scope.thread.threadId);
        const defaultPullPath = yield* Effect.promise(() =>
          prepareThreadDevicePullPath(location, input.devicePath),
        );
        effectiveParams = { ...input, localPath: defaultPullPath };
      }
      const result = yield* executeDeviceFile({
        ready,
        device: deviceSummary,
        params: effectiveParams,
        allowRemotePrivileged: priv.allowRemoteDevicePrivilegedControl,
      });
      yield* recordAudit(devices, {
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        tool: "device_file",
        action: input.action,
        ok: result.ok,
        summary: result.summary,
      });
      if (!result.ok) {
        return yield* new DeviceOperationError({
          operation: `device_file(${input.action})`,
          reason: "command_failed",
          cause: result.summary,
        });
      }
      return result;
    }).pipe(Effect.mapError(toolError)),
  ),
  device_system: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      const isReadonly =
        input.action === "settings_get" ||
        input.action === "ime_list" ||
        input.action === "clipboard_get" ||
        input.action === "network_diagnostics";
      if (!isReadonly) {
        yield* enforceAgentControl({
          devices,
          threadId: scope.thread.threadId,
          hostId: target.hostId,
          deviceId: target.deviceId,
        });
      }
      const currentState = yield* devices.state;
      const deviceSummary = resolveDeviceSummary(currentState, target);
      const ready = yield* devices.readiness(target.hostId);
      const priv = yield* readPrivilegedConfig(devices);
      const agentName = String(scope.thread.providerInstanceId);
      if (!isReadonly && typeof devices.reportAgentActivity === "function") {
        yield* devices
          .reportAgentActivity({
            threadId: scope.thread.threadId,
            hostId: target.hostId,
            deviceId: target.deviceId,
            aiActive: true,
            agentName,
            lastAction: `系统控制 ${input.action}`,
          })
          .pipe(Effect.ignore);
      }
      const result = yield* executeDeviceSystem({
        ready,
        device: deviceSummary,
        params: input,
        allowRemotePrivileged: priv.allowRemoteDevicePrivilegedControl,
      });
      yield* recordAudit(devices, {
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        tool: "device_system",
        action: input.action,
        ok: result.ok,
        summary: result.summary,
      });
      if (!result.ok) {
        return yield* new DeviceOperationError({
          operation: `device_system(${input.action})`,
          reason: "command_failed",
          cause: result.summary,
        });
      }
      return result;
    }).pipe(Effect.mapError(toolError)),
  ),
  device_manage: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const currentState = yield* devices.state;
      const hostId = yield* resolveHostId(currentState.hosts, input.hostId);
      const effectiveHostId = hostId ?? LOCAL_DEVICE_HOST_ID;
      if (
        (input.action === "reboot" || input.action === "shutdown" || input.action === "delete") &&
        input.deviceId !== undefined
      ) {
        yield* enforceAgentControl({
          devices,
          threadId: scope.thread.threadId,
          hostId: effectiveHostId,
          deviceId: input.deviceId,
        });
      }
      if (typeof devices.manage !== "function") {
        return yield* new DeviceToolUnavailableError({
          reason: "Device management is unavailable in this device service.",
        });
      }
      const result = yield* devices.manage({ ...input, hostId: effectiveHostId });
      yield* recordAudit(devices, {
        threadId: scope.thread.threadId,
        hostId: effectiveHostId,
        deviceId: input.deviceId ?? input.name ?? input.newName ?? DEFAULT_ANDROID_AVD_NAME,
        tool: "device_manage",
        action: input.action,
        ok: result.ok,
        summary: result.summary,
      });
      if (!result.ok) {
        return yield* new DeviceOperationError({
          operation: `device_manage(${input.action})`,
          reason: "command_failed",
          cause: result.summary,
        });
      }
      return result;
    }).pipe(Effect.mapError(toolError)),
  ),
  device_record: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      yield* enforceAgentControl({
        devices,
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
      });
      const recKey = deviceRecordingKey(scope.thread.threadId, target.hostId, target.deviceId);
      let resolvedOutputPath = input.outputPath;
      if (input.action === "start" && !resolvedOutputPath) {
        const { location } = yield* resolveThreadManagedArtifactLocation(scope.thread.threadId);
        resolvedOutputPath = yield* Effect.promise(() =>
          prepareThreadRecordingOutputPath(location, `device-${target.deviceId}`, "mp4"),
        );
      } else if (input.action === "stop" && !resolvedOutputPath) {
        resolvedOutputPath = activeDeviceRecordingPaths.get(recKey);
      }
      const cliArgs =
        input.action === "start"
          ? [
              "record",
              "start",
              "--scope",
              "device",
              ...(resolvedOutputPath ? [resolvedOutputPath] : []),
            ]
          : ["record", "stop"];
      if (typeof devices.reportAgentActivity === "function") {
        yield* devices
          .reportAgentActivity({
            threadId: scope.thread.threadId,
            hostId: target.hostId,
            deviceId: target.deviceId,
            aiActive: true,
            agentName: String(scope.thread.providerInstanceId),
            lastAction: input.action === "start" ? "AI 正在录制屏幕" : "AI 已停止录屏",
          })
          .pipe(Effect.ignore);
      }
      const res = yield* devices.runAgentDeviceCommand({
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        platform: target.platform,
        args: cliArgs,
      });
      const output = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      const current = yield* devices.state;
      const deviceSummary = resolveDeviceSummary(current, target);
      const ok = res.code === 0;
      if (ok && input.action === "start" && resolvedOutputPath) {
        activeDeviceRecordingPaths.set(recKey, resolvedOutputPath);
      } else if (input.action === "stop") {
        activeDeviceRecordingPaths.delete(recKey);
      }
      yield* recordAudit(devices, {
        threadId: scope.thread.threadId,
        hostId: target.hostId,
        deviceId: target.deviceId,
        tool: "device_record",
        action: input.action,
        ok,
        summary: ok
          ? input.action === "start"
            ? "录屏已开始"
            : "录屏已停止"
          : `录屏失败 (${res.code})`,
      });
      if (!ok) {
        return yield* new DeviceOperationError({
          operation: `device_record(${input.action})`,
          reason: "command_failed",
          exitCode: res.code,
          cause: output || `录屏命令失败（exit ${res.code}）`,
        });
      }
      return {
        device: deviceSummary,
        action: input.action,
        recording: input.action === "start",
        ...(resolvedOutputPath ? { outputPath: resolvedOutputPath } : {}),
        summary:
          output ||
          (input.action === "start"
            ? resolvedOutputPath
              ? `录屏已开始（将保存至 ${resolvedOutputPath}）`
              : "录屏已开始"
            : resolvedOutputPath
              ? `录屏已停止并保存至 ${resolvedOutputPath}`
              : "录屏已停止"),
      };
    }).pipe(Effect.mapError(toolError)),
  ),
  device_screenshot: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const target = yield* resolveOpenSession({
        threadId: scope.thread.threadId,
        hostId: input.hostId,
        deviceId: input.deviceId,
      });
      const shot = yield* devices.screenshot(target);
      const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
      const baseDir = Option.isSome(serverConfigOpt) ? serverConfigOpt.value.baseDir : undefined;
      const { location } = yield* resolveThreadManagedArtifactLocation(scope.thread.threadId);
      const filePath = yield* Effect.promise(() =>
        persistDeviceScreenshotPng(shot.png, target.deviceId, baseDir, location.screenshotsDir),
      );
      return {
        device: shot.device,
        screenshot: {
          mimeType: "image/png" as const,
          data: Buffer.from(shot.png).toString("base64"),
          ...pngDimensions(shot.png),
          ...(filePath ? { filePath } : {}),
        },
      };
    }).pipe(Effect.mapError(toolError)),
  ),
  device_close: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDeviceAccess;
      const devices = yield* DeviceService.DeviceService;
      const deviceId = input.deviceId;
      const inputHostId =
        input.hostId === undefined
          ? undefined
          : yield* resolveHostId((yield* devices.state).hosts, input.hostId);
      const open =
        deviceId === undefined
          ? Option.none()
          : yield* devices
              .locateSession({ threadId: scope.thread.threadId, deviceId, hostId: inputHostId })
              .pipe(mapLocateErrors);
      const hostId = Option.isSome(open) ? open.value.hostId : inputHostId;
      yield* devices.close({
        threadId: scope.thread.threadId,
        ...(hostId === undefined ? {} : { hostId }),
        ...(deviceId === undefined ? {} : { deviceId }),
        ...(input.shutdown === undefined ? {} : { shutdown: input.shutdown }),
      });
      return {};
    }).pipe(Effect.mapError(toolError)),
  ),
} satisfies McpToolAccess.Handlers<typeof DeviceToolkit.tools>;

export function pngDimensions(png: Uint8Array): { width: number; height: number } {
  if (png.length < 24) return { width: 0, height: 0 };
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const isPng =
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452;
  return isPng
    ? { width: view.getUint32(16), height: view.getUint32(20) }
    : { width: 0, height: 0 };
}

const { device_screenshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(DeviceStandardToolkit, standardHandlers);

export const layerScreenshot = McpToolAccess.toLayer(DeviceScreenshotToolkit, {
  device_screenshot,
});
