import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationActInputs,
  PreviewAutomationDialogInput,
  PreviewAutomationEvaluateInput,
  PreviewAutomationNavigateInput,
  PreviewAutomationOpenInput,
  PreviewAutomationResizeInput,
  PreviewAutomationSetColorSchemeInput,
  PreviewAutomationWaitForInput,
  OrchestratorMcpFailure,
  type ToolActivityIcon,
  type ThreadId,
  type PreviewAutomationOperation,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSetColorSchemeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@prismux/core-contracts";

import {
  parseAttachmentUuid,
  parseAttachmentFileExtension,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../../../attachmentStore.ts";
import { resolveAttachmentRelativePath } from "../../../attachmentPaths.ts";
import * as ServerConfig from "../../../config.ts";
import * as PreviewManager from "../../../preview/Manager.ts";
import { moveFileAcrossDevices } from "../../../workspaceArtifactsDirectory.ts";
import { resolveThreadManagedArtifactLocation } from "../../threadArtifactLocation.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { unavailable } from "../../threadAccess.ts";
import { PreviewInspectToolkit, PreviewStandardToolkit, PreviewToolkit } from "./tools.ts";

/** Whether a preview the agent
 * said nothing about surfaces is the user's `browserAutoShowFloatingPreview`
 * preference, which is desktop-local and unreadable from here — filling in
 * `true` would silently override it for every `preview_session(open)`.
 */
function normalizePreviewOpenInput(input: PreviewAutomationOpenInput): PreviewAutomationOpenInput {
  const open = input.open ?? input.show;
  return {
    ...input,
    ...(open === undefined ? {} : { open, show: open }),
    reuseExistingTab: input.reuseExistingTab ?? true,
  };
}

const previewSchemaDecoders = new WeakMap<
  Schema.Top,
  (input: unknown) => Effect.Effect<unknown, Schema.SchemaError, unknown>
>();
const decodeOrInvalid = <S extends Schema.Top>(schema: S, input: unknown) => {
  let decode = previewSchemaDecoders.get(schema);
  if (decode === undefined) {
    decode = Schema.decodeUnknownEffect(schema) as (
      input: unknown,
    ) => Effect.Effect<unknown, Schema.SchemaError, unknown>;
    previewSchemaDecoders.set(schema, decode);
  }
  return (decode as ReturnType<typeof Schema.decodeUnknownEffect<S>>)(input).pipe(
    Effect.mapError(
      (cause) => new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
    ),
  );
};

const invoke = Effect.fn("PreviewToolkit.invoke")(function* <A>(
  operation: PreviewAutomationOperation,
  input: unknown,
  timeoutMs?: number,
  tabId?: PreviewTabId,
): Effect.fn.Return<
  { result: A; toolIcon?: ToolActivityIcon },
  import("@prismux/core-contracts").PreviewAutomationError,
  McpInvocationContext.McpInvocationContext | PreviewAutomationBroker.PreviewAutomationBroker
> {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  let targetTabId = tabId;
  const result = yield* broker.invoke<A>({
    onTargetTab: (resolvedTabId) => {
      targetTabId = resolvedTabId;
    },
    scope,
    operation,
    input,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(tabId === undefined ? {} : { tabId }),
  });
  if (["status", "open", "navigate", "snapshot"].includes(operation)) return { result };
  const statusTabId =
    (operation !== "evaluate" && typeof result === "object" && result !== null
      ? (result as { tabId?: PreviewTabId }).tabId
      : undefined) ?? targetTabId;
  const page = yield* broker
    .invoke<PreviewAutomationStatus>({
      scope,
      operation: "status",
      input: {},
      timeoutMs: 500,
      updateCurrentTab: false,
      ...(statusTabId === undefined ? {} : { tabId: statusTabId }),
    })
    .pipe(Effect.orElseSucceed(() => null));
  return {
    result,
    ...(page?.url && /^https?:\/\//i.test(page.url) && page.url.length <= 4096
      ? { toolIcon: { _tag: "website" as const, pageUrl: page.url } }
      : {}),
  };
});

const invokeTargeted = <A extends object>(
  operation: PreviewAutomationOperation,
  input: {
    readonly tabId?: PreviewTabId | undefined;
    readonly [key: string]: unknown;
  },
  timeoutMs?: number,
) => {
  const { tabId, ...operationInput } = input;
  return invoke<A>(operation, operationInput, timeoutMs, tabId).pipe(
    Effect.map(({ result, toolIcon }) => ({
      ...result,
      ...(toolIcon ? { toolIcon } : {}),
    })),
  );
};

const decodeActInput = Record.map(PreviewAutomationActInputs, (schema) =>
  Schema.decodeUnknownEffect(schema),
);

const UploadedRecordingArtifact = Schema.Struct({
  ...PreviewAutomationRecordingArtifact.fields,
  uploadedAttachmentId: Schema.optional(Schema.String),
});
const decodeUploadedRecordingArtifact = Schema.decodeUnknownEffect(UploadedRecordingArtifact);

export const claimPreviewRecording = Effect.fn("PreviewToolkit.claimRecording")(function* (
  threadId: ThreadId,
  response: unknown,
) {
  const artifact = yield* decodeUploadedRecordingArtifact(response).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewAutomationRecordingTransferError({
          threadId,
          cause,
        }),
    ),
  );
  if (!artifact.uploadedAttachmentId) {
    return yield* new PreviewAutomationRecordingDesktopUpdateRequiredError({ threadId });
  }
  const config = yield* ServerConfig.ServerConfig;
  const uuid = parseAttachmentUuid(artifact.uploadedAttachmentId);
  const extension = parseAttachmentFileExtension(artifact.uploadedAttachmentId);
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${uuid}-${extension}`;
  if (!uuid || !extension || !threadSegment || artifact.uploadedAttachmentId !== pendingId) {
    return yield* new PreviewAutomationRecordingTransferError({
      threadId,
    });
  }
  const finalId = `${threadSegment}-${uuid}-${extension}`;
  const currentPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${pendingId}.${extension}`,
  });
  if (!currentPath) {
    return yield* new PreviewAutomationRecordingTransferError({ threadId });
  }
  const { location } = yield* resolveThreadManagedArtifactLocation(threadId);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const fileName = `browser-${threadSegment}-${uuid.slice(0, 8)}.${extension}`;
  const finalPath = Option.isSome(pathOpt)
    ? pathOpt.value.join(location.recordingsDir, fileName)
    : `${location.recordingsDir}/${fileName}`;
  const fileSystem = yield* FileSystem.FileSystem;
  const validateFile = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.filterOrFail(
        (stat) =>
          stat.type === "File" &&
          Number(stat.size) === artifact.sizeBytes &&
          artifact.sizeBytes > 0 &&
          artifact.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        () => new PreviewAutomationRecordingTransferError({ threadId }),
      ),
    );
  yield* Effect.gen(function* () {
    yield* validateFile(currentPath);
    yield* Effect.tryPromise({
      try: () => moveFileAcrossDevices(currentPath, finalPath),
      catch: (cause) => new PreviewAutomationRecordingTransferError({ threadId, cause }),
    });
  }).pipe(
    Effect.catchIf(
      (cause) => {
        const innerCause =
          typeof cause === "object" && cause !== null && "cause" in cause
            ? (cause as { cause?: unknown }).cause
            : undefined;
        const innerCode =
          typeof innerCause === "object" && innerCause !== null && "code" in innerCause
            ? (innerCause as { code?: unknown }).code
            : undefined;
        if (innerCode === "ENOENT") {
          return true;
        }
        if (
          typeof cause === "object" &&
          cause !== null &&
          "_tag" in cause &&
          cause._tag === "PreviewAutomationRecordingTransferError"
        ) {
          return false;
        }
        const reasonTag =
          typeof cause === "object" &&
          cause !== null &&
          "reason" in cause &&
          typeof cause.reason === "object" &&
          cause.reason !== null &&
          "_tag" in cause.reason
            ? cause.reason._tag
            : undefined;
        return reasonTag === "NotFound";
      },
      () => validateFile(finalPath),
    ),
    Effect.mapError((cause) =>
      typeof cause === "object" &&
      cause !== null &&
      "_tag" in cause &&
      cause._tag === "PreviewAutomationRecordingTransferError"
        ? cause
        : new PreviewAutomationRecordingTransferError({ threadId, cause }),
    ),
  );
  const { uploadedAttachmentId: _uploadedAttachmentId, ...recording } = artifact;
  return { ...recording, id: finalId, path: finalPath };
});

