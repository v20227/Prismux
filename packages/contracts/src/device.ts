import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { ThreadId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

export const DevicePlatform = Schema.Literals(["ios", "android"]);
export type DevicePlatform = typeof DevicePlatform.Type;

export const DeviceHostId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type DeviceHostId = typeof DeviceHostId.Type;

export const LOCAL_DEVICE_HOST_ID = "local" as DeviceHostId;
export const LOCAL_DEVICE_HOST_LABEL = "This machine";
/** Global default shared Android AVD name managed as the single source of truth on local hosts. */
export const DEFAULT_ANDROID_AVD_NAME = "prismux_pixel";

export const DeviceImageVariant = Schema.Literals(["root", "playstore"]);
export type DeviceImageVariant = typeof DeviceImageVariant.Type;

const ConfiguredDeviceHostId = DeviceHostId.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
  Schema.makeFilter((id) => id !== "local" || "The local host id is reserved."),
);

export const SshDeviceHostConfig = Schema.Struct({
  // Hosts saved before Expo hosts existed carry no kind.
  kind: Schema.Literal("ssh").pipe(Schema.withDecodingDefaultKey(Effect.succeed("ssh" as const))),
  id: ConfiguredDeviceHostId,
  label: TrimmedNonEmptyString,
  target: TrimmedNonEmptyString.check(Schema.isPattern(/^[^\s-][^\s]*$/)),
  identityFile: Schema.optional(TrimmedNonEmptyString),
  port: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
});
export type SshDeviceHostConfig = typeof SshDeviceHostConfig.Type;

/**
 * Cloud simulators from Expo Simulators. Sessions bill the Expo account until
 * they stop, so every one is bounded. The Expo credential is not stored here.
 */
export const EasDeviceHostConfig = Schema.Struct({
  kind: Schema.Literal("eas"),
  id: ConfiguredDeviceHostId,
  label: TrimmedNonEmptyString,
  /** Expo project that sessions run under, when the project's app config does not name one. */
  appId: Schema.optional(TrimmedNonEmptyString),
  /**
   * Expo access token, kept in the secret store, or the secret provider to read
   * it from. When empty the server uses EXPO_TOKEN, then the `eas login` session.
   * This is `secretSetting` from settings.ts, which imports this module.
   */
  accessToken: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  /** Expo Simulators needs a paid Expo account, and allows sessions of at most 115 minutes. */
  maxSessionMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 115 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(30)),
  ),
  idleMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(10)),
  ),
  maxConcurrentSessions: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(2)),
  ),
}).check(
  // Expo requires the idle limit to be smaller than the session limit.
  Schema.makeFilter(
    (host: { readonly idleMinutes: number; readonly maxSessionMinutes: number }) =>
      host.idleMinutes < host.maxSessionMinutes ||
      "Idle minutes must be smaller than session minutes.",
  ),
);
export type EasDeviceHostConfig = typeof EasDeviceHostConfig.Type;

/**
 * Alpha: devices leased from a Simlock gateway (https://incubator.callstack.com/simlock).
 * T3 never installs Simlock; the gateway and its workers are the user's own.
 */
export const SimlockDeviceHostConfig = Schema.Struct({
  kind: Schema.Literal("simlock"),
  id: ConfiguredDeviceHostId,
  label: TrimmedNonEmptyString,
  /** The gateway's origin, such as https://gateway.example.ts.net:4700. */
  gatewayUrl: TrimmedNonEmptyString.check(Schema.isPattern(/^https?:\/\/[^\s/]+\/?$/)),
  /**
   * Leases, drives, watches, and takes input on its own leases. Kept in the secret store, or the
   * secret provider to read it from.
   */
  agentToken: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  maxLeases: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(2)),
  ),
  /** A lease the Device panel keeps alive ends this long after it started. */
  maxLeaseMinutes: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 240 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(60)),
  ),
});
export type SimlockDeviceHostConfig = typeof SimlockDeviceHostConfig.Type;

export type DeviceHostConfig = SshDeviceHostConfig | EasDeviceHostConfig | SimlockDeviceHostConfig;

const uniqueHostIds = Schema.makeFilter(
  (hosts: ReadonlyArray<{ readonly id: string }>) =>
    new Set(hosts.map((host) => host.id)).size === hosts.length ||
    "Device host ids must be unique.",
);

export const SshDeviceHostConfigs = Schema.Array(SshDeviceHostConfig).check(uniqueHostIds);

/**
 * Kept apart from the SSH hosts in settings: servers and clients from before
 * Expo hosts decode `deviceHosts` as SSH hosts and would reject the whole file
 * or snapshot over one Expo entry.
 */
export const EasDeviceHostConfigs = Schema.Array(EasDeviceHostConfig).check(uniqueHostIds);

/** Kept apart from the other host lists for the same reason as Expo hosts. */
export const SimlockDeviceHostConfigs = Schema.Array(SimlockDeviceHostConfig).check(uniqueHostIds);

export const DeviceEasAccountInput = Schema.Struct({
  /** A saved Expo host whose stored token is checked when no new token is given. */
  hostId: Schema.optional(DeviceHostId),
  accessToken: Schema.optional(SettingsSecretValue),
});
export type DeviceEasAccountInput = typeof DeviceEasAccountInput.Type;

export const DeviceEasAccount = Schema.Struct({
  signedInAs: Schema.String,
  credentialSource: Schema.Literals(["settings", "env", "eas-login"]),
  apps: Schema.Array(Schema.Struct({ id: Schema.String, fullName: Schema.String })),
});
export type DeviceEasAccount = typeof DeviceEasAccount.Type;

export const DeviceSimlockIdentityInput = Schema.Struct({
  /** Without one, the gateway this machine's agent-device points at. */
  gatewayUrl: Schema.optional(TrimmedString),
  /** A saved Simlock host whose stored token is checked when no new token is given. */
  hostId: Schema.optional(DeviceHostId),
  agentToken: Schema.optional(SettingsSecretValue),
});
export type DeviceSimlockIdentityInput = typeof DeviceSimlockIdentityInput.Type;

export const DeviceSimlockIdentity = Schema.Struct({
  gatewayUrl: Schema.String,
  /** The label the gateway gave the token. */
  signedInAs: Schema.String,
  /** `env`: this machine's AGENT_DEVICE_DAEMON_AUTH_TOKEN, used because it targets this gateway. */
  tokenSource: Schema.Literals(["entered", "settings", "env"]),
});
export type DeviceSimlockIdentity = typeof DeviceSimlockIdentity.Type;

