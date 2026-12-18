import { resolveProviderProbeTimeoutMs } from "@prismux/provider-core/server/snapshotProbe";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ProviderDriverKind,
  type AntigravitySettings,
  type ProviderSetupError,
  type RuntimeMode,
  type ServerProvider,
  type ServerProviderModel,
  type ServerProviderSlashCommand,
  type ServerProviderUsageLimits,
} from "@prismux/core-contracts";
import { createModelCapabilities } from "@prismux/core-shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as EffectAcpErrors from "@prismux/effect-acp/errors";
import type * as EffectAcpSchema from "@prismux/effect-acp/compat";

import type * as AcpSessionRuntime from "@prismux/provider-acp/server/AcpSessionRuntime";
import { parseSessionModeState } from "@prismux/provider-acp/server/runtimeModel";
import { acpProviderOptionDescriptors } from "@prismux/provider-acp/server/sessionConfig";
import {
  DeferringFailedCheck,
  makeManagedServerProvider,
} from "@prismux/provider-core/server/managedProvider";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "@prismux/provider-core/server/maintenanceResolver";
import {
  buildServerProvider,
  isCommandMissingCause,
  type ServerProviderDraft,
} from "@prismux/provider-core/server/snapshotProbe";
import { resolveUsageLimitsAfterProbe } from "@prismux/provider-core/server/usageLimits";

import {
  antigravitySessionTierName,
  antigravityThinkingConfig,
} from "./acp/AntigravityAcpSupport.ts";

const EMPTY_MODEL_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });
const MAX_WORKSPACE_SNAPSHOTS = 32;
const HEALTH_CHECK_TIMEOUT_MS = 90_000;

function normalizeWorkspaceCwd(cwd: string): string {
  const trimmed = cwd.trim();
  if (process.platform === "win32") {
    return trimmed.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
  }
  return trimmed.replace(/\/+$/, "");
}

function isSameWorkspaceCwd(left: string, right: string): boolean {
  return left === right || normalizeWorkspaceCwd(left) === normalizeWorkspaceCwd(right);
}
const SIGN_IN_MESSAGE =
  "Local agy CLI is not signed in. Run 'agy' or 'agy acp --login' in a terminal, then sync models.";
const AUTH_UNCHECKED_MESSAGE =
  "Antigravity is installed. Connect with Local agy CLI to load models.";
// Set while a finished quota read republishes, so that health check does not read again.
const PublishingUsage = Context.Reference<boolean>("prismux/provider/AntigravityPublishingUsage", {
  defaultValue: () => false,
});
// Only explicit user refreshes hydrate the remote ACP catalog; cold startup stays read-only.
const AllowCatalogHydration = Context.Reference<boolean>(
  "prismux/provider/AntigravityAllowCatalogHydration",
  {
    defaultValue: () => false,
  },
);

type SessionSetupResult = Pick<
  AcpSessionRuntime.AcpSessionRuntimeStartResult["sessionSetupResult"],
  "configOptions" | "models"
>;

type ThinkingConfig = NonNullable<ReturnType<typeof antigravityThinkingConfig>>;

/** Thinking options each model reported when selected; `null` means it has none. */
export type AntigravityThinkingLevels = ReadonlyMap<string, ThinkingConfig | null>;

function thinkingCapabilities(config: ThinkingConfig | null | undefined, observed: boolean) {
  const descriptor = config
    ? acpProviderOptionDescriptors({ configOptions: [config], modeState: undefined })[0]
    : undefined;
  if (descriptor?.type !== "select") return EMPTY_MODEL_CAPABILITIES;
  // Another model's selected level is not this model's default.
  const { currentValue: _currentValue, ...unobserved } = descriptor;
  return createModelCapabilities({ optionDescriptors: [observed ? descriptor : unobserved] });
}

