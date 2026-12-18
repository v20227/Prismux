import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import { AiError, McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  DeviceToolError,
  OrchestratorMcpFailure,
  PreviewAutomationError,
  ProviderInteractionMode,
  type RunId,
  RuntimeMode,
  OrchestrationV2LinkedSender,
  ThreadId,
} from "@prismux/core-contracts";

import packageJson from "../../package.json" with { type: "json" };
import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { resolveThreadManagedArtifactLocation } from "./threadArtifactLocation.ts";
import * as VcsDriver from "../vcs/VcsDriver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import {
  type AgentThread,
  agentToolProperties,
  handoffSettings,
  MAX_REPORTED_DEPTH,
  toolOutcome,
} from "../telemetry/ProviderDimensions.ts";
import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolExposure from "./McpToolExposure.ts";
import {
  MCP_TOOL_EXPOSURE_HEADER,
  parseMcpToolExposureMode,
  resolveMcpToolExposureMode,
  type McpToolExposureMode,
} from "@prismux/provider-core/server/mcpSession";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import * as EnvironmentHandlers from "./toolkits/environment/handlers.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import * as ProjectHandlers from "./toolkits/project/handlers.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import * as AttachmentHandlers from "./toolkits/attachment/handlers.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import * as ThreadHandlers from "./toolkits/thread/handlers.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import * as OrchestratorHandlers from "./toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import * as PreviewHandlers from "./toolkits/preview/handlers.ts";
import {
  PreviewInspectTool,
  PreviewInspectToolkit,
  PreviewStandardToolkit,
} from "./toolkits/preview/tools.ts";
import * as WorktreeHandlers from "./toolkits/worktree/handlers.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";
import * as PullRequestsHandlers from "./toolkits/pullRequests/handlers.ts";
import * as ToolSearchHandlers from "./toolkits/toolSearch/handlers.ts";
import { PrismuxInvokeTool, ToolSearchOnlyToolkit } from "./toolkits/toolSearch/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import * as IssuesHandlers from "./toolkits/issues/handlers.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import * as DeviceHandlers from "./toolkits/device/handlers.ts";
import {
  DeviceScreenshotTool,
  DeviceScreenshotToolkit,
  DeviceStandardToolkit,
} from "./toolkits/device/tools.ts";
import * as HtmlHandlers from "./toolkits/html/handlers.ts";
import * as MemoryDaemonClient from "../memory/MemoryDaemonClient.ts";
import { MEMORY_TOOL_NAMES, MemoryToolkit } from "./toolkits/memory/tools.ts";
import * as MemoryHandlers from "./toolkits/memory/handlers.ts";
import {
  isChiefSecretaryEnabled,
  isChiefWorkspacePath,
  isEmailMcpEnabled,
} from "../chief/chiefWorkspace.ts";
import { CHIEF_CHANNEL_TOOL_NAMES, ChiefChannelToolkit } from "./toolkits/chief/tools.ts";
import * as ChiefChannelHandlers from "./toolkits/chief/handlers.ts";
import { EMAIL_TOOL_NAMES, EmailToolkit } from "./toolkits/email/tools.ts";
import * as EmailHandlers from "./toolkits/email/handlers.ts";
import { MessageToolkit } from "./toolkits/message/tools.ts";
import * as MessageHandlers from "./toolkits/message/handlers.ts";
import { HtmlPreviewTool, HtmlPreviewToolkit, HtmlRenderToolkit } from "./toolkits/html/tools.ts";
import { MCP_HTTP_PATH } from "../httpCors.ts";
import { requestUrl } from "../requestUrl.ts";

const mcpResourceMetadataUrl = (request: HttpServerRequest.HttpServerRequest) =>
  requestUrl(request).pipe(
    Option.map((url) => `${url.origin}/.well-known/oauth-protected-resource/mcp`),
  );

/** Launched agents cannot open OAuth browsers; OAuth would mint credentials outliving their session. */
const unauthorized = (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly presentedToken: boolean;
  readonly offerOAuth: boolean;
}) => {
  const metadataUrl = input.offerOAuth
    ? Option.getOrUndefined(mcpResourceMetadataUrl(input.request))
    : undefined;
  const challenge = [
    "Bearer",
    [
      ...(metadataUrl === undefined ? [] : [`resource_metadata="${metadataUrl}"`]),
      ...(input.presentedToken ? ['error="invalid_token"'] : []),
    ].join(", "),
  ]
    .filter((part) => part.length > 0)
    .join(" ");
  return HttpServerResponse.jsonUnsafe(
    {
      error: "invalid_mcp_credential",
      message: "A valid Prismux MCP credential is required.",
    },
    {
      status: 401,
      headers: {
        "cache-control": "no-store",
        "www-authenticate": challenge,
      },
    },
  );
};

export class McpClientAuthenticator extends Context.Service<
  McpClientAuthenticator,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<McpInvocationContext.McpInvocationScope | undefined>;
  }
>()("@prismux/server/mcp/McpHttpServer/McpClientAuthenticator") {}

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest
>;

const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

// The first protocol is the fallback for clients that offer an unknown version.
const mcpProtocols = [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28] as const;

/**
 * Effect answers 400 to a notification a sessionless protocol does not define, because it requires
 * `_meta` before it checks the method. The Go MCP SDK still sends `notifications/roots/list_changed`
 * there and closes its connection on that 400. Remove once Effect ignores undefined notifications.
 */
const isUndefinedNotification = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const method = request.headers["mcp-method"];
  const protocol = mcpProtocols.find(
    (candidate) => candidate.protocolVersion === request.headers["mcp-protocol-version"],
  );
  if (
    request.method !== "POST" ||
    protocol?.runtime._tag !== "Stateless" ||
    !method?.startsWith("notifications/") ||
    protocol.clientRpcs.requests.has(method)
  ) {
    return false;
  }
  const message = yield* Effect.orElseSucceed(request.json, () => undefined);
  return (
    Predicate.isReadonlyObject(message) &&
    message.jsonrpc === "2.0" &&
    message.method === method &&
    !Predicate.hasProperty(message, "id")
  );
});

// Session tokens are `<payload>.<signature>`; registry tokens are a bare base64url secret.
const looksLikeProviderToken = (token: string) => token.length > 0 && !token.includes(".");

const decodeModeLimit = Schema.decodeUnknownOption(
  Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
);
const parseModeLimit = (value: string) => {
  const [runtimeMode, interactionMode, ...rest] = value.trim().split("/");
  return rest.length === 0 ? decodeModeLimit({ runtimeMode, interactionMode }) : Option.none();
};

const invalidModeLimit = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mode_limit",
    message: "Prismux-Mode-Limit must be <runtimeMode>/<interactionMode>, e.g. auto/default.",
  },
  { status: 400, headers: { "cache-control": "no-store" } },
);

/** Applies a client's requested mode limit; undefined when the header is malformed. */
const withModeLimit = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope | undefined => {
  const header = request.headers[McpInvocationContext.MODE_LIMIT_HEADER];
  if (header === undefined || invocation.client === undefined) return invocation;
  const limit = parseModeLimit(header);
  return Option.isNone(limit)
    ? undefined
    : { ...invocation, client: { ...invocation.client, narrowedTo: limit.value } };
};

const decodeSenderThread = Schema.decodeUnknownOption(OrchestrationV2LinkedSender);

/** Records the thread a linked environment calls for; a malformed header only loses the name. */
const withSenderThread = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope => {
  const header = request.headers[McpInvocationContext.SENDER_THREAD_HEADER];
  if (header === undefined || invocation.client?.linked !== true) return invocation;
  const [environmentId, threadId, title, ...rest] = header.trim().split("/");
  if (environmentId === undefined || threadId === undefined || title === undefined)
    return invocation;
  if (rest.length > 0) return invocation;
  let decoded: Option.Option<OrchestrationV2LinkedSender>;
  try {
    decoded = decodeSenderThread({
      environmentId: decodeURIComponent(environmentId),
      threadId: decodeURIComponent(threadId),
      title: decodeURIComponent(title),
    });
  } catch {
    return invocation;
  }
  return Option.isNone(decoded)
    ? invocation
    : { ...invocation, client: { ...invocation.client, senderThread: decoded.value } };
};

