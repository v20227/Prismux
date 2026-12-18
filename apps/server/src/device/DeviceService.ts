import {
  DEFAULT_ANDROID_AVD_NAME,
  type DeviceActionInput,
  type DeviceBootstrapInput,
  type DeviceBootstrapInspectInput,
  type DeviceBootstrapState,
  type DeviceCloseInput,
  type DeviceConfigureInput,
  type DeviceControlInterruptedError,
  type DeviceControlState,
  type DeviceDetail,
  type DeviceDetailInput,
  type DeviceError,
  DeviceHostId,
  DeviceId,
  DeviceHostUnavailableError,
  type DeviceLogsInput,
  type DeviceLogsResult,
  type DeviceManageInput,
  type DeviceManageResult,
  DeviceNotFoundError,
  DeviceOperationError,
  type DeviceOpenInput,
  type DevicePlatform,
  DevicePlatformUnavailableError,
  type DeviceServiceState,
  type DeviceSession,
  type DeviceSessionActivity,
  type DeviceSessionControlMode,
  type DeviceSessionTouchIndicator,
  type DeviceSetControlInput,
  type DeviceShutdownInput,
  type DeviceSummary,
  type DeviceEasAccount,
  DeviceEasAccountError,
  type DeviceEasAccountInput,
  type DeviceSimlockIdentity,
  DeviceSimlockIdentityError,
  type DeviceSimlockIdentityInput,
  type DeviceHostConfig,
  type EasDeviceHostConfig,
  type SimlockDeviceHostConfig,
  type SshDeviceHostConfig,
  type DeviceHostSummary,
  LOCAL_DEVICE_HOST_ID,
  LOCAL_DEVICE_HOST_LABEL,
  type ThreadId,
} from "@prismux/core-contracts";
import { extractPng } from "@prismux/core-shared/png";
import { SshCommandError } from "@prismux/ssh/errors";
import * as FileSystem from "effect/FileSystem";
import {
  resolveNodeExecutable,
  nodeRuntimeUnavailableMessage,
} from "@prismux/core-shared/nodeRuntime";
import * as Path from "effect/Path";
import {
  DeviceToolchainInstallError,
  ensureAgentDevice,
  ensureDeviceHub,
} from "./DeviceToolchain.ts";
import {
  agentDeviceCloseOutcome,
  bindAgentDeviceLauncher,
  ensureAgentDeviceShim,
  pruneAgentDeviceLaunchers,
} from "./AgentDeviceShim.ts";
import * as ServerConfig from "../config.ts";
import {
  agentDeviceConfigPath,
  agentDeviceSession,
  writeAgentDeviceConfig,
} from "./AgentDeviceTarget.ts";
import {
  cloneLocalAvd,
  createLocalAvd,
  defaultAvdNameForVariant,
  deleteLocalAvd,
  listLocalAvds,
  renameLocalAvd,
  upgradeAndroidSystemImages,
} from "./AndroidAvdManager.ts";
import { appendDeviceAuditLog, type DeviceAuditEntry } from "./DeviceAuditLog.ts";
import {
  inspectDeviceBootstrapEnvironment,
  readLocalDeviceLogs,
  readPersistedActiveImageVariant,
  resolveDefaultAndroidSdkRoot,
  runDeviceBootstrap,
  writePersistedBootstrapConfig,
} from "./DeviceBootstrapService.ts";
import { DeviceControlRegistry } from "./DeviceControlState.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as HttpClient from "effect/http/HttpClient";

import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isLocalSshDeviceHost, remoteSshDeviceHosts } from "./localSshDeviceHost.ts";

import {
  normalizeDeviceLocale,
  readDeviceDetail,
  restoreAndroidUserIme,
  runDeviceAction,
} from "./DeviceActions.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as SecretResolver from "@prismux/secret-provider-core/server/SecretResolver";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as DeviceHost from "./DeviceHost.ts";
import * as SshDeviceHost from "./SshDeviceHost.ts";
import * as EasDeviceHost from "./EasDeviceHost.ts";
import * as SimlockDeviceHost from "./SimlockDeviceHost.ts";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import { makeExpoApi } from "./ExpoApi.ts";
import * as Exit from "effect/Exit";
import * as LocalDeviceHost from "./LocalDeviceHost.ts";

export const DEVICE_HUB_ROUTE_PREFIX = "/api/device-hub";

const isSshCommandError = Schema.is(SshCommandError);

const sshProbeFailureMessage = (error: DeviceHost.DeviceHostError): string => {
  if (SshDeviceHost.isSshConnectError(error.cause)) return error.cause.message;
  const windows = SshDeviceHost.isSshWindowsHostError(error.cause) ? error.cause : null;
  const cause = windows ? windows.cause : error.cause;
  if (
    !isSshCommandError(cause) ||
    cause.exitCode === null ||
    cause.exitCode < 1 ||
    (cause.exitCode > 254 && cause.exitCode !== 9009)
  )
    return "Could not connect to this host over SSH.";

  // Only the known bootstrap diagnostic is safe to expose as Node guidance.
  if (
    cause.exitCode === 1 &&
    cause.stderr
      .split(/\r?\n/u)
      .some((line) => line.trim() === "Node is missing from the non-interactive SSH PATH")
  )
    return "Connected over SSH, but Node is not on this host's PATH for non-interactive SSH commands.";
  if (windows) return windows.message;

  return `Connected over SSH, but the device host check failed (exit code ${cause.exitCode}).`;
};

const isToolchainInstallError = Schema.is(DeviceToolchainInstallError);

const actionableHostFailure = (error: DeviceHost.DeviceHostError): string | undefined => {
  if (error.step === "probe") return sshProbeFailureMessage(error);
  if (isToolchainInstallError(error.cause) && error.cause.reason === "npm_not_found")
    return error.cause.message;
  return undefined;
};

export interface DeviceScreenshot {
  readonly device: DeviceSummary;
  readonly png: Uint8Array;
}

export interface DeviceReadiness extends DeviceHost.DeviceHostReady {
  readonly hostId: DeviceHostId;
}

export interface DeviceAgentReadiness extends DeviceReadiness {
  /** Null when each device has its own daemon; see `DeviceOperations.agentEndpoint`. */
  readonly agentDevice: DeviceHost.AgentDeviceEndpoint | null;
}

const DeviceHostName = Schema.Struct({ id: DeviceHostId, label: Schema.optional(Schema.String) });
const hostName = (host: typeof DeviceHostName.Type) => host.label ?? `host ${host.id}`;

export class DeviceHostAmbiguousError extends Schema.TaggedError<DeviceHostAmbiguousError>()(
  "DeviceHostAmbiguousError",
  { deviceId: DeviceId, hosts: Schema.Array(DeviceHostName) },
) {
  override get message(): string {
    return `Device ${this.deviceId} is on more than one host: ${this.hosts.map(hostName).join(", ")}.`;
  }
}

export class DeviceOnOtherHostError extends Schema.TaggedError<DeviceOnOtherHostError>()(
  "DeviceOnOtherHostError",
  { deviceId: DeviceId, host: DeviceHostName, hosts: Schema.Array(DeviceHostName) },
) {
  override get message(): string {
    return `Device ${this.deviceId} is not on ${hostName(this.host)}. It is on ${this.hosts.map(hostName).join(", ")}.`;
  }
}