export function buildAntigravityModelsFromSession(
  setup: SessionSetupResult,
  thinkingLevels: AntigravityThinkingLevels = new Map(),
): ReadonlyArray<ServerProviderModel> {
  const config = setup.configOptions?.find(
    (option) => option.id === "model" || option.category === "model",
  );
  const currentValue =
    config?.type === "select" ? config.currentValue : setup.models?.currentModelId;
  const entries =
    config?.type === "select"
      ? config.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options))
      : config === undefined
        ? (setup.models?.availableModels.map((model) => ({
            value: model.modelId,
            name: model.name,
          })) ?? [])
        : [];
  const currentThinking = antigravityThinkingConfig(setup.configOptions);
  const seen = new Set<string>();
  // The agent can list two IDs under one name; label the later ones so the picker tells them apart.
  const names = new Set<string>();
  return entries.flatMap((entry): ServerProviderModel[] => {
    if (!entry.value.trim() || seen.has(entry.value)) return [];
    seen.add(entry.value);
    const baseName = entry.name.trim() ? entry.name : entry.value;
    const name = names.has(baseName) ? `${baseName} (${entry.value})` : baseName;
    names.add(baseName);
    const observed =
      entry.value === currentValue ? (currentThinking ?? null) : thinkingLevels.get(entry.value);
    return [
      {
        slug: entry.value,
        name,
        isCustom: false,
        ...(entry.value === currentValue
          ? { isDefault: true, aliases: [ANTIGRAVITY_DEFAULT_MODEL] }
          : {}),
        capabilities:
          observed === undefined ? EMPTY_MODEL_CAPABILITIES : thinkingCapabilities(observed, true),
      },
    ];
  });
}

function nativeCommands(
  commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const seen = new Set<string>();
  return commands.flatMap((command): ServerProviderSlashCommand[] => {
    if (!command.name.trim() || seen.has(command.name)) return [];
    seen.add(command.name);
    const description = command.description.trim();
    const hint = command.input?.hint.trim();
    return [
      {
        name: command.name,
        ...(description ? { description } : {}),
        ...(hint ? { input: { hint } } : {}),
      },
    ];
  });
}

function isMissingInstallation(error: EffectAcpErrors.AcpError | ProviderSetupError): boolean {
  if (error._tag === "AcpSpawnError") {
    return (
      isCommandMissingCause(error.cause) ||
      (Predicate.isObject(error.cause) && error.cause.code === "ENOENT")
    );
  }
  return (
    error._tag === "ProviderSetupError" &&
    error.operation === "resolve" &&
    /not installed|missing|incomplete|changed on disk|does not publish/i.test(error.detail)
  );
}

interface AntigravityProviderState {
  readonly draft: ServerProviderDraft;
  readonly authRevision: number;
}

interface AntigravityProviderOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly stampIdentity: (snapshot: ServerProviderDraft) => Effect.Effect<ServerProvider>;
  readonly probe: Effect.Effect<
    EffectAcpSchema.InitializeResponse,
    EffectAcpErrors.AcpError | ProviderSetupError
  >;
  readonly supportsTextGeneration: Effect.Effect<boolean>;
  readonly probeUsage?: Effect.Effect<ServerProviderUsageLimits>;
  readonly clearUsage?: Effect.Effect<void>;
  readonly hydrateCatalog?: Effect.Effect<void>;
  readonly maintenanceCapabilities?: ProviderMaintenanceCapabilities;
  readonly auth?: { readonly type: string; readonly label: string };
  /** Discovers machine-level user, plugin, and built-in AGY skills during startup & health checks. */
  readonly discoverMachineSkills?: Effect.Effect<ServerProvider["skills"]>;
  /** Modes the last session advertised, saved because initialize alone does not report them. */
  readonly rememberedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  readonly rememberRuntimeModes?: (modes: ReadonlyArray<RuntimeMode>) => Effect.Effect<void>;
}

const RUNTIME_MODES_WITHOUT_AUTO = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
] as const;

/** Auto is offered only where the session advertises agy's own Auto; elsewhere it runs Supervised. */
function antigravityRuntimeModes(
  sessionSetupResult: AcpSessionRuntime.AcpSessionRuntimeStartResult["sessionSetupResult"],
): ReadonlyArray<RuntimeMode> {
  return parseSessionModeState(sessionSetupResult)?.availableModes.some(
    (mode) => mode.id === "auto",
  )
    ? ["approval-required", "auto-accept-edits", "auto", "full-access"]
    : RUNTIME_MODES_WITHOUT_AUTO;
}