// The Linked environments beta is off here: links wait until it is on again.
const linkedEnvironmentsOff = HttpServerResponse.jsonUnsafe(
  {
    error: "linked_environments_off",
    message: "Linked environments is off on this machine. Turn it on in its Settings → Labs.",
  },
  { status: 403, headers: { "cache-control": "no-store" } },
);

const makeMcpAuthMiddleware = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const clients = yield* Effect.serviceOption(McpClientAuthenticator);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const runtimeModeCeiling = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
  const linksEnabled = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const deviceMcpEnabled = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.enableDeviceSupport && settings.enableAgentDeviceAccess),
    Effect.orElseSucceed(() => false),
  );
  const pullRequests = yield* Effect.serviceOption(PullRequestService.PullRequestService);
  const issueService = yield* Effect.serviceOption(IssueService.IssueService);
  const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
  const vcsDriver = yield* Effect.serviceOption(VcsDriver.VcsDriver);
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  // Every request reads it, and remotes / git / tracker changes show within a minute.
  const projectCapabilitiesOfThread = yield* Cache.make({
    capacity: 1_000,
    timeToLive: Duration.minutes(1),
    lookup: (
      threadId: ThreadId,
    ): Effect.Effect<{
      readonly forge?: boolean;
      readonly isGitRepo?: boolean;
      readonly hasIssueTracker?: boolean;
      readonly isChiefWorkspace?: boolean;
    }> =>
      Option.isNone(projections)
        ? Effect.succeed({})
        : projections.value.getThreadShell(threadId).pipe(
            Effect.flatMap((thread) => {
              if (thread === null) return Effect.succeed({});
              const forgeEffect: Effect.Effect<boolean | undefined> = Option.isNone(pullRequests)
                ? Effect.undefined
                : pullRequests.value
                    .servesProject(thread.projectId)
                    .pipe(Effect.orElseSucceed(() => undefined));
              const projectEffect =
                Option.isNone(projectService) || typeof projectService.value.getById !== "function"
                  ? Effect.succeedNone
                  : Effect.suspend(() => projectService.value.getById(thread.projectId)).pipe(
                      Effect.catchCause(() => Effect.succeedNone),
                    );
              const isGitRepoEffect: Effect.Effect<boolean | undefined> =
                Option.isNone(vcsDriver) || Option.isNone(projectService)
                  ? Effect.undefined
                  : projectEffect.pipe(
                      Effect.flatMap((projectOpt) =>
                        Option.isSome(projectOpt)
                          ? vcsDriver.value.isInsideWorkTree(projectOpt.value.workspaceRoot)
                          : Effect.undefined,
                      ),
                      Effect.orElseSucceed(() => undefined),
                    );
              const isChiefWorkspaceEffect: Effect.Effect<boolean | undefined> = projectEffect.pipe(
                Effect.map((projectOpt) =>
                  Option.isSome(projectOpt)
                    ? isChiefWorkspacePath(projectOpt.value.workspaceRoot)
                    : undefined,
                ),
              );
              return Effect.all({
                forge: forgeEffect,
                isGitRepo: isGitRepoEffect,
                isChiefWorkspace: isChiefWorkspaceEffect,
              }).pipe(
                Effect.flatMap(({ forge, isGitRepo, isChiefWorkspace }) => {
                  const hasIssueTrackerEffect: Effect.Effect<boolean | undefined> =
                    forge === true
                      ? Effect.succeed(true)
                      : Option.isNone(issueService)
                        ? Effect.succeed(forge)
                        : issueService.value.projectScope(thread.projectId).pipe(
                            Effect.as(true),
                            Effect.orElseSucceed(() => (forge === false ? false : undefined)),
                          );
                  return hasIssueTrackerEffect.pipe(
                    Effect.map((hasIssueTracker) => ({
                      ...(forge === undefined ? {} : { forge }),
                      ...(isGitRepo === undefined ? {} : { isGitRepo }),
                      ...(hasIssueTracker === undefined ? {} : { hasIssueTracker }),
                      ...(isChiefWorkspace === undefined ? {} : { isChiefWorkspace }),
                    })),
                  );
                }),
              );
            }),
            Effect.orElseSucceed(() => ({})),
          ),
  });
  // Freeze per-providerSessionId tool-visibility capabilities once on first MCP request so
  // `tools/list` never mutates mid-session due to TTL expiry or settings toggles, preserving
  // upstream LLM prompt cache prefixes across turns.
  const frozenSessionCapabilities = new Map<
    string,
    {
      readonly linkedEnvironments: boolean;
      readonly forge?: boolean;
      readonly isGitRepo?: boolean;
      readonly hasIssueTracker?: boolean;
      readonly isChiefWorkspace?: boolean;
      readonly chiefEnabled: boolean;
      readonly emailMcpEnabled: boolean;
    }
  >();
  const MAX_FROZEN_SESSION_CAPABILITIES = 2_048;

  const authenticateRequest = Effect.fn("McpHttpServer.authenticateRequest")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = request.headers.authorization;
    const token = parseBearerToken(request) ?? "";
    const invocation =
      (yield* registry.resolve(token)) ??
      (Option.isSome(clients) && token.length > 0
        ? yield* clients.value.authenticate(request)
        : undefined);
    if (!invocation) {
      yield* Effect.logWarning("rejected MCP request with an unusable credential", {
        reason:
          authorization === undefined
            ? "missing_authorization_header"
            : authorization.split(" ", 1)[0]?.toLowerCase() !== "bearer"
              ? "unsupported_scheme"
              : token.length === 0
                ? "missing_bearer_token"
                : "unknown_or_expired_token",
      });
      return unauthorized({
        request,
        presentedToken: token.length > 0,
        offerOAuth: Option.isSome(clients) && !looksLikeProviderToken(token),
      });
    }
    const asked = withModeLimit(withSenderThread(invocation, request), request);
    if (asked === undefined) return invalidModeLimit;
    const limited = McpInvocationContext.withRuntimeModeCeiling(asked, runtimeModeCeiling);
    const liveLinkedEnvironments = yield* linksEnabled;
    const liveDeviceMcpEnabled = yield* deviceMcpEnabled;
    const effectiveCapabilities =
      limited.thread !== undefined && liveDeviceMcpEnabled && !limited.capabilities.has("device")
        ? new Set<McpInvocationContext.McpCapability>([...limited.capabilities, "device"])
        : limited.capabilities;
    if (limited.client?.linked === true && !liveLinkedEnvironments) return linkedEnvironmentsOff;
    const origin = Option.getOrUndefined(Option.map(requestUrl(request), (url) => url.origin));
    const sessionFreezeKey = limited.thread?.providerSessionId;
    let frozenCaps =
      sessionFreezeKey === undefined ? undefined : frozenSessionCapabilities.get(sessionFreezeKey);
    if (frozenCaps === undefined) {
      const projectCaps =
        limited.thread === undefined
          ? {}
          : yield* Cache.get(projectCapabilitiesOfThread, limited.thread.threadId);
      frozenCaps = {
        linkedEnvironments: liveLinkedEnvironments,
        chiefEnabled: isChiefSecretaryEnabled(),
        emailMcpEnabled: isEmailMcpEnabled(),
        ...projectCaps,
      };
      if (sessionFreezeKey !== undefined) {
        frozenSessionCapabilities.set(sessionFreezeKey, frozenCaps);
        if (frozenSessionCapabilities.size > MAX_FROZEN_SESSION_CAPABILITIES) {
          const oldestKey = frozenSessionCapabilities.keys().next().value;
          if (oldestKey !== undefined) frozenSessionCapabilities.delete(oldestKey);
        }
      }
    }
    const headerExposure = parseMcpToolExposureMode(request.headers[MCP_TOOL_EXPOSURE_HEADER]);
    const toolExposureMode: McpToolExposureMode | undefined =
      headerExposure === undefined ? undefined : resolveMcpToolExposureMode(headerExposure);
    return {
      ...limited,
      capabilities: effectiveCapabilities,
      linkedEnvironments: frozenCaps.linkedEnvironments,
      origin,
      ...(frozenCaps.forge === undefined ? {} : { forge: frozenCaps.forge }),
      ...(frozenCaps.isGitRepo === undefined ? {} : { isGitRepo: frozenCaps.isGitRepo }),
      ...(frozenCaps.hasIssueTracker === undefined
        ? {}
        : { hasIssueTracker: frozenCaps.hasIssueTracker }),
      ...(frozenCaps.isChiefWorkspace === undefined
        ? {}
        : { isChiefWorkspace: frozenCaps.isChiefWorkspace }),
      chiefEnabled: frozenCaps.chiefEnabled,
      emailMcpEnabled: frozenCaps.emailMcpEnabled,
      ...(toolExposureMode === undefined ? {} : { toolExposureMode }),
    };
  });
  // Untraced: a span here would wrap the tool call; the HTTP server span already covers it.
  return Effect.fnUntraced(function* (httpEffect) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // The transport allows no browser Origin; refuse it before credentials, as the MCP spec requires.
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const admitted = yield* authenticateRequest(request);
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    if (yield* isUndefinedNotification(request)) return HttpServerResponse.empty({ status: 202 });
    const linkExpiresAt = admitted.client?.linkExpiresAt;
    return yield* httpEffect.pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, admitted),
      Effect.map(normalizeMcpHttpResponse),
      Effect.map((response) =>
        linkExpiresAt === undefined
          ? response
          : HttpServerResponse.setHeader(
              response,
              McpInvocationContext.LINK_EXPIRES_AT_HEADER,
              DateTime.formatIso(linkExpiresAt),
            ),
      ),
    );
  }) satisfies McpAuthMiddleware;
}).pipe(Effect.withSpan("McpHttpServer.makeAuthMiddleware"));