export class DeviceService extends Context.Service<
  DeviceService,
  {
    readonly testHost: (
      config: SshDeviceHostConfig,
    ) => Effect.Effect<DeviceHostSummary, DeviceError>;
    /** Who an Expo credential signs in as and which Expo projects it can run sessions under. */
    readonly easAccount: (
      input: DeviceEasAccountInput,
    ) => Effect.Effect<DeviceEasAccount, DeviceEasAccountError>;
    /** Who a Simlock agent token is; without a gateway or token, this machine's agent-device's. */
    readonly simlockIdentity: (
      input: DeviceSimlockIdentityInput,
    ) => Effect.Effect<DeviceSimlockIdentity, DeviceSimlockIdentityError>;
    /**
     * The agent-device flags that reach the device: its config and session,
     * and the id agent-device selects it by, which can differ from its id here.
     */
    readonly agentTarget: (input: {
      threadId: ThreadId;
      hostId: DeviceHostId;
      deviceId: DeviceId;
    }) => Effect.Effect<
      {
        readonly agentDeviceId: string | null;
        readonly session: string;
        readonly args: ReadonlyArray<string>;
        readonly installDirectory?: string | undefined;
      },
      DeviceError
    >;
    /**
     * The command agents run for one agent-device session; it is removed when the session ends.
     * None when the session closed before it could be bound.
     */
    readonly agentLauncher: (input: {
      readonly threadId: ThreadId;
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
      readonly targetArgs: ReadonlyArray<string>;
    }) => Effect.Effect<Option.Option<string>, DeviceError>;
    readonly state: Effect.Effect<DeviceServiceState>;
    readonly subscribe: Effect.Effect<PubSub.Subscription<DeviceServiceState>, never, Scope.Scope>;
    readonly configure: (
      input: DeviceConfigureInput,
    ) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly list: Effect.Effect<DeviceServiceState, DeviceError>;
    readonly updateTool: (tool: "hub" | "agent") => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly inspect: Effect.Effect<DeviceServiceState>;
    readonly retryHost: (hostId: DeviceHostId) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly open: (
      input: DeviceOpenInput,
      context?: DeviceHost.DeviceOpenContext,
    ) => Effect.Effect<DeviceSession, DeviceError>;
    readonly close: (input: DeviceCloseInput) => Effect.Effect<void, DeviceError>;
    readonly shutdown: (input: DeviceShutdownInput) => Effect.Effect<void, DeviceError>;
    readonly detail: (input: DeviceDetailInput) => Effect.Effect<DeviceDetail, DeviceError>;
    readonly action: (input: DeviceActionInput) => Effect.Effect<DeviceDetail, DeviceError>;
    readonly bootstrap: (
      input: DeviceBootstrapInput,
    ) => Effect.Effect<DeviceBootstrapState, DeviceError>;
    readonly bootstrapInspect: (
      input: DeviceBootstrapInspectInput,
    ) => Effect.Effect<DeviceBootstrapState, DeviceError>;
    readonly setControl: (
      input: DeviceSetControlInput,
    ) => Effect.Effect<DeviceSessionActivity, DeviceError>;
    readonly logs: (input: DeviceLogsInput) => Effect.Effect<DeviceLogsResult, DeviceError>;
    readonly manage: (input: DeviceManageInput) => Effect.Effect<DeviceManageResult, DeviceError>;
    readonly getControlState: (input: {
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<DeviceControlState>;
    readonly assertAgentControl: (input: {
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
      readonly threadId: ThreadId;
      readonly requiresFreshSnapshot?: boolean | undefined;
    }) => Effect.Effect<number, DeviceControlInterruptedError>;
    readonly recordAgentSnapshot: (input: {
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<number>;
    readonly appendAudit: (entry: Omit<DeviceAuditEntry, "timestamp">) => Effect.Effect<void>;
    readonly getPrivilegedConfig: Effect.Effect<{
      readonly allowRemoteDevicePrivilegedControl: boolean;
      readonly preferredDeviceLocale: string | null;
    }>;
    readonly getSessionControlMode: (input: {
      readonly threadId: ThreadId;
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<DeviceSessionControlMode>;
    readonly reportAgentActivity: (input: {
      readonly threadId: ThreadId;
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
      readonly aiActive: boolean;
      readonly agentName?: string | undefined;
      readonly lastAction?: string | undefined;
      readonly lastTouch?: DeviceSessionTouchIndicator | undefined;
    }) => Effect.Effect<DeviceSessionActivity>;
    readonly releaseThreadControl: (input: {
      readonly threadId: ThreadId;
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId?: DeviceId | undefined;
    }) => Effect.Effect<void>;
    readonly runAgentDeviceCommand: (input: {
      readonly threadId: ThreadId;
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
      readonly platform: DevicePlatform;
      readonly args: ReadonlyArray<string>;
    }) => Effect.Effect<
      { readonly code: number; readonly stdout: string; readonly stderr: string },
      DeviceError
    >;
    readonly screenshot: (input: {
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<DeviceScreenshot, DeviceError>;
    /**
     * The device an id names in the last listing. Ids are unique per host, not across hosts (an
     * Android AVD name can exist on two), so a hostId decides, and without one the id has to be
     * on a single host.
     */
    readonly locateDevice: (input: {
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<
      Option.Option<DeviceSummary>,
      DeviceHostAmbiguousError | DeviceOnOtherHostError
    >;
    /** As `locateDevice`, among the devices a thread has open. */
    readonly locateSession: (input: {
      readonly threadId: ThreadId;
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<
      Option.Option<DeviceSession>,
      DeviceHostAmbiguousError | DeviceOnOtherHostError
    >;
    readonly readiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness, DeviceError>;
    readonly readinessIfSupported: (
      hostId?: DeviceHostId,
    ) => Effect.Effect<DeviceReadiness | null, DeviceError>;
    readonly agentReadinessIfSupported: (
      hostId?: DeviceHostId,
    ) => Effect.Effect<DeviceAgentReadiness | null, DeviceError>;
    readonly currentReadiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness | null>;
    readonly sessionsForThread: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<DeviceSession>>;
  }
>()("@prismux/server/device/DeviceService") {}

interface ServiceState {
  readonly state: DeviceServiceState;
}

export interface AgentDeviceLaunchers {
  readonly bind: (input: {
    readonly session: string;
    readonly targetArgs: ReadonlyArray<string>;
  }) => Effect.Effect<string, DeviceError>;
  /** Removes every launcher whose session is not in `live`. */
  readonly prune: (live: ReadonlySet<string>) => Effect.Effect<void>;
  /** Ends the agent-device session behind a launcher, which releases its claim on the device. */
  readonly release?: (launcher: string) => Effect.Effect<void>;
}

export const makeWithHosts = Effect.fn("DeviceService.makeWithHosts")(function* (
  hosts: ReadonlyMap<DeviceHostId, DeviceHost.DeviceHost["Service"]>,
  testHost: DeviceService["Service"]["testHost"] = (host) =>
    Effect.fail(
      new DeviceHostUnavailableError({
        hostId: host.id,
        hostLabel: host.label,
        reason: "SSH probing is unavailable in this device service.",
      }),
    ),
  configureAgent: (
    hostId: DeviceHostId,
    endpoint: DeviceHost.AgentDaemonEndpoint & { readonly stateDir?: string | undefined },
    deviceId?: DeviceId,
  ) => Effect.Effect<string, DeviceError> = (hostId) =>
    Effect.fail(
      new DeviceHostUnavailableError({
        hostId,
        reason: "Agent configuration is unavailable in this device service.",
      }),
    ),
  installTool?: (tool: "hub" | "agent") => Effect.Effect<unknown, DeviceError>,
  launchers?: AgentDeviceLaunchers,
) {
  const settings = yield* ServerSettings.ServerSettingsService;
  const digest = yield* Digest.Digest;
  const lifecycleLock = yield* Semaphore.make(1);
  const readDeviceSettings = settings.getSettings.pipe(
    Effect.map((value) => ({
      enabled: value.enableDeviceSupport,
      agentAccessEnabled: value.enableAgentDeviceAccess,
      onboardingCompleted: value.deviceOnboardingCompleted,
    })),
    Effect.mapError(
      (cause) =>
        new DeviceOperationError({ operation: "settings", reason: "settings_failed", cause }),
    ),
  );
  const initialSettings = yield* readDeviceSettings;

  const statePubSub = yield* PubSub.unbounded<DeviceServiceState>();
  const initialHosts = yield* Effect.forEach(hosts.values(), (host) => host.summary);
  let publishedHosts = new Map(hosts);
  const stateRef = yield* SynchronizedRef.make<ServiceState>({
    state: {
      supportsHostRetry: true,
      supportsToolUpdate: installTool !== undefined,
      supportsToolInspection: true,
      supportsEasHosts: true,
      supportsSimlockHosts: true,
      supportsBootstrap: true,
      hosts: initialHosts,
      hostStatus: initialSettings.enabled ? "idle" : "disabled",
      hostStatuses: {},
      devices: [],
      sessions: [],
      sessionActivities: [],
      controlStates: [],
      onboardingCompleted: initialSettings.onboardingCompleted,
      agentAccessEnabled: initialSettings.agentAccessEnabled,
      hubBasePath: DEVICE_HUB_ROUTE_PREFIX,
      revision: 0,
    },
  });

  const launcherLock = yield* Semaphore.make(1);
  const controlRegistry = new DeviceControlRegistry();
  /** Tracks last active timestamp (ms) per `${hostId}\0${deviceId}` for idle emulator auto-reclaim. */
  const deviceLastActivityAt = new Map<string, number>();
  const deviceActivityKey = (hostId: DeviceHostId, deviceId: DeviceId) =>
    `${hostId}\u0000${deviceId}`;
  const touchDeviceActivity = (hostId: DeviceHostId, deviceId: DeviceId) =>
    Clock.currentTimeMillis.pipe(
      Effect.tap((nowMs) =>
        Effect.sync(() => {
          deviceLastActivityAt.set(deviceActivityKey(hostId, deviceId), nowMs);
        }),
      ),
      Effect.asVoid,
    );
  const clearDeviceActivity = (hostId: DeviceHostId, deviceId: DeviceId) =>
    Effect.sync(() => {
      deviceLastActivityAt.delete(deviceActivityKey(hostId, deviceId));
    });
  /** Launchers bound since startup, by agent-device session. */
  const boundLaunchers = new Map<string, string>();
  /** Launchers on a session the host leases to every thread; the host ends it, not a retiring thread. */
  const hostSessionLaunchers = new Set<string>();
  // Binding and pruning read sessions under the lock, so neither acts on a session list the other has outdated.
  // A retired session's agent-device session ends before its launcher goes, and a reopen of the same
  // device waits for the lock, so the close cannot end the reopened session.
  const pruneLaunchers = launcherLock.withPermit(
    Effect.gen(function* () {
      if (!launchers) return;
      const { state } = yield* SynchronizedRef.get(stateRef);
      const live = new Set(
        yield* Effect.forEach(state.sessions, (session) =>
          agentDeviceSession(session.threadId, session.hostId, session.deviceId),
        ).pipe(Effect.provideService(Digest.Digest, digest)),
      );
      const retired = [...boundLaunchers].filter(([session]) => !live.has(session));
      for (const [session] of retired) boundLaunchers.delete(session);
      const ending = retired.filter(([session]) => !hostSessionLaunchers.delete(session));
      const release = launchers.release;
      if (release)
        yield* Effect.forEach(ending, ([, launcher]) => release(launcher), {
          concurrency: "unbounded",
          discard: true,
        });
      yield* launchers.prune(live);
    }),
  );

  const releaseLaunchers = (sessions: ReadonlyArray<DeviceSession>) =>
    launcherLock.withPermit(
      Effect.forEach(
        sessions,
        (session) =>
          Effect.gen(function* () {
            const name = yield* agentDeviceSession(
              session.threadId,
              session.hostId,
              session.deviceId,
            ).pipe(Effect.provideService(Digest.Digest, digest));
            const launcher = boundLaunchers.get(name);
            if (!launcher || hostSessionLaunchers.has(name) || !launchers?.release) return;
            yield* launchers.release(launcher);
            boundLaunchers.delete(name);
          }),
        { discard: true },
      ),
    );

  // Uninterruptible so a committed retirement always prunes, even if its caller is cancelled.
  const publish = (update: (state: DeviceServiceState) => DeviceServiceState) =>
    SynchronizedRef.modifyEffect(stateRef, ({ state }) => {
      const next = { ...update(state), revision: state.revision + 1 };
      const retired = state.sessions.some((session) => !next.sessions.includes(session));
      return PubSub.publish(statePubSub, next).pipe(
        Effect.as([{ next, retired }, { state: next }] as const),
      );
    }).pipe(
      Effect.tap(({ retired }) => (retired ? pruneLaunchers : Effect.void)),
      Effect.map(({ next }) => next),
      Effect.uninterruptible,
    );

  const resolveHost = Effect.fn("DeviceService.resolveHost")(function* (
    hostId: DeviceHostId | undefined,
  ) {
    const id = hostId ?? LOCAL_DEVICE_HOST_ID;
    const host = hosts.get(id);
    if (!host) {
      return yield* new DeviceHostUnavailableError({ hostId: id, reason: "Unknown host." });
    }
    return host;
  });

  // Readiness phases replace the shown detail; this restores an incomplete listing's cause once ready.
  const discoveryDetails = new Map<DeviceHostId, string>();

  const setHostStatus = (
    hostId: DeviceHostId,
    status: DeviceServiceState["hostStatuses"][string],
  ) =>
    Effect.suspend(() =>
      !hosts.has(hostId)
        ? SynchronizedRef.get(stateRef).pipe(Effect.map(({ state }) => state))
        : publish((state) => {
            const previous = state.hostStatuses[hostId];
            const detail =
              status.detail ??
              (status.status === "ready" &&
              (previous?.incompletePlatforms || previous?.androidDiscoveryIncomplete)
                ? discoveryDetails.get(hostId)
                : undefined);
            return {
              ...state,
              ...(hostId === LOCAL_DEVICE_HOST_ID
                ? { hostStatus: status.status, hostStatusDetail: detail }
                : {}),
              hostStatuses: {
                ...state.hostStatuses,
                [hostId]: {
                  ...(previous?.androidDiscoveryIncomplete
                    ? { androidDiscoveryIncomplete: true }
                    : {}),
                  ...(previous?.incompletePlatforms
                    ? { incompletePlatforms: previous.incompletePlatforms }
                    : {}),
                  ...status,
                  ...(detail ? { detail } : {}),
                },
              },
            };
          }),
    );

  const readiness: DeviceService["Service"]["readiness"] = Effect.fn("DeviceService.readiness")(
    function* (hostId) {
      const host = yield* resolveHost(hostId);
      if (!(yield* readDeviceSettings).enabled) {
        return yield* new DeviceHostUnavailableError({
          hostId: host.id,
          hostLabel: host.label,
          reason:
            "Device support is off. Enable it in the Device panel before installing or starting device tools.",
        });
      }
      const ready = yield* host
        .ensureReady((status, detail) =>
          setHostStatus(host.id, { status, detail }).pipe(Effect.asVoid),
        )
        .pipe(
          Effect.tapError((error) =>
            setHostStatus(host.id, {
              status: "failed",
              detail:
                (error._tag === "DeviceHostError" && actionableHostFailure(error)) || error.message,
            }),
          ),
          Effect.mapError(
            (error) =>
              new DeviceHostUnavailableError({
                hostId: host.id,
                hostLabel: host.label,
                reason:
                  error._tag === "NodeRuntimeUnavailableError"
                    ? nodeRuntimeUnavailableMessage("Local device support")
                    : (actionableHostFailure(error) ??
                      `Device support failed during ${error.step}.`),
                cause: error,
              }),
          ),
        );
      if (hosts.get(host.id) !== host)
        return yield* new DeviceHostUnavailableError({
          hostId: host.id,
          hostLabel: host.label,
          reason: "Host configuration changed. Retry the operation.",
        });
      const { state } = yield* SynchronizedRef.get(stateRef);
      if (state.hostStatuses[host.id]?.status !== "ready") {
        yield* setHostStatus(host.id, { status: "ready" });
      }
      return { hostId: host.id, ...ready };
    },
    lifecycleLock.withPermit,
  );

  const readinessIfSupported: DeviceService["Service"]["readinessIfSupported"] = Effect.fn(
    "DeviceService.readinessIfSupported",
  )(function* (hostId) {
    if (!(yield* readDeviceSettings).enabled) return null;
    const host = yield* resolveHost(hostId);
    const summary = yield* host.summary;
    if (summary.kind === "local" && !summary.platforms.some((platform) => platform.available))
      return null;
    return yield* readiness(host.id);
  });

  const agentReadinessIfSupported: DeviceService["Service"]["agentReadinessIfSupported"] =
    Effect.fn("DeviceService.agentReadinessIfSupported")(function* (hostId) {
      const deviceSettings = yield* readDeviceSettings;
      if (!deviceSettings.enabled || !deviceSettings.agentAccessEnabled) return null;
      const host = yield* resolveHost(hostId);
      const summary = yield* host.summary;
      if (summary.kind === "local" && !summary.platforms.some((platform) => platform.available))
        return null;
      const ready = yield* host
        .ensureAgentReady((phase, detail) =>
          setHostStatus(host.id, { status: phase, detail }).pipe(Effect.asVoid),
        )
        .pipe(
          Effect.tapError((error) =>
            setHostStatus(host.id, {
              status: "failed",
              detail:
                (error._tag === "DeviceHostError" && actionableHostFailure(error)) || error.message,
            }),
          ),
          Effect.mapError(
            (error) =>
              new DeviceHostUnavailableError({
                hostId: host.id,
                hostLabel: host.label,
                reason:
                  error._tag === "NodeRuntimeUnavailableError"
                    ? nodeRuntimeUnavailableMessage("Local device support")
                    : error._tag === "DeviceHostTimeoutError"
                      ? `Agent tools did not start within ${error.timeoutMs} ms.`
                      : error._tag === "AgentDeviceStartError"
                        ? error.message
                        : (actionableHostFailure(error) ??
                          `Device support failed during ${error.step}.`),
                cause: error,
              }),
          ),
        );
      const hostSummaries = yield* Effect.forEach(hosts.values(), (candidate) => candidate.summary);
      yield* publish((state) => ({ ...state, hosts: hostSummaries }));
      yield* setHostStatus(host.id, { status: "ready" });
      return { hostId: host.id, ...ready };
    }, lifecycleLock.withPermit);

  const currentReadiness: DeviceService["Service"]["currentReadiness"] = (hostId) =>
    resolveHost(hostId).pipe(
      Effect.flatMap((host) =>
        host.current.pipe(Effect.map((ready) => (ready ? { hostId: host.id, ...ready } : null))),
      ),
      Effect.orElseSucceed(() => null),
    );

  const fetchDevices = Effect.fn("DeviceService.fetchDevices")(function* (ready: DeviceReadiness) {
    const { devices, detail, androidDiscoveryIncomplete, incompletePlatforms } =
      yield* ready.devices.list;
    return {
      devices: devices.map((device): DeviceSummary => ({ ...device, hostId: ready.hostId })),
      detail,
      androidDiscoveryIncomplete,
      incompletePlatforms: incompletePlatforms ?? [],
    };
  });

  const refresh = Effect.fn("DeviceService.refresh")(function* (ready: DeviceReadiness) {
    const host = hosts.get(ready.hostId);
    // A session opened while the listing ran is on a device the listing could
    // not have seen yet; only sessions from before it can be pruned by it.
    const sessionKey = (session: DeviceSession) =>
      `${session.hostId}\u0000${session.deviceId}\u0000${session.threadId}\u0000${session.openedAt}`;
    const before = new Set((yield* SynchronizedRef.get(stateRef)).state.sessions.map(sessionKey));
    const { devices, detail, androidDiscoveryIncomplete, incompletePlatforms } =
      yield* fetchDevices(ready);
    const avdMetaByName =
      ready.hostId === LOCAL_DEVICE_HOST_ID
        ? new Map(
            (yield* Effect.promise(() => listLocalAvds({})).pipe(
              Effect.orElseSucceed(() => []),
            )).map((avd) => [avd.name, avd] as const),
          )
        : new Map();
    const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const activeVariant = Option.isSome(serverConfigOpt)
      ? readPersistedActiveImageVariant(serverConfigOpt.value.baseDir)
      : null;
    const preferredDefaultAvdName = activeVariant
      ? defaultAvdNameForVariant(activeVariant)
      : DEFAULT_ANDROID_AVD_NAME;
    const enrichedDevices: ReadonlyArray<DeviceSummary> = devices.map((device) => {
      if (
        device.hostId !== LOCAL_DEVICE_HOST_ID ||
        device.platform !== "android" ||
        device.physical
      ) {
        return device;
      }
      const avd = avdMetaByName.get(device.name) ?? avdMetaByName.get(device.id);
      const isDefault =
        device.name === preferredDefaultAvdName ||
        device.id === preferredDefaultAvdName ||
        (activeVariant === null && avd?.isDefault === true);
      return {
        ...device,
        isDefault,
        ...(avd ? { avdName: avd.name } : { avdName: device.name }),
        ...(avd?.imageTag ? { imageTag: avd.imageTag } : {}),
        ...(avd?.apiLevel !== undefined ? { apiLevel: avd.apiLevel } : {}),
        supportsRoot: avd ? avd.supportsRoot : true,
        hasPlayStore: avd ? avd.hasPlayStore : false,
      };
    });
    const hostSummaries = yield* Effect.forEach(hosts.values(), (host) => host.summary);
    return yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (!(yield* readDeviceSettings).enabled || !host || hosts.get(ready.hostId) !== host)
          return (yield* SynchronizedRef.get(stateRef)).state;
        if (detail && (incompletePlatforms.length > 0 || androidDiscoveryIncomplete))
          discoveryDetails.set(ready.hostId, detail);
        else discoveryDetails.delete(ready.hostId);
        return yield* publish((state) => {
          const nextSessions = ready.devices.endsDevices
            ? state.sessions.filter(
                (session) =>
                  session.hostId !== ready.hostId ||
                  !before.has(sessionKey(session)) ||
                  enrichedDevices.some((device) => device.id === session.deviceId),
              )
            : state.sessions;
          const nextDevices = [
            ...state.devices.filter(
              (device) =>
                device.hostId !== ready.hostId || incompletePlatforms.includes(device.platform),
            ),
            ...enrichedDevices.filter((device) => !incompletePlatforms.includes(device.platform)),
          ].map((device) => {
            const leases = nextSessions.filter(
              (session) => session.hostId === device.hostId && session.deviceId === device.id,
            ).length;
            return leases > 0 ? { ...device, leaseCount: leases } : device;
          });
          return {
            ...state,
            hosts: hostSummaries,
            ...(ready.hostId === LOCAL_DEVICE_HOST_ID ? { hostStatusDetail: detail } : {}),
            devices: nextDevices,
            sessions: nextSessions,
            hostStatuses: {
              ...state.hostStatuses,
              [ready.hostId]: {
                status: "ready",
                ...(detail ? { detail } : {}),
                ...(androidDiscoveryIncomplete ? { androidDiscoveryIncomplete } : {}),
                ...(incompletePlatforms.length > 0 ? { incompletePlatforms } : {}),
              },
            },
          };
        });
      }),
    );
  });

  const list: DeviceService["Service"]["list"] = Effect.gen(function* () {
    if (!(yield* readDeviceSettings).enabled) return (yield* SynchronizedRef.get(stateRef)).state;
    yield* Effect.forEach(
      hosts.values(),
      (host) =>
        Effect.gen(function* () {
          const ready = yield* readinessIfSupported(host.id);
          if (ready) yield* refresh(ready);
        }).pipe(
          Effect.catch((error) =>
            setHostStatus(host.id, {
              status: "failed",
              detail: error._tag === "DeviceHostUnavailableError" ? error.reason : error.message,
            }),
          ),
        ),
      { concurrency: 4 },
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  }).pipe(Effect.withSpan("DeviceService.list"));

  const inspect = Effect.gen(function* () {
    yield* Effect.forEach(
      hosts.values(),
      (host) =>
        Effect.gen(function* () {
          const result = yield* (host.inspect ?? host.summary).pipe(Effect.result);
          if (hosts.get(host.id) !== host) return;
          if (result._tag === "Failure") {
            yield* publish((state) => ({
              ...state,
              hosts: state.hosts.map((value) =>
                value.id === host.id
                  ? {
                      ...value,
                      toolInspectionError:
                        "Cannot check versions. Reconnect the host and check again. Installed tools have not been changed.",
                    }
                  : value,
              ),
            }));
            return;
          }
          yield* publish((state) => ({
            ...state,
            hosts: state.hosts.map((value) => (value.id === host.id ? result.success : value)),
          }));
        }),
      { concurrency: 4 },
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  });

  const retryHost: DeviceService["Service"]["retryHost"] = Effect.fn("DeviceService.retryHost")(
    function* (hostId) {
      yield* resolveHost(hostId);
      if (!(yield* readDeviceSettings).enabled) return (yield* SynchronizedRef.get(stateRef)).state;
      yield* Effect.gen(function* () {
        const ready =
          (yield* agentReadinessIfSupported(hostId)) ?? (yield* readinessIfSupported(hostId));
        if (ready) yield* refresh(ready);
      }).pipe(
        Effect.catch((error) =>
          setHostStatus(hostId, {
            status: "failed",
            detail: error._tag === "DeviceHostUnavailableError" ? error.reason : error.message,
          }),
        ),
      );
      return (yield* SynchronizedRef.get(stateRef)).state;
    },
  );

  const configure: DeviceService["Service"]["configure"] = Effect.fn("DeviceService.configure")(
    function* (input) {
      const currentSettings = yield* readDeviceSettings;
      const nextEnabled = input.enabled ?? currentSettings.enabled;
      const nextAgentAccess = input.agentAccessEnabled ?? currentSettings.agentAccessEnabled;
      yield* lifecycleLock.withPermit(
        Effect.gen(function* () {
          yield* settings
            .updateSettings({
              ...(input.enabled === undefined ? {} : { enableDeviceSupport: input.enabled }),
              ...(input.agentAccessEnabled === undefined
                ? {}
                : { enableAgentDeviceAccess: input.agentAccessEnabled }),
              ...(input.onboardingCompleted === undefined
                ? {}
                : { deviceOnboardingCompleted: input.onboardingCompleted }),
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new DeviceOperationError({
                    operation: "configure",
                    reason: "settings_failed",
                    cause,
                  }),
              ),
            );
          if (!nextEnabled) {
            yield* Effect.forEach(hosts.values(), (host) => host.stop, { discard: true });
          } else if (input.agentAccessEnabled === false) {
            yield* Effect.forEach(hosts.values(), (host) => host.stopAgent, { discard: true });
          }
          yield* publish((state) => ({
            ...state,
            hostStatus: nextEnabled ? "idle" : "disabled",
            hostStatusDetail: undefined,
            hostStatuses: {},
            devices: nextEnabled ? state.devices : [],
            sessions: nextEnabled ? state.sessions : [],
            bootingDevices: nextEnabled ? state.bootingDevices : [],
            agentAccessEnabled: nextAgentAccess,
            onboardingCompleted: input.onboardingCompleted ?? state.onboardingCompleted,
          }));
        }),
      );
      if (nextEnabled && nextAgentAccess && input.agentAccessEnabled === true) {
        yield* agentReadinessIfSupported();
      }
      return yield* list;
    },
  );

  const findDevice = (
    state: DeviceServiceState,
    hostId: DeviceHostId,
    deviceId: DeviceId,
  ): DeviceSummary | undefined =>
    state.devices.find((device) => device.hostId === hostId && device.id === deviceId);

  const ensurePlatform = Effect.fn("DeviceService.ensurePlatform")(function* (
    host: DeviceHost.DeviceHost["Service"],
    platform: DevicePlatform,
  ) {
    const availability = yield* host.platformAvailability(platform);
    if (!availability.available) {
      return yield* new DevicePlatformUnavailableError({
        hostId: host.id,
        platform,
        reason: availability.reason ?? "Platform toolchain missing.",
      });
    }
  });

  let revealCounter = 0;
  const open: DeviceService["Service"]["open"] = Effect.fn("DeviceService.open")(
    function* (input, context) {
      const host = yield* resolveHost(input.hostId);
      const requestedPlatform: DevicePlatform = input.platform ?? "android";
      yield* ensurePlatform(host, requestedPlatform);
      const ready = yield* readiness(host.id);
      let state = yield* refresh(ready);
      let device: DeviceSummary | undefined;
      if (input.deviceId !== undefined) {
        device = findDevice(state, host.id, input.deviceId);
        if (!device) {
          return yield* new DeviceNotFoundError({ hostId: host.id, deviceId: input.deviceId });
        }
      } else {
        const candidates = state.devices.filter(
          (candidate) =>
            candidate.hostId === host.id &&
            (input.platform === undefined || candidate.platform === input.platform),
        );
        device =
          candidates.find(
            (candidate) =>
              candidate.isDefault === true ||
              candidate.name === DEFAULT_ANDROID_AVD_NAME ||
              candidate.id === DEFAULT_ANDROID_AVD_NAME,
          ) ??
          candidates.find((candidate) => candidate.booted) ??
          candidates[0];
        if (!device) {
          return yield* new DeviceNotFoundError({
            hostId: host.id,
            deviceId: DeviceId.make(DEFAULT_ANDROID_AVD_NAME),
          });
        }
      }
      // Hosts that route their own streams never encode emulator video with serve-emu's ffmpeg.
      if (device.platform === "android" && !device.physical && !ready.upstream) {
        // Resolve the override on the device host asynchronously without blocking via spawnSync.
        const encoders = yield* ready.run(ready.nodePath, [
          "-e",
          `const { execFile } = require("node:child_process");
  execFile(process.env.SERVE_EMU_FFMPEG?.trim() || "ffmpeg", ["-hide_banner", "-encoders"], {
    timeout: 10000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024,
  }, (error, stdout, stderr) => {
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
    process.exitCode = error ? (typeof error.code === "number" ? error.code : 1) : 0;
  });`,
        ]);
        if (encoders.code !== 0) {
          return yield* new DevicePlatformUnavailableError({
            hostId: host.id,
            platform: "android",
            reason:
              "Android emulator video needs working ffmpeg with the libx264 encoder. Install it on the device host's PATH or set SERVE_EMU_FFMPEG there, then retry opening the emulator. After changing PATH or SERVE_EMU_FFMPEG, turn device support off and on for SSH hosts, or restart the local environment server.",
          });
        }
        if (!/^\s*V\S*[ \t]+libx264(?:[ \t]|$)/m.test(`${encoders.stdout}\n${encoders.stderr}`)) {
          return yield* new DevicePlatformUnavailableError({
            hostId: host.id,
            platform: "android",
            reason:
              "Android emulator video needs the libx264 encoder. Install an ffmpeg build that includes libx264 on the device host, then retry opening the emulator. After changing PATH or SERVE_EMU_FFMPEG, turn device support off and on for SSH hosts, or restart the local environment server.",
          });
        }
      }
      const preOpenSettings = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const requestedPreferredLocale = input.preferredLocale?.trim()
        ? normalizeDeviceLocale(input.preferredLocale).bcp47
        : undefined;
      if (
        requestedPreferredLocale &&
        requestedPreferredLocale !== preOpenSettings?.preferredDeviceLocale
      ) {
        yield* settings
          .updateSettings({ preferredDeviceLocale: requestedPreferredLocale })
          .pipe(Effect.ignore);
      }
      const effectivePreferredLocale =
        requestedPreferredLocale ??
        context?.preferredLocale ??
        preOpenSettings?.preferredDeviceLocale ??
        undefined;
      const effectiveOpenContext: DeviceHost.DeviceOpenContext | undefined =
        context !== undefined || effectivePreferredLocale !== undefined
          ? {
              ...context,
              ...(effectivePreferredLocale !== undefined
                ? { preferredLocale: effectivePreferredLocale }
                : {}),
            }
          : undefined;
      const wasBooted = device.booted;
      if (!device.booted && input.boot !== false) {
        const booting = { ...device, threadId: input.threadId };
        yield* publish((current) => ({
          ...current,
          bootingDevices: [
            ...(current.bootingDevices ?? []).filter(
              (entry) => entry.hostId !== booting.hostId || entry.id !== booting.id,
            ),
            booting,
          ],
        }));
        const bootedId = yield* ready.devices.boot(device, effectiveOpenContext).pipe(
          Effect.ensuring(
            publish((current) => ({
              ...current,
              bootingDevices: (current.bootingDevices ?? []).filter(
                (entry) => entry.hostId !== booting.hostId || entry.id !== booting.id,
              ),
            })),
          ),
        );
        state = yield* refresh(ready);
        // Retained entries predate the boot, so only a complete listing confirms the booted device.
        device = state.hostStatuses[host.id]?.incompletePlatforms?.includes(device.platform)
          ? undefined
          : (findDevice(state, host.id, bootedId) ?? findDevice(state, host.id, device.id));
        if (!device) {
          return yield* new DeviceNotFoundError({ hostId: host.id, deviceId: bootedId });
        }
      } else if (device.booted) {
        yield* ready.devices.attach(device);
      }
      if (hosts.get(host.id) !== host)
        return yield* new DeviceHostUnavailableError({
          hostId: host.id,
          hostLabel: host.label,
          reason: "Host configuration changed. Retry the operation.",
        });
      const openedAt = DateTime.formatIso(yield* DateTime.now);
      const session: DeviceSession = {
        threadId: input.threadId,
        hostId: host.id,
        deviceId: device.id,
        platform: device.platform,
        openedAt,
        ...(input.reveal === true
          ? {
              revealRequest: {
                id: `reveal-${openedAt}-${++revealCounter}`,
                force: true,
              },
            }
          : {}),
      };
      yield* lifecycleLock.withPermit(
        Effect.gen(function* () {
          if (!(yield* readDeviceSettings).enabled)
            return yield* new DeviceHostUnavailableError({
              hostId: host.id,
              hostLabel: host.label,
              reason: "Device support was turned off while the device was opening.",
            });
          yield* publish((current) => ({
            ...current,
            sessions: [
              ...current.sessions.filter(
                (existing) =>
                  !(
                    existing.threadId === session.threadId &&
                    existing.hostId === session.hostId &&
                    existing.deviceId === session.deviceId
                  ),
              ),
              session,
            ],
          }));
        }),
      );
      yield* touchDeviceActivity(host.id, device.id);
      // Best-effort post-open sync: keep already-booted simulator locale aligned with Prismux settings & heal hijacked IME.
      if (effectivePreferredLocale && (wasBooted || device.platform === "ios")) {
        yield* runDeviceAction(ready, device.platform, {
          hostId: host.id,
          deviceId: device.id,
          type: "setLocale",
          locale: effectivePreferredLocale,
        }).pipe(Effect.ignore);
      }
      if (device.platform === "android") {
        yield* restoreAndroidUserIme(ready.run, device.id).pipe(Effect.ignore);
      }
      return session;
    },
  );

  const refreshAfterShutdown = (ready: DeviceReadiness) =>
    refresh(ready).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Device discovery unavailable after shutdown", { cause }),
      ),
    );

  const shutdownDevice = Effect.fn("DeviceService.shutdownDevice")(function* (
    ready: DeviceReadiness,
    deviceId: DeviceId,
    platform: DevicePlatform,
  ) {
    yield* ready.devices.shutdown({ id: deviceId, platform });
    yield* clearDeviceActivity(ready.hostId, deviceId);
    yield* publish((state) => ({
      ...state,
      devices: state.devices.map((device) =>
        device.hostId === ready.hostId && device.id === deviceId
          ? { ...device, booted: false }
          : device,
      ),
    }));
  });

  const close: DeviceService["Service"]["close"] = Effect.fn("DeviceService.close")(
    function* (input) {
      // Open publishes under the same lock; an old close must not release a reopened claim.
      const closing = yield* lifecycleLock.withPermit(
        Effect.gen(function* () {
          const { state } = yield* SynchronizedRef.get(stateRef);
          const closing = state.sessions.filter(
            (session) =>
              session.threadId === input.threadId &&
              (input.hostId === undefined || session.hostId === input.hostId) &&
              (input.deviceId === undefined || session.deviceId === input.deviceId),
          );
          const otherThreadsHolding = (session: DeviceSession) =>
            state.sessions.some(
              (other) =>
                other.threadId !== input.threadId &&
                other.hostId === session.hostId &&
                other.deviceId === session.deviceId,
            );
          const shutdownTargets = input.shutdown
            ? closing.filter((session) => !otherThreadsHolding(session))
            : [];
          const ending =
            shutdownTargets.length > 0
              ? state.sessions.filter((session) =>
                  closing.some(
                    (closed) =>
                      closed.hostId === session.hostId &&
                      closed.deviceId === session.deviceId &&
                      (session.threadId === input.threadId ||
                        shutdownTargets.some(
                          (target) =>
                            target.hostId === session.hostId &&
                            target.deviceId === session.deviceId,
                        )),
                  ),
                )
              : closing;
          for (const session of ending) {
            const host = yield* resolveHost(session.hostId);
            const ready = yield* host.current;
            // A lost SSH tunnel does not establish that the remote daemon stopped.
            if (!ready && (yield* host.summary).kind === "ssh")
              return yield* new DeviceHostUnavailableError({
                hostId: session.hostId,
                hostLabel: host.label,
                reason: "Device host is reconnecting. Retry close after it reconnects.",
              });
            if (ready?.releaseAgentSession) {
              const name = yield* agentDeviceSession(
                session.threadId,
                session.hostId,
                session.deviceId,
              ).pipe(Effect.provideService(Digest.Digest, digest));
              yield* ready.releaseAgentSession(name, session.deviceId);
            }
          }
          yield* releaseLaunchers(ending);
          if (shutdownTargets.length > 0) {
            for (const session of shutdownTargets) {
              const ready = yield* currentReadiness(session.hostId);
              if (!ready)
                return yield* new DeviceHostUnavailableError({
                  hostId: session.hostId,
                  reason: "Device host is not running. Reconnect before retrying close.",
                });
              yield* shutdownDevice(ready, session.deviceId, session.platform);
            }
          }
          const closeIso = DateTime.formatIso(yield* DateTime.now);
          controlRegistry.releaseThreadControl({
            threadId: input.threadId,
            hostId: input.hostId,
            deviceId: input.deviceId,
            nowIso: closeIso,
          });
          for (const target of shutdownTargets) {
            controlRegistry.releaseDevice(target.hostId, target.deviceId);
          }
          yield* publish((current) => ({
            ...current,
            sessions: current.sessions.filter((session) => !ending.includes(session)),
            sessionActivities: (current.sessionActivities ?? []).filter(
              (activity) =>
                !ending.some(
                  (closed) =>
                    closed.threadId === activity.threadId &&
                    closed.hostId === activity.hostId &&
                    closed.deviceId === activity.deviceId,
                ),
            ),
            controlStates: [...controlRegistry.listStates()],
          }));
          return shutdownTargets;
        }),
      );
      if (closing.length > 0)
        yield* Effect.forEach(
          closing,
          (session) =>
            currentReadiness(session.hostId).pipe(
              Effect.flatMap((ready) => (ready ? refreshAfterShutdown(ready) : Effect.void)),
            ),
          { discard: true },
        );
    },
  );

  // Sessions retire before the power-off, while their agent-device sessions can still close the app;
  // agent-device keeps a claim whose app close fails.
  const shutdown: DeviceService["Service"]["shutdown"] = Effect.fn("DeviceService.shutdown")(
    function* (input) {
      const host = yield* resolveHost(input.hostId);
      controlRegistry.releaseDevice(host.id, input.deviceId);
      yield* publish((current) => ({
        ...current,
        sessions: current.sessions.filter(
          (session) => !(session.hostId === host.id && session.deviceId === input.deviceId),
        ),
        sessionActivities: (current.sessionActivities ?? []).filter(
          (activity) => !(activity.hostId === host.id && activity.deviceId === input.deviceId),
        ),
        controlStates: [...controlRegistry.listStates()],
      }));
      const ready = yield* readiness(host.id);
      yield* shutdownDevice(ready, input.deviceId, input.platform);
      yield* refreshAfterShutdown(ready);
    },
  );

  const screenshot: DeviceService["Service"]["screenshot"] = Effect.fn("DeviceService.screenshot")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      yield* touchDeviceActivity(ready.hostId, device.id);
      const bytes = yield* ready.devices.screenshot(device);
      const png = extractPng(bytes);
      if (png === undefined) {
        return yield* new DeviceOperationError({
          operation: "screenshot",
          reason: "hub_rejected",
          cause: `The hub returned ${bytes.length} bytes without a complete PNG.`,
        });
      }
      return { device, png };
    },
  );

  const resolveDevice = Effect.fn("DeviceService.resolveDevice")(function* (
    hostId: DeviceHostId | undefined,
    deviceId: DeviceId,
  ) {
    const host = yield* resolveHost(hostId);
    const ready = yield* readiness(host.id);
    const { state } = yield* SynchronizedRef.get(stateRef);
    const device =
      findDevice(state, host.id, deviceId) ?? findDevice(yield* refresh(ready), host.id, deviceId);
    if (!device) return yield* new DeviceNotFoundError({ hostId: host.id, deviceId });
    return { ready, device };
  });

  const detail: DeviceService["Service"]["detail"] = Effect.fn("DeviceService.detail")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      const read = yield* readDeviceDetail(ready, device.platform, device.id);
      return {
        hostId: ready.hostId,
        deviceId: device.id,
        settings: read.settings,
        foregroundApp: read.foregroundApp,
        readAt: DateTime.formatIso(yield* DateTime.now),
      };
    },
  );

  const action: DeviceService["Service"]["action"] = Effect.fn("DeviceService.action")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      yield* touchDeviceActivity(ready.hostId, device.id);
      yield* runDeviceAction(ready, device.platform, input);
      if (input.type === "setLocale") {
        const normalized = normalizeDeviceLocale(input.locale).bcp47;
        yield* settings.updateSettings({ preferredDeviceLocale: normalized }).pipe(Effect.ignore);
        const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
        if (
          Option.isSome(serverConfigOpt) &&
          ready.hostId === LOCAL_DEVICE_HOST_ID &&
          device.platform === "android" &&
          !device.physical
        ) {
          const avdKey = device.avdName ?? device.name;
          yield* Effect.promise(() =>
            writePersistedBootstrapConfig(serverConfigOpt.value.baseDir, {
              avdLocales: {
                // Only mark the AVD snapshot synced when root live-reloaded it; Play Store
                // user builds require `-change-locale` on next boot so leave a marker mismatch.
                [avdKey]: device.supportsRoot === false ? "" : normalized,
              },
            }),
          ).pipe(Effect.ignore);
        }
      }
      return yield* detail({ hostId: ready.hostId, deviceId: device.id });
    },
  );

  const sessionsForThread: DeviceService["Service"]["sessionsForThread"] = (threadId) =>
    SynchronizedRef.get(stateRef).pipe(
      Effect.map(({ state }) => state.sessions.filter((session) => session.threadId === threadId)),
    );

  const locate = <T extends { readonly hostId: DeviceHostId }>(
    state: DeviceServiceState,
    input: { readonly hostId?: DeviceHostId | undefined; readonly deviceId: DeviceId },
    matches: ReadonlyArray<T>,
  ): Effect.Effect<Option.Option<T>, DeviceHostAmbiguousError | DeviceOnOtherHostError> => {
    const named = (id: DeviceHostId) => ({
      id,
      label: state.hosts.find((host) => host.id === id)?.label,
    });
    const onHost = matches.filter(
      (match) => input.hostId === undefined || match.hostId === input.hostId,
    );
    const hostIds = [...new Set(onHost.map((match) => match.hostId))];
    if (hostIds.length === 1) return Effect.succeedSome(onHost.at(-1)!);
    if (hostIds.length > 1) {
      return Effect.fail(
        new DeviceHostAmbiguousError({ deviceId: input.deviceId, hosts: hostIds.map(named) }),
      );
    }
    const elsewhere = [...new Set(matches.map((match) => match.hostId))];
    return input.hostId !== undefined && elsewhere.length > 0
      ? Effect.fail(
          new DeviceOnOtherHostError({
            deviceId: input.deviceId,
            host: named(input.hostId),
            hosts: elsewhere.map(named),
          }),
        )
      : Effect.succeedNone;
  };

  const locateDevice: DeviceService["Service"]["locateDevice"] = Effect.fn(
    "DeviceService.locateDevice",
  )(function* (input) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    return yield* locate(
      state,
      input,
      state.devices.filter((device) => device.id === input.deviceId),
    );
  });

  const locateSession: DeviceService["Service"]["locateSession"] = Effect.fn(
    "DeviceService.locateSession",
  )(function* (input) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    return yield* locate(
      state,
      input,
      state.sessions.filter(
        (session) => session.threadId === input.threadId && session.deviceId === input.deviceId,
      ),
    );
  });

  // Sessions live in memory, so this removes every launcher a previous run left behind.
  yield* pruneLaunchers;

  return {
    ...DeviceService.of({
      testHost,
      updateTool: Effect.fn("DeviceService.updateTool")(function (tool) {
        return lifecycleLock.withPermit(
          Effect.gen(function* () {
            if (!installTool)
              return yield* new DeviceOperationError({
                operation: "update device tool",
                reason: "request_failed",
                cause: new Error("Tool installation is unavailable in this device service."),
              });
            yield* installTool(tool);
            return yield* inspect;
          }),
        );
      }),
      retryHost,
      inspect,
      easAccount: Effect.fn("DeviceService.easAccount")(function () {
        return Effect.fail(
          new DeviceEasAccountError({
            reason: "Expo accounts are unavailable in this device service.",
          }),
        );
      }),
      simlockIdentity: Effect.fn("DeviceService.simlockIdentity")(function () {
        return Effect.fail(
          new DeviceSimlockIdentityError({
            reason: "Simlock hosts are unavailable in this device service.",
          }),
        );
      }),
      agentTarget: Effect.fn("DeviceService.agentTarget")(function* (input) {
        const host = yield* resolveHost(input.hostId);
        const ready = yield* agentReadinessIfSupported(input.hostId);
        if (!ready)
          return yield* new DeviceHostUnavailableError({
            hostId: host.id,
            hostLabel: host.label,
            reason:
              "Agent device access requires enabled device support, agent access, and an available simulator platform on this host.",
          });
        const { configPath, agentDeviceId, boundSession, installDirectory } =
          yield* lifecycleLock.withPermit(
            Effect.gen(function* () {
              if (hosts.get(host.id) !== host)
                return yield* new DeviceHostUnavailableError({
                  hostId: host.id,
                  hostLabel: host.label,
                  reason: "Host configuration changed. Retry the operation.",
                });
              if (ready.devices.agentEndpoint) {
                const endpoint = yield* ready.devices.agentEndpoint(input.deviceId);
                return {
                  configPath: yield* configureAgent(input.hostId, endpoint, input.deviceId),
                  agentDeviceId: endpoint.agentDeviceId,
                  boundSession: endpoint.session,
                  installDirectory: endpoint.installDirectory,
                };
              }
              if (!ready.agentDevice)
                return yield* new DeviceHostUnavailableError({
                  hostId: host.id,
                  hostLabel: host.label,
                  reason: "This host has no agent-device daemon.",
                });
              return {
                configPath: yield* configureAgent(input.hostId, ready.agentDevice),
                agentDeviceId: input.deviceId,
                boundSession: undefined,
                installDirectory: undefined,
              };
            }),
          );
        const ownSession = yield* agentDeviceSession(
          input.threadId,
          input.hostId,
          input.deviceId,
        ).pipe(Effect.provideService(Digest.Digest, digest));
        if (boundSession) hostSessionLaunchers.add(ownSession);
        const session = boundSession ?? ownSession;
        return {
          agentDeviceId,
          session,
          args: ["--config", configPath, "--session", session],
          installDirectory,
        };
      }),
      agentLauncher: Effect.fn("DeviceService.agentLauncher")(function* ({
        targetArgs,
        ...target
      }) {
        if (!launchers)
          return yield* new DeviceHostUnavailableError({
            hostId: target.hostId,
            reason: "Agent launchers are unavailable in this device service.",
          });
        const session = yield* agentDeviceSession(
          target.threadId,
          target.hostId,
          target.deviceId,
        ).pipe(Effect.provideService(Digest.Digest, digest));
        return yield* launcherLock.withPermit(
          Effect.gen(function* () {
            const { state } = yield* SynchronizedRef.get(stateRef);
            if (
              !state.sessions.some(
                (live) =>
                  live.threadId === target.threadId &&
                  live.hostId === target.hostId &&
                  live.deviceId === target.deviceId,
              )
            )
              return Option.none();
            const launcher = yield* launchers.bind({ session, targetArgs });
            boundLaunchers.set(session, launcher);
            return Option.some(launcher);
          }),
        );
      }),
      state: SynchronizedRef.get(stateRef).pipe(Effect.map(({ state }) => state)),
      subscribe: PubSub.subscribe(statePubSub),
      configure,
      list,
      open,
      close,
      shutdown,
      detail,
      action,
      bootstrap: Effect.fn("DeviceService.bootstrapUnavailable")(function* () {
        return yield* new DeviceHostUnavailableError({
          hostId: LOCAL_DEVICE_HOST_ID,
          hostLabel: LOCAL_DEVICE_HOST_LABEL,
          reason: "Device bootstrap is unavailable in this device service.",
        });
      }),
      bootstrapInspect: Effect.fn("DeviceService.bootstrapInspectUnavailable")(function* () {
        return yield* new DeviceHostUnavailableError({
          hostId: LOCAL_DEVICE_HOST_ID,
          hostLabel: LOCAL_DEVICE_HOST_LABEL,
          reason: "Device bootstrap inspection is unavailable in this device service.",
        });
      }),
      setControl: Effect.fn("DeviceService.setControl")(function* (input: DeviceSetControlInput) {
        const hostId = input.hostId ?? LOCAL_DEVICE_HOST_ID;
        yield* touchDeviceActivity(hostId, input.deviceId);
        const updatedAt = DateTime.formatIso(yield* DateTime.now);
        const controlState =
          input.controlMode === "user"
            ? controlRegistry.takeOverByHuman({
                hostId,
                deviceId: input.deviceId,
                nowIso: updatedAt,
              })
            : controlRegistry.returnToAgent({
                hostId,
                deviceId: input.deviceId,
                threadId: input.threadId,
                nowIso: updatedAt,
              });
        let nextActivity: DeviceSessionActivity | null = null;
        yield* publish((current) => {
          const existing = (current.sessionActivities ?? []).find(
            (item) =>
              item.threadId === input.threadId &&
              item.hostId === hostId &&
              item.deviceId === input.deviceId,
          );
          const nextLastAction = input.controlMode === "user" ? undefined : existing?.lastAction;
          const next: DeviceSessionActivity = {
            threadId: input.threadId,
            hostId,
            deviceId: input.deviceId,
            controlMode: input.controlMode,
            aiActive: input.controlMode === "user" ? false : (existing?.aiActive ?? false),
            owner: controlState.owner,
            generation: controlState.generation,
            ...(controlState.controllerAgentName !== undefined
              ? { controllerAgentName: controlState.controllerAgentName }
              : {}),
            ...(nextLastAction !== undefined ? { lastAction: nextLastAction } : {}),
            ...(existing?.lastTouch !== undefined ? { lastTouch: existing.lastTouch } : {}),
            updatedAt,
          };
          nextActivity = next;
          return {
            ...current,
            sessionActivities: [
              ...(current.sessionActivities ?? []).filter(
                (item) =>
                  !(
                    item.threadId === input.threadId &&
                    item.hostId === hostId &&
                    item.deviceId === input.deviceId
                  ),
              ),
              next,
            ],
            controlStates: [...controlRegistry.listStates()],
          };
        });
        return nextActivity!;
      }),
      logs: Effect.fn("DeviceService.logsUnavailable")(function* () {
        return yield* new DeviceHostUnavailableError({
          hostId: LOCAL_DEVICE_HOST_ID,
          hostLabel: LOCAL_DEVICE_HOST_LABEL,
          reason: "Device log streaming is unavailable in this device service.",
        });
      }),
      manage: Effect.fn("DeviceService.manageUnavailable")(function* () {
        return yield* new DeviceHostUnavailableError({
          hostId: LOCAL_DEVICE_HOST_ID,
          hostLabel: LOCAL_DEVICE_HOST_LABEL,
          reason: "Device lifecycle management is unavailable in this device service.",
        });
      }),
      getControlState: Effect.fn("DeviceService.getControlState")(function* (input) {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        return controlRegistry.getState(input.hostId, input.deviceId, nowIso);
      }),
      assertAgentControl: Effect.fn("DeviceService.assertAgentControl")((input) =>
        controlRegistry.assertAgentCanControl(input),
      ),
      recordAgentSnapshot: Effect.fn("DeviceService.recordAgentSnapshot")(function* (input) {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        return controlRegistry.recordSnapshot(input.hostId, input.deviceId, input.threadId, nowIso);
      }),
      appendAudit: Effect.fn("DeviceService.appendAudit")(() => Effect.void),
      getPrivilegedConfig: settings.getSettings.pipe(
        Effect.map((current) => ({
          allowRemoteDevicePrivilegedControl: current.allowRemoteDevicePrivilegedControl,
          preferredDeviceLocale: current.preferredDeviceLocale,
        })),
        Effect.orElseSucceed(() => ({
          allowRemoteDevicePrivilegedControl: false,
          preferredDeviceLocale: null,
        })),
      ),
      getSessionControlMode: Effect.fn("DeviceService.getSessionControlMode")(function* (input) {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const deviceControl = controlRegistry.getState(input.hostId, input.deviceId, nowIso);
        if (deviceControl.owner === "human") return "user";
        const { state } = yield* SynchronizedRef.get(stateRef);
        const found = (state.sessionActivities ?? []).find(
          (item) =>
            item.threadId === input.threadId &&
            item.hostId === input.hostId &&
            item.deviceId === input.deviceId,
        );
        return found?.controlMode ?? "ai";
      }),
      reportAgentActivity: Effect.fn("DeviceService.reportAgentActivity")(function* (input) {
        yield* touchDeviceActivity(input.hostId, input.deviceId);
        const updatedAt = DateTime.formatIso(yield* DateTime.now);
        const controlState = input.aiActive
          ? controlRegistry.claimForAgent({
              hostId: input.hostId,
              deviceId: input.deviceId,
              threadId: input.threadId,
              agentName: input.agentName,
              lastAction: input.lastAction,
              lastTouch: input.lastTouch,
              nowIso: updatedAt,
            })
          : controlRegistry.getState(input.hostId, input.deviceId, updatedAt);
        let nextActivity: DeviceSessionActivity | null = null;
        yield* publish((current) => {
          const existing = (current.sessionActivities ?? []).find(
            (item) =>
              item.threadId === input.threadId &&
              item.hostId === input.hostId &&
              item.deviceId === input.deviceId,
          );
          const nextLastAction =
            input.lastAction !== undefined ? input.lastAction : existing?.lastAction;
          const nextLastTouch =
            input.lastTouch !== undefined ? input.lastTouch : existing?.lastTouch;
          const next: DeviceSessionActivity = {
            threadId: input.threadId,
            hostId: input.hostId,
            deviceId: input.deviceId,
            controlMode: controlState.owner === "human" ? "user" : (existing?.controlMode ?? "ai"),
            aiActive: controlState.owner === "human" ? false : input.aiActive,
            owner: controlState.owner,
            generation: controlState.generation,
            ...(controlState.controllerAgentName !== undefined
              ? { controllerAgentName: controlState.controllerAgentName }
              : {}),
            ...(nextLastAction !== undefined ? { lastAction: nextLastAction } : {}),
            ...(nextLastTouch !== undefined ? { lastTouch: nextLastTouch } : {}),
            updatedAt,
          };
          nextActivity = next;
          return {
            ...current,
            sessionActivities: [
              ...(current.sessionActivities ?? []).filter(
                (item) =>
                  !(
                    item.threadId === input.threadId &&
                    item.hostId === input.hostId &&
                    item.deviceId === input.deviceId
                  ),
              ),
              next,
            ],
            controlStates: [...controlRegistry.listStates()],
          };
        });
        return nextActivity!;
      }),
      releaseThreadControl: Effect.fn("DeviceService.releaseThreadControl")(function* (input) {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const nowMs = yield* Clock.currentTimeMillis;
        const { state } = yield* SynchronizedRef.get(stateRef);
        const matchedActivities = (state.sessionActivities ?? []).filter(
          (activity) =>
            activity.threadId === input.threadId &&
            (input.hostId === undefined || activity.hostId === input.hostId) &&
            (input.deviceId === undefined || activity.deviceId === input.deviceId),
        );
        const matchedControlStates = (state.controlStates ?? []).filter(
          (entry) =>
            entry.controllerThreadId === input.threadId &&
            (input.hostId === undefined || entry.hostId === input.hostId) &&
            (input.deviceId === undefined || entry.deviceId === input.deviceId),
        );
        const released = controlRegistry.releaseThreadControl({
          threadId: input.threadId,
          hostId: input.hostId,
          deviceId: input.deviceId,
          nowIso,
        });
        if (!released && matchedActivities.length === 0) return;
        // Start the idle auto-reclaim countdown from the moment the thread hands back control.
        for (const item of matchedActivities) {
          deviceLastActivityAt.set(deviceActivityKey(item.hostId, item.deviceId), nowMs);
        }
        for (const entry of matchedControlStates) {
          deviceLastActivityAt.set(deviceActivityKey(entry.hostId, entry.deviceId), nowMs);
        }
        yield* publish((current) => ({
          ...current,
          sessionActivities: (current.sessionActivities ?? []).filter(
            (activity) =>
              !(
                activity.threadId === input.threadId &&
                (input.hostId === undefined || activity.hostId === input.hostId) &&
                (input.deviceId === undefined || activity.deviceId === input.deviceId)
              ),
          ),
          controlStates: [...controlRegistry.listStates()],
        }));
      }),
      runAgentDeviceCommand: Effect.fn("DeviceService.runAgentDeviceCommandUnavailable")(
        function* (input) {
          return yield* new DeviceHostUnavailableError({
            hostId: input.hostId,
            reason: "Server-side agent-device execution is unavailable in this device service.",
          });
        },
      ),
      screenshot,
      locateDevice,
      locateSession,
      readiness,
      readinessIfSupported,
      agentReadinessIfSupported,
      currentReadiness,
      sessionsForThread,
    }),
    setHostStatus,
    touchDeviceActivity,
    reclaimIdleLocalEmulators: Effect.fn("DeviceService.reclaimIdleLocalEmulators")(function* () {
      const currentSettings = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const idleMinutes = currentSettings?.deviceIdleShutdownMinutes ?? 15;
      if (!currentSettings?.enableDeviceSupport || idleMinutes <= 0) return 0;
      const idleThresholdMs = idleMinutes * 60_000;
      const nowMs = yield* Clock.currentTimeMillis;
      const { state } = yield* SynchronizedRef.get(stateRef);
      const localEmulators = state.devices.filter(
        (device) => device.hostId === LOCAL_DEVICE_HOST_ID && device.booted && !device.physical,
      );
      let reclaimed = 0;
      for (const device of localEmulators) {
        const key = deviceActivityKey(device.hostId, device.id);
        const isBooting = (state.bootingDevices ?? []).some(
          (entry) => entry.hostId === device.hostId && entry.id === device.id,
        );
        if (isBooting) continue;
        const hasActiveAi = (state.sessionActivities ?? []).some((activity) => {
          if (
            activity.hostId !== device.hostId ||
            activity.deviceId !== device.id ||
            activity.aiActive !== true
          ) {
            return false;
          }
          // Guard against orphaned `aiActive` records if a turn exited without a clean turn-end signal.
          const updatedMs = Date.parse(activity.updatedAt);
          if (Number.isFinite(updatedMs) && nowMs - updatedMs >= idleThresholdMs) {
            return false;
          }
          return true;
        });
        if (hasActiveAi) {
          deviceLastActivityAt.set(key, nowMs);
          continue;
        }
        const recorded = deviceLastActivityAt.get(key);
        if (recorded === undefined) {
          const latestActivityMs = (state.sessionActivities ?? [])
            .filter((item) => item.hostId === device.hostId && item.deviceId === device.id)
            .map((item) => Date.parse(item.updatedAt))
            .filter((ms) => Number.isFinite(ms))
            .reduce((max, ms) => Math.max(max, ms), 0);
          const latestSessionMs = state.sessions
            .filter((session) => session.hostId === device.hostId && session.deviceId === device.id)
            .map((session) => Date.parse(session.openedAt))
            .filter((ms) => Number.isFinite(ms))
            .reduce((max, ms) => Math.max(max, ms), 0);
          const baselineMs = Math.max(latestActivityMs, latestSessionMs);
          if (baselineMs > 0) {
            deviceLastActivityAt.set(key, baselineMs);
            if (nowMs - baselineMs < idleThresholdMs) continue;
          } else {
            deviceLastActivityAt.set(key, nowMs);
            continue;
          }
        } else if (nowMs - recorded < idleThresholdMs) {
          continue;
        }
        yield* Effect.logInfo("Auto-shutting down idle local emulator", {
          deviceId: device.id,
          name: device.name,
          idleMinutes,
        });
        yield* shutdown({
          hostId: device.hostId,
          deviceId: device.id,
          platform: device.platform,
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              reclaimed += 1;
            }),
          ),
          Effect.catch((cause) =>
            Effect.logWarning("Failed to auto-shutdown idle emulator", {
              deviceId: device.id,
              cause,
            }),
          ),
        );
      }
      return reclaimed;
    }),
    setBootstrapState: (bootstrap: DeviceBootstrapState) =>
      publish((state) => ({
        ...state,
        bootstrap,
      })).pipe(Effect.asVoid),
    withLifecycleLock: lifecycleLock.withPermit,
    refreshHosts: Effect.gen(function* () {
      const summaries = yield* Effect.forEach(hosts.values(), (host) => host.summary);
      const unchanged = (id: DeviceHostId) =>
        hosts.has(id) && hosts.get(id) === publishedHosts.get(id);
      yield* publish((state) => ({
        ...state,
        hosts: summaries,
        hostStatuses: Object.fromEntries(
          Object.entries(state.hostStatuses).filter(([id]) => unchanged(id)),
        ),
        devices: state.devices.filter((device) => unchanged(device.hostId)),
        sessions: state.sessions.filter((session) => unchanged(session.hostId)),
      }));
      publishedHosts = new Map(hosts);
    }),
  };
});