export const makeAntigravityProvider = Effect.fn("makeAntigravityProvider")(function* (
  settings: AntigravitySettings,
  options: AntigravityProviderOptions,
) {
  const authType = "local-cli";
  const baseAuthLabel = options.auth?.label ?? "Local agy CLI";
  const signInMessage = SIGN_IN_MESSAGE;
  const authUncheckedMessage = AUTH_UNCHECKED_MESSAGE;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const initialDraft = {
    ...buildServerProvider({
      presentation: {
        displayName: "Antigravity",
        showInteractionModeToggle: false,
        supportedRuntimeModes: options.rememberedRuntimeModes ?? RUNTIME_MODES_WITHOUT_AUTO,
      },
      enabled: settings.enabled,
      checkedAt,
      models: [],
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown", type: authType },
        message: settings.enabled
          ? "Checking Antigravity availability."
          : "Antigravity is disabled in Prismux settings.",
      },
    }),
    setup: { canAuthenticate: true, canInstall: true },
    supportsConversationRollback: true,
    supportsTextGeneration: false,
    workspaceSnapshots: [],
  } satisfies ServerProviderDraft;
  const metadata = yield* SubscriptionRef.make<AntigravityProviderState>({
    draft: initialDraft,
    authRevision: 0,
  });
  // Preserve disk-discovered skills when callbacks replace workspace commands; the registry will not rescan them.
  const discoveredSkills = new Map<string, ServerProvider["skills"]>();
  const thinkingLevels = new Map<string, ThinkingConfig | null>();
  const observeThinkingLevels = (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
  ) => {
    const model = configOptions?.find(
      (option) => option.id === "model" || option.category === "model",
    );
    if (model?.type === "select" && model.currentValue) {
      thinkingLevels.set(model.currentValue, antigravityThinkingConfig(configOptions) ?? null);
    }
  };
  const rememberRuntimeModes = Effect.fn("AntigravityProvider.rememberRuntimeModes")(function* (
    previous: ReadonlyArray<RuntimeMode> | undefined,
    next: ReadonlyArray<RuntimeMode>,
  ) {
    if (options.rememberRuntimeModes && previous?.join() !== next.join()) {
      yield* options.rememberRuntimeModes(next);
    }
  });
  const getSnapshot = SubscriptionRef.get(metadata).pipe(
    Effect.flatMap((state) => options.stampIdentity(state.draft)),
  );

  // The quota read can take 30 seconds, so it never blocks readiness or a session start.
  // One read runs at a time; sign-in and sign-out interrupt it so a stale account never lands.
  const usageRead = yield* FiberHandle.make();
  const catalogHydration = yield* FiberHandle.make();
  let hydratedCatalogOnce = false;
  const republish = yield* Deferred.make<Effect.Effect<ServerProvider>>();
  const scope = yield* Effect.scope;
  const refreshUsage = Effect.fn("AntigravityProvider.refreshUsage")(function* () {
    if (!options.probeUsage || (yield* PublishingUsage)) return;
    yield* FiberHandle.run(
      usageRead,
      options.probeUsage.pipe(
        Effect.flatMap((probed) =>
          SubscriptionRef.update(metadata, (state) => ({
            ...state,
            draft: {
              ...state.draft,
              usageLimits: resolveUsageLimitsAfterProbe({
                published: state.draft.usageLimits,
                probed,
              }),
            },
          })),
        ),
        // Enrichment cannot change published limits; a health check publishes them.
        Effect.andThen(
          Deferred.await(republish).pipe(
            Effect.flatten,
            Effect.provideService(PublishingUsage, true),
            Effect.ignoreCause({ log: true }),
            Effect.forkIn(scope),
          ),
        ),
      ),
      // Store the fiber before it runs, so a sign-out during the read can interrupt it.
      { onlyIfMissing: true, startImmediately: false },
    );
  });
  const resetUsage = Effect.gen(function* () {
    yield* FiberHandle.clear(usageRead);
    if (options.clearUsage) yield* options.clearUsage;
  });

  const checkProvider = Effect.fn("checkAntigravityProvider")(function* () {
    if (!settings.enabled) return yield* getSnapshot;
    const before = yield* SubscriptionRef.get(metadata);
    const timeoutMs = resolveProviderProbeTimeoutMs(
      "antigravity",
      HEALTH_CHECK_TIMEOUT_MS,
      options.environment,
    );
    const result = yield* options.probe.pipe(Effect.timeoutOption(timeoutMs), Effect.result);
    const initialized =
      Result.isSuccess(result) && Option.isSome(result.success) ? result.success.value : undefined;
    const version = initialized?.agentInfo?.version;
    const failure = Result.isFailure(result) ? result.failure : undefined;
    const missingInstallation = failure !== undefined && isMissingInstallation(failure);
    const errorMessage =
      initialized !== undefined
        ? undefined
        : failure?._tag === "ProviderSetupError"
          ? failure.detail.trim() || "Antigravity could not complete its local health check."
          : missingInstallation
            ? "Antigravity ACP runtime is not installed or its executable could not be found."
            : failure
              ? "Antigravity could not complete its local health check."
              : `Antigravity did not respond to its local health check within ${timeoutMs / 1_000} seconds.`;
    const supportsTextGeneration =
      initialized !== undefined ? yield* options.supportsTextGeneration : false;
    const machineSkills =
      !missingInstallation && options.discoverMachineSkills
        ? yield* options.discoverMachineSkills.pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const applyCheck = (state: AntigravityProviderState) => {
      if (state.authRevision !== before.authRevision) return state;
      const { message: _previousMessage, ...draft } = state.draft;
      const authenticated = draft.auth.status === "authenticated";
      const message =
        errorMessage ??
        (authenticated
          ? undefined
          : draft.auth.status === "unauthenticated"
            ? signInMessage
            : authUncheckedMessage);
      return {
        ...state,
        draft: {
          ...draft,
          installed: !missingInstallation,
          // Lightweight custom-launcher probes lack versions; preserve the real handshake's version.
          version: version === "unknown" ? draft.version : version || draft.version,
          status: errorMessage ? "error" : authenticated ? "ready" : "warning",
          checkedAt: updatedAt,
          usageLimits: missingInstallation ? undefined : draft.usageLimits,
          ...(missingInstallation
            ? {
                models: [],
                slashCommands: [],
                skills: [],
                workspaceSnapshots: [],
                supportsTextGeneration: false,
              }
            : machineSkills && machineSkills.length > 0
              ? { skills: machineSkills }
              : {}),
          ...(initialized !== undefined
            ? {
                supportsTextGeneration:
                  supportsTextGeneration && draft.auth.status !== "unauthenticated",
              }
            : {}),
          ...(message ? { message } : {}),
        },
      } satisfies AntigravityProviderState;
    };
    // This state is published as it changes, so a failure the managed provider discards stays out.
    const deferFailure = errorMessage !== undefined && (yield* DeferringFailedCheck);
    const next = yield* SubscriptionRef.modifySome(metadata, (state) => {
      const checked = applyCheck(state);
      const stored = deferFailure && state.draft.status === "ready" ? state : checked;
      return [checked, stored === state ? Option.none() : Option.some(stored)];
    });
    if (initialized !== undefined) yield* refreshUsage();
    if (
      initialized !== undefined &&
      next.draft.models.length === 0 &&
      !hydratedCatalogOnce &&
      options.hydrateCatalog !== undefined &&
      (yield* AllowCatalogHydration)
    ) {
      hydratedCatalogOnce = true;
      yield* FiberHandle.run(
        catalogHydration,
        options.hydrateCatalog.pipe(Effect.ignoreCause({ log: true })),
        { onlyIfMissing: true, startImmediately: false },
      );
    }
    return yield* options.stampIdentity(next.draft);
  });

  const maintenanceCapabilities =
    options.maintenanceCapabilities ??
    makeManualOnlyProviderMaintenanceCapabilities({
      provider: ProviderDriverKind.make("antigravity"),
      packageName: null,
    });
  const managed = yield* makeManagedServerProvider({
    resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
    getSettings: Effect.succeed(settings),
    streamSettings: Stream.empty,
    haveSettingsChanged: () => false,
    initialSnapshot: () => getSnapshot,
    checkProvider: checkProvider(),
    enrichSnapshot: ({ publishSnapshot }) =>
      SubscriptionRef.changes(metadata).pipe(
        Stream.runForEach((state) =>
          options.stampIdentity(state.draft).pipe(Effect.flatMap(publishSnapshot)),
        ),
      ),
  });
  yield* Deferred.succeed(republish, managed.refresh);

  const onSessionStarted = Effect.fn("AntigravityProvider.onSessionStarted")(function* (
    started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
    cwd?: string,
  ) {
    if (!settings.enabled) return;
    observeThinkingLevels(started.sessionSetupResult.configOptions);
    const before = yield* SubscriptionRef.get(metadata);
    const supportsTextGeneration = yield* options.supportsTextGeneration;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const supportedRuntimeModes = antigravityRuntimeModes(started.sessionSetupResult);
    const previousModes = yield* SubscriptionRef.modify(metadata, (state) => {
      if (
        state.authRevision !== before.authRevision &&
        state.draft.auth.status === "unauthenticated"
      ) {
        return [supportedRuntimeModes, state] as const;
      }
      const { message: _previousMessage, ...draft } = state.draft;
      const workspaces = draft.workspaceSnapshots ?? [];
      const workspace = cwd
        ? workspaces.find((entry) => isSameWorkspaceCwd(entry.cwd, cwd))
        : undefined;
      const tierName = antigravitySessionTierName(started.sessionSetupResult);
      const authLabel = tierName ? `${baseAuthLabel} · ${tierName}` : baseAuthLabel;
      const next = {
        authRevision: state.authRevision + 1,
        draft: {
          ...draft,
          installed: true,
          status: "ready",
          version: started.initializeResult.agentInfo?.version || draft.version,
          auth: {
            status: "authenticated",
            type: authType,
            label: authLabel,
            canLogout: false,
          },
          checkedAt: updatedAt,
          models: buildAntigravityModelsFromSession(started.sessionSetupResult, thinkingLevels),
          supportedRuntimeModes,
          supportsTextGeneration,
          ...(cwd
            ? {
                workspaceSnapshots: [
                  ...workspaces.filter((entry) => !isSameWorkspaceCwd(entry.cwd, cwd)),
                  {
                    cwd,
                    checkedAt: updatedAt,
                    slashCommands: workspace?.slashCommands ?? draft.slashCommands,
                    ...(workspace?.slashCommands?.length || draft.slashCommands.length
                      ? {}
                      : { slashCommandsPending: true }),
                    skills:
                      (workspace?.skills?.length ?? 0) > 0
                        ? workspace!.skills
                        : (discoveredSkills.get(cwd) ?? draft.skills),
                  },
                ].slice(-MAX_WORKSPACE_SNAPSHOTS),
              }
            : {}),
        },
      } satisfies AntigravityProviderState;
      return [draft.supportedRuntimeModes, next] as const;
    });
    yield* rememberRuntimeModes(previousModes, supportedRuntimeModes);
    if (!before.draft.usageLimits || before.draft.usageLimits.unavailable) yield* refreshUsage();
  });

  const onConfigOptionsUpdated = Effect.fn("AntigravityProvider.onConfigOptionsUpdated")(function* (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
  ) {
    observeThinkingLevels(configOptions);
    const hasModelOption = configOptions.some(
      (option) => option.id === "model" || option.category === "model",
    );
    if (!hasModelOption && configOptions.length > 0) return;
    const models = buildAntigravityModelsFromSession({ configOptions }, thinkingLevels);
    yield* SubscriptionRef.update(metadata, (state) => {
      if (state.draft.auth.status !== "authenticated") return state;
      return { ...state, draft: { ...state.draft, models } };
    });
  });

  const onAvailableCommands = Effect.fn("AntigravityProvider.onAvailableCommands")(function* (
    commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
    cwd?: string,
  ) {
    if (!settings.enabled) return;
    const slashCommands = nativeCommands(commands);
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    yield* SubscriptionRef.update(metadata, (state) => {
      if (state.draft.auth.status === "unauthenticated") return state;
      const existingWorkspaces = state.draft.workspaceSnapshots ?? [];
      const nextWorkspaceSnapshots = cwd
        ? [
            ...existingWorkspaces.filter((entry) => !isSameWorkspaceCwd(entry.cwd, cwd)),
            {
              cwd,
              checkedAt: updatedAt,
              slashCommands,
              skills:
                (existingWorkspaces.find((entry) => isSameWorkspaceCwd(entry.cwd, cwd))?.skills
                  ?.length ?? 0) > 0
                  ? existingWorkspaces.find((entry) => isSameWorkspaceCwd(entry.cwd, cwd))!.skills
                  : (discoveredSkills.get(cwd) ?? state.draft.skills),
            },
          ].slice(-MAX_WORKSPACE_SNAPSHOTS)
        : existingWorkspaces.length > 0 && slashCommands.length > 0
          ? existingWorkspaces.map((entry) =>
              entry.slashCommands.length === 0 || entry.slashCommandsPending
                ? {
                    cwd: entry.cwd,
                    checkedAt: updatedAt,
                    slashCommands,
                    skills: entry.skills,
                    ...(entry.optionDescriptors === undefined
                      ? {}
                      : { optionDescriptors: entry.optionDescriptors }),
                    ...(entry.models === undefined ? {} : { models: entry.models }),
                    ...(entry.modelsPending ? { modelsPending: true } : {}),
                  }
                : entry,
            )
          : undefined;
      return {
        ...state,
        draft: {
          ...state.draft,
          slashCommands,
          workspaceRescannedAt: updatedAt,
          ...(nextWorkspaceSnapshots ? { workspaceSnapshots: nextWorkspaceSnapshots } : {}),
        },
      };
    });
  });

  const clearAccountMetadata = Effect.fn("AntigravityProvider.clearAccountMetadata")(function* () {
    yield* resetUsage;
    yield* FiberHandle.clear(catalogHydration);
    hydratedCatalogOnce = false;
    if (!settings.enabled) return;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const previousModes = yield* SubscriptionRef.modify(metadata, (state) => [
      state.draft.supportedRuntimeModes,
      {
        authRevision: state.authRevision + 1,
        draft: {
          ...state.draft,
          auth: {
            status: "unauthenticated",
            type: authType,
            label: baseAuthLabel,
            canLogout: false,
          },
          status: "warning",
          message: signInMessage,
          checkedAt: updatedAt,
          models: [],
          slashCommands: [],
          skills: [],
          workspaceSnapshots: [],
          supportedRuntimeModes: RUNTIME_MODES_WITHOUT_AUTO,
          supportsTextGeneration: false,
          usageLimits: undefined,
        },
      } satisfies AntigravityProviderState,
    ]);
    yield* rememberRuntimeModes(previousModes, RUNTIME_MODES_WITHOUT_AUTO);
    discoveredSkills.clear();
    thinkingLevels.clear();
  });

  const snapshotForCwd = Effect.fn("AntigravityProvider.snapshotForCwd")(function* (
    cwd: string,
    skills?: ServerProvider["skills"],
  ) {
    if (skills) {
      discoveredSkills.set(cwd, skills);
      yield* SubscriptionRef.update(metadata, (state) =>
        state.draft.workspaceSnapshots?.some((entry) => isSameWorkspaceCwd(entry.cwd, cwd))
          ? {
              ...state,
              draft: {
                ...state.draft,
                workspaceSnapshots: state.draft.workspaceSnapshots.map((entry) =>
                  isSameWorkspaceCwd(entry.cwd, cwd) ? { ...entry, skills } : entry,
                ),
              },
            }
          : state,
      );
    }
    const snapshot = yield* getSnapshot;
    const workspace = snapshot.workspaceSnapshots?.find((entry) =>
      isSameWorkspaceCwd(entry.cwd, cwd),
    );
    const resolvedSkills = skills ?? workspace?.skills ?? discoveredSkills.get(cwd) ?? [];
    if (workspace) {
      const pending =
        workspace.slashCommandsPending === true ||
        (workspace.slashCommands.length === 0 &&
          snapshot.enabled &&
          snapshot.installed &&
          snapshot.auth.status !== "unauthenticated");
      return {
        ...snapshot,
        slashCommands:
          workspace.slashCommands.length > 0 ? workspace.slashCommands : snapshot.slashCommands,
        ...(pending ? { slashCommandsPending: true } : {}),
        skills: resolvedSkills,
      };
    }
    // Cold startup before any live ACP session in this cwd has emitted `available_commands_update`:
    // mark slash commands pending when empty so ProviderRegistry preserves hydrated machine commands
    // instead of poisoning workspaceSnapshots with an authoritative `[]`.
    const slashCommandsPending =
      snapshot.slashCommands.length === 0 &&
      snapshot.enabled &&
      snapshot.installed &&
      snapshot.auth.status !== "unauthenticated";
    return {
      ...snapshot,
      ...(slashCommandsPending ? { slashCommandsPending: true } : {}),
      skills: resolvedSkills,
    };
  });

  return {
    snapshot: {
      ...managed,
      getSnapshot,
      refresh: managed.refresh.pipe(Effect.provideService(AllowCatalogHydration, true)),
    },
    onSessionStarted,
    onConfigOptionsUpdated,
    onAvailableCommands,
    // The new sign-in may be another account. Clear and republish its limits so a failed read
    // cannot fall back to them; the session start then reads the new account's limits.
    onSignedIn: resetUsage.pipe(
      Effect.andThen(
        SubscriptionRef.update(metadata, (state) => {
          const { usageLimits: _previousAccount, ...draft } = state.draft;
          return { ...state, draft };
        }),
      ),
      Effect.andThen(
        Deferred.await(republish).pipe(
          Effect.flatten,
          Effect.provideService(PublishingUsage, true),
        ),
      ),
      Effect.asVoid,
    ),
    onSignedOut: clearAccountMetadata(),
    onAuthRequired: clearAccountMetadata(),
    snapshotForCwd,
  };
});