const layerMcpAuthMiddleware = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;

/** Claude Code spills oversized results to files, losing locators; bound both text and its preferred structuredContent. */
export const MAX_SNAPSHOT_TEXT_BYTES = 20_000;
const MAX_SNAPSHOT_VISIBLE_TEXT_CHARS = 8_000;
// Page text and the ARIA tree both shrink to this before either drops below it.
const SNAPSHOT_TEXT_FLOOR_CHARS = 2_000;
const MAX_SNAPSHOT_LOG_ENTRIES = 40;
const MAX_SNAPSHOT_LOG_TEXT_CHARS = 500;
const MAX_SNAPSHOT_IDENTIFIER_CHARS = 2_048;

const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const utf8Length = (text: string) => Buffer.byteLength(text, "utf8");
const cutText = (text: string, max: number) => {
  if (text.length <= max) return text;
  // Half an emoji serializes to a lone surrogate escape, which provider JSON parsers reject.
  const last = text.charCodeAt(max - 1);
  return `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)}…`;
};

const cutEntryStrings = <A>(entry: A): A =>
  typeof entry === "object" && entry !== null
    ? (Object.fromEntries(
        Object.entries(entry).map(([key, value]) => [
          key,
          typeof value === "string" ? cutText(value, MAX_SNAPSHOT_LOG_TEXT_CHARS) : value,
        ]),
      ) as A)
    : entry;

const hasLongString = (entry: unknown, max: number) =>
  typeof entry === "object" &&
  entry !== null &&
  Object.values(entry).some((value) => typeof value === "string" && value.length > max);

type SnapshotMetadata = {
  readonly url: string;
  readonly title: string;
  readonly visibleText: string;
  readonly consoleEntries: ReadonlyArray<unknown>;
  readonly networkEntries: ReadonlyArray<unknown>;
  readonly actionTimeline: ReadonlyArray<unknown>;
  readonly [key: string]: unknown;
};

const halveToFloor = (chars: number) =>
  chars > SNAPSHOT_TEXT_FLOOR_CHARS
    ? Math.max(SNAPSHOT_TEXT_FLOOR_CHARS, Math.floor(chars / 2))
    : Math.floor(chars / 2);