export class DeviceSimlockIdentityError extends Schema.TaggedError<DeviceSimlockIdentityError>()(
  "DeviceSimlockIdentityError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** Checking an Expo credential failed; no device host is involved yet. */
export class DeviceEasAccountError extends Schema.TaggedError<DeviceEasAccountError>()(
  "DeviceEasAccountError",
  // No cause: this error reaches the browser, and the reason already says what Expo answered.
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export const DeviceId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type DeviceId = typeof DeviceId.Type;

export const DeviceSummary = Schema.Struct({
  hostId: DeviceHostId,
  id: DeviceId,
  platform: DevicePlatform,
  name: TrimmedNonEmptyString,
  version: Schema.String,
  booted: Schema.Boolean,
  physical: Schema.Boolean,
  isDefault: Schema.optional(Schema.Boolean),
  avdName: Schema.optional(Schema.String),
  imageTag: Schema.optional(Schema.String),
  apiLevel: Schema.optional(Schema.Int),
  supportsRoot: Schema.optional(Schema.Boolean),
  hasPlayStore: Schema.optional(Schema.Boolean),
  leaseCount: Schema.optional(Schema.Int),
});
export type DeviceSummary = typeof DeviceSummary.Type;

export const DevicePlatformAvailability = Schema.Struct({
  platform: DevicePlatform,
  available: Schema.Boolean,
  reason: Schema.optional(Schema.String),
});
export type DevicePlatformAvailability = typeof DevicePlatformAvailability.Type;

export const DeviceToolVersion = Schema.Struct({
  requiredVersion: Schema.String,
  installedVersions: Schema.Array(Schema.String),
  runningVersion: Schema.NullOr(Schema.String),
});
export type DeviceToolVersion = typeof DeviceToolVersion.Type;

export const DeviceToolVersions = Schema.Struct({
  hub: DeviceToolVersion,
  agent: DeviceToolVersion,
});
export type DeviceToolVersions = typeof DeviceToolVersions.Type;

const deviceHostSummaryFields = {
  id: DeviceHostId,
  label: TrimmedNonEmptyString,
  platforms: Schema.Array(DevicePlatformAvailability),
  tools: Schema.optional(DeviceToolVersions),
  toolInspectionError: Schema.optional(Schema.String),
  hubInstalled: Schema.Boolean,
  agentDeviceInstalled: Schema.Boolean,
};
const MachineDeviceHostSummary = Schema.Struct({
  ...deviceHostSummaryFields,
  kind: Schema.Literals(["local", "ssh"]),
});
const EasDeviceHostSummary = Schema.Struct({
  ...deviceHostSummaryFields,
  kind: Schema.Literal("eas"),
});
const SimlockDeviceHostSummary = Schema.Struct({
  ...deviceHostSummaryFields,
  kind: Schema.Literal("simlock"),
});
export const DeviceHostSummary = Schema.Union([
  MachineDeviceHostSummary,
  EasDeviceHostSummary,
  SimlockDeviceHostSummary,
]);
export type DeviceHostSummary = typeof DeviceHostSummary.Type;

export const DeviceHostStatus = Schema.Literals([
  "disabled",
  "idle",
  "installing",
  "starting",
  "ready",
  "failed",
]);
export type DeviceHostStatus = typeof DeviceHostStatus.Type;

export const DeviceRevealRequest = Schema.Struct({
  id: TrimmedNonEmptyString,
  force: Schema.optional(Schema.Boolean),
});
export type DeviceRevealRequest = typeof DeviceRevealRequest.Type;

export const DeviceSession = Schema.Struct({
  threadId: ThreadId,
  hostId: DeviceHostId,
  deviceId: DeviceId,
  platform: DevicePlatform,
  openedAt: Schema.String,
  revealRequest: Schema.optional(DeviceRevealRequest),
});
export type DeviceSession = typeof DeviceSession.Type;

export const DeviceSessionControlMode = Schema.Literals(["ai", "user"]);
export type DeviceSessionControlMode = typeof DeviceSessionControlMode.Type;

/** Aligned with PreviewAutomationTabOwner ("agent" | "human" | "unclaimed") for shared device control. */
export const DeviceControlOwner = Schema.Literals(["agent", "human", "unclaimed"]);
export type DeviceControlOwner = typeof DeviceControlOwner.Type;

export const DeviceControlReason = Schema.Literals([
  "humanControl",
  "agentMismatch",
  "interrupted",
  "closed",
]);
export type DeviceControlReason = typeof DeviceControlReason.Type;

export const DeviceSessionTouchIndicator = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  at: Schema.String,
});
export type DeviceSessionTouchIndicator = typeof DeviceSessionTouchIndicator.Type;

export const DeviceControlState = Schema.Struct({
  hostId: DeviceHostId,
  deviceId: DeviceId,
  owner: DeviceControlOwner,
  controllerThreadId: Schema.optional(ThreadId),
  controllerAgentName: Schema.optional(Schema.String),
  generation: Schema.Int,
  lastAction: Schema.optional(Schema.String),
  lastTouch: Schema.optional(DeviceSessionTouchIndicator),
  updatedAt: Schema.String,
});
export type DeviceControlState = typeof DeviceControlState.Type;

export const DeviceSessionActivity = Schema.Struct({
  threadId: ThreadId,
  hostId: DeviceHostId,
  deviceId: DeviceId,
  controlMode: DeviceSessionControlMode,
  aiActive: Schema.Boolean,
  owner: Schema.optional(DeviceControlOwner),
  generation: Schema.optional(Schema.Int),
  controllerAgentName: Schema.optional(Schema.String),
  lastAction: Schema.optional(Schema.String),
  lastTouch: Schema.optional(DeviceSessionTouchIndicator),
  updatedAt: Schema.String,
});
export type DeviceSessionActivity = typeof DeviceSessionActivity.Type;

export const DeviceBootstrapStepStatus = Schema.Literals([
  "pending",
  "running",
  "done",
  "skipped",
  "failed",
]);
export type DeviceBootstrapStepStatus = typeof DeviceBootstrapStepStatus.Type;

export const DeviceBootstrapStep = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  status: DeviceBootstrapStepStatus,
  detail: Schema.optional(Schema.String),
  /** Optional 0-100 intra-step progress percentage for long downloads or package installs. */
  progressPercent: Schema.optional(Schema.Number),
});
export type DeviceBootstrapStep = typeof DeviceBootstrapStep.Type;