const handlers = {
  preview_session: McpToolAccess.either(
    (input) => input.action === "status" || input.action === "list",
    McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        if (input.action === "status") {
          return yield* invokeTargeted<PreviewAutomationStatus>(
            "status",
            input.tabId === undefined ? {} : { tabId: input.tabId },
          );
        }
        const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
        const manager = yield* PreviewManager.PreviewManager;
        const result = yield* manager.list({ threadId: scope.thread.threadId });
        const start = input.cursor ?? 0;
        const end = start + (input.limit ?? 20);
        return {
          ...result,
          sessions: result.sessions.slice(start, end),
          nextCursor: end < result.sessions.length ? end : null,
        };
      }),
    ),
    McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        switch (input.action) {
          case "close": {
            if (input.tabId === undefined) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "preview_session(action='close') requires tabId.",
              });
            }
            const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
            const manager = yield* PreviewManager.PreviewManager;
            const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
            if (
              sessions.some(
                (session) => session.tabId === input.tabId && session.runtime === "server",
              )
            ) {
              const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
              yield* broker.invoke({ scope, operation: "close", input: {}, tabId: input.tabId });
              return {};
            }
            yield* manager
              .close({ threadId: scope.thread.threadId, tabId: input.tabId })
              .pipe(Effect.mapError(unavailable));
            return {};
          }
          case "open": {
            const decoded = yield* decodeOrInvalid(PreviewAutomationOpenInput, {
              ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
              ...(input.target === undefined && input.url !== undefined ? { url: input.url } : {}),
              ...(input.open === undefined ? {} : { open: input.open }),
              ...(input.show === undefined ? {} : { show: input.show }),
              ...(input.reuseExistingTab === undefined
                ? {}
                : { reuseExistingTab: input.reuseExistingTab }),
              ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
            });
            const opened = yield* invokeTargeted<PreviewAutomationStatus>(
              "open",
              normalizePreviewOpenInput(decoded),
            );
            if (input.target === undefined || opened.tabId === null) return opened;
            return yield* invokeTargeted<PreviewAutomationStatus>("navigate", {
              target: input.target,
              tabId: opened.tabId,
            });
          }
          case "navigate": {
            const decoded = yield* decodeOrInvalid(PreviewAutomationNavigateInput, {
              ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
              ...(input.url === undefined ? {} : { url: input.url }),
              ...(input.target === undefined ? {} : { target: input.target }),
              ...(input.readiness === undefined ? {} : { readiness: input.readiness }),
              ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
            });
            return yield* invokeTargeted<PreviewAutomationStatus>(
              "navigate",
              decoded,
              decoded.timeoutMs,
            );
          }
          case "resize": {
            const decoded = yield* decodeOrInvalid(PreviewAutomationResizeInput, {
              ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
              mode: input.mode,
              ...(input.preset === undefined ? {} : { preset: input.preset }),
              ...(input.width === undefined ? {} : { width: input.width }),
              ...(input.height === undefined ? {} : { height: input.height }),
              ...(input.orientation === undefined ? {} : { orientation: input.orientation }),
              ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
            });
            return yield* invokeTargeted<PreviewAutomationResizeResult>(
              "resize",
              decoded,
              decoded.timeoutMs,
            );
          }
          case "appearance": {
            const decoded = yield* decodeOrInvalid(PreviewAutomationSetColorSchemeInput, {
              ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
              colorScheme: input.colorScheme,
            });
            return yield* invokeTargeted<PreviewAutomationSetColorSchemeResult>(
              "setColorScheme",
              decoded,
            );
          }
          default:
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `Unsupported preview_session action '${String(input.action)}'.`,
            });
        }
      }),
    ),
  ),
  preview_inspect: McpToolAccess.either(
    (input) => input.action === "snapshot" || input.action === "wait_for",
    McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        if (input.action === "snapshot") {
          return yield* invokeTargeted<
            PreviewAutomationSnapshot | PreviewAutomationSnapshotMetadata
          >("snapshot", {
            ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
            ...(input.save === true ? { fullScreenshot: true } : {}),
            ...(input.includeImage === true || input.save === true
              ? {}
              : { pixelsRequired: false }),
          });
        }
        const decoded = yield* decodeOrInvalid(PreviewAutomationWaitForInput, {
          ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
          ...(input.selector === undefined ? {} : { selector: input.selector }),
          ...(input.locator === undefined ? {} : { locator: input.locator }),
          ...(input.text === undefined ? {} : { text: input.text }),
          ...(input.urlIncludes === undefined ? {} : { urlIncludes: input.urlIncludes }),
          ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
        });
        return yield* invokeTargeted<object>("waitFor", decoded, decoded.timeoutMs);
      }),
    ),
    McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const decoded = yield* decodeOrInvalid(PreviewAutomationEvaluateInput, {
          ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
          expression: input.expression,
          ...(input.awaitPromise === undefined ? {} : { awaitPromise: input.awaitPromise }),
        });
        const { tabId, ...evalInput } = decoded;
        return yield* invoke<unknown>("evaluate", evalInput, undefined, tabId).pipe(
          Effect.map(({ result, toolIcon }) => ({
            value: result ?? null,
            ...(toolIcon ? { toolIcon } : {}),
          })),
        );
      }),
    ),
  ),
  preview_act: McpToolAccess.actsAsCaller(({ action, accept, promptText, ...input }) => {
    if (action === "dialog") {
      return decodeOrInvalid(PreviewAutomationDialogInput, {
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        accept,
        ...(promptText === undefined ? {} : { promptText }),
      }).pipe(
        Effect.flatMap((decoded) => invokeTargeted<PreviewAutomationStatus>("dialog", decoded)),
      );
    }
    return decodeActInput[action](input).pipe(
      Effect.mapError(
        (cause) => new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
      ),
      Effect.flatMap((decoded) =>
        invokeTargeted<object>(
          action,
          decoded,
          "timeoutMs" in decoded ? decoded.timeoutMs : undefined,
        ),
      ),
    );
  }),
  preview_record: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      if (input.action === "start") {
        return yield* invokeTargeted<PreviewAutomationRecordingStatus>(
          "recordingStart",
          input.tabId === undefined ? {} : { tabId: input.tabId },
        );
      }
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const response = yield* invoke<unknown>(
        "recordingStop",
        { transferToEnvironment: true },
        PREVIEW_RECORDING_STOP_TIMEOUT_MS,
        input.tabId,
      );
      const artifact = yield* claimPreviewRecording(scope.thread.threadId, response.result);
      return { ...artifact, ...(response.toolIcon ? { toolIcon: response.toolIcon } : {}) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PreviewToolkit.tools>;

const { preview_inspect, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(PreviewStandardToolkit, standardHandlers);

export const layerInspect = McpToolAccess.toLayer(PreviewInspectToolkit, {
  preview_inspect,
});
