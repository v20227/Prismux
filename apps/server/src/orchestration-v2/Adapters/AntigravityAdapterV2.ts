import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationV2ProviderCapabilities,
  type ProviderSetupError,
} from "@prismux/core-contracts";
import type { SelfInvocation } from "@prismux/core-shared/nodeRuntime";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as EffectAcpErrors from "@prismux/effect-acp/errors";

import {
  createTurnContextInjectionTracker,
  mergeContextInjectionSkills,
  type ContextInjectionSkillEntry,
} from "@prismux/provider-core/server/contextInjectionTracker";
import * as ProviderHost from "@prismux/provider-core/server/ProviderHost";
import type { AntigravityAuth } from "../../provider/AntigravityAuth.ts";
import type * as AcpSessionRuntime from "@prismux/provider-acp/server/AcpSessionRuntime";
import {
  antigravityPermissionDisposition,
  antigravityPermissionMode,
  antigravityRuntimeModeForSessionMode,
  antigravitySteersWithPrompt,
  applyAntigravityAcpModelSelection,
  buildAntigravityPrompt,
  type AntigravityAcpRuntimeInput,
} from "../../provider/acp/AntigravityAcpSupport.ts";
import {
  ANTIGRAVITY_SUBAGENT_BATCH_TITLE,
  antigravitySubagentLaunches,
  describeAntigravitySubagentLaunches,
  listAntigravityChildConversations,
  readAntigravityChildrenAtWork,
  readAntigravityPendingReply,
} from "../../provider/acp/AntigravityChildWork.ts";
import {
  makeAntigravityTurnUsageWatcher,
  readAntigravityConversationUsage,
} from "../../provider/Drivers/antigravityUsageReader.ts";
import { readAntigravityClientTextFile } from "../../provider/acp/AntigravityClientFiles.ts";
import { watchAntigravityPromptOutcome } from "../../provider/acp/AntigravityTurnOutcome.ts";
import {
  antigravityApprovalOptions,
  antigravityToolOutlivesPrompt,
  antigravitySubagentOutput,
  classifyAntigravitySubagentToolCall,
  extractAntigravityProposedPlanMarkdown,
  extractAntigravityUserInputQuestion,
  makeAntigravityReadRepair,
  makeAntigravityUserInputResponse,
  normalizeAntigravityToolCall,
} from "../../provider/acp/AntigravityProtocol.ts";
import { isAntigravitySignInRequiredError } from "../../provider/antigravityAuthSupport.ts";
import {
  DelegationSubscriptionGuardConfig,
  readSubscriptionWaiverState,
} from "../../mcp/DelegationSubscriptionGuard.ts";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
} from "@prismux/provider-acp/server/adapter";

const ANTIGRAVITY_PROVIDER = ProviderDriverKind.make("antigravity");

const AntigravityProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: true,
    supportsRuntimeModeSwitchInSession: true,
  },
  tools: {
    ...AcpProviderCapabilitiesV2.tools,
    supportsMcpTools: true,
  },
  subagents: {
    ...AcpProviderCapabilitiesV2.subagents,
    supportsSubagents: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

/** Thread variables reach the driver here; `makeAntigravityAcpRuntime` never reads them. */
export type AntigravityAdapterV2RuntimeInput = Omit<
  AntigravityAcpRuntimeInput,
  "spawn" | "childProcessSpawner"
> & { readonly processEnvironment?: NodeJS.ProcessEnv };

export interface AntigravityAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly selfInvocation: SelfInvocation;
  readonly makeRuntime: (
    input: AntigravityAdapterV2RuntimeInput,
  ) => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError | ProviderSetupError,
    Scope.Scope
  >;
  readonly withProcess: AntigravityAuth["withProcess"];
  readonly defaultModel: Effect.Effect<string | undefined>;
  readonly supportsNativeGoals?: Effect.Effect<boolean>;
  readonly onSessionStarted?: (
    started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
    cwd: string,
  ) => Effect.Effect<void>;
  readonly onSessionEvent?: AcpAdapterV2Flavor["onSessionEvent"];
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
  readonly continuationRequests?: Parameters<typeof makeAcpAdapterV2>[0]["continuationRequests"];
  /** The agent's GEMINI_HOME. Its session logs show turns that ended on an upstream error. */
  readonly profileDirectory?: string;
  /** Optional read-only provider callback returning cached official skills discovered for `cwd`. */
  readonly getDiscoveredSkills?: (
    cwd: string,
  ) => Effect.Effect<ReadonlyArray<ContextInjectionSkillEntry>>;
}