export const DeviceBootstrapState = Schema.Struct({
  running: Schema.Boolean,
  /** True while performing an incremental environment inspection / re-verification pass. */
  inspecting: Schema.optional(Schema.Boolean),
  platform: Schema.Literals(["ios", "android", "auto"]),
  sdkRoot: Schema.NullOr(Schema.String),
  defaultSdkRoot: Schema.NullOr(Schema.String),
  /** Active/default Android system image variant currently configured on this host. */
  activeImageVariant: Schema.optional(DeviceImageVariant),
  /** Android system image variants completely installed (source.properties + system.img present). */
  installedVariants: Schema.optional(Schema.Array(DeviceImageVariant)),
  progressPercent: Schema.Number,
  currentStep: Schema.NullOr(Schema.String),
  summary: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  steps: Schema.Array(DeviceBootstrapStep),
  updatedAt: Schema.String,
});
export type DeviceBootstrapState = typeof DeviceBootstrapState.Type;

export const DeviceBootstrapInput = Schema.Struct({
  platform: Schema.optional(DevicePlatform),
  sdkRoot: Schema.optional(TrimmedNonEmptyString),
  avdName: Schema.optional(TrimmedNonEmptyString),
  apiLevel: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 28, maximum: 36 }))),
  imageVariant: Schema.optional(DeviceImageVariant),
  enableAgentAccess: Schema.optional(Schema.Boolean),
  autoCreateAvd: Schema.optional(Schema.Boolean),
});
export type DeviceBootstrapInput = typeof DeviceBootstrapInput.Type;

export const DeviceBootstrapInspectInput = Schema.Struct({
  sdkRoot: Schema.optional(TrimmedNonEmptyString),
  imageVariant: Schema.optional(DeviceImageVariant),
});
export type DeviceBootstrapInspectInput = typeof DeviceBootstrapInspectInput.Type;

export const DeviceSetControlInput = Schema.Struct({
  threadId: ThreadId,
  hostId: Schema.optional(DeviceHostId),
  deviceId: DeviceId,
  controlMode: DeviceSessionControlMode,
});
export type DeviceSetControlInput = typeof DeviceSetControlInput.Type;

export const DeviceLogsInput = Schema.Struct({
  hostId: Schema.optional(DeviceHostId),
  deviceId: DeviceId,
  platform: DevicePlatform,
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  filter: Schema.optional(TrimmedString),
});
export type DeviceLogsInput = typeof DeviceLogsInput.Type;

export const DeviceLogEntry = Schema.Struct({
  timestamp: Schema.String,
  level: Schema.String,
  tag: Schema.String,
  message: Schema.String,
});
export type DeviceLogEntry = typeof DeviceLogEntry.Type;

export const DeviceLogsResult = Schema.Struct({
  hostId: DeviceHostId,
  deviceId: DeviceId,
  platform: DevicePlatform,
  entries: Schema.Array(DeviceLogEntry),
  raw: Schema.String,
  readAt: Schema.String,
});
export type DeviceLogsResult = typeof DeviceLogsResult.Type;

export const DeviceHostStatuses = Schema.Record(
  DeviceHostId,
  Schema.Struct({
    status: DeviceHostStatus,
    detail: Schema.optional(Schema.String),
    androidDiscoveryIncomplete: Schema.optional(Schema.Boolean),
    incompletePlatforms: Schema.optional(Schema.Array(DevicePlatform)),
  }),
);

const deviceServiceStateFields = {
  supportsHostRetry: Schema.optional(Schema.Boolean),
  supportsToolUpdate: Schema.optional(Schema.Boolean),
  supportsToolInspection: Schema.optional(Schema.Boolean),
  /** Servers from before Expo hosts ignore `easDeviceHosts`, so clients offer them only when set. */
  supportsEasHosts: Schema.optional(Schema.Boolean),
  /** Servers from before Simlock hosts ignore `simlockDeviceHosts`. */
  supportsSimlockHosts: Schema.optional(Schema.Boolean),
  /** Servers that support one-click emulator/SDK bootstrap and live AI control telemetry. */
  supportsBootstrap: Schema.optional(Schema.Boolean),
  bootstrap: Schema.optional(DeviceBootstrapState),
  sessionActivities: Schema.optional(Schema.Array(DeviceSessionActivity)),
  controlStates: Schema.optional(Schema.Array(DeviceControlState)),
  hostStatus: DeviceHostStatus,
  hostStatusDetail: Schema.optional(Schema.String),
  hostStatuses: DeviceHostStatuses,
  devices: Schema.Array(DeviceSummary),
  sessions: Schema.Array(DeviceSession),
  bootingDevices: Schema.optional(
    Schema.Array(Schema.Struct({ ...DeviceSummary.fields, threadId: ThreadId })),
  ),
  onboardingCompleted: Schema.Boolean,
  agentAccessEnabled: Schema.Boolean,
  hubBasePath: Schema.String,
  revision: Schema.Int,
};

/**
 * Expo host summaries travel as `easHosts`: clients from before Expo hosts
 * decode `hosts` with a `local | ssh` kind and would reject the whole state.
 * Decoded, every host is in `hosts`.
 */
const DeviceServiceStateWire = Schema.Struct({
  ...deviceServiceStateFields,
  hosts: Schema.Array(MachineDeviceHostSummary),
  easHosts: Schema.optional(Schema.Array(EasDeviceHostSummary)),
  simlockHosts: Schema.optional(Schema.Array(SimlockDeviceHostSummary)),
});
const DeviceServiceStateDecoded = Schema.Struct({
  ...deviceServiceStateFields,
  hosts: Schema.Array(DeviceHostSummary),
});

export const DeviceServiceState = DeviceServiceStateWire.pipe(
  Schema.decodeTo(
    Schema.toType(DeviceServiceStateDecoded),
    SchemaTransformation.transform<
      typeof DeviceServiceStateDecoded.Type,
      typeof DeviceServiceStateWire.Type
    >({
      decode: ({ easHosts, simlockHosts, ...state }) => ({
        ...state,
        hosts: [...state.hosts, ...(easHosts ?? []), ...(simlockHosts ?? [])],
      }),
      encode: (state) => ({
        ...state,
        hosts: state.hosts.filter(
          (host): host is typeof MachineDeviceHostSummary.Type =>
            host.kind === "local" || host.kind === "ssh",
        ),
        easHosts: state.hosts.filter(
          (host): host is typeof EasDeviceHostSummary.Type => host.kind === "eas",
        ),
        simlockHosts: state.hosts.filter(
          (host): host is typeof SimlockDeviceHostSummary.Type => host.kind === "simlock",
        ),
      }),
    }),
  ),
);
export type DeviceServiceState = typeof DeviceServiceState.Type;