const boundSnapshotMetadata = (metadata: SnapshotMetadata) => {
  const omitted: Array<string> = [];
  const { accessibilityTree, ...withoutTree } = metadata;
  const ariaTree = typeof accessibilityTree === "string" ? accessibilityTree : undefined;
  if (accessibilityTree !== undefined && ariaTree === undefined) {
    omitted.push("accessibilityTree (use preview_evaluate)");
  }
  const tail = <A>(entries: ReadonlyArray<A>, label: string) => {
    if (entries.length > MAX_SNAPSHOT_LOG_ENTRIES) {
      omitted.push(`${entries.length - MAX_SNAPSHOT_LOG_ENTRIES} older ${label}`);
    }
    const kept = entries.slice(-MAX_SNAPSHOT_LOG_ENTRIES);
    if (kept.some((entry) => hasLongString(entry, MAX_SNAPSHOT_LOG_TEXT_CHARS))) {
      omitted.push(`${label} text after ${MAX_SNAPSHOT_LOG_TEXT_CHARS} characters`);
    }
    return kept.map(cutEntryStrings);
  };
  if (
    metadata.url.length > MAX_SNAPSHOT_IDENTIFIER_CHARS ||
    metadata.title.length > MAX_SNAPSHOT_IDENTIFIER_CHARS
  ) {
    omitted.push(`url or title after ${MAX_SNAPSHOT_IDENTIFIER_CHARS} characters`);
  }
  const bounded = {
    ...withoutTree,
    url: cutText(metadata.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
    title: cutText(metadata.title, MAX_SNAPSHOT_IDENTIFIER_CHARS),
    consoleEntries: tail(metadata.consoleEntries, "console entries"),
    networkEntries: tail(metadata.networkEntries, "network entries"),
    actionTimeline: tail(metadata.actionTimeline, "action timeline entries"),
  };

  // Per-field character caps can still exceed the total byte ceiling.
  const shedOrder = ["actionTimeline", "networkEntries", "consoleEntries"] as const;
  const lists: Record<(typeof shedOrder)[number], ReadonlyArray<unknown>> = {
    consoleEntries: bounded.consoleEntries,
    networkEntries: bounded.networkEntries,
    actionTimeline: bounded.actionTimeline,
  };
  const dropped: Record<(typeof shedOrder)[number], number> = {
    consoleEntries: 0,
    networkEntries: 0,
    actionTimeline: 0,
  };
  let visibleTextChars = Math.min(metadata.visibleText.length, MAX_SNAPSHOT_VISIBLE_TEXT_CHARS);
  let ariaTreeChars = Math.min(ariaTree?.length ?? 0, 20_000);
  const value = () => ({
    ...bounded,
    ...(ariaTree === undefined ? {} : { accessibilityTree: cutText(ariaTree, ariaTreeChars) }),
    visibleText: cutText(metadata.visibleText, visibleTextChars),
    ...lists,
  });
  let text = encodeJsonText(value());
  while (utf8Length(text) > MAX_SNAPSHOT_TEXT_BYTES) {
    // Logs shed first, oldest first. Below the floors, the locator-bearing tree goes last.
    const key =
      shedOrder.find((candidate) => lists[candidate].length > 0) ??
      (visibleTextChars > SNAPSHOT_TEXT_FLOOR_CHARS
        ? "visibleText"
        : ariaTreeChars > SNAPSHOT_TEXT_FLOOR_CHARS
          ? "accessibilityTree"
          : visibleTextChars > 0
            ? "visibleText"
            : ariaTreeChars > 0
              ? "accessibilityTree"
              : undefined);
    if (key === undefined) break;
    if (key === "visibleText") {
      visibleTextChars = halveToFloor(visibleTextChars);
    } else if (key === "accessibilityTree") {
      ariaTreeChars = halveToFloor(ariaTreeChars);
    } else {
      const keep = Math.floor(lists[key].length / 2);
      dropped[key] += lists[key].length - keep;
      lists[key] = keep === 0 ? [] : lists[key].slice(-keep);
    }
    text = encodeJsonText(value());
  }
  if (visibleTextChars < metadata.visibleText.length) {
    omitted.push(
      `visibleText after ${visibleTextChars} characters (use preview_evaluate for more)`,
    );
  }
  if (ariaTree !== undefined && ariaTreeChars < ariaTree.length) {
    omitted.push(`accessibilityTree after ${ariaTreeChars} characters`);
  }
  for (const key of shedOrder) {
    if (dropped[key] > 0) {
      omitted.push(`${dropped[key]} of ${bounded[key].length} ${key}`);
    }
  }
  return { value: value(), text, omitted };
};

export class PreviewScreenshotSaveError extends Schema.TaggedError<PreviewScreenshotSaveError>()(
  "PreviewScreenshotSaveError",
  { screenshotPath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not save preview screenshot to ${this.screenshotPath}.`;
  }
}

const MAX_SCREENSHOT_SITE_SLUG_LENGTH = 40;

const screenshotSiteSlug = (rawUrl: string): string => {
  try {
    const slug = new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_SCREENSHOT_SITE_SLUG_LENGTH)
      .replace(/-+$/g, "");
    return slug || "site";
  } catch {
    return "site";
  }
};

const saveScreenshot = Effect.fn("McpHttpServer.saveScreenshot")(function* (
  pageUrl: string,
  data: Uint8Array,
  threadId?: ThreadId,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const millis = yield* Clock.currentTimeMillis;
  const random = yield* SecureRandom.SecureRandom;
  const unique = (yield* random.uuidV4()).slice(0, 8);
  const fileName = `browser-screenshot-${screenshotSiteSlug(pageUrl)}-${millis.toString(36)}-${unique}.png`;
  let targetDir = config.browserArtifactsDir;
  if (threadId !== undefined) {
    const resolved = yield* resolveThreadManagedArtifactLocation(threadId);
    if (resolved.projectRoot !== null || resolved.settingsAvailable) {
      targetDir = resolved.location.screenshotsDir;
    }
  }
  const screenshotPath = path.join(targetDir, fileName);
  yield* fileSystem.makeDirectory(targetDir, { recursive: true }).pipe(
    Effect.andThen(fileSystem.writeFile(screenshotPath, data)),
    Effect.mapError((cause) => new PreviewScreenshotSaveError({ screenshotPath, cause })),
  );
  return screenshotPath;
});

const MAX_NAMED_ARGUMENTS = 5;
const MAX_ARGUMENT_NAME_CHARS = 64;

/**
 * Rejects top-level arguments the advertised schema does not list, naming them. Nested objects stay lenient:
 * the advertised schema merges tagged unions, so strict decoding would reject keys agents were shown.
 */
const advertisedArgumentsOnly = (tool: Tool.Any) => {
  const { properties } = advertisedJsonSchema(tool);
  const accepted = new Set(Predicate.isObject(properties) ? Object.keys(properties) : []);
  const acceptedText = [...accepted].join(", ") || "none";
  return Schema.Record(Schema.String, Schema.Unknown).check(
    Schema.makeFilter((input) => {
      const unknown = Object.keys(input).filter((key) => !accepted.has(key));
      if (unknown.length === 0) return undefined;
      const named = unknown
        .slice(0, MAX_NAMED_ARGUMENTS)
        .map((key) => JSON.stringify(cutText(key, MAX_ARGUMENT_NAME_CHARS)));
      const more =
        unknown.length > named.length ? ` and ${unknown.length - named.length} more` : "";
      return `Unknown argument${unknown.length === 1 ? "" : "s"} ${named.join(", ")}${more}. Accepted arguments: ${acceptedText}.`;
    }),
  );
};

/** Decode with the advertised JSON codec, which permits null for optional fields that the raw schema rejects. */
const decodeAsAdvertised = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
): Toolkit.Toolkit<Tools> =>
  Toolkit.make(
    ...Object.values(toolkit.tools).map((tool) =>
      tool.setParameters(
        advertisedArgumentsOnly(tool).pipe(
          Schema.decodeTo(Schema.toCodecJson(tool.parametersSchema)),
        ),
      ),
    ),
  ) as unknown as Toolkit.Toolkit<Tools>;

const parameterValidationMessage = (error: unknown) =>
  AiError.isAiError(error) && error.reason._tag === "ToolParameterValidationError"
    ? error.reason.message
    : undefined;

const isPreviewAutomationError = Schema.is(PreviewAutomationError);
const isPreviewScreenshotSaveError = Schema.is(PreviewScreenshotSaveError);

const previewInspectFailure = (operation: string) =>
  Effect.fn("previewInspectFailure")(function <E>(cause: Cause.Cause<E>) {
    if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
      return Effect.failCause(cause).pipe(Effect.orDie);
    }
    const failures = cause.reasons.filter(Cause.isFailReason);
    const firstFailure = failures[0]?.error;
    const errorTag =
      typeof firstFailure === "object" &&
      firstFailure !== null &&
      "_tag" in firstFailure &&
      typeof firstFailure._tag === "string"
        ? firstFailure._tag
        : "PreviewInspectError";
    // Preview errors contain server-authored recovery guidance, never page output.
    const message =
      isPreviewAutomationError(firstFailure) ||
      isPreviewScreenshotSaveError(firstFailure) ||
      isOrchestratorMcpFailure(firstFailure)
        ? firstFailure.message
        : parameterValidationMessage(firstFailure);
    const result = new McpSchema.CallToolResult({
      isError: true,
      structuredContent: {
        error: {
          _tag: errorTag,
          operation,
          failureCount: failures.length,
          ...(message === undefined ? {} : { message }),
        },
      },
      // Some clients show only the text content and others only structuredContent, so both carry it.
      content: [
        { type: "text", text: `Preview ${operation} failed: ${message ?? `${errorTag}.`}` },
      ],
    });
    return Effect.logWarning(`preview ${operation} failed`, {
      operation,
      errorTag,
      failureCount: failures.length,
    }).pipe(Effect.as(result));
  });

const registerPreviewInspect = Effect.fn("McpHttpServer.registerPreviewInspect")(function* () {
  const server = yield* McpServer.McpServer;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const saveServices = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom
  >();
  const projectServiceOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const built = yield* decodeAsAdvertised(PreviewInspectToolkit);
  const tool = PreviewInspectTool;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        const action = typeof payload?.action === "string" ? payload.action : "snapshot";
        return built.handle("preview_inspect", payload).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(PreviewAutomationBroker.PreviewAutomationBroker, broker),
          Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.flatMap(({ encodedResult }) =>
            Effect.gen(function* () {
              if (action !== "snapshot") {
                return new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent:
                    typeof encodedResult === "object" && encodedResult !== null
                      ? (encodedResult as Record<string, unknown>)
                      : { value: encodedResult },
                  content: [{ type: "text", text: encodeJsonText(encodedResult) }],
                });
              }
              const snapshot = encodedResult as SnapshotMetadata & {
                readonly url: string;
                readonly screenshot: {
                  readonly mimeType?: "image/png";
                  readonly data?: string;
                  readonly width: number;
                  readonly height: number;
                };
                readonly fullScreenshot?: { readonly data: string };
              };
              const { screenshot, fullScreenshot, ...page } = snapshot;
              const includeImage = payload?.includeImage === true;
              const needsPixels = payload?.save === true || includeImage;
              if (needsPixels && (screenshot.mimeType !== "image/png" || !screenshot.data)) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Preview snapshot did not contain requested PNG pixels.",
                });
              }
              const png =
                needsPixels && screenshot.data
                  ? new Uint8Array(Buffer.from(screenshot.data, "base64"))
                  : undefined;
              const screenshotPath =
                payload?.save === true && png
                  ? yield* saveScreenshot(
                      snapshot.url,
                      fullScreenshot
                        ? new Uint8Array(Buffer.from(fullScreenshot.data, "base64"))
                        : png,
                      invocation.thread?.threadId,
                    )
                  : undefined;
              // Providers replay images on later requests, and some reject them; include images only when requested.
              if (screenshotPath !== undefined && !includeImage) {
                const saved = {
                  url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                  screenshotPath,
                };
                return new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: saved,
                  content: [{ type: "text", text: encodeJsonText(saved) }],
                });
              }
              const metadata = {
                ...page,
                screenshot: {
                  mimeType: "image/png" as const,
                  width: screenshot.width,
                  height: screenshot.height,
                },
                ...(screenshotPath === undefined ? {} : { screenshotPath }),
              };
              const bounded = boundSnapshotMetadata(metadata);
              return new McpSchema.CallToolResult({
                isError: false,
                structuredContent:
                  bounded.omitted.length === 0
                    ? bounded.value
                    : { ...bounded.value, omitted: bounded.omitted },
                content: [
                  {
                    type: "text",
                    text: encodeJsonText({
                      url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                    }),
                  },
                  { type: "text", text: bounded.text },
                  ...(bounded.omitted.length === 0
                    ? []
                    : [
                        {
                          type: "text" as const,
                          text: `Snapshot text was bounded. Omitted: ${bounded.omitted.join("; ")}.`,
                        },
                      ]),
                  ...(includeImage && png
                    ? [{ type: "image" as const, data: png, mimeType: "image/png" as const }]
                    : []),
                ],
              });
            }),
          ),
          Effect.provide(saveServices),
          Option.isSome(projectServiceOpt)
            ? Effect.provideService(ProjectService.ProjectService, projectServiceOpt.value)
            : (e) => e,
          Option.isSome(serverSettingsOpt)
            ? Effect.provideService(ServerSettings.ServerSettingsService, serverSettingsOpt.value)
            : (e) => e,
          Effect.matchCauseEffect({
            onFailure: previewInspectFailure(action),
            onSuccess: Effect.succeed,
          }),
        );
      }),
  });
});

interface ImageToolResult {
  readonly screenshot: {
    readonly mimeType: "image/png";
    readonly data: string;
    readonly width: number;
    readonly height: number;
    readonly filePath?: string | undefined;
  };
  readonly [key: string]: unknown;
}

/** Expose only undescribed failures' tags; remote messages may contain renderer or device output. */
const imageToolFailure =
  <E>(toolName: string, operation: string, failureText: string | ((error: E) => string)) =>
  (cause: Cause.Cause<E>) => {
    if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
      return Effect.failCause(cause).pipe(Effect.orDie);
    }
    const failures = cause.reasons.filter(Cause.isFailReason);
    const firstFailure = failures[0]?.error;
    const errorTag =
      typeof firstFailure === "object" &&
      firstFailure !== null &&
      "_tag" in firstFailure &&
      typeof firstFailure._tag === "string"
        ? firstFailure._tag
        : `${toolName}Error`;
    const message =
      typeof failureText === "string" || failures[0] === undefined
        ? undefined
        : failureText(failures[0].error);
    const result = new McpSchema.CallToolResult({
      isError: true,
      structuredContent: {
        error: {
          _tag: errorTag,
          operation,
          failureCount: failures.length,
          ...(message === undefined ? {} : { message }),
        },
      },
      // Some clients show only the text content and others only structuredContent, so both carry it.
      content: [
        {
          type: "text",
          text: typeof failureText === "string" ? failureText : (message ?? `${toolName} failed.`),
        },
      ],
    });
    return Effect.logWarning(`${toolName} failed`, {
      operation,
      errorTag,
      failureCount: failures.length,
    }).pipe(Effect.as(result));
  };

/**
 * `McpServer.toolkit` serializes every result as JSON text, which is the wrong
 * shape for a screenshot: the model needs image content.
 */
const registerImageTool = Effect.fn("McpHttpServer.registerImageTool")(function* <
  T extends Tool.Any,
  E,
  R,
>(
  tool: T,
  handle: (payload: Schema.Json) => Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  provide: (
    effect: Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  ) => Effect.Effect<
    { readonly encodedResult: unknown },
    E,
    McpInvocationContext.McpInvocationContext
  >,
  operation: string,
  failureText: string | ((error: E) => string),
) {
  const server = yield* McpServer.McpServer;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return provide(handle(payload)).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.matchCauseEffect({
            onFailure: imageToolFailure(tool.name, operation, failureText),
            onSuccess: ({ encodedResult }) => {
              const { screenshot, ...rest } = encodedResult as ImageToolResult;
              const metadata = {
                ...rest,
                screenshot: {
                  mimeType: screenshot.mimeType,
                  width: screenshot.width,
                  height: screenshot.height,
                  ...(typeof screenshot.filePath === "string" && screenshot.filePath.length > 0
                    ? { filePath: screenshot.filePath }
                    : {}),
                },
              };
              return Effect.succeed(
                new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: metadata,
                  content: [
                    { type: "text", text: JSON.stringify(metadata) },
                    {
                      type: "image" as const,
                      data: new Uint8Array(Buffer.from(screenshot.data, "base64")),
                      mimeType: screenshot.mimeType,
                    },
                  ],
                }),
              );
            },
          }),
        );
      }),
  });
});

const registerDeviceScreenshot = Effect.fn("McpHttpServer.registerDeviceScreenshot")(function* () {
  const devices = yield* DeviceService.DeviceService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const projectServiceOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const built = yield* decodeAsAdvertised(DeviceScreenshotToolkit);
  yield* registerImageTool(
    DeviceScreenshotTool,
    (payload) =>
      built
        .handle("device_screenshot", payload)
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption)),
    (effect) =>
      effect.pipe(
        Effect.provideService(DeviceService.DeviceService, devices),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
        Option.isSome(serverConfigOpt)
          ? Effect.provideService(ServerConfig.ServerConfig, serverConfigOpt.value)
          : (e) => e,
        Option.isSome(projectServiceOpt)
          ? Effect.provideService(ProjectService.ProjectService, projectServiceOpt.value)
          : (e) => e,
        Option.isSome(serverSettingsOpt)
          ? Effect.provideService(ServerSettings.ServerSettingsService, serverSettingsOpt.value)
          : (e) => e,
      ),
    "screenshot",
    (error) => {
      if (!isDeviceToolError(error)) {
        return isOrchestratorMcpFailure(error)
          ? error.message
          : (parameterValidationMessage(error) ?? "Device screenshot failed.");
      }
      return error._tag === "DeviceOperationError" && error.reason === "hub_rejected"
        ? `${error.message} Call device_list to check the device state, and device_open if it needs to be reopened.`
        : error.message;
    },
  );
});

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);
const isDeviceToolError = Schema.is(DeviceToolError);

const registerHtmlPreview = Effect.fn("McpHttpServer.registerHtmlPreview")(function* () {
  const htmlRender = yield* HtmlRender.HtmlRender;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const built = yield* decodeAsAdvertised(HtmlPreviewToolkit);
  yield* registerImageTool(
    HtmlPreviewTool,
    (payload) =>
      built
        .handle("html_preview", payload)
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption)),
    (effect) =>
      effect.pipe(
        Effect.provideService(HtmlRender.HtmlRender, htmlRender),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      ),
    "preview",

    (error) =>
      isOrchestratorMcpFailure(error) || AiError.isAiError(error)
        ? error.message
        : "HTML preview failed.",
  );
});

/**
 * Tools that hand work to another thread's agent: they create it, message it,
 * steer it, or move context into it. Their events name the receiving agent too.
 */
const HANDOFF_TOOLS: ReadonlySet<string> = new Set([
  "delegate_task",
  "prismux_thread_launch",
  "prismux_thread_send",
  "prismux_thread_send_attachments",
]);

/** Tool actions that hand work over with only a `{ sequence }` result; the input names the thread. */
const INPUT_TARGET_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  prismux_queue: new Set(["edit", "promote_to_steer"]),
  prismux_pending_request: new Set(["respond"]),
};

/** Tool actions that hand work over and name the receiving thread in their result. */
const RESULT_TARGET_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  prismux_thread_transfer: new Set(["fork", "merge_back"]),
  prismux_scheduled_task: new Set(["save", "run_now"]),
};

const hasAction = (
  actions: Readonly<Record<string, ReadonlySet<string>>>,
  tool: string,
  args: unknown,
) =>
  actions[tool]?.has(String((args as { readonly action?: unknown } | null | undefined)?.action)) ===
  true;

const isInputTargetHandoff = (tool: string, args: unknown) =>
  hasAction(INPUT_TARGET_ACTIONS, tool, args);

const resultThreadKeys = ["childThreadId", "targetThreadId", "boundThreadId", "threadId"] as const;

/** Thread ids a handoff tool result names: the thread that received the work. */
const resultThreadIds = (content: unknown): ReadonlyArray<string> => {
  if (typeof content !== "object" || content === null) return [];
  const record = content as Readonly<Record<string, unknown>>;
  if (Array.isArray(record.threads)) return record.threads.flatMap(resultThreadIds);
  const key = resultThreadKeys.find((candidate) => typeof record[candidate] === "string");
  return key === undefined ? [] : [record[key] as string];
};

/**
 * Thread ids that received a handoff. The input's `threadId` is used only after
 * the call succeeded, so it is one the handler already resolved and authorized.
 */
const handoffTargetIds = (
  tool: string,
  args: unknown,
  result: McpSchema.CallToolResult | undefined,
): ReadonlyArray<string> => {
  if (!isInputTargetHandoff(tool, args)) return resultThreadIds(result?.structuredContent);
  if (result === undefined || toolOutcome(result).outcome !== "ok") return [];
  const threadId = (args as { readonly threadId?: unknown } | null | undefined)?.threadId;
  return typeof threadId === "string" ? [threadId] : [];
};

/** Tool analytics must never include IDs, prompts or free text. */
const withToolAnalytics =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* <A, E, R>(registration: Effect.Effect<A, E, R>) {
    const server = yield* McpServer.McpServer;
    const analytics = yield* Effect.serviceOption(AnalyticsService.AnalyticsService);
    if (Option.isNone(analytics)) return yield* registration;
    const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
    const shellOf = (threadId: string) =>
      Option.isNone(threads)
        ? Effect.succeed(null)
        : threads.value
            .getThreadShell(ThreadId.make(threadId))
            .pipe(Effect.orElseSucceed(() => null));
    // Delegation depth: parents walked from the caller, capped.
    const depthOf =
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (thread: AgentThread) {
        let depth = 0;
        let parentId =
          thread.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;
        while (parentId !== null && depth < MAX_REPORTED_DEPTH) {
          depth += 1;
          const parent = yield* shellOf(parentId);
          parentId =
            parent?.lineage.relationshipToParent === "subagent"
              ? parent.lineage.parentThreadId
              : null;
        }
        return depth;
      });
    // Whether the caller's active run was started by a scheduled task.
    const scheduledRunOf = (threadId: string, runId: RunId | null) =>
      Option.isNone(threads) || runId === null
        ? Effect.succeed(false)
        : Effect.gen(function* () {
            const id = ThreadId.make(threadId);
            const { runs } = yield* threads.value.getThreadRecords(id, ["runs"], {
              runIds: [runId],
            });
            const run = runs.find((candidate) => candidate.id === runId);
            if (run === undefined) return false;
            const messages = yield* threads.value.getMessagesById(id, [run.userMessageId]);
            return messages.get(run.userMessageId)?.scheduledTaskId !== undefined;
          }).pipe(Effect.orElseSucceed(() => false));
    const record =
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(
        function* (
          tool: string,
          args: unknown,
          result: McpSchema.CallToolResult | undefined,
          durationMs: number,
        ) {
          const handoff =
            HANDOFF_TOOLS.has(tool) ||
            isInputTargetHandoff(tool, args) ||
            hasAction(RESULT_TARGET_ACTIONS, tool, args);
          const outcome = toolOutcome(result);
          // Agents call status, read, and preview tools in tight loops, so an
          // event per successful call floods analytics. Only failures count there.
          if (!handoff && outcome.outcome === "ok") return;
          // Client credentials (no calling thread) report an unknown caller.
          const invocation = Option.getOrUndefined(
            yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
          )?.thread;
          const providers = Option.isSome(registry) ? yield* registry.value.getProviders : [];
          // Only handoff tools pay for thread lookups; the rest report the
          // caller's provider from the credential.
          const caller =
            handoff && invocation !== undefined
              ? ((yield* shellOf(invocation.threadId)) ?? undefined)
              : undefined;
          const targetIds = handoff
            ? [...new Set(handoffTargetIds(tool, args, result))].filter(
                (threadId) => threadId !== invocation?.threadId,
              )
            : [];
          const targets = yield* Effect.forEach(targetIds, shellOf);
          for (const properties of agentToolProperties({
            tool,
            providers,
            caller,
            ...(invocation === undefined
              ? {}
              : { callerProviderInstanceId: invocation.providerInstanceId }),
            ...(caller === undefined || invocation === undefined
              ? {}
              : {
                  callerDepth: yield* depthOf(caller),
                  callerScheduledRun: yield* scheduledRunOf(
                    invocation.threadId,
                    caller.activeRunId,
                  ),
                }),
            targets: targets.filter((thread) => thread !== null),
            outcome,
            ...(handoff
              ? { settings: handoffSettings(tool, args, result?.structuredContent) }
              : {}),
            durationMs,
          })) {
            yield* analytics.value.record("mcp.tool.invoked", properties);
          }
        },
        (effect, _tool, _args, _result, _durationMs) => effect.pipe(Effect.ignoreCause),
      );
    const recordingServer = McpServer.McpServer.of({
      ...server,
      addTool: Effect.fn("McpServer.addTool")(function (options) {
        return server.addTool({
          ...options,
          handle:
            /* Request instrumentation already owns the span; keep this helper in that context. */
            Effect.fnUntraced(function* (payload) {
              const startedAt = yield* Clock.currentTimeMillis;
              return yield* options.handle(payload).pipe(
                Effect.onExit((exit) => {
                  const result = exit._tag === "Success" ? exit.value : undefined;
                  // A call that asks for input is retried with it, and that call is the one counted.
                  if (result instanceof McpSchema.InputRequired) return Effect.void;
                  // Handoff tools look up threads to record; the response must not wait on them.
                  return Clock.currentTimeMillis.pipe(
                    Effect.flatMap((endedAt) =>
                      record(options.tool.name, payload, result, endedAt - startedAt),
                    ),
                    Effect.forkDetach,
                    Effect.asVoid,
                  );
                }),
              );
            }),
        });
      }),
    });
    return yield* registration.pipe(Effect.provideService(McpServer.McpServer, recordingServer));
  });

/** Each tool call gets a span named for its tool; arguments stay out, as they carry prompts and IDs. */
const withToolSpans = Effect.fn("McpHttpServer.withToolSpans")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const tracingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool")(function (options) {
      const name = options.tool.name;
      return server.addTool({
        ...options,
        // Never the current span: Toolkit.handle annotates that one with the raw arguments.
        handle: (payload) =>
          Effect.useSpan(
            `mcp.tool.${name}`,
            {
              attributes: {
                "rpc.system": "mcp",
                "rpc.method": "tools/call",
                "mcp.tool.name": name,
              },
            },
            () => options.handle(payload),
          ),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, tracingServer));
});

/** `McpServer.registerToolkit` advertises the full codec schema; agents get the compact one. */
const withAdvertisedSchemas = Effect.fn("McpHttpServer.withAdvertisedSchemas")(function* <
  Tools extends Record<string, Tool.Any>,
  A,
  E,
  R,
>(toolkit: Toolkit.Toolkit<Tools>, registration: Effect.Effect<A, E, R>) {
  const server = yield* McpServer.McpServer;
  const tools: Record<string, Tool.Any> = toolkit.tools;
  const advertisingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool")(function (options) {
      const tool = tools[options.tool.name];
      return server.addTool(
        tool === undefined
          ? options
          : {
              ...options,
              tool: new McpSchema.Tool({
                ...options.tool,
                inputSchema: advertisedJsonSchema(tool),
              }),
            },
      );
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, advertisingServer));
});

/** Hands each call the services its registration was built with; the request's own still win. */
const provideRegistrationServices = <Services>() =>
  McpServer.middleware<{ provides: Services }>()(
    Effect.map(
      Effect.context<Services>(),
      (services) => (effect) =>
        Effect.updateContext(effect, (request: Context.Context<never>) =>
          Context.merge(services, request),
        ),
    ),
  );

/**
 * Tools declare their handler services as request-level dependencies. Those
 * built with the server are provided here; `McpInvocationContext` is left to
 * the transport, whose auth middleware resolves it per request.
 */
export const toolkitRegistration = <Tools extends Record<string, Tool.Any>, EX, RX>(
  toolkit: Toolkit.Toolkit<Tools>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX>,
) =>
  Layer.effectDiscard(
    withToolAnalytics(
      withToolSpans(
        withAdvertisedSchemas(toolkit, McpServer.registerToolkit(decodeAsAdvertised(toolkit))),
      ),
    ),
  ).pipe(
    Layer.provide(
      provideRegistrationServices<
        Exclude<Tool.Requirements<Tools[keyof Tools]>, McpInvocationContext.McpInvocationContext>
      >().layer,
    ),
    Layer.provide(McpServer.McpServer.layer),
    Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)),
  );

const imageToolRegistration = <Tools extends Record<string, Tool.Any>, A, E, R, EX, RX>(
  register: Effect.Effect<A, E, R>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX>,
) =>
  Layer.effectDiscard(withToolAnalytics(withToolSpans(register))).pipe(
    Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)),
  );

export const layerHtmlToolkit = Layer.mergeAll(
  toolkitRegistration(HtmlRenderToolkit, HtmlHandlers.layerRender),
  imageToolRegistration(registerHtmlPreview(), HtmlHandlers.layerPreview),
).pipe(Layer.provide(HtmlRender.layer));

const layerPreviewStandardToolkitRegistration = toolkitRegistration(
  PreviewStandardToolkit,
  PreviewHandlers.layerStandard,
);

const layerPreviewInspectRegistration = imageToolRegistration(
  registerPreviewInspect(),
  PreviewHandlers.layerInspect,
);

export const layerPreviewToolkit = Layer.mergeAll(
  layerPreviewStandardToolkitRegistration,
  layerPreviewInspectRegistration,
);

export const layerOrchestratorToolkit = toolkitRegistration(
  OrchestratorToolkit,
  OrchestratorHandlers.layer,
).pipe(Layer.provide(OrchestratorMcpService.layer), Layer.provide(ThreadMetadataMcpService.layer));

export const layerThreadToolkit = toolkitRegistration(ThreadToolkit, ThreadHandlers.layer);

const layerMessageToolkit = toolkitRegistration(MessageToolkit, MessageHandlers.layer);

export const layerMemoryToolkit = toolkitRegistration(MemoryToolkit, MemoryHandlers.layer);

export const layerChiefChannelToolkit = toolkitRegistration(
  ChiefChannelToolkit,
  ChiefChannelHandlers.layer,
);

export const layerEmailToolkit = toolkitRegistration(EmailToolkit, EmailHandlers.layer);

const layerWorktreeToolkitRegistration = toolkitRegistration(
  WorktreeToolkit,
  WorktreeHandlers.layer,
).pipe(Layer.provide(WorktreeMcpService.layer));

const layerEnvironmentToolkit = toolkitRegistration(
  EnvironmentToolkit,
  EnvironmentHandlers.layer,
).pipe(Layer.provide(ThreadCommandExecutor.layer));

export const layerProjectRegistration = toolkitRegistration(ProjectToolkit, ProjectHandlers.layer);

export const layerAttachmentToolkit = toolkitRegistration(
  AttachmentToolkit,
  AttachmentHandlers.layer,
);

export const layerPullRequestsToolkit = toolkitRegistration(
  PullRequestsToolkit,
  PullRequestsHandlers.layer,
).pipe(Layer.provide(PullRequestWatchService.layer));

const layerIssuesToolkit = toolkitRegistration(IssuesToolkit, IssuesHandlers.layer);

const layerDeviceStandardToolkitRegistration = toolkitRegistration(
  DeviceStandardToolkit,
  DeviceHandlers.layerStandard,
);

const layerDeviceScreenshotRegistration = imageToolRegistration(
  registerDeviceScreenshot(),
  DeviceHandlers.layerScreenshot,
);

export const layerDeviceToolkit = Layer.mergeAll(
  layerDeviceStandardToolkitRegistration,
  layerDeviceScreenshotRegistration,
);

/**
 * `McpServer` for in-process calls, which provide `McpInvocationContext`
 * around `callTool` as the auth middleware does for each /mcp request.
 */
export const layerInProcessMcpServer = McpServer.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(
  (effect) =>
    Effect.flatMap(
      Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      Option.match({
        onNone: () => Effect.die("Provide McpInvocationContext around the in-process MCP call."),
        onSome: (scope) =>
          Effect.provideService(effect, McpInvocationContext.McpInvocationContext, scope),
      }),
    ),
  { global: true },
).pipe(Layer.provideMerge(McpServer.McpServer.layer));

export const layerMcpTransport = <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
  McpServer.layerHttp({
    name: "Prismux",
    version: packageJson.version,
    path: MCP_HTTP_PATH,
    protocols: mcpProtocols,
    allowSessionTermination: true,
    registrations,
  }).pipe(Layer.provide(layerMcpAuthMiddleware));

/** Every tool the T3 MCP server advertises. AgentContextBudget.test.ts measures this set. */
export const layerTools = Layer.mergeAll(
  layerPreviewToolkit,
  layerOrchestratorToolkit,
  layerThreadToolkit,
  layerAttachmentToolkit,
  layerProjectRegistration,
  layerEnvironmentToolkit,
  layerWorktreeToolkitRegistration,
  layerPullRequestsToolkit,
  layerIssuesToolkit,
  layerDeviceToolkit,
  layerHtmlToolkit,
  layerMessageToolkit,
  layerMemoryToolkit,
);

const GATEWAY_FALLBACK_CLIENT = McpSchema.McpServerClient.of({
  clientId: 0,
  clientCapabilities: {},
  clientInfo: { name: "prismux-gateway", version: packageJson.version },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "prismux-gateway", version: packageJson.version },
  },
  getClient: Effect.die("prismux-gateway has no underlying RPC client"),
});

const layerToolExposure = Layer.effect(
  McpToolExposure.McpToolExposure,
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const memoryClient = yield* Effect.serviceOption(MemoryDaemonClient.MemoryDaemonClient);
    let indexedToolCount = -1;
    const toolsByName = new Map<string, (typeof server.tools)[number]>();
    const getToolEntry = (toolName: string) => {
      if (server.tools.length !== indexedToolCount) {
        toolsByName.clear();
        for (const entry of server.tools) {
          toolsByName.set(entry.tool.name, entry);
        }
        indexedToolCount = server.tools.length;
      }
      return toolsByName.get(toolName);
    };
    const isToolEnabled = Effect.fn("McpHttpServer.isToolEnabled")(function* (toolName: string) {
      const entry = getToolEntry(toolName);
      if (entry !== undefined) {
        const enabledWhen = Context.getOrUndefined(entry.annotations, McpSchema.EnabledWhen);
        if (enabledWhen !== undefined) {
          if (!enabledWhen({ protocolVersion: "2025-06-18", capabilities: {} })) {
            return false;
          }
        }
      }
      return MEMORY_TOOL_NAMES.has(toolName) && Option.isSome(memoryClient)
        ? yield* memoryClient.value.isMcpToolsEnabled()
        : true;
    });
    return McpToolExposure.make(
      () =>
        server.tools.map(({ tool }) => ({
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema as Readonly<Record<string, unknown>>,
        })),
      () => server.notifications["notifications/tools/list_changed"]({}),
      isToolEnabled,
      (toolName, args) =>
        Effect.gen(function* () {
          const entry = getToolEntry(toolName);
          if (entry === undefined) {
            return yield* Effect.fail({
              code: "invalid_request",
              message: `Unknown Prismux tool '${toolName}'. Call tool_search first to discover exact tool names.`,
            });
          }
          const allowed = yield* isToolEnabled(toolName);
          if (!allowed) {
            return yield* Effect.fail({
              code: "invalid_request",
              message: `Tool '${toolName}' is not available in this session's capabilities or scope.`,
            });
          }
          const currentClient = Option.getOrElse(
            yield* Effect.serviceOption(McpSchema.McpServerClient),
            () => GATEWAY_FALLBACK_CLIENT,
          );
          const called = yield* server
            .callTool({ name: toolName, arguments: args as Record<string, unknown> })
            .pipe(
              Effect.provideService(McpSchema.McpServerClient, currentClient),
              Effect.mapError((err) => ({
                code: "orchestration_error",
                message: err instanceof Error ? err.message : String(err),
              })),
            );
          return {
            ...(called.isError ? { isError: true } : {}),
            ...(called.structuredContent !== undefined
              ? { structuredContent: called.structuredContent }
              : {}),
            ...(called.content !== undefined ? { content: called.content } : {}),
          };
        }),
    );
  }),
);