/** @public */
/** @public */
export const make = Effect.gen(function* () {
  const localHost = yield* DeviceHost.DeviceHost;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const scope = yield* Scope.Scope;
  const hosts = new Map<DeviceHostId, DeviceHost.DeviceHost["Service"]>([
    [localHost.id, localHost],
  ]);
  const digest = yield* Digest.Digest;
  const configPath = (hostId: DeviceHostId, deviceId?: DeviceId) =>
    agentDeviceConfigPath(config.stateDir, hostId, path, deviceId).pipe(
      Effect.provideService(Digest.Digest, digest),
    );
  const configureAgent = Effect.fn("DeviceService.configureAgent")(
    function* (
      hostId: DeviceHostId,
      endpoint: DeviceHost.AgentDaemonEndpoint & { readonly stateDir?: string | undefined },
      deviceId?: DeviceId,
    ) {
      const file = yield* configPath(hostId, deviceId);
      yield* writeAgentDeviceConfig(file, endpoint);
      return file;
    },
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.mapError(
      (cause) =>
        new DeviceOperationError({
          operation: "configure agent",
          reason: "settings_failed",
          cause,
        }),
    ),
  );
  const agentCli = resolveNodeExecutable("Device automation").pipe(
    Effect.andThen(ensureAgentDevice(config.baseDir)),
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.map((tool) => tool.entryPath),
    Effect.mapError((error) =>
      error._tag === "NodeRuntimeUnavailableError"
        ? new DeviceHostUnavailableError({
            hostId: LOCAL_DEVICE_HOST_ID,
            hostLabel: LOCAL_DEVICE_HOST_LABEL,
            reason: nodeRuntimeUnavailableMessage("Device automation"),
            cause: error,
          })
        : new DeviceOperationError({
            operation: "install agent CLI",
            reason: "command_failed",
            cause: error,
          }),
    ),
  );
  const launchers: AgentDeviceLaunchers = {
    bind: Effect.fn("DeviceService.bindLauncher")(
      function* (input) {
        const entryPath = yield* agentCli;
        // The unbound launcher stays current for agents that still call it with flags.
        yield* ensureAgentDeviceShim({ entryPath, stateDir: config.stateDir });
        return yield* bindAgentDeviceLauncher({ entryPath, stateDir: config.stateDir, ...input });
      },
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.catchTags({
        NodeRuntimeUnavailableError: (cause) =>
          Effect.fail(
            new DeviceHostUnavailableError({
              hostId: LOCAL_DEVICE_HOST_ID,
              hostLabel: LOCAL_DEVICE_HOST_LABEL,
              reason: nodeRuntimeUnavailableMessage("Device automation"),
              cause,
            }),
          ),
        PlatformError: (cause) =>
          Effect.fail(
            new DeviceHostUnavailableError({
              hostId: LOCAL_DEVICE_HOST_ID,
              hostLabel: LOCAL_DEVICE_HOST_LABEL,
              reason: "Could not prepare the agent-device launcher.",
              cause,
            }),
          ),
      }),
    ),
    prune: (live) =>
      pruneAgentDeviceLaunchers({ stateDir: config.stateDir, live }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    // Best effort: an unreachable host fails fast in the launcher's connection check, and the
    // launcher goes either way. Only a failed or timed-out close can leave the device claimed.
    release: (launcher) =>
      resolveNodeExecutable("Device automation").pipe(
        Effect.flatMap((node) =>
          runner.run({
            command: node,
            args: [path.join(path.dirname(launcher), "agent-device-launcher.mjs"), "close"],
            env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
            timeout: "15 seconds",
            timeoutBehavior: "timedOutResult",
          }),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.flatMap((result) => {
          const outcome = agentDeviceCloseOutcome(result);
          return outcome === "failed" || outcome === "timed-out"
            ? Effect.logWarning("Could not end the agent-device session", {
                launcher,
                outcome,
                stderr: result.stderr.slice(-500),
              })
            : Effect.void;
        }),
        Effect.tapError((cause) =>
          Effect.logWarning("Could not end the agent-device session", { launcher, cause }),
        ),
        Effect.ignore,
      ),
  };
  const probeContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof SshDeviceHost.probe>>>();
  const localTargetContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof isLocalSshDeviceHost>>>();
  const service = yield* makeWithHosts(
    hosts,
    (host) =>
      Effect.gen(function* () {
        if (yield* isLocalSshDeviceHost(host).pipe(Effect.provide(localTargetContext))) {
          return yield* localHost.summary;
        }
        return yield* SshDeviceHost.probe(host).pipe(Effect.provide(probeContext));
      }).pipe(
        Effect.mapError((error) =>
          error._tag === "DeviceHostError" &&
          (isSshCommandError(error.cause) ||
            SshDeviceHost.isSshConnectError(error.cause) ||
            SshDeviceHost.isSshWindowsHostError(error.cause))
            ? new DeviceHostUnavailableError({
                hostId: host.id,
                hostLabel: host.label,
                reason: sshProbeFailureMessage(error),
                cause: error,
              })
            : new DeviceOperationError({
                operation: "probe host",
                reason: "request_failed",
                cause: error,
              }),
        ),
      ),
    configureAgent,
    (tool) =>
      (tool === "hub" ? ensureDeviceHub(config.baseDir) : ensureAgentDevice(config.baseDir)).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ProcessRunner.ProcessRunner, runner),
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({
              operation: "update device tool",
              reason:
                cause.reason === "npm_not_found" ? "package_manager_missing" : "command_failed",
              // npm's stderr can carry registry credentials; expose only the reason and exit code.
              ...(cause.exitCode !== undefined ? { exitCode: cause.exitCode } : {}),
              cause,
            }),
        ),
      ),
    launchers,
  );
  const hostContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof SshDeviceHost.make>>>();
  const easContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof EasDeviceHost.make>>>();
  const simlockContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof SimlockDeviceHost.make>>>();
  const simlockAgentCli = Effect.fn("DeviceService.simlockAgentCli")(
    function* (hostId: string) {
      const nodePath = yield* resolveNodeExecutable("Device automation");
      const tool = yield* ensureAgentDevice(config.baseDir).pipe(
        Effect.mapError(
          (cause) =>
            new DeviceHost.DeviceHostError({ hostId, step: "installing agent tools", cause }),
        ),
      );
      return { nodePath, entryPath: tool.entryPath };
    },
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
  );
  const configured = new Map<string, { config: DeviceHostConfig; scope: Scope.Closeable }>();
  const unchanged = (current: DeviceHostConfig, previous: DeviceHostConfig) =>
    current.kind === "ssh" && previous.kind === "ssh"
      ? current.label === previous.label &&
        current.target === previous.target &&
        current.port === previous.port &&
        current.identityFile === previous.identityFile
      : JSON.stringify(current) === JSON.stringify(previous);
  const reconcile = Effect.fn("DeviceService.reconcile")(function* (
    configuredHosts: ReadonlyArray<DeviceHostConfig>,
  ) {
    const next = yield* remoteSshDeviceHosts(configuredHosts).pipe(
      Effect.provide(localTargetContext),
    );
    const removed = yield* service.withLifecycleLock(
      Effect.gen(function* () {
        const removed: Array<{ id: string; scope: Scope.Closeable }> = [];
        for (const [id, previous] of configured) {
          if (next.some((host) => host.id === id && unchanged(host, previous.config))) continue;
          hosts.delete(id);
          configured.delete(id);
          removed.push({ id, scope: previous.scope });
        }
        if (removed.length > 0) yield* service.refreshHosts;
        return removed;
      }),
    );
    // Stop old writers before deleting config files or publishing replacements, without blocking healthy hosts.
    yield* Effect.forEach(
      removed,
      ({ id, scope }) =>
        Effect.gen(function* () {
          yield* Scope.close(scope, Exit.void);
          yield* fs.remove(yield* configPath(id), { force: true }).pipe(Effect.ignore);
        }),
      { concurrency: 4, discard: true },
    );
    yield* service.withLifecycleLock(
      Effect.gen(function* () {
        let added = false;
        for (const host of next) {
          if (configured.has(host.id)) continue;
          added = true;
          const hostScope = yield* Scope.fork(scope);
          if (host.kind === "simlock") {
            // Closing this scope releases the host's leases back to the pool.
            const instance = yield* SimlockDeviceHost.make(host, simlockAgentCli(host.id)).pipe(
              Effect.provideService(Scope.Scope, hostScope),
              Effect.provide(simlockContext),
            );
            hosts.set(host.id, instance);
            configured.set(host.id, { config: host, scope: hostScope });
            // Ask the gateway now, so a refused token shows in Settings before anyone opens a device.
            if ((yield* settings.getSettings).enableDeviceSupport)
              yield* instance
                .platformAvailability("ios")
                .pipe(
                  Effect.andThen(service.withLifecycleLock(service.refreshHosts)),
                  Effect.forkIn(hostScope),
                );
            continue;
          }
          if (host.kind === "eas") {
            // Closing this scope stops the host's running sessions, so a changed
            // limit or token never leaves a billed session behind.
            const instance = yield* EasDeviceHost.make(host).pipe(
              Effect.provideService(Scope.Scope, hostScope),
              Effect.provide(easContext),
            );
            hosts.set(host.id, instance);
            configured.set(host.id, { config: host, scope: hostScope });
            continue;
          }
          const instance = yield* SshDeviceHost.make(
            host,
            (ready) =>
              (ready.agentDevice
                ? configureAgent(host.id, ready.agentDevice).pipe(Effect.asVoid)
                : Effect.void
              ).pipe(
                Effect.mapError(
                  (error) =>
                    new DeviceHost.DeviceHostError({
                      hostId: host.id,
                      step: "configuring agent access",
                      cause: error,
                    }),
                ),
              ),
            (status, detail) =>
              service
                .setHostStatus(host.id, { status, ...(detail ? { detail } : {}) })
                .pipe(Effect.asVoid),
          ).pipe(Effect.provideService(Scope.Scope, hostScope), Effect.provide(hostContext));
          hosts.set(host.id, instance);
          configured.set(host.id, { config: host, scope: hostScope });
        }
        // Refresh again after removed scopes closed so a late status write from an old host cannot linger.
        if (added || removed.length > 0) yield* service.refreshHosts;
      }),
    );
  });
  const changes = yield* settings.subscribeChanges;
  // Each kind has its own settings list; an id two lists share stays the first one's.
  const configuredHosts = (value: {
    readonly deviceHosts: ReadonlyArray<SshDeviceHostConfig>;
    readonly easDeviceHosts: ReadonlyArray<EasDeviceHostConfig>;
    readonly simlockDeviceHosts: ReadonlyArray<SimlockDeviceHostConfig>;
    readonly simlockDeviceHostsEnabled: boolean;
  }): ReadonlyArray<DeviceHostConfig> => {
    const hosts: Array<DeviceHostConfig> = [...value.deviceHosts];
    for (const host of [
      ...value.easDeviceHosts,
      ...(value.simlockDeviceHostsEnabled ? value.simlockDeviceHosts : []),
    ]) {
      if (!hosts.some((existing) => existing.id === host.id)) hosts.push(host);
    }
    return hosts;
  };
  yield* reconcile(configuredHosts(yield* settings.getSettings));
  yield* changes.pipe(
    Stream.runForEach((value) => reconcile(configuredHosts(value))),
    Effect.forkIn(scope),
  );
  // Automatically release agent control overlay & start idle timer when an agent turn finishes.
  const agentActivityOpt = yield* Effect.serviceOption(PreviewAgentActivity.PreviewAgentActivity);
  if (Option.isSome(agentActivityOpt)) {
    const agentTurns = yield* agentActivityOpt.value.changes;
    yield* Stream.fromSubscription(agentTurns).pipe(
      Stream.runForEach((change) =>
        change.active
          ? Effect.void
          : service.releaseThreadControl({ threadId: change.threadId }).pipe(Effect.ignoreCause),
      ),
      Effect.forkIn(scope),
    );
  }
  // Periodic background patrol: reclaims idle local emulators after `deviceIdleShutdownMinutes`.
  yield* Effect.forever(
    Effect.sleep(Duration.seconds(60)).pipe(
      Effect.andThen(service.reclaimIdleLocalEmulators().pipe(Effect.ignoreCause)),
    ),
  ).pipe(Effect.forkIn(scope));
  yield* Effect.addFinalizer(() =>
    Effect.forEach(configured.values(), (value) => Scope.close(value.scope, Exit.void), {
      discard: true,
      concurrency: 4,
    }),
  );
  const easAccount: DeviceService["Service"]["easAccount"] = Effect.fn("DeviceService.easAccount")(
    function* (input) {
      const saved =
        input.hostId === undefined
          ? ""
          : ((yield* settings.getSettings).easDeviceHosts.find((host) => host.id === input.hostId)
              ?.accessToken ?? "");
      const credential = yield* EasDeviceHost.resolveSavedExpoCredential(
        secrets,
        input.accessToken ?? saved,
      );
      const viewer = yield* makeExpoApi(yield* HttpClient.HttpClient, credential).viewer;
      return { signedInAs: viewer.name, credentialSource: credential.source, apps: viewer.apps };
    },
    Effect.provide(easContext),
    // Only bounded text reaches the browser: the credential errors' own
    // guidance, or a category for what Expo answered, never Expo's text.
    Effect.mapError(
      (cause) =>
        new DeviceEasAccountError({
          reason:
            cause._tag === "ExpoApiError"
              ? cause.status === 401 || cause.status === 403
                ? `Expo rejected the credential (HTTP ${cause.status}).`
                : cause.rejected
                  ? "Expo refused the account check."
                  : "Could not complete the Expo account check."
              : cause.message,
        }),
    ),
  );

  const simlockIdentity: DeviceService["Service"]["simlockIdentity"] = Effect.fn(
    "DeviceService.simlockIdentity",
  )(
    function* (input) {
      const environment = yield* HostProcess.Environment;
      const gatewayUrl = (
        input.gatewayUrl || SimlockDeviceHost.machineSimlockToken(environment)?.gatewayUrl
      )?.replace(/\/$/, "");
      if (!gatewayUrl)
        return yield* new DeviceSimlockIdentityError({
          reason: "This machine's agent-device does not point at a Simlock gateway.",
        });
      const savedHost =
        input.hostId === undefined
          ? undefined
          : (yield* settings.getSettings).simlockDeviceHosts.find(
              (host) => host.id === input.hostId,
            );
      const token = input.agentToken
        ? {
            agentToken: yield* requireSettingsSecret(secrets, input.agentToken),
            source: "entered" as const,
          }
        : yield* SimlockDeviceHost.resolveSimlockToken(secrets, gatewayUrl, savedHost, environment);
      if (!token)
        return yield* new DeviceSimlockIdentityError({
          reason: savedHost?.agentToken
            ? "The saved token is for another gateway. Enter one for this gateway."
            : "No agent token for this gateway on this machine.",
        });
      const identity = yield* SimlockDeviceHost.simlockIdentity(gatewayUrl, token.agentToken).pipe(
        Effect.mapError(
          (cause) =>
            new DeviceSimlockIdentityError({
              reason: SimlockDeviceHost.describeGatewayFailure(
                cause,
                gatewayUrl,
                token.source === "env" ? "this machine" : "this environment",
              ),
            }),
        ),
      );
      if (identity.role !== "agent")
        return yield* new DeviceSimlockIdentityError({
          reason: `That is a ${identity.role} token. Create one with --role agent.`,
        });
      return { gatewayUrl, signedInAs: identity.name, tokenSource: token.source };
    },
    Effect.catchTags({
      ServerSettingsError: () =>
        Effect.fail(new DeviceSimlockIdentityError({ reason: "Could not read the saved token." })),
      SettingsSecretUnresolvedError: (error) =>
        Effect.fail(new DeviceSimlockIdentityError({ reason: error.message })),
    }),
    Effect.provide(simlockContext),
  );

  const bootstrapLock = yield* Semaphore.make(1);
  const bootstrapInspect: DeviceService["Service"]["bootstrapInspect"] = Effect.fn(
    "DeviceService.bootstrapInspect",
  )(function* (input) {
    const inspected = yield* inspectDeviceBootstrapEnvironment(
      {
        sdkRoot: input.sdkRoot,
        imageVariant: input.imageVariant,
      },
      (nextState) => service.setBootstrapState(nextState),
    ).pipe(
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
    );
    yield* service.setBootstrapState(inspected);
    return inspected;
  });

  const bootstrap: DeviceService["Service"]["bootstrap"] = Effect.fn("DeviceService.bootstrap")(
    function* (input) {
      return yield* bootstrapLock.withPermit(
        Effect.gen(function* () {
          const finalState = yield* runDeviceBootstrap(input, (nextState) =>
            service.setBootstrapState(nextState),
          ).pipe(
            Effect.provideService(ServerConfig.ServerConfig, config),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.provideService(ProcessRunner.ProcessRunner, runner),
          );
          if (!finalState.error) {
            yield* service
              .configure({
                enabled: true,
                agentAccessEnabled: input.enableAgentAccess ?? true,
                onboardingCompleted: true,
              })
              .pipe(Effect.ignore);
            // Retry local host so freshly installed Android SDK/AVD/ffmpeg take effect without restart.
            yield* service.retryHost(LOCAL_DEVICE_HOST_ID).pipe(Effect.ignore);
            yield* service.list.pipe(Effect.ignore);
          }
          return finalState;
        }),
      );
    },
  );

  const logs: DeviceService["Service"]["logs"] = Effect.fn("DeviceService.logs")(function* (input) {
    const hostId = input.hostId ?? LOCAL_DEVICE_HOST_ID;
    if (hostId !== LOCAL_DEVICE_HOST_ID) {
      return yield* new DeviceHostUnavailableError({
        hostId,
        reason: "Remote host logcat streaming is not supported yet; use a local device.",
      });
    }
    const current = yield* service.state;
    const matchedDevice = current.devices.find(
      (device) => device.hostId === hostId && device.id === input.deviceId,
    );
    const matchedSession = current.sessions.find(
      (session) => session.hostId === hostId && session.deviceId === input.deviceId,
    );
    const platform =
      input.platform ?? matchedDevice?.platform ?? matchedSession?.platform ?? "android";
    return yield* readLocalDeviceLogs({
      deviceId: input.deviceId,
      platform,
      limit: input.limit,
      filter: input.filter,
    }).pipe(
      Effect.tap(() => service.touchDeviceActivity(hostId, input.deviceId)),
      Effect.provideService(ServerConfig.ServerConfig, config),
    );
  });

  const runAgentDeviceCommand: DeviceService["Service"]["runAgentDeviceCommand"] = Effect.fn(
    "DeviceService.runAgentDeviceCommand",
  )(function* (input) {
    yield* service.touchDeviceActivity(input.hostId, input.deviceId);
    const target = yield* service.agentTarget({
      threadId: input.threadId,
      hostId: input.hostId,
      deviceId: input.deviceId,
    });
    const nodePath = yield* resolveNodeExecutable("Device automation").pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new DeviceHostUnavailableError({
            hostId: input.hostId,
            reason: nodeRuntimeUnavailableMessage("Device automation"),
            cause,
          }),
      ),
    );
    const entryPath = yield* agentCli;
    const deviceTargetArgs =
      target.agentDeviceId === null
        ? []
        : input.platform === "ios"
          ? ["--platform", "ios", "--udid", target.agentDeviceId]
          : ["--platform", "android", "--serial", target.agentDeviceId];
    const effectiveArgs =
      input.platform === "android" &&
      input.args[0] === "open" &&
      !input.args.includes("--no-test-ime") &&
      !input.args.includes("--test-ime")
        ? [...input.args, "--no-test-ime"]
        : input.args;
    const result = yield* runner
      .run({
        command: nodePath,
        args: [entryPath, ...effectiveArgs, ...deviceTargetArgs, ...target.args],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: "45 seconds",
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({
              operation: "agent-device",
              reason: "command_failed",
              cause,
            }),
        ),
      );
    // Restore user's real default IME immediately after Android text/open commands so soft keyboard stays visible.
    if (
      input.platform === "android" &&
      (input.args[0] === "fill" || input.args[0] === "type" || input.args[0] === "open")
    ) {
      const ready = yield* service.currentReadiness(input.hostId);
      if (ready) {
        yield* restoreAndroidUserIme(ready.run, input.deviceId).pipe(Effect.ignore);
      }
    }
    return {
      code: result.code ?? 1,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  });

  const appendAudit: DeviceService["Service"]["appendAudit"] = Effect.fn(
    "DeviceService.appendAudit",
  )(function* (entry) {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    yield* Effect.promise(() =>
      appendDeviceAuditLog(config.stateDir, { ...entry, timestamp }),
    ).pipe(Effect.ignore);
  });

  const manage: DeviceService["Service"]["manage"] = Effect.fn("DeviceService.manage")(
    function* (input) {
      const hostId = input.hostId ?? LOCAL_DEVICE_HOST_ID;
      if (hostId !== LOCAL_DEVICE_HOST_ID) {
        return yield* new DeviceHostUnavailableError({
          hostId,
          reason: "AVD lifecycle management is currently available on the local host only.",
        });
      }
      const hostPlatform = yield* HostProcess.Platform;
      const hostArch = yield* HostProcess.Architecture;
      const sdkRoot = resolveDefaultAndroidSdkRoot(process.env, hostPlatform, config.baseDir);
      const current = yield* service.state;
      const runningMap = new Map<string, string>();
      for (const dev of current.devices) {
        if (
          dev.hostId === LOCAL_DEVICE_HOST_ID &&
          dev.platform === "android" &&
          dev.booted &&
          !dev.physical
        ) {
          runningMap.set(dev.avdName ?? dev.name, dev.id);
        }
      }

      const wrapOpError = (operation: string) => (cause: unknown) =>
        new DeviceOperationError({ operation, reason: "command_failed", cause });

      switch (input.action) {
        case "list_avds": {
          const avds = yield* Effect.tryPromise({
            try: () =>
              listLocalAvds({
                platform: hostPlatform,
                runningAvdToSerial: runningMap,
              }),
            catch: wrapOpError("list avds"),
          });
          return {
            action: "list_avds",
            ok: true,
            summary: `Found ${avds.length} local Android AVDs`,
            avds: [...avds],
          };
        }
        case "create": {
          const name = input.name ?? DEFAULT_ANDROID_AVD_NAME;
          const created = yield* Effect.tryPromise({
            try: () =>
              createLocalAvd({
                sdkRoot,
                name,
                apiLevel: input.apiLevel,
                imageVariant: input.imageVariant,
                env: process.env,
                platform: hostPlatform,
                arch: hostArch,
              }),
            catch: wrapOpError("create avd"),
          });
          yield* service.list.pipe(Effect.ignore);
          const avds = yield* Effect.promise(() =>
            listLocalAvds({ platform: hostPlatform, runningAvdToSerial: runningMap }),
          ).pipe(Effect.orElseSucceed(() => []));
          return {
            action: "create",
            ok: true,
            summary: `Created AVD '${created.name}' (${created.systemImage})`,
            targetName: created.name,
            avds: [...avds],
          };
        }
        case "clone": {
          const sourceName = input.sourceName ?? DEFAULT_ANDROID_AVD_NAME;
          const rawSuffix = input.newName ?? input.name;
          if (!rawSuffix) {
            return yield* new DeviceOperationError({
              operation: "clone avd",
              reason: "invalid_payload",
              cause: new Error("clone requires `newName` (or `name`)."),
            });
          }
          const targetName =
            rawSuffix.startsWith(`${DEFAULT_ANDROID_AVD_NAME}_`) || rawSuffix.includes("_")
              ? rawSuffix
              : `${DEFAULT_ANDROID_AVD_NAME}_${rawSuffix}`;
          const cloned = yield* Effect.tryPromise({
            try: () =>
              cloneLocalAvd({
                sourceName,
                newName: targetName,
                platform: hostPlatform,
              }),
            catch: wrapOpError("clone avd"),
          });
          yield* service.list.pipe(Effect.ignore);
          const avds = yield* Effect.promise(() =>
            listLocalAvds({ platform: hostPlatform, runningAvdToSerial: runningMap }),
          ).pipe(Effect.orElseSucceed(() => []));
          return {
            action: "clone",
            ok: true,
            summary: `Cloned '${sourceName}' to '${cloned.name}'`,
            targetName: cloned.name,
            avds: [...avds],
          };
        }
        case "rename": {
          const sourceName = input.sourceName ?? input.name;
          const newName = input.newName;
          if (!sourceName || !newName) {
            return yield* new DeviceOperationError({
              operation: "rename avd",
              reason: "invalid_payload",
              cause: new Error("rename requires `sourceName` and `newName`."),
            });
          }
          const renamed = yield* Effect.tryPromise({
            try: () =>
              renameLocalAvd({
                sourceName,
                newName,
                isRunning: runningMap.has(sourceName),
                platform: hostPlatform,
              }),
            catch: wrapOpError("rename avd"),
          });
          yield* service.list.pipe(Effect.ignore);
          const avds = yield* Effect.promise(() =>
            listLocalAvds({ platform: hostPlatform, runningAvdToSerial: runningMap }),
          ).pipe(Effect.orElseSucceed(() => []));
          return {
            action: "rename",
            ok: true,
            summary: `Renamed AVD '${sourceName}' to '${renamed.name}'`,
            targetName: renamed.name,
            avds: [...avds],
          };
        }
        case "delete": {
          const name = input.name ?? input.sourceName;
          if (!name) {
            return yield* new DeviceOperationError({
              operation: "delete avd",
              reason: "invalid_payload",
              cause: new Error("delete requires `name`."),
            });
          }
          yield* Effect.tryPromise({
            try: () =>
              deleteLocalAvd({
                name,
                confirmDefaultDelete: input.confirmDefaultDelete,
                isRunning: runningMap.has(name),
                platform: hostPlatform,
              }),
            catch: wrapOpError("delete avd"),
          });
          yield* service.list.pipe(Effect.ignore);
          const avds = yield* Effect.promise(() =>
            listLocalAvds({ platform: hostPlatform, runningAvdToSerial: runningMap }),
          ).pipe(Effect.orElseSucceed(() => []));
          return {
            action: "delete",
            ok: true,
            summary: `Deleted AVD '${name}'`,
            targetName: name,
            avds: [...avds],
          };
        }
        case "shutdown": {
          const targetId =
            input.deviceId ??
            (input.name ? runningMap.get(input.name) : undefined) ??
            runningMap.get(DEFAULT_ANDROID_AVD_NAME);
          if (!targetId) {
            return {
              action: "shutdown",
              ok: true,
              summary: "Target emulator is already stopped.",
            };
          }
          yield* service.shutdown({
            hostId,
            deviceId: DeviceId.make(targetId),
            platform: input.platform ?? "android",
          });
          return {
            action: "shutdown",
            ok: true,
            summary: `Stopped device '${targetId}'`,
            targetName: targetId,
          };
        }
        case "reboot": {
          const targetId =
            input.deviceId ??
            (input.name ? runningMap.get(input.name) : undefined) ??
            runningMap.get(DEFAULT_ANDROID_AVD_NAME);
          if (!targetId) {
            return yield* new DeviceNotFoundError({
              hostId,
              deviceId: DeviceId.make(input.name ?? DEFAULT_ANDROID_AVD_NAME),
            });
          }
          const ready = yield* service.readiness(hostId);
          const res = yield* ready.run("adb", ["-s", targetId, "reboot"], { timeoutMs: 10_000 });
          return {
            action: "reboot",
            ok: res.code === 0,
            summary: res.code === 0 ? `Rebooted '${targetId}'` : `Reboot failed: ${res.stderr}`,
            targetName: targetId,
          };
        }
        case "upgrade_image": {
          const upgraded = yield* Effect.tryPromise({
            try: () =>
              upgradeAndroidSystemImages({
                sdkRoot,
                apiLevel: input.apiLevel,
                imageVariant: input.imageVariant,
                env: process.env,
                platform: hostPlatform,
                arch: hostArch,
              }),
            catch: wrapOpError("upgrade image"),
          });
          yield* service.list.pipe(Effect.ignore);
          return {
            action: "upgrade_image",
            ok: true,
            summary: upgraded.detail,
            detail: upgraded.systemImage,
          };
        }
      }
    },
  );

  return {
    ...service,
    easAccount,
    simlockIdentity,
    bootstrap,
    bootstrapInspect,
    logs,
    manage,
    appendAudit,
    runAgentDeviceCommand,
  };
});

export const layer = Layer.effect(DeviceService, make).pipe(
  Layer.provide(LocalDeviceHost.layer),
  Layer.provide(SecretResolverLayer.layer),
);

export const stateStream = (service: DeviceService["Service"]): Stream.Stream<DeviceServiceState> =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so no change is lost.
      const subscription = yield* service.subscribe;
      const initial = yield* service.state;
      return Stream.concat(Stream.make(initial), Stream.fromSubscription(subscription));
    }),
  ).pipe(Stream.scoped);