export const DeviceListInput = Schema.Struct({
  updateTool: Schema.optional(Schema.Literals(["hub", "agent"])),
  inspectOnly: Schema.optional(Schema.Boolean),
  retryHostId: Schema.optional(DeviceHostId),
});
export type DeviceListInput = typeof DeviceListInput.Type;

export const DeviceConfigureInput = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  agentAccessEnabled: Schema.optional(Schema.Boolean),
  onboardingCompleted: Schema.optional(Schema.Boolean),
});
export type DeviceConfigureInput = typeof DeviceConfigureInput.Type;

export const DeviceOpenInput = Schema.Struct({
  threadId: ThreadId,
  hostId: Schema.optional(DeviceHostId),
  /** Omit to open or auto-create the global default shared emulator (`prismux_pixel`). */
  deviceId: Schema.optional(DeviceId),
  platform: Schema.optional(DevicePlatform),
  /** Boot the simulator or emulator when it is not running. Defaults to true. */
  boot: Schema.optional(Schema.Boolean),
  /** Force the user's Device panel sidebar to reveal this device when opened by an agent. */
  reveal: Schema.optional(Schema.Boolean),
  /** Preferred BCP-47 UI locale (e.g. "zh-CN", "en-US") to sync into the emulator on boot/open. */
  preferredLocale: Schema.optional(TrimmedNonEmptyString),
});
export type DeviceOpenInput = typeof DeviceOpenInput.Type;

export const DeviceCloseInput = Schema.Struct({
  hostId: Schema.optional(DeviceHostId),
  threadId: ThreadId,
  /** Omit to close every device session for the thread. */
  deviceId: Schema.optional(DeviceId),
  /** Also shut the simulator or emulator down. Defaults to false. */
  shutdown: Schema.optional(Schema.Boolean),
});
export type DeviceCloseInput = typeof DeviceCloseInput.Type;

export const DeviceShutdownInput = Schema.Struct({
  hostId: Schema.optional(DeviceHostId),
  deviceId: DeviceId,
  platform: DevicePlatform,
});
export type DeviceShutdownInput = typeof DeviceShutdownInput.Type;

export const DeviceAppearance = Schema.Literals(["light", "dark"]);
export type DeviceAppearance = typeof DeviceAppearance.Type;

export const DeviceTextSize = Schema.Literals(["small", "default", "large", "extra-large"]);
export type DeviceTextSize = typeof DeviceTextSize.Type;

export const DeviceColorFilter = Schema.Literals([
  "none",
  "grayscale",
  "red-green",
  "green-red",
  "blue-yellow",
]);
export type DeviceColorFilter = typeof DeviceColorFilter.Type;

export const DeviceOrientation = Schema.Literals([
  "portrait",
  "landscape_left",
  "portrait_upside_down",
  "landscape_right",
]);
export type DeviceOrientation = typeof DeviceOrientation.Type;

export const DeviceNetworkDiagnostics = Schema.Struct({
  activeNetwork: Schema.Literals(["wifi", "mobile", "ethernet", "none", "unknown"]),
  wifiEnabled: Schema.optional(Schema.Boolean),
  mobileDataEnabled: Schema.optional(Schema.Boolean),
  airplaneMode: Schema.optional(Schema.Boolean),
  httpProxy: Schema.optional(Schema.NullOr(Schema.String)),
  hostProxyDetected: Schema.optional(Schema.NullOr(Schema.String)),
  dnsServers: Schema.optional(Schema.Array(Schema.String)),
  reversePorts: Schema.optional(Schema.Array(Schema.String)),
});
export type DeviceNetworkDiagnostics = typeof DeviceNetworkDiagnostics.Type;

export const DeviceSettings = Schema.Struct({
  appearance: Schema.optional(DeviceAppearance),
  textSize: Schema.optional(DeviceTextSize),
  reduceMotion: Schema.optional(Schema.Boolean),
  increaseContrast: Schema.optional(Schema.Boolean),
  reduceTransparency: Schema.optional(Schema.Boolean),
  showBorders: Schema.optional(Schema.Boolean),
  voiceOver: Schema.optional(Schema.Boolean),
  liquidGlass: Schema.optional(Schema.Literals(["clear", "tinted"])),
  colorFilter: Schema.optional(DeviceColorFilter),
  orientation: Schema.optional(DeviceOrientation),
  locale: Schema.optional(Schema.String),
  activeIme: Schema.optional(Schema.String),
  rootEnabled: Schema.optional(Schema.Boolean),
  networkEnabled: Schema.optional(Schema.Boolean),
  networkDiagnostics: Schema.optional(DeviceNetworkDiagnostics),
  location: Schema.optional(
    Schema.NullOr(Schema.Struct({ latitude: Schema.Number, longitude: Schema.Number })),
  ),
});
export type DeviceSettings = typeof DeviceSettings.Type;

export const DeviceForegroundApp = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
});
export type DeviceForegroundApp = typeof DeviceForegroundApp.Type;

export const DeviceDetail = Schema.Struct({
  hostId: DeviceHostId,
  deviceId: DeviceId,
  settings: DeviceSettings,
  foregroundApp: Schema.NullOr(DeviceForegroundApp),
  readAt: Schema.String,
});
export type DeviceDetail = typeof DeviceDetail.Type;

export const DevicePermission = Schema.Literals([
  "camera",
  "microphone",
  "photos",
  "contacts",
  "calendar",
  "reminders",
  "location",
  "notifications",
  "motion",
  "media-library",
  "faceid",
]);
export type DevicePermission = typeof DevicePermission.Type;

const DeviceTarget = {
  hostId: Schema.optional(DeviceHostId),
  deviceId: DeviceId,
};