/**
 * Native subagent tools report no child session ids, so children stay read-only.
 * Only permission prompts carry the launch; NativeChildWorkQuery matches their ids by this text.
 */
const extractAntigravitySubagentUpdate: NonNullable<AcpAdapterV2Flavor["extractSubagentUpdate"]> = (
  toolCall,
) => {
  if (classifyAntigravitySubagentToolCall(toolCall) !== "subagent") {
    return undefined;
  }
  const status =
    toolCall.status === "failed" ? "failed" : toolCall.status === "pending" ? "pending" : "running";
  const launches = antigravitySubagentLaunches(toolCall.data.rawInput);
  const launch = launches === undefined ? undefined : describeAntigravitySubagentLaunches(launches);
  return {
    nativeTaskId: toolCall.toolCallId,
    prompt:
      launch?.prompt ??
      antigravitySubagentOutput(toolCall) ??
      toolCall.detail ??
      toolCall.title ??
      ANTIGRAVITY_SUBAGENT_BATCH_TITLE,
    title: launch?.title ?? ANTIGRAVITY_SUBAGENT_BATCH_TITLE,
    model: null,
    status,
    childSessionId: null,
    result: status === "failed" ? (antigravitySubagentOutput(toolCall) ?? null) : null,
  };
};

interface AntigravityFlavorServices {
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly host: ProviderHost.ProviderHost["Service"];
  readonly homeDir?: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
}