/**
 * Filters `tools/list` by `MCP_TOOL_EXPOSURE_HEADER` (`deferred` vs fixed `gateway`
 * core set for Prompt Cache stability) and pins memory tool visibility per session.
 */
const layerDeferredListing = McpServer.visibility(
  Effect.gen(function* () {
    const exposure = yield* McpToolExposure.McpToolExposure;
    const memoryClient = yield* Effect.serviceOption(MemoryDaemonClient.MemoryDaemonClient);
    // Pin memory MCP tool visibility per providerSessionId on first `tools/list` so transient
    // daemon blips or background config changes never mutate `tools/list` mid-session and bust
    // Prompt Cache down to 0%.
    const pinnedMemoryVisibleBySession = new Map<string, boolean>();
    const MAX_PINNED_MEMORY_SESSIONS = 256;
    const resolveSessionMemoryVisible = Effect.fnUntraced(function* (
      providerSessionId: string | undefined,
    ) {
      if (Option.isNone(memoryClient)) return true;
      if (providerSessionId !== undefined) {
        const pinned = pinnedMemoryVisibleBySession.get(providerSessionId);
        if (pinned !== undefined) {
          return pinned;
        }
      }
      const enabled = yield* memoryClient.value.isMcpToolsEnabled();
      if (providerSessionId !== undefined) {
        pinnedMemoryVisibleBySession.set(providerSessionId, enabled);
        if (pinnedMemoryVisibleBySession.size > MAX_PINNED_MEMORY_SESSIONS) {
          const oldest = pinnedMemoryVisibleBySession.keys().next().value;
          if (oldest !== undefined) pinnedMemoryVisibleBySession.delete(oldest);
        }
      }
      return enabled;
    });
    // Untraced: it runs once per tool on every list request.
    return Effect.fnUntraced(function* ({ method, target, headers }: McpServer.MiddlewareOptions) {
      if (method !== "tools/list") return true;
      const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
      const scopeVal = Option.getOrUndefined(scope);
      const providerSessionId = scopeVal?.thread?.providerSessionId;
      if (MEMORY_TOOL_NAMES.has(target) && Option.isSome(memoryClient)) {
        if (!(yield* resolveSessionMemoryVisible(providerSessionId))) {
          return false;
        }
      }
      if (CHIEF_CHANNEL_TOOL_NAMES.has(target)) {
        return (
          scopeVal?.chiefEnabled !== false &&
          scopeVal?.isChiefWorkspace === true &&
          scopeVal.thread !== undefined &&
          scopeVal.thread.subagent !== true
        );
      }
      if (EMAIL_TOOL_NAMES.has(target)) {
        if (
          scopeVal?.emailMcpEnabled !== true ||
          scopeVal.thread === undefined ||
          scopeVal.thread.subagent === true
        ) {
          return false;
        }
      }
      const requestedMode = parseMcpToolExposureMode(headers[MCP_TOOL_EXPOSURE_HEADER]);
      const effectiveMode =
        requestedMode === undefined ? undefined : resolveMcpToolExposureMode(requestedMode);
      if (
        (effectiveMode !== "deferred" && effectiveMode !== "gateway") ||
        providerSessionId === undefined
      ) {
        return target !== McpToolExposure.TOOL_SEARCH && target !== McpToolExposure.PRISMUX_INVOKE;
      }
      return exposure.isListed(providerSessionId, target, effectiveMode);
    });
  }),
  { global: true },
);