export const DeviceActionInput = Schema.Union([
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setAppearance"),
    value: DeviceAppearance,
  }),
  Schema.Struct({ ...DeviceTarget, type: Schema.Literal("setTextSize"), value: DeviceTextSize }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setToggle"),
    setting: Schema.Literals([
      "reduceMotion",
      "increaseContrast",
      "reduceTransparency",
      "showBorders",
      "voiceOver",
      "networkEnabled",
    ]),
    value: Schema.Boolean,
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setLiquidGlass"),
    value: Schema.Literals(["clear", "tinted"]),
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setColorFilter"),
    value: DeviceColorFilter,
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setOrientation"),
    value: DeviceOrientation,
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setLocation"),
    latitude: Schema.Number.check(Schema.isBetween({ minimum: -90, maximum: 90 })),
    longitude: Schema.Number.check(Schema.isBetween({ minimum: -180, maximum: 180 })),
  }),
  Schema.Struct({ ...DeviceTarget, type: Schema.Literal("clearLocation") }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setPermission"),
    appId: TrimmedNonEmptyString,
    permission: DevicePermission,
    decision: Schema.Literals(["grant", "revoke", "reset"]),
  }),
  Schema.Struct({ ...DeviceTarget, type: Schema.Literal("openUrl"), url: TrimmedNonEmptyString }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("launchApp"),
    appId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("terminateApp"),
    appId: TrimmedNonEmptyString,
  }),
  Schema.Struct({ ...DeviceTarget, type: Schema.Literal("shake") }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("sendPush"),
    appId: TrimmedNonEmptyString,
    payload: Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Unknown)]),
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setLocale"),
    locale: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setProxy"),
    proxy: Schema.NullOr(TrimmedString),
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("syncHostProxy"),
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("reversePort"),
    devicePort: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    hostPort: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("removeReversePort"),
    devicePort: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("inputText"),
    text: Schema.String,
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("restoreIme"),
  }),
  Schema.Struct({
    ...DeviceTarget,
    type: Schema.Literal("setIme"),
    imeId: TrimmedNonEmptyString,
  }),
]);
export type DeviceActionInput = typeof DeviceActionInput.Type;
export type DeviceActionType = DeviceActionInput["type"];

export const DeviceDetailInput = Schema.Struct(DeviceTarget);
export type DeviceDetailInput = typeof DeviceDetailInput.Type;

export class DeviceHostUnavailableError extends Schema.TaggedError<DeviceHostUnavailableError>()(
  "DeviceHostUnavailableError",
  {
    hostId: DeviceHostId,
    /** The host's name in Settings, which the message shows instead of its id. */
    hostLabel: Schema.optional(Schema.String),
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `${this.hostLabel ?? `Device host ${this.hostId}`} is unavailable: ${this.reason}`;
  }
}

export class DevicePlatformUnavailableError extends Schema.TaggedError<DevicePlatformUnavailableError>()(
  "DevicePlatformUnavailableError",
  {
    hostId: DeviceHostId,
    platform: DevicePlatform,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `${this.platform} devices are unavailable on host ${this.hostId}: ${this.reason}`;
  }
}

export class DeviceNotFoundError extends Schema.TaggedError<DeviceNotFoundError>()(
  "DeviceNotFoundError",
  {
    hostId: DeviceHostId,
    deviceId: DeviceId,
  },
) {
  override get message(): string {
    return `Device ${this.deviceId} was not found on host ${this.hostId}.`;
  }
}

export class DeviceBootError extends Schema.TaggedError<DeviceBootError>()("DeviceBootError", {
  hostId: DeviceHostId,
  deviceId: DeviceId,
  reason: Schema.Literals(["disk_space", "timeout", "launch_failed"]),
  diagnostics: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    const explanation = {
      disk_space: "There is not enough free disk space on its device host.",
      timeout: "The device did not become ready in time.",
      launch_failed: "The simulator or emulator could not start.",
    }[this.reason];
    const summary = `Device ${this.deviceId} failed to boot: ${explanation}`;
    return this.diagnostics
      ? `${summary}\n\n${this.diagnostics}`
      : `${summary} The device host sent no details. Try again or open another device; if it keeps failing, check the device on that host.`;
  }
}

export class DeviceOperationError extends Schema.TaggedError<DeviceOperationError>()(
  "DeviceOperationError",
  {
    operation: Schema.String,
    reason: Schema.Literals([
      "command_failed",
      "request_failed",
      "invalid_payload",
      "settings_failed",
      "hub_rejected",
      "package_manager_missing",
    ]),
    exitCode: Schema.optional(Schema.Number),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const explanation = {
      command_failed: `The device command failed${this.exitCode === undefined ? "" : ` (exit code ${this.exitCode})`}.`,
      request_failed: "Could not communicate with device support. Try refreshing devices.",
      invalid_payload: "The device request could not be encoded.",
      settings_failed: "Could not read or save device settings.",
      hub_rejected: "The device hub could not complete the request.",
      package_manager_missing:
        "Device support needs npm, which is not on the Prismux server's PATH. Install npm (it comes with Node.js from nodejs.org), restart Prismux, then retry.",
    }[this.reason];
    const detail =
      typeof this.cause === "string" && this.cause.trim().length > 0 ? ` ${this.cause.trim()}` : "";
    return `Device ${this.operation} failed: ${explanation}${detail}`;
  }
}

export class DeviceActionUnavailableError extends Schema.TaggedError<DeviceActionUnavailableError>()(
  "DeviceActionUnavailableError",
  {
    operation: Schema.String,
    platform: DevicePlatform,
    reason: Schema.Literals(["unsupported", "helper_missing"]),
  },
) {
  override get message(): string {
    return this.reason === "helper_missing"
      ? `Device ${this.operation} requires a helper missing from this install. Set up device support again.`
      : `Device ${this.operation} is not supported on ${this.platform}.`;
  }
}

export class DeviceControlInterruptedError extends Schema.TaggedError<DeviceControlInterruptedError>()(
  "DeviceControlInterruptedError",
  {
    hostId: DeviceHostId,
    deviceId: DeviceId,
    reason: DeviceControlReason,
    generation: Schema.optional(Schema.Int),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "humanControl":
        return "A human controls this device. Wait until they return control to the agent.";
      case "agentMismatch":
        return "Another agent session controls this device. Wait until it finishes or use a dedicated device clone.";
      case "closed":
        return "This device session is closed. Call device_open first.";
      case "interrupted":
        return "Device control changed. Call device_inspect to take a fresh snapshot before trying again.";
    }
  }
}