export function makeAntigravityAcpAdapterFlavor(
  options: AntigravityAdapterV2Options & AntigravityFlavorServices,
): AcpAdapterV2Flavor {
  const { profileDirectory } = options;
  const contextInjectionTracker = createTurnContextInjectionTracker();
  const discoveredSkillsByThread = new Map<string, ReadonlyArray<ContextInjectionSkillEntry>>();
  const seenChildUsageBySession = new Map<
    string,
    Map<
      string,
      {
        readonly inputTokens: number;
        readonly cachedInputTokens: number;
        readonly cacheCreationTokens: number;
        readonly outputTokens: number;
      }
    >
  >();
  const antigravityClientFileRoots = (cwd: string | null) =>
    cwd === null ? [options.host.paths.attachmentsDir] : [cwd, options.host.paths.attachmentsDir];
  const makeRuntime = Effect.fn("AntigravityAdapterV2.makeRuntime")(
    function* (input: AcpAdapterV2RuntimeInput) {
      const scope = yield* Scope.fork(yield* Effect.scope);
      const runtime = yield* options
        .withProcess(
          Scope.close(scope, Exit.void),
          options.makeRuntime({
            ...input,
            clientFileReads: true,
          }),
        )
        .pipe(Effect.provideService(Scope.Scope, scope));
      // Repair keeps state across updates, so each runtime must have one session-update handler.
      const reads = makeAntigravityReadRepair();
      // Served reads are reported from the read handler, so they take turns with agent updates.
      const updates = yield* Semaphore.make(1);
      let projectUpdate: Parameters<typeof runtime.handleSessionUpdate>[0] | undefined;
      return {
        ...runtime,
        handleReadTextFile: (handler) =>
          runtime.handleReadTextFile((request, context) =>
            handler(request, context).pipe(
              Effect.onExit((exit) => {
                const served = reads.attempted(request.path, Exit.isSuccess(exit));
                if (served === undefined || projectUpdate === undefined) return Effect.void;
                return updates
                  .withPermit(
                    projectUpdate({
                      sessionId: served.sessionId,
                      update: {
                        sessionUpdate: "tool_call_update",
                        toolCallId: served.toolCallId,
                        status: "completed",
                      },
                    }),
                  )
                  .pipe(Effect.ignore);
              }),
            ),
          ),
        prompt: (payload, promptOptions) =>
          Effect.sync(reads.reset).pipe(Effect.andThen(runtime.prompt(payload, promptOptions))),
        handleSessionUpdate: (handler) => {
          projectUpdate = handler;
          return runtime.handleSessionUpdate((notification) =>
            updates.withPermit(handler(reads.repair(notification))),
          );
        },
        start: () =>
          runtime
            .start()
            .pipe(
              Effect.tap(
                (started) => options.onSessionStarted?.(started, input.cwd) ?? Effect.void,
              ),
            ),
      } satisfies typeof runtime;
    },
    Effect.provideService(SecureRandom.SecureRandom, options.random),
    Effect.mapError((cause): EffectAcpErrors.AcpError =>
      cause._tag === "ProviderSetupError"
        ? new EffectAcpErrors.AcpTransportError({ detail: cause.detail, cause })
        : cause,
    ),
  );

  return {
    driver: ANTIGRAVITY_PROVIDER,
    runtimeHarness: "Antigravity",
    capabilities: AntigravityProviderCapabilitiesV2,
    supportsNativeGoals: options.supportsNativeGoals ?? Effect.succeed(false),
    // Agents that advertise HTTP MCP skip the stdio bridge process; others keep stdio.
    // Use immutable `gateway` MCP tool exposure (`DIRECT_TOOLS` + `tool_search` + `prismux_invoke`)
    // so `tools/list` stays compact & 100% static across turns (preserving Prompt Cache).
    mcpOverHttp: true,
    deferMcpTools: "gateway",
    makeRuntime,
    buildAttachmentPrompt: ({ text, attachments, resolveAttachmentPath, promptCapabilities }) =>
      buildAntigravityPrompt({
        input: text,
        attachments,
        resolveAttachmentPath,
        promptCapabilities,
      }).pipe(
        Effect.map((blocks) => (text.trim() ? blocks.slice(1) : blocks)),
        Effect.provideService(FileSystem.FileSystem, options.fileSystem),
        Effect.provideService(Path.Path, options.path),
      ),
    // Loading history replays tool calls; resume avoids replay.
    subagentsIdleOnTurnCompletion: true,
    // A finished background command or timer wakes the agent with no prompt open: it streams a
    // reply and asks for permissions, and no prompt response ever ends that reply.
    enablePostSettleContinuation: true,
    deferFinalizeForBackgroundWork: true,
    wakeOnDetachedRequest: true,
    replyEndsWithUsageUpdate: true,
    toolOutlivesPrompt: antigravityToolOutlivesPrompt,
    // session/cancel ends the agent's running commands, so only Stop sends it once the prompt
    // has ended. A message sent while a command runs leaves the command alone.
    preserveRuntimeOnSettledInterrupt: true,
    // `agy acp` reads a prompt sent mid-turn as a steer; cancel-and-restart killed its subagents.
    steersWithPrompt: antigravitySteersWithPrompt,
    ...(options.onSessionEvent === undefined ? {} : { onSessionEvent: options.onSessionEvent }),
    applyModelSelection: Effect.fn("AntigravityAdapterV2.applyModelSelection")(function* ({
      runtime,
      modelSelection,
    }) {
      const defaultModel = yield* options.defaultModel;
      const guardConfig = yield* DelegationSubscriptionGuardConfig;
      const waiver = readSubscriptionWaiverState({
        ...guardConfig,
        ...(guardConfig.homeDir === undefined && options.homeDir !== undefined
          ? { homeDir: options.homeDir }
          : {}),
        ...(guardConfig.env === undefined && options.environment !== undefined
          ? { env: options.environment }
          : {}),
        ...(guardConfig.platform === undefined && options.platform !== undefined
          ? { platform: options.platform }
          : {}),
      });
      return yield* applyAntigravityAcpModelSelection({
        runtime,
        model:
          modelSelection.model === ANTIGRAVITY_DEFAULT_MODEL ? undefined : modelSelection.model,
        defaultModel,
        allowThirdPartyModel: waiver.signed && waiver.allowAntigravityAsControlledAgent,
        mapError: (cause) => cause,
      });
    }),
    sessionModeForPolicy: (policy) =>
      policy.interactionMode === "plan" ? "plan" : antigravityPermissionMode(policy.runtimeMode),
    rewriteUserText: (text) =>
      Effect.succeed(
        // Convert inline `$skill-name` mentions into `/skill-name` so `agy acp` expands skills natively.
        text.replace(
          /(^|\s)\$(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))([a-zA-Z0-9][a-zA-Z0-9_-]*)(?=\s|$)/gu,
          "$1/$2",
        ),
      ),
    runtimeModeForSessionMode: antigravityRuntimeModeForSessionMode,
    clientFileSystem: {
      readTextFile: (request, cwd) =>
        readAntigravityClientTextFile({
          fileSystem: options.fileSystem,
          path: options.path,
          allowedRoots: antigravityClientFileRoots(cwd),
          request,
        }),
    },
    permissionDisposition: antigravityPermissionDisposition,
    approvalOptions: antigravityApprovalOptions,
    extractPermissionQuestion: (request) => {
      const question = extractAntigravityUserInputQuestion(request);
      if (question === undefined) return undefined;
      return {
        question,
        respond: (answers) => makeAntigravityUserInputResponse(request, answers),
      };
    },
    normalizeToolCall: normalizeAntigravityToolCall,
    extractProposedPlanMarkdown: extractAntigravityProposedPlanMarkdown,
    extractSubagentUpdate: extractAntigravitySubagentUpdate,
    supportsImagePrompts: true,
    compactViaAdvertisedCommand: true,
    requiresSignIn: isAntigravitySignInRequiredError,
    preservesLeadingPlanSlashCommand: true,
    checksVersionAtHandshake: true,
    // Antigravity can leave a prompt open without updates; long tools and approvals pause this.
    promptInactivityTimeout: "15 minutes",
    reportsPerTurnPromptUsage: true,
    geminiPromptUsage: true,
    // Strictly read-only observation of standard local markdown rules & official discoveredSkills (zero IDE DB/Keyring/Cookie access).
    readTurnContextInjections: Effect.fn("AntigravityAdapterV2.readTurnContextInjections")(
      function* ({ providerThreadId, cwd, turnInput }) {
        const threadKey = String(providerThreadId);
        const rawDiscoveredSkills =
          options.getDiscoveredSkills === undefined
            ? undefined
            : yield* options
                .getDiscoveredSkills(cwd)
                .pipe(
                  Effect.catchCause(() =>
                    Effect.succeed([] as ReadonlyArray<ContextInjectionSkillEntry>),
                  ),
                );
        // Monotonically union discovered skills per thread so transient empty refreshes or
        // snapshot errors never shrink the catalog and ping-pong `skill-catalog` across turns.
        const previousSkills = discoveredSkillsByThread.get(threadKey);
        const mergedSkills =
          rawDiscoveredSkills === undefined && previousSkills === undefined
            ? undefined
            : mergeContextInjectionSkills(previousSkills, rawDiscoveredSkills);
        if (mergedSkills !== undefined && mergedSkills.length > 0) {
          if (discoveredSkillsByThread.has(threadKey)) {
            discoveredSkillsByThread.delete(threadKey);
          } else if (discoveredSkillsByThread.size >= 512) {
            const oldest = discoveredSkillsByThread.keys().next().value;
            if (oldest !== undefined) discoveredSkillsByThread.delete(oldest);
          }
          discoveredSkillsByThread.set(threadKey, mergedSkills);
        }
        return contextInjectionTracker.observeTurn({
          providerThreadId: threadKey,
          agent: "antigravity",
          cwd,
          homeDir: options.homeDir ?? (yield* HostProcess.HomeDirectory),
          env: options.environment ?? (yield* HostProcess.Environment),
          platform: options.platform ?? (yield* HostProcess.Platform),
          branch: turnInput.appThread.branch,
          runtimeMode: turnInput.runtimePolicy.runtimeMode,
          interactionMode: turnInput.runtimePolicy.interactionMode,
          model: turnInput.modelSelection.model,
          alreadyHasTurns:
            turnInput.providerTurnOrdinal > 1 || turnInput.nativeThreadHasTurns === true,
          ...(mergedSkills === undefined ? {} : { discoveredSkills: mergedSkills }),
        });
      },
    ),
    ...(profileDirectory === undefined
      ? {}
      : {
          watchPromptOutcome: (sessionId: string) =>
            watchAntigravityPromptOutcome(profileDirectory, sessionId),
          watchTurnUsage: ({ sessionId }) =>
            Effect.promise(() =>
              makeAntigravityTurnUsageWatcher({
                profileDirectory,
                sessionId,
              }),
            ),
          subagentsOutlivingPrompt: ({ sessionId, nativeTaskIds }) =>
            readAntigravityChildrenAtWork({
              profileDirectory,
              rootSessionId: sessionId,
              toolCallIds: nativeTaskIds,
            }),
          hasPendingReply: (sessionId: string) =>
            readAntigravityPendingReply({
              profileDirectory,
              sessionId,
            }),
          readNativeSubagentUsage: Effect.fn("AntigravityAdapterV2.readNativeSubagentUsage")(
            function* ({ sessionId }) {
              const children = yield* listAntigravityChildConversations({
                profileDirectory,
                rootSessionId: sessionId,
              });
              if (children.length === 0) return undefined;
              let sessionSeen = seenChildUsageBySession.get(sessionId);
              if (sessionSeen === undefined) {
                sessionSeen = new Map();
                seenChildUsageBySession.set(sessionId, sessionSeen);
              }
              let deltaInput = 0;
              let deltaCached = 0;
              let deltaCacheCreate = 0;
              let deltaOutput = 0;
              let newChildCount = 0;
              const models: Array<string> = [];
              for (const child of children) {
                const previous = sessionSeen.get(child.conversationId);
                if (previous === undefined) {
                  newChildCount += 1;
                }
                const totals = yield* readAntigravityConversationUsage(child.databasePath).pipe(
                  Effect.provideService(Path.Path, options.path),
                );
                if (totals === null) {
                  if (previous === undefined) {
                    sessionSeen.set(child.conversationId, {
                      inputTokens: 0,
                      cachedInputTokens: 0,
                      cacheCreationTokens: 0,
                      outputTokens: 0,
                    });
                  }
                  continue;
                }
                const nextInput = Math.max(previous?.inputTokens ?? 0, totals.inputTokens);
                const nextCached = Math.max(
                  previous?.cachedInputTokens ?? 0,
                  totals.cachedInputTokens,
                );
                const nextCacheCreate = Math.max(
                  previous?.cacheCreationTokens ?? 0,
                  totals.cacheCreationTokens,
                );
                const nextOutput = Math.max(previous?.outputTokens ?? 0, totals.outputTokens);
                deltaInput += Math.max(0, nextInput - (previous?.inputTokens ?? 0));
                deltaCached += Math.max(0, nextCached - (previous?.cachedInputTokens ?? 0));
                deltaCacheCreate += Math.max(
                  0,
                  nextCacheCreate - (previous?.cacheCreationTokens ?? 0),
                );
                deltaOutput += Math.max(0, nextOutput - (previous?.outputTokens ?? 0));
                sessionSeen.set(child.conversationId, {
                  inputTokens: nextInput,
                  cachedInputTokens: nextCached,
                  cacheCreationTokens: nextCacheCreate,
                  outputTokens: nextOutput,
                });
                for (const m of totals.models) {
                  if (!models.includes(m)) models.push(m);
                }
              }
              if (deltaInput + deltaOutput === 0 && newChildCount === 0) return undefined;
              return {
                inputTokens: deltaInput,
                outputTokens: deltaOutput,
                ...(deltaCached > 0 ? { cachedInputTokens: deltaCached } : {}),
                ...(deltaCacheCreate > 0 ? { cacheCreationTokens: deltaCacheCreate } : {}),
                ...(models.length > 0 ? { models } : {}),
                ...(newChildCount > 0 ? { childCount: newChildCount } : {}),
              };
            },
          ),
        }),
  };
}

export const makeAntigravityAdapterV2 = Effect.fn("makeAntigravityAdapterV2")(function* (
  options: AntigravityAdapterV2Options,
) {
  const services: AntigravityFlavorServices = {
    random: yield* SecureRandom.SecureRandom,
    fileSystem: yield* FileSystem.FileSystem,
    path: yield* Path.Path,
    host: yield* ProviderHost.ProviderHost,
    homeDir: yield* HostProcess.HomeDirectory,
    environment: yield* HostProcess.Environment,
    platform: yield* HostProcess.Platform,
  };
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: makeAntigravityAcpAdapterFlavor({ ...options, ...services }),
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    ...(options.continuationRequests === undefined
      ? {}
      : { continuationRequests: options.continuationRequests }),
  });
});