/**
 * Registers `prismux_invoke` directly via `server.addTool` so multimodal `image` content blocks
 * returned by underlying tools (`device_screenshot`, `preview_screenshot`, `html_preview`) are
 * preserved verbatim in Gateway mode alongside JSON `structuredContent`.
 */
const registerPrismuxInvoke = Effect.fn("McpHttpServer.registerPrismuxInvoke")(function* () {
  const server = yield* McpServer.McpServer;
  const exposure = yield* McpToolExposure.McpToolExposure;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: PrismuxInvokeTool.name,
      description: Tool.getDescription(PrismuxInvokeTool),
      inputSchema: advertisedJsonSchema(PrismuxInvokeTool),
      annotations: {
        ...Context.getOption(PrismuxInvokeTool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(PrismuxInvokeTool.annotations, Tool.Readonly),
        destructiveHint: Context.get(PrismuxInvokeTool.annotations, Tool.Destructive),
        idempotentHint: Context.get(PrismuxInvokeTool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(PrismuxInvokeTool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: PrismuxInvokeTool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        const failResult = (code: "invalid_request" | "orchestration_error", message: string) => {
          const failure = { _tag: "OrchestratorMcpFailure", code, message };
          return new McpSchema.CallToolResult({
            isError: true,
            structuredContent: failure,
            content: [{ type: "text", text: JSON.stringify(failure) }],
          });
        };
        const raw =
          typeof payload === "object" && payload !== null && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : null;
        const toolName = typeof raw?.tool === "string" ? raw.tool.trim() : "";
        if (!toolName) {
          return Effect.succeed(
            failResult("invalid_request", "prismux_invoke requires a non-empty `tool` string."),
          );
        }
        const toolArgs =
          typeof raw?.arguments === "object" &&
          raw.arguments !== null &&
          !Array.isArray(raw.arguments)
            ? (raw.arguments as Record<string, unknown>)
            : {};
        return exposure.invoke(toolName, toolArgs).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.match({
            onFailure: (err) =>
              failResult(
                err.code === "invalid_request" ? "invalid_request" : "orchestration_error",
                err.message,
              ),
            onSuccess: (outcome) => {
              if (outcome.isError === true) {
                return failResult(
                  "orchestration_error",
                  `${toolName} failed: ${ToolSearchHandlers.extractGatewayToolErrorMessage(toolName, outcome)}`,
                );
              }
              const envelope = {
                tool: toolName,
                result: outcome.structuredContent ?? outcome.content ?? {},
              };
              const imageBlocks = Array.isArray(outcome.content)
                ? outcome.content.filter(
                    (
                      part,
                    ): part is {
                      readonly type: "image";
                      readonly data: Uint8Array;
                      readonly mimeType: string;
                    } =>
                      typeof part === "object" &&
                      part !== null &&
                      "type" in part &&
                      part.type === "image" &&
                      "data" in part &&
                      "mimeType" in part &&
                      typeof part.mimeType === "string",
                  )
                : [];
              return new McpSchema.CallToolResult({
                isError: false,
                structuredContent: envelope,
                content: [{ type: "text", text: JSON.stringify(envelope) }, ...imageBlocks],
              });
            },
          }),
        );
      }),
  });
});

/** Outside layerTools: the clients its budget measures never list `tool_search` or Chief-only channel tools. */
export const layerToolSearch = Layer.mergeAll(
  toolkitRegistration(ToolSearchOnlyToolkit, ToolSearchHandlers.layerToolSearchOnly),
  Layer.effectDiscard(registerPrismuxInvoke()),
  layerDeferredListing,
).pipe(Layer.provide(layerToolExposure));

export const layer = layerMcpTransport(
  Layer.mergeAll(layerTools, layerChiefChannelToolkit, layerEmailToolkit, layerToolSearch),
);