export const DeviceError = Schema.Union([
  DeviceHostUnavailableError,
  DevicePlatformUnavailableError,
  DeviceNotFoundError,
  DeviceBootError,
  DeviceOperationError,
  DeviceActionUnavailableError,
  DeviceControlInterruptedError,
]);
export type DeviceError = typeof DeviceError.Type;

export const DeviceAvdInfo = Schema.Struct({
  name: TrimmedNonEmptyString,
  isDefault: Schema.Boolean,
  running: Schema.Boolean,
  serial: Schema.optional(Schema.String),
  apiLevel: Schema.optional(Schema.Int),
  imageTag: Schema.optional(Schema.String),
  abi: Schema.optional(Schema.String),
  deviceProfile: Schema.optional(Schema.String),
  supportsRoot: Schema.Boolean,
  hasPlayStore: Schema.Boolean,
  path: Schema.optional(Schema.String),
});
export type DeviceAvdInfo = typeof DeviceAvdInfo.Type;

export const DeviceManageInput = Schema.Struct({
  hostId: Schema.optional(DeviceHostId),
  action: Schema.Literals([
    "list_avds",
    "create",
    "clone",
    "rename",
    "delete",
    "reboot",
    "shutdown",
    "upgrade_image",
  ]),
  name: Schema.optional(TrimmedNonEmptyString),
  sourceName: Schema.optional(TrimmedNonEmptyString),
  newName: Schema.optional(TrimmedNonEmptyString),
  deviceId: Schema.optional(DeviceId),
  platform: Schema.optional(DevicePlatform),
  imageVariant: Schema.optional(DeviceImageVariant),
  apiLevel: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 28, maximum: 36 }))),
  confirmDefaultDelete: Schema.optional(Schema.Boolean),
});
export type DeviceManageInput = typeof DeviceManageInput.Type;

export const DeviceManageResult = Schema.Struct({
  action: DeviceManageInput.fields.action,
  ok: Schema.Boolean,
  summary: Schema.String,
  avds: Schema.optional(Schema.Array(DeviceAvdInfo)),
  targetName: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});
export type DeviceManageResult = typeof DeviceManageResult.Type;

export const DeviceToolListResult = Schema.Struct({
  hostStatuses: DeviceHostStatuses,
  hosts: Schema.Array(DeviceHostSummary),
  devices: Schema.Array(DeviceSummary),
  open: Schema.Array(Schema.Struct({ hostId: DeviceHostId, deviceId: DeviceId })),
});
export type DeviceToolListResult = typeof DeviceToolListResult.Type;

export const DeviceToolOpenInput = Schema.Struct({
  deviceId: Schema.optional(
    DeviceId.annotate({
      description: "Device id from `device_list`. Default: the booted or last used device.",
    }),
  ),
  platform: Schema.optional(
    DevicePlatform.annotate({
      description: "Needed with no `deviceId` when both platforms exist.",
    }),
  ),
  hostId: Schema.optional(
    DeviceHostId.annotate({ description: "Host from `device_list`. Default local." }),
  ),
  reveal: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Reveal the device immediately in the user's right sidebar panel. Defaults to true.",
    }),
  ),
  autoCreateAvd: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "When local Android SDK is installed but has no AVD yet, create a default Pixel AVD automatically. Defaults to true.",
    }),
  ),
  preferredVariant: Schema.optional(
    DeviceImageVariant.annotate({
      description:
        "Preferred Android image edition when `deviceId` is omitted: `root` (`google_apis`, root shell & /data/data access) or `playstore` (`google_apis_playstore`, Play Store release testing, non-root).",
    }),
  ),
});
export type DeviceToolOpenInput = typeof DeviceToolOpenInput.Type;

export const DeviceToolOpenResult = Schema.Struct({
  device: DeviceSummary,
  agentDevice: Schema.Struct({
    command: Schema.String,
    targetArgs: Schema.Array(Schema.String),
    session: Schema.String,
  }),
  quickStart: Schema.String,
});
export type DeviceToolOpenResult = typeof DeviceToolOpenResult.Type;

export const DeviceToolTargetInput = Schema.Struct({
  deviceId: Schema.optional(
    DeviceId.annotate({
      description: "Device. Default: the last one opened here.",
    }),
  ),
  hostId: Schema.optional(DeviceHostId),
});
export type DeviceToolTargetInput = typeof DeviceToolTargetInput.Type;

export const DeviceToolScreenshotResult = Schema.Struct({
  device: DeviceSummary,
  screenshot: Schema.Struct({
    mimeType: Schema.Literal("image/png"),
    data: Schema.String,
    width: Schema.Int,
    height: Schema.Int,
    filePath: Schema.optional(Schema.String),
  }),
});
export type DeviceToolScreenshotResult = typeof DeviceToolScreenshotResult.Type;

export const DeviceToolInspectInput = Schema.Struct({
  deviceId: Schema.optional(
    DeviceId.annotate({
      description: "Open device id. Defaults to the last opened device in this thread.",
    }),
  ),
  hostId: Schema.optional(DeviceHostId),
  mode: Schema.optional(
    Schema.Literals(["snapshot", "logs", "apps", "window_stack", "processes", "network"]).annotate({
      description:
        "`snapshot` returns interactive accessibility tree (@eN refs) + foreground app; `logs` returns Android logcat / iOS simulator logs; `apps` lists installed apps; `window_stack` returns Activity/Window stack; `processes` returns processes & memory; `network` returns network & proxy diagnostics. Defaults to `snapshot`.",
    }),
  ),
  filter: Schema.optional(
    TrimmedString.annotate({
      description: "Optional substring filter for logs (package name, tag, or keyword).",
    }),
  ),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })).annotate({
      description: "Max log lines to return when mode=`logs`. Default 120.",
    }),
  ),
  level: Schema.optional(
    Schema.Literals(["V", "D", "I", "W", "E", "F"]).annotate({
      description:
        "Minimum Android logcat severity when mode=`logs` (`V` < `D` < `I` < `W` < `E` < `F`; e.g. `W` keeps warnings and errors only).",
    }),
  ),
  hideSystemNoise: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Filter noisy Android system/GMS background tags when mode=`logs`. Defaults to true unless an explicit filter targets them.",
    }),
  ),
  raw: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Include raw unparsed `logsRaw` alongside structured `logs` when mode=`logs`. Defaults to false to avoid duplicate output truncation.",
    }),
  ),
  includeScreenshot: Schema.optional(
    Schema.Boolean.annotate({
      description: "Include a PNG screenshot alongside snapshot output. Default false.",
    }),
  ),
});
export type DeviceToolInspectInput = typeof DeviceToolInspectInput.Type;

export const DeviceToolInspectResult = Schema.Struct({
  device: DeviceSummary,
  mode: Schema.Literals(["snapshot", "logs", "apps", "window_stack", "processes", "network"]),
  foregroundApp: Schema.optional(Schema.NullOr(DeviceForegroundApp)),
  snapshot: Schema.optional(Schema.String),
  logs: Schema.optional(Schema.Array(DeviceLogEntry)),
  logsRaw: Schema.optional(Schema.String),
  apps: Schema.optional(Schema.Array(Schema.String)),
  windowStack: Schema.optional(Schema.String),
  processes: Schema.optional(Schema.String),
  network: Schema.optional(DeviceNetworkDiagnostics),
  generation: Schema.optional(Schema.Int),
  screenshot: Schema.optional(
    Schema.Struct({
      mimeType: Schema.Literal("image/png"),
      data: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
      filePath: Schema.optional(Schema.String),
    }),
  ),
});
export type DeviceToolInspectResult = typeof DeviceToolInspectResult.Type;

export const DeviceToolActInput = Schema.Struct({
  deviceId: Schema.optional(
    DeviceId.annotate({
      description: "Open device id. Defaults to the last opened device in this thread.",
    }),
  ),
  hostId: Schema.optional(DeviceHostId),
  action: Schema.Literals([
    "launch_app",
    "terminate_app",
    "open_url",
    "tap",
    "type",
    "swipe",
    "press_key",
    "alert",
    "appearance",
  ]).annotate({
    description: "Structured UI/device action executed server-side without requiring a shell.",
  }),
  ref: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Accessibility element ref from `device_inspect` (e.g. `@e3`) for `tap` / `type`.",
    }),
  ),
  x: Schema.optional(
    Schema.Number.annotate({ description: "Screen X coordinate (points/pixels)." }),
  ),
  y: Schema.optional(
    Schema.Number.annotate({ description: "Screen Y coordinate (points/pixels)." }),
  ),
  endX: Schema.optional(Schema.Number.annotate({ description: "Swipe end X coordinate." })),
  endY: Schema.optional(Schema.Number.annotate({ description: "Swipe end Y coordinate." })),
  text: Schema.optional(Schema.String.annotate({ description: "Text to type for `type` action." })),
  appId: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Bundle ID (iOS) or package name (Android) for `launch_app` / `terminate_app`.",
    }),
  ),
  url: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: "Deep link or http(s) URL for `open_url`." }),
  ),
  key: Schema.optional(
    Schema.Literals(["home", "back", "enter", "menu", "volume_up", "volume_down"]).annotate({
      description: "Hardware/system key for `press_key`.",
    }),
  ),
  alertAction: Schema.optional(
    Schema.Literals(["accept", "dismiss"]).annotate({
      description: "System alert button choice for `alert`.",
    }),
  ),
  appearance: Schema.optional(DeviceAppearance),
  settle: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Wait for UI animations to settle before returning. Defaults to false for fast, non-blocking interactions (avoids ~10s stalls on pages with continuous requestAnimationFrame/HUD animations); pass true when waiting for a navigation transition.",
    }),
  ),
});
export type DeviceToolActInput = typeof DeviceToolActInput.Type;

export const DeviceToolActResult = Schema.Struct({
  device: DeviceSummary,
  action: Schema.String,
  ok: Schema.Boolean,
  summary: Schema.String,
  settled: Schema.optional(Schema.Boolean),
  output: Schema.optional(Schema.String),
});
export type DeviceToolActResult = typeof DeviceToolActResult.Type;

export const DeviceToolRecordInput = Schema.Struct({
  deviceId: Schema.optional(DeviceId),
  hostId: Schema.optional(DeviceHostId),
  action: Schema.Literals(["start", "stop"]),
  outputPath: Schema.optional(TrimmedNonEmptyString),
});
export type DeviceToolRecordInput = typeof DeviceToolRecordInput.Type;

export const DeviceToolRecordResult = Schema.Struct({
  device: DeviceSummary,
  action: Schema.Literals(["start", "stop"]),
  recording: Schema.Boolean,
  outputPath: Schema.optional(Schema.String),
  summary: Schema.String,
});
export type DeviceToolRecordResult = typeof DeviceToolRecordResult.Type;

export const DeviceToolCloseInput = Schema.Struct({
  deviceId: Schema.optional(
    DeviceId.annotate({
      description: "Device to close. None: close all here.",
    }),
  ),
  hostId: Schema.optional(DeviceHostId),
  shutdown: Schema.optional(
    Schema.Boolean.annotate({
      description: "Also turn it off. Default false.",
    }),
  ),
});
export type DeviceToolCloseInput = typeof DeviceToolCloseInput.Type;

export class DeviceToolUnavailableError extends Schema.TaggedError<DeviceToolUnavailableError>()(
  "DeviceToolUnavailableError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export const DeviceToolStatusResult = Schema.Struct({
  device: DeviceSummary,
  control: Schema.Struct({
    owner: DeviceControlOwner,
    ownedByCaller: Schema.Boolean,
    controllerThreadId: Schema.optional(ThreadId),
    controllerAgentName: Schema.optional(Schema.String),
    generation: Schema.Int,
    lastAction: Schema.optional(Schema.String),
    updatedAt: Schema.String,
  }),
  capabilities: Schema.Struct({
    supportsRoot: Schema.Boolean,
    hasPlayStore: Schema.Boolean,
    privilegedControlAllowed: Schema.Boolean,
    isLocalHost: Schema.Boolean,
  }),
  settings: Schema.optional(DeviceSettings),
});
export type DeviceToolStatusResult = typeof DeviceToolStatusResult.Type;

export const DeviceToolShellInput = Schema.Struct({
  deviceId: Schema.optional(DeviceId),
  hostId: Schema.optional(DeviceHostId),
  command: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Shell command to execute on the device (e.g. `id`, `dumpsys activity`).",
    }),
  ),
  root: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Run as uid 0 (root) when supported on local emulator. Defaults to true on local root-capable emulators.",
    }),
  ),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 120_000 })).annotate({
      description: "Command timeout in milliseconds. Default 15000.",
    }),
  ),
  maxOutputBytes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 262_144 })).annotate({
      description: "Max stdout/stderr bytes returned. Default 65536.",
    }),
  ),
  background: Schema.optional(
    Schema.Boolean.annotate({
      description: "Start a background streaming process and return its `jobId`.",
    }),
  ),
  jobId: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Existing background job id to read logs from or stop.",
    }),
  ),
  jobAction: Schema.optional(
    Schema.Literals(["status", "logs", "stop"]).annotate({
      description: "Operation on an existing `jobId`.",
    }),
  ),
});
export type DeviceToolShellInput = typeof DeviceToolShellInput.Type;

export const DeviceToolShellResult = Schema.Struct({
  device: DeviceSummary,
  ok: Schema.Boolean,
  exitCode: Schema.Int,
  uid: Schema.optional(Schema.Int),
  usedRoot: Schema.Boolean,
  stdout: Schema.String,
  stderr: Schema.String,
  truncated: Schema.Boolean,
  timedOut: Schema.Boolean,
  jobId: Schema.optional(Schema.String),
  running: Schema.optional(Schema.Boolean),
});
export type DeviceToolShellResult = typeof DeviceToolShellResult.Type;

export const DeviceToolAppInput = Schema.Struct({
  deviceId: Schema.optional(DeviceId),
  hostId: Schema.optional(DeviceHostId),
  action: Schema.Literals([
    "install",
    "uninstall",
    "clear_data",
    "start",
    "stop",
    "list",
    "info",
    "permissions",
    "list_data",
  ]),
  apkPathOrUrl: Schema.optional(TrimmedNonEmptyString),
  reinstall: Schema.optional(Schema.Boolean),
  grantPermissions: Schema.optional(Schema.Boolean),
  appId: Schema.optional(TrimmedNonEmptyString),
  activity: Schema.optional(TrimmedNonEmptyString),
  subpath: Schema.optional(TrimmedString),
  thirdPartyOnly: Schema.optional(Schema.Boolean),
});
export type DeviceToolAppInput = typeof DeviceToolAppInput.Type;

export const DeviceToolAppResult = Schema.Struct({
  device: DeviceSummary,
  action: DeviceToolAppInput.fields.action,
  ok: Schema.Boolean,
  summary: Schema.String,
  packages: Schema.optional(Schema.Array(Schema.String)),
  permissions: Schema.optional(Schema.Array(Schema.String)),
  entries: Schema.optional(Schema.Array(Schema.String)),
  output: Schema.optional(Schema.String),
});
export type DeviceToolAppResult = typeof DeviceToolAppResult.Type;

export const DeviceToolFileInput = Schema.Struct({
  deviceId: Schema.optional(DeviceId),
  hostId: Schema.optional(DeviceHostId),
  action: Schema.Literals(["push", "pull", "ls", "read", "rm"]),
  localPath: Schema.optional(TrimmedNonEmptyString),
  devicePath: TrimmedNonEmptyString,
  root: Schema.optional(Schema.Boolean),
  maxBytes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 256, maximum: 262_144 }))),
});
export type DeviceToolFileInput = typeof DeviceToolFileInput.Type;

export const DeviceToolFileResult = Schema.Struct({
  device: DeviceSummary,
  action: DeviceToolFileInput.fields.action,
  ok: Schema.Boolean,
  summary: Schema.String,
  localPath: Schema.optional(Schema.String),
  entries: Schema.optional(Schema.Array(Schema.String)),
  content: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
});
export type DeviceToolFileResult = typeof DeviceToolFileResult.Type;

export const DeviceToolSystemInput = Schema.Struct({
  deviceId: Schema.optional(DeviceId),
  hostId: Schema.optional(DeviceHostId),
  action: Schema.Literals([
    "settings_get",
    "settings_put",
    "ime_list",
    "ime_set",
    "ime_restore",
    "input_text",
    "input_key",
    "clipboard_get",
    "clipboard_set",
    "permission_grant",
    "permission_revoke",
    "appops",
    "proxy_set",
    "proxy_sync",
    "port_reverse",
    "port_reverse_remove",
    "locale_set",
    "network_diagnostics",
    "broadcast",
  ]),
  namespace: Schema.optional(Schema.Literals(["system", "secure", "global"])),
  key: Schema.optional(TrimmedNonEmptyString),
  value: Schema.optional(Schema.String),
  imeId: Schema.optional(TrimmedNonEmptyString),
  text: Schema.optional(Schema.String),
  keycode: Schema.optional(TrimmedNonEmptyString),
  appId: Schema.optional(TrimmedNonEmptyString),
  permission: Schema.optional(TrimmedNonEmptyString),
  appopsOp: Schema.optional(TrimmedNonEmptyString),
  appopsMode: Schema.optional(Schema.Literals(["allow", "deny", "ignore", "default"])),
  proxy: Schema.optional(Schema.NullOr(TrimmedString)),
  devicePort: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  hostPort: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  locale: Schema.optional(TrimmedNonEmptyString),
  broadcastAction: Schema.optional(TrimmedNonEmptyString),
  broadcastExtras: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type DeviceToolSystemInput = typeof DeviceToolSystemInput.Type;

export const DeviceToolSystemResult = Schema.Struct({
  device: DeviceSummary,
  action: DeviceToolSystemInput.fields.action,
  ok: Schema.Boolean,
  summary: Schema.String,
  value: Schema.optional(Schema.NullOr(Schema.String)),
  items: Schema.optional(Schema.Array(Schema.String)),
  network: Schema.optional(DeviceNetworkDiagnostics),
  output: Schema.optional(Schema.String),
});
export type DeviceToolSystemResult = typeof DeviceToolSystemResult.Type;

export const DeviceToolError = Schema.Union([
  DeviceToolUnavailableError,
  DeviceHostUnavailableError,
  DevicePlatformUnavailableError,
  DeviceNotFoundError,
  DeviceBootError,
  DeviceOperationError,
  DeviceActionUnavailableError,
  DeviceControlInterruptedError,
]);
export type DeviceToolError = typeof DeviceToolError.Type;

export function deviceToolInstallMessage(name: string, tool: DeviceToolVersion | undefined) {
  if (!tool) return `Installing ${name}…`;
  const previous =
    tool.runningVersion ??
    [...tool.installedVersions].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
  return previous && !tool.installedVersions.includes(tool.requiredVersion)
    ? `Updating ${name} from ${previous} to ${tool.requiredVersion}…`
    : `Installing ${name} ${tool.requiredVersion}…`;
}
