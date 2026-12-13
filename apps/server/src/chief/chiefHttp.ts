import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ChatAttachment,
  ChatAttachmentId,
  CommandId,
  isProviderSendTurnSupportedImageMimeType,
  MessageId,
  type ModelSelection,
  ProjectId,
  type ProviderApprovalDecision,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ProviderInstanceId,
  type ProviderUserInputAnswers,
  RunId,
  type RuntimeMode,
  RuntimeRequestId,
  type ServerProvider,
  ThreadId,
} from "@prismux/core-contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as AttachmentUpload from "../assets/AttachmentUpload.ts";
import { attachmentFileExtension, createPendingAttachmentId } from "../attachmentStore.ts";
import { authenticateRawRouteWithScope } from "../http.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { clampMaxConcurrentSubagents } from "../orchestration-v2/SubagentSpawnGate.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriver from "../vcs/VcsDriver.ts";
import * as ChiefCompletionBridge from "./ChiefCompletionBridge.ts";
import {
  CHIEF_MANAGED_THREAD_TAG,
  formatChiefMainThreadTitle,
  formatChiefWorkspaceTitle,
  isChiefWorkspacePath,
  resolveChiefWorkspaceRoot,
} from "./chiefWorkspace.ts";

const NO_STORE = { "cache-control": "no-store" } as const;
const MAX_FAST_ACK_WAIT_MS = 30_000;
const DEFAULT_FAST_ACK_WAIT_MS = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const val = record[key];
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function formatChiefError(error: unknown): string {
  if (error instanceof Error) {
    const rawCause = (error as { readonly cause?: unknown }).cause;
    if (rawCause !== undefined && rawCause !== null) {
      const causeText =
        rawCause instanceof Error
          ? rawCause.message
          : typeof rawCause === "string"
            ? rawCause
            : JSON.stringify(rawCause);
      if (causeText && !error.message.includes(causeText)) {
        return `${error.message} (cause: ${causeText})`;
      }
    }
    return error.message;
  }
  return String(error);
}

const CHIEF_PROVIDER_TO_INSTANCE_CANDIDATES: Readonly<Record<string, ReadonlyArray<string>>> = {
  antigravity: ["antigravity", "agy"],
  agy: ["antigravity", "agy"],
  "claude-code": ["claudeAgent", "claude-code", "claude"],
  claudeagent: ["claudeAgent", "claude-code"],
  codex: ["codex"],
  gemini: ["gemini", "acpRegistry:gemini"],
  "gemini-cli": ["gemini", "acpRegistry:gemini"],
  gemini_cli: ["gemini", "acpRegistry:gemini"],
  opencode: ["opencode"],
  cursor: ["cursor"],
  dsh: ["acpRegistry:dsh", "dsh"],
  pi: ["pi"],
  acp: ["acp"],
};

export function resolveChiefModelSelection(input: {
  readonly requestedProvider?: string | undefined;
  readonly requestedModel?: string | undefined;
  readonly requestedEffort?: string | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly fallbackSelection: ModelSelection | null;
}): ModelSelection {
  const normalizedProvider = input.requestedProvider?.trim().toLowerCase() ?? "";
  const candidateKeys =
    normalizedProvider.length > 0
      ? [...(CHIEF_PROVIDER_TO_INSTANCE_CANDIDATES[normalizedProvider] ?? []), normalizedProvider]
      : [];

  let matchedProvider: ServerProvider | undefined;
  for (const key of candidateKeys) {
    matchedProvider = input.providers.find(
      (p) =>
        p.instanceId.toLowerCase() === key.toLowerCase() ||
        p.driver.toLowerCase() === key.toLowerCase() ||
        (p.displayName?.toLowerCase() ?? "") === key.toLowerCase(),
    );
    if (matchedProvider !== undefined) break;
  }

  if (matchedProvider === undefined && input.fallbackSelection !== null) {
    matchedProvider = input.providers.find(
      (p) => p.instanceId === input.fallbackSelection!.instanceId,
    );
  }
  if (matchedProvider === undefined) {
    matchedProvider =
      input.providers.find((p) => p.enabled && p.installed && p.status === "ready") ??
      input.providers.find((p) => p.enabled && p.installed) ??
      input.providers[0];
  }

  const instanceId =
    matchedProvider?.instanceId ??
    input.fallbackSelection?.instanceId ??
    ProviderInstanceId.make(
      candidateKeys[0] ?? (normalizedProvider.length > 0 ? normalizedProvider : "antigravity"),
    );

  const requestedModel = input.requestedModel?.trim();
  const providerModels = matchedProvider?.models ?? [];
  const isGeminiProvider =
    matchedProvider?.driver === "gemini" || String(instanceId).toLowerCase() === "gemini";
  const resolvedModel =
    requestedModel && requestedModel.length > 0 && requestedModel !== "default"
      ? requestedModel
      : input.fallbackSelection && input.fallbackSelection.instanceId === instanceId
        ? input.fallbackSelection.model
        : (providerModels.find((m) => m.isDefault)?.slug ??
          providerModels[0]?.slug ??
          (instanceId === "antigravity"
            ? "gemini-3-flash"
            : isGeminiProvider
              ? "auto"
              : "default"));

  const REASONING_OPTION_IDS = new Set([
    "reasoningEffort",
    "reasoning_effort",
    "thought_level",
    "thinking_level",
  ]);
  const matchedModelObj = providerModels.find((m) => m.slug === resolvedModel);
  const descriptorPool = [
    ...(matchedModelObj?.capabilities?.optionDescriptors ?? []),
    ...providerModels.flatMap((m) => m.capabilities?.optionDescriptors ?? []),
  ];
  const reasoningDescriptor =
    descriptorPool.find((d) => d.type === "select" && d.role === "reasoning") ??
    descriptorPool.find((d) => d.type === "select" && REASONING_OPTION_IDS.has(d.id));
  const fallbackReasoningId =
    matchedProvider?.driver === "antigravity" || String(instanceId).toLowerCase() === "antigravity"
      ? "thought_level"
      : "reasoningEffort";
  const reasoningOptionId = reasoningDescriptor?.id ?? fallbackReasoningId;

  const preservedFallbackOptions =
    input.fallbackSelection?.instanceId === instanceId
      ? (input.fallbackSelection.options ?? []).filter(
          (opt) => opt.id !== reasoningOptionId && !REASONING_OPTION_IDS.has(opt.id),
        )
      : [];

  let options: ModelSelection["options"];
  if (input.requestedEffort !== undefined) {
    const effort = input.requestedEffort.trim();
    if (effort.length === 0 || effort.toLowerCase() === "default") {
      options = preservedFallbackOptions.length > 0 ? preservedFallbackOptions : undefined;
    } else {
      let resolvedEffortValue = effort;
      if (reasoningDescriptor?.type === "select") {
        const lower = effort.toLowerCase();
        const exact = reasoningDescriptor.options.find((opt) => opt.id === effort);
        const caseInsensitive =
          exact ??
          reasoningDescriptor.options.find(
            (opt) =>
              (typeof opt.id === "string" && opt.id.trim().toLowerCase() === lower) ||
              (typeof opt.label === "string" && opt.label.trim().toLowerCase() === lower),
          );
        if (caseInsensitive !== undefined) {
          resolvedEffortValue = caseInsensitive.id;
        }
      }
      options = [
        ...preservedFallbackOptions,
        { id: reasoningOptionId, value: resolvedEffortValue },
      ];
    }
  } else {
    options =
      input.fallbackSelection?.instanceId === instanceId
        ? input.fallbackSelection.options
        : undefined;
  }

  return {
    instanceId,
    model: resolvedModel,
    ...(options !== undefined ? { options } : {}),
  };
}

function normalizeImageMime(rawMime: string): string {
  const lower = rawMime.trim().toLowerCase().split(";")[0]?.trim() || "";
  if (lower === "image/jpg") return "image/jpeg";
  return lower;
}

function sanitizeAttachmentName(rawName: string, fallback: string): string {
  const cleaned = rawName.replace(/[\r\n\t\u0000-\u001f\\/]+/g, "_").trim();
  return (cleaned.length > 0 ? cleaned : fallback).slice(0, 200);
}

const loadInboundMediaBytes = Effect.fn("ChiefHttp.loadInboundMediaBytes")(function* (input: {
  readonly localPath?: string | undefined;
  readonly base64?: string | undefined;
  readonly url?: string | undefined;
  readonly maxBytes: number;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  if (input.localPath) {
    const read = yield* fileSystem.readFile(input.localPath).pipe(Effect.orElseSucceed(() => null));
    if (read !== null && read.byteLength > 0 && read.byteLength <= input.maxBytes) {
      return read;
    }
  }
  if (input.base64) {
    const stripped = input.base64.includes(";base64,")
      ? input.base64.slice(input.base64.indexOf(";base64,") + ";base64,".length)
      : input.base64;
    const decoded = yield* Effect.try({
      try: () => new Uint8Array(Buffer.from(stripped.replace(/\s+/g, ""), "base64")),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (decoded !== null && decoded.byteLength > 0 && decoded.byteLength <= input.maxBytes) {
      return decoded;
    }
  }
  if (input.url && /^https?:\/\//i.test(input.url)) {
    const fetched = yield* Effect.tryPromise({
      try: async () => {
        // @effect-diagnostics-next-line globalFetchInEffect:off
        const res = await fetch(input.url!, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) return null;
        const contentLen = Number(res.headers.get("content-length") ?? "NaN");
        if (Number.isFinite(contentLen) && contentLen > input.maxBytes) return null;
        const buf = new Uint8Array(await res.arrayBuffer());
        return buf.byteLength > 0 && buf.byteLength <= input.maxBytes ? buf : null;
      },
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (fetched !== null) {
      return fetched;
    }
  }
  return null;
});

const stageInboundMediaAttachments = Effect.fn("ChiefHttp.stageInboundMediaAttachments")(function* (
  rawAttachments: unknown,
) {
  if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) {
    return { attachments: [] as ChatAttachment[], notes: [] as string[] };
  }
  const nowMs = yield* Clock.currentTimeMillis;
  const staged: ChatAttachment[] = [];
  const notes: string[] = [];

  const storeBytes = Effect.fn("storeBytes")(function* (params: {
    readonly type: "image" | "file";
    readonly name: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
  }) {
    if (staged.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      return false;
    }
    const attachmentId = createPendingAttachmentId(
      params.type === "file" ? attachmentFileExtension(params.name) : undefined,
    );
    const res = yield* AttachmentUpload.storeAttachmentUpload(
      {
        version: 1,
        kind: "attachment-upload",
        type: params.type,
        attachmentId,
        name: params.name,
        mimeType: params.mimeType,
        sizeBytes: params.bytes.byteLength,
        expiresAt: nowMs + 10 * 60_000,
      },
      params.bytes,
    );
    if (!res.ok) {
      return false;
    }
    if (params.type === "image") {
      staged.push({
        type: "image",
        id: ChatAttachmentId.make(attachmentId),
        name: params.name,
        mimeType: params.mimeType,
        sizeBytes: params.bytes.byteLength,
      });
    } else {
      staged.push({
        type: "file",
        id: ChatAttachmentId.make(attachmentId),
        name: params.name,
        mimeType: params.mimeType,
        sizeBytes: params.bytes.byteLength,
      });
    }
    return true;
  });

  for (let i = 0; i < rawAttachments.length; i += 1) {
    const raw = rawAttachments[i];
    if (!isRecord(raw)) continue;
    const kind = readOptionalString(raw, "kind") ?? "file";
    const name = sanitizeAttachmentName(
      readOptionalString(raw, "name") ?? `attachment-${i + 1}`,
      `attachment-${i + 1}`,
    );
    const mimeRaw = readOptionalString(raw, "mimeType") ?? "application/octet-stream";
    const mimeType = normalizeImageMime(mimeRaw) || "application/octet-stream";
    const localPath = readOptionalString(raw, "localPath");
    const base64 = readOptionalString(raw, "base64");
    const url = readOptionalString(raw, "url");
    const caption = readOptionalString(raw, "caption");
    const keyframePaths = Array.isArray(raw["keyframePaths"])
      ? raw["keyframePaths"].filter(
          (p): p is string => typeof p === "string" && p.trim().length > 0,
        )
      : [];

    if (kind === "video") {
      let framesStored = 0;
      for (let k = 0; k < Math.min(3, keyframePaths.length); k += 1) {
        const frameBytes = yield* loadInboundMediaBytes({
          localPath: keyframePaths[k],
          maxBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
        });
        if (frameBytes !== null) {
          const ok = yield* storeBytes({
            type: "image",
            name: sanitizeAttachmentName(
              `${name}-keyframe-${k + 1}.jpg`,
              `video-keyframe-${k + 1}.jpg`,
            ),
            mimeType: "image/jpeg",
            bytes: frameBytes,
          });
          if (ok) framesStored += 1;
        }
      }
      const videoBytes = yield* loadInboundMediaBytes({
        localPath,
        base64,
        url,
        maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      });
      let videoStored = false;
      if (videoBytes !== null) {
        videoStored = yield* storeBytes({
          type: "file",
          name,
          mimeType: mimeType.startsWith("video/") ? mimeType : "video/mp4",
          bytes: videoBytes,
        });
      }
      if (framesStored > 0) {
        notes.push(`[视频附件 ${name}：已抽取 ${framesStored} 张关键帧图片供视觉分析]`);
      } else if (videoStored) {
        notes.push(`[视频附件 ${name}：已落盘为文件附件]`);
      } else {
        notes.push(`[视频附件 ${name}${caption ? `：${caption}` : "（体积过大或无法读取）"}]`);
      }
      continue;
    }

    const isRasterImage =
      (kind === "image" || kind === "sticker" || mimeType.startsWith("image/")) &&
      isProviderSendTurnSupportedImageMimeType(mimeType);
    if (isRasterImage) {
      const imgBytes = yield* loadInboundMediaBytes({
        localPath,
        base64,
        url,
        maxBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      });
      if (imgBytes !== null) {
        const ok = yield* storeBytes({
          type: "image",
          name,
          mimeType,
          bytes: imgBytes,
        });
        if (ok) {
          if (kind === "sticker" && caption) {
            notes.push(`[表情包 ${name}：${caption}]`);
          }
          continue;
        }
      }
      notes.push(
        `[${kind === "sticker" ? "表情包" : "图片"} ${name}${caption ? `：${caption}` : "（暂无法读取图片数据）"}]`,
      );
      continue;
    }

    const fileBytes = yield* loadInboundMediaBytes({
      localPath,
      base64,
      url,
      maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    });
    if (fileBytes !== null) {
      const ok = yield* storeBytes({
        type: "file",
        name,
        mimeType,
        bytes: fileBytes,
      });
      if (ok) {
        continue;
      }
    }
    if (caption) {
      notes.push(`[${caption}]`);
    } else {
      notes.push(`[附件 ${name}（超过体积限制或无法下载）]`);
    }
  }

  return { attachments: staged, notes };
});

function formatChannelTaggedMessage(input: {
  readonly text: string;
  readonly source: string;
  readonly senderLabel?: string | undefined;
}): string {
  const cleanText = input.text.trim();
  if (input.source === "desktop" || input.source === "chief_direct") {
    return cleanText;
  }
  const sourceLabel =
    input.source === "qq_private"
      ? "QQ私聊"
      : input.source === "qq_group_owner"
        ? "QQ群聊 · 主人已核验"
        : input.source === "email"
          ? "邮件"
          : input.source === "overnight_factory"
            ? "夜间工场"
            : input.source;
  const sender = input.senderLabel?.trim();
  const tag = sender ? `[${sourceLabel} · ${sender}]` : `[${sourceLabel}]`;
  return `${tag} ${cleanText}`;
}

const ensureChiefWorkspace = Effect.fn("ChiefHttp.ensureChiefWorkspace")(function* (input: {
  readonly secretaryName?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly preferredThreadId?: string | undefined;
  readonly forceNewThread?: boolean | undefined;
  readonly preserveProjectDefaults?: boolean | undefined;
  readonly initialNote?: string | undefined;
  readonly maxConcurrentSubagents?: number | undefined;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const projectService = yield* ProjectService.ProjectService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  const environmentId = yield* environment.getEnvironmentId;
  const workspaceRoot = input.workspaceRoot?.trim() || resolveChiefWorkspaceRoot();
  yield* fileSystem
    .makeDirectory(workspaceRoot, { recursive: true })
    .pipe(Effect.orElseSucceed(() => undefined));

  const providers = yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []));
  const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
  if (input.maxConcurrentSubagents !== undefined && Number.isFinite(input.maxConcurrentSubagents)) {
    const clamped = clampMaxConcurrentSubagents(input.maxConcurrentSubagents);
    if (settings?.chiefMaxConcurrentSubagents !== clamped) {
      yield* serverSettings
        .updateSettings({ chiefMaxConcurrentSubagents: clamped })
        .pipe(Effect.orElseSucceed(() => null));
    }
  }
  const workspaceTitle = formatChiefWorkspaceTitle(input.secretaryName);

  const existingProjectOpt = yield* projectService
    .getByWorkspaceRoot(workspaceRoot)
    .pipe(Effect.orElseSucceed(() => Option.none()));

  const modelSelection = resolveChiefModelSelection({
    requestedProvider: input.provider,
    requestedModel: input.model,
    requestedEffort: input.reasoningEffort,
    providers,
    fallbackSelection:
      Option.getOrUndefined(existingProjectOpt)?.defaultModelSelection ??
      settings?.defaultModelSelection ??
      null,
  });

  let project = Option.getOrUndefined(existingProjectOpt);
  let createdProject = false;
  if (project === undefined) {
    const commandId = CommandId.make(`chief:ensure-project:${yield* random.uuidV4()}`);
    const projectId = ProjectId.make(`chief-ws-${(yield* random.uuidV4()).slice(0, 12)}`);
    const bootstrapped = yield* projectService.bootstrap({
      commandId,
      projectId,
      title: workspaceTitle,
      workspaceRoot,
      defaultModelSelection: modelSelection,
    });
    project = bootstrapped.project;
    createdProject = bootstrapped.created;
  } else if (
    !input.preserveProjectDefaults &&
    (project.title !== workspaceTitle ||
      input.provider !== undefined ||
      input.model !== undefined ||
      input.reasoningEffort !== undefined)
  ) {
    const commandId = CommandId.make(`chief:rename-project:${yield* random.uuidV4()}`);
    project = yield* projectService
      .update({
        commandId,
        projectId: project.id,
        title: workspaceTitle,
        ...(input.provider !== undefined ||
        input.model !== undefined ||
        input.reasoningEffort !== undefined
          ? { defaultModelSelection: modelSelection }
          : {}),
      })
      .pipe(Effect.orElseSucceed(() => project!));
  }

  let threadId: ThreadId | null = null;
  let existingRuntimeMode: RuntimeMode | null = null;
  let existingModelSelection: ModelSelection | null = null;
  let createdThread = false;

  if (!input.forceNewThread) {
    if (input.preferredThreadId) {
      const preferred = yield* threadManagement
        .getThreadShell(ThreadId.make(input.preferredThreadId))
        .pipe(Effect.orElseSucceed(() => null));
      if (
        preferred !== null &&
        preferred.projectId === project.id &&
        preferred.archivedAt === null &&
        preferred.deletedAt === null &&
        preferred.lineage.parentThreadId === null
      ) {
        threadId = preferred.id;
        existingRuntimeMode = preferred.runtimeMode;
        existingModelSelection = preferred.modelSelection;
      }
    }

    if (threadId === null) {
      const existingThreads = yield* threadManagement
        .listProjectThreads({ projectId: project.id, includeSubagents: false })
        .pipe(Effect.orElseSucceed(() => []));
      const activeMain = existingThreads.find((entry) => entry.lineage.parentThreadId === null);
      if (activeMain !== undefined) {
        threadId = activeMain.id;
        const shell = yield* threadManagement
          .getThreadShell(activeMain.id)
          .pipe(Effect.orElseSucceed(() => null));
        existingRuntimeMode = shell?.runtimeMode ?? null;
        existingModelSelection = shell?.modelSelection ?? null;
      }
    }
  }

  if (threadId === null) {
    const newThreadId = ThreadId.make(`chief-main-${(yield* random.uuidV4()).slice(0, 12)}`);
    const commandId = CommandId.make(`chief:create-thread:${yield* random.uuidV4()}`);
    const mainTitle = formatChiefMainThreadTitle(input.secretaryName);
    yield* threadManagement.dispatch({
      type: "thread.create",
      commandId,
      threadId: newThreadId,
      projectId: project.id,
      title: mainTitle,
      titleRenamed: true,
      modelSelection,
      // Chief Dedicated Mode: full-access open (paired with ChiefExtremeRiskGuard for catastrophic actions only)
      // instead of "auto", which downgraded to "approval-required" on Antigravity.
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "server",
    });
    threadId = newThreadId;
    createdThread = true;
  } else if (existingRuntimeMode !== "full-access") {
    // Enforce Chief Dedicated Bounded Full-Access Mode on existing Chief Main Threads.
    yield* threadManagement
      .dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make(`chief:upgrade-runtime-mode:${yield* random.uuidV4()}`),
        threadId,
        runtimeMode: "full-access",
      })
      .pipe(Effect.ignore);
  }

  // Preserve the existing live Chief thread's exact `modelSelection` (including native option IDs
  // like `thought_level` vs `reasoningEffort`) whenever the caller didn't explicitly switch to a
  // different provider/model, avoiding redundant `configureSession` RPCs that bust Prompt Cache
  // when alternating between Desktop and QQ/Email!
  const effectiveModelSelection =
    existingModelSelection !== null &&
    existingModelSelection.instanceId === modelSelection.instanceId &&
    (input.model === undefined ||
      input.model.trim().length === 0 ||
      input.model.trim() === "default" ||
      existingModelSelection.model === modelSelection.model)
      ? existingModelSelection
      : modelSelection;

  return {
    environmentId,
    project,
    threadId,
    modelSelection: effectiveModelSelection,
    createdProject,
    createdThread,
  };
});

const ensureRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/ensure",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const ensured = yield* ensureChiefWorkspace({
      secretaryName: readOptionalString(body, "secretaryName"),
      provider: readOptionalString(body, "provider"),
      model: readOptionalString(body, "model"),
      reasoningEffort: readOptionalString(body, "reasoningEffort"),
      workspaceRoot: readOptionalString(body, "workspaceRoot"),
      preferredThreadId: readOptionalString(body, "preferredThreadId"),
      maxConcurrentSubagents: readOptionalNumber(body, "maxConcurrentSubagents"),
    });
    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        environmentId: ensured.environmentId,
        projectId: ensured.project.id,
        threadId: ensured.threadId,
        workspaceRoot: ensured.project.workspaceRoot,
        title: ensured.project.title,
        providerInstanceId: ensured.modelSelection.instanceId,
        model: ensured.modelSelection.model,
        createdProject: ensured.createdProject,
        createdThread: ensured.createdThread,
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const configureRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/configure",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const projectService = yield* ProjectService.ProjectService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const secretaryName = readOptionalString(body, "secretaryName");
    const provider = readOptionalString(body, "provider");
    const model = readOptionalString(body, "model");
    const hasExplicitEffort = "reasoningEffort" in body;
    const reasoningEffort = hasExplicitEffort
      ? typeof body["reasoningEffort"] === "string"
        ? body["reasoningEffort"].trim()
        : ""
      : undefined;

    const ensured = yield* ensureChiefWorkspace({
      secretaryName,
      provider,
      model,
      reasoningEffort,
      workspaceRoot: readOptionalString(body, "workspaceRoot"),
      preferredThreadId: readOptionalString(body, "preferredThreadId"),
      maxConcurrentSubagents: readOptionalNumber(body, "maxConcurrentSubagents"),
    });

    const nextTitle = formatChiefWorkspaceTitle(secretaryName);
    if (
      ensured.project.title !== nextTitle ||
      provider !== undefined ||
      model !== undefined ||
      hasExplicitEffort
    ) {
      yield* projectService
        .update({
          commandId: CommandId.make(`chief:configure-project:${yield* random.uuidV4()}`),
          projectId: ensured.project.id,
          title: nextTitle,
          defaultModelSelection: ensured.modelSelection,
        })
        .pipe(Effect.ignore);
    }

    if (provider !== undefined || model !== undefined || hasExplicitEffort) {
      yield* threadManagement
        .dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`chief:configure-model:${yield* random.uuidV4()}`),
          threadId: ensured.threadId,
          modelSelection: ensured.modelSelection,
        })
        .pipe(Effect.ignore);
    }

    if (secretaryName !== undefined) {
      yield* threadManagement
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`chief:configure-title:${yield* random.uuidV4()}`),
          threadId: ensured.threadId,
          title: formatChiefMainThreadTitle(secretaryName),
        })
        .pipe(Effect.ignore);
    }

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        environmentId: ensured.environmentId,
        projectId: ensured.project.id,
        threadId: ensured.threadId,
        title: nextTitle,
        providerInstanceId: ensured.modelSelection.instanceId,
        model: ensured.modelSelection.model,
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const dispatchTurnRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/dispatch-turn",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const completionBridge = yield* ChiefCompletionBridge.ChiefCompletionBridge;

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const rawText = readOptionalString(body, "text") ?? "";
    const rawAttachments = Array.isArray(body["attachments"]) ? body["attachments"] : [];
    if (!rawText && rawAttachments.length === 0) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: 'Field "text" or non-empty "attachments" is required.' },
        { status: 400, headers: NO_STORE },
      );
    }

    const source = readOptionalString(body, "source") ?? "qq_private";
    const senderLabel = readOptionalString(body, "senderLabel");
    const correlationId =
      readOptionalString(body, "correlationId") ?? `chief-${yield* random.uuidV4()}`;
    const waitTimeoutMsRaw = readOptionalNumber(body, "waitTimeoutMs");
    const waitTimeoutMs =
      waitTimeoutMsRaw === undefined
        ? DEFAULT_FAST_ACK_WAIT_MS
        : Math.max(0, Math.min(MAX_FAST_ACK_WAIT_MS, Math.floor(waitTimeoutMsRaw)));
    const sendModeRaw = readOptionalString(body, "mode");
    const sendMode: ThreadManagementService.ThreadManagementSendMode =
      sendModeRaw === "queue" || sendModeRaw === "steer" || sendModeRaw === "restart"
        ? sendModeRaw
        : "auto";

    const ensured = yield* ensureChiefWorkspace({
      secretaryName: readOptionalString(body, "secretaryName"),
      provider: readOptionalString(body, "provider"),
      model: readOptionalString(body, "model"),
      reasoningEffort: readOptionalString(body, "reasoningEffort"),
      workspaceRoot: readOptionalString(body, "workspaceRoot"),
      preferredThreadId: readOptionalString(body, "preferredThreadId"),
      maxConcurrentSubagents: readOptionalNumber(body, "maxConcurrentSubagents"),
      preserveProjectDefaults: source === "qq_group_owner",
    });

    const stagedMedia = yield* stageInboundMediaAttachments(rawAttachments);
    const combinedRawText = [
      rawText,
      ...stagedMedia.notes,
      !rawText && stagedMedia.notes.length === 0 && stagedMedia.attachments.length > 0
        ? "收到多媒体附件，请结合附件内容查看并回复。"
        : "",
    ]
      .filter((part) => part.trim().length > 0)
      .join("\n");

    const taggedText = formatChannelTaggedMessage({
      text: combinedRawText,
      source,
      senderLabel,
    });

    const sent = yield* ThreadMessageIntake.sendToThread({
      projectId: ensured.project.id,
      commandId: CommandId.make(`chief:dispatch:${correlationId}`),
      threadId: ensured.threadId,
      messageId: MessageId.make(`chief:msg:${correlationId}`),
      text: taggedText,
      attachments: stagedMedia.attachments,
      modelSelection: ensured.modelSelection,
      mode: sendMode,
      createdBy: "user",
      creationSource: "server",
    });

    const rawReplyTarget = isRecord(body["replyTarget"]) ? body["replyTarget"] : null;
    const replyTarget: ChiefCompletionBridge.ChiefAsyncTurnReplyTarget | null =
      rawReplyTarget !== null
        ? {
            kind:
              rawReplyTarget["kind"] === "qq_group" ||
              rawReplyTarget["kind"] === "email" ||
              rawReplyTarget["kind"] === "overnight_factory" ||
              rawReplyTarget["kind"] === "desktop"
                ? rawReplyTarget["kind"]
                : "qq_private",
            targetId: readOptionalString(rawReplyTarget, "targetId"),
            messageId: readOptionalString(rawReplyTarget, "messageId"),
            senderId: readOptionalString(rawReplyTarget, "senderId"),
            groupName: readOptionalString(rawReplyTarget, "groupName"),
            recipient: readOptionalString(rawReplyTarget, "recipient"),
            subject: readOptionalString(rawReplyTarget, "subject"),
            inReplyTo: readOptionalString(rawReplyTarget, "inReplyTo"),
          }
        : null;

    if (waitTimeoutMs === 0) {
      if (replyTarget !== null) {
        yield* completionBridge.registerAsyncTurn({
          runId: sent.run.id,
          threadId: ensured.threadId,
          correlationId,
          source,
          replyTarget,
        });
      }
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          settled: false,
          fastAck: true,
          environmentId: ensured.environmentId,
          projectId: ensured.project.id,
          threadId: ensured.threadId,
          runId: sent.run.id,
          delivery: sent.delivery,
          correlationId,
          status: sent.run.status,
        },
        { status: 202, headers: NO_STORE },
      );
    }

    // Register the run BEFORE `waitForThread` in sync-wait mode so even if the HTTP client
    // disconnects/aborts mid-wait, `onInterrupt` releases the turn to `ChiefCompletionBridge`
    // and final completion is NEVER silently lost! While `syncWaitActive` is true, any synchronous
    // completion is held from double-sending and claimed cleanly via `consumeAsyncTurn`.
    if (replyTarget !== null) {
      yield* completionBridge.beginSyncWaitTurn({
        runId: sent.run.id,
        threadId: ensured.threadId,
        correlationId,
        source,
        replyTarget,
      });
    }

    const waited = yield* threadManagement
      .waitForThread({
        projectId: ensured.project.id,
        threadId: ensured.threadId,
        runId: sent.run.id,
        timeoutMs: waitTimeoutMs,
      })
      .pipe(
        Effect.orElseSucceed(() => ({
          threadId: ensured.threadId,
          run: sent.run,
          timedOut: true,
        })),
        Effect.onInterrupt(() =>
          replyTarget !== null ? completionBridge.releaseSyncWaitTurn(sent.run.id) : Effect.void,
        ),
      );

    if (waited.timedOut) {
      // Check if the run (or its latest restart continuation) reached a terminal status right at
      // the boundary; if so, claim it synchronously so neither silent drops nor duplicates occur.
      const postTimeoutRecords = yield* threadManagement
        .getThreadRecords(ensured.threadId, ["messages", "runs"])
        .pipe(Effect.orElseSucceed(() => null));
      let postRun = postTimeoutRecords?.runs.find((r) => r.id === sent.run.id);
      if (postRun !== undefined && postTimeoutRecords !== null) {
        for (let hops = 0; hops < postTimeoutRecords.runs.length; hops += 1) {
          const next = postTimeoutRecords.runs.find(
            (candidate) => candidate.restartContinuationOfRunId === postRun!.id,
          );
          if (next === undefined) break;
          postRun = next;
        }
      }
      const effectiveRunId = postRun?.id ?? sent.run.id;
      const isAlreadyTerminal =
        postRun !== undefined &&
        (postRun.status === "completed" ||
          postRun.status === "failed" ||
          postRun.status === "cancelled" ||
          postRun.status === "interrupted");
      if (postRun !== undefined && isAlreadyTerminal && postTimeoutRecords !== null) {
        const claimed = yield* completionBridge.consumeAsyncTurn(effectiveRunId);
        if (effectiveRunId !== sent.run.id) {
          yield* completionBridge.consumeAsyncTurn(sent.run.id);
        }
        if (claimed !== null || replyTarget === null) {
          const replyText = ChiefCompletionBridge.extractLatestAssistantReplyForRun(
            postTimeoutRecords.messages,
            effectiveRunId,
          );
          return HttpServerResponse.jsonUnsafe(
            {
              ok: postRun.status !== "failed",
              settled: true,
              fastAck: false,
              environmentId: ensured.environmentId,
              projectId: ensured.project.id,
              threadId: ensured.threadId,
              runId: effectiveRunId,
              delivery: sent.delivery,
              correlationId,
              status: postRun.status,
              replyText,
              ...(postRun.status === "failed" ? { error: "主秘书回合执行失败。" } : {}),
            },
            { status: 200, headers: NO_STORE },
          );
        }
      }

      if (replyTarget !== null) {
        yield* completionBridge.releaseSyncWaitTurn(sent.run.id);
      }

      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          settled: false,
          fastAck: true,
          environmentId: ensured.environmentId,
          projectId: ensured.project.id,
          threadId: ensured.threadId,
          runId: effectiveRunId,
          delivery: sent.delivery,
          correlationId,
          status: waited.run?.status ?? "running",
        },
        { status: 202, headers: NO_STORE },
      );
    }

    const effectiveRunId = waited.run?.id ?? sent.run.id;
    if (replyTarget !== null) {
      yield* completionBridge.consumeAsyncTurn(effectiveRunId);
      if (effectiveRunId !== sent.run.id) {
        yield* completionBridge.consumeAsyncTurn(sent.run.id);
      }
    }

    const records = yield* threadManagement
      .getThreadRecords(ensured.threadId, ["messages", "runs"])
      .pipe(Effect.orElseSucceed(() => null));
    const replyText =
      records === null
        ? ""
        : ChiefCompletionBridge.extractLatestAssistantReplyForRun(records.messages, effectiveRunId);
    const finalStatus = waited.run?.status ?? "completed";

    return HttpServerResponse.jsonUnsafe(
      {
        ok: finalStatus !== "failed",
        settled: true,
        fastAck: false,
        environmentId: ensured.environmentId,
        projectId: ensured.project.id,
        threadId: ensured.threadId,
        runId: effectiveRunId,
        delivery: sent.delivery,
        correlationId,
        status: finalStatus,
        replyText,
        ...(finalStatus === "failed" ? { error: "主秘书回合执行失败。" } : {}),
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const rotateRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/rotate",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};

    const current = yield* ensureChiefWorkspace({
      secretaryName: readOptionalString(body, "secretaryName"),
      provider: readOptionalString(body, "provider"),
      model: readOptionalString(body, "model"),
      reasoningEffort: readOptionalString(body, "reasoningEffort"),
      workspaceRoot: readOptionalString(body, "workspaceRoot"),
      preferredThreadId: readOptionalString(body, "preferredThreadId"),
      maxConcurrentSubagents: readOptionalNumber(body, "maxConcurrentSubagents"),
    });

    yield* threadManagement
      .dispatch({
        type: "thread.archive",
        commandId: CommandId.make(`chief:rotate-archive:${yield* random.uuidV4()}`),
        threadId: current.threadId,
      })
      .pipe(Effect.ignore);

    const fresh = yield* ensureChiefWorkspace({
      secretaryName: readOptionalString(body, "secretaryName"),
      provider: readOptionalString(body, "provider"),
      model: readOptionalString(body, "model"),
      reasoningEffort: readOptionalString(body, "reasoningEffort"),
      workspaceRoot: current.project.workspaceRoot,
      forceNewThread: true,
    });

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        environmentId: fresh.environmentId,
        projectId: fresh.project.id,
        archivedThreadId: current.threadId,
        threadId: fresh.threadId,
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const statusRoute = HttpRouter.add(
  "GET",
  "/api/internal/chief/status",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationReadScope);
    const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const projectService = yield* ProjectService.ProjectService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const completionBridge = yield* ChiefCompletionBridge.ChiefCompletionBridge;

    const environmentId = yield* environment.getEnvironmentId;
    const workspaceRoot = resolveChiefWorkspaceRoot();
    const projectOpt = yield* projectService
      .getByWorkspaceRoot(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const publicStatuses = yield* completionBridge.listPublicStatuses();

    if (Option.isNone(projectOpt)) {
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          environmentId,
          workspaceRoot,
          projectId: null,
          threadId: null,
          activeRunId: null,
          status: "idle",
          queuedCount: 0,
          mainThreadRunning: false,
          activeSubagents: [],
          publicStatuses,
        },
        { status: 200, headers: NO_STORE },
      );
    }

    const project = projectOpt.value;
    const nowMs = yield* Clock.currentTimeMillis;
    const threads = yield* threadManagement
      .listProjectThreads({ projectId: project.id, includeSubagents: true })
      .pipe(Effect.orElseSucceed(() => []));

    const mainEntry = threads.find((entry) => entry.lineage.parentThreadId === null);

    const allActiveEntries = yield* threadManagement
      .listProjectThreads({ includeSubagents: true })
      .pipe(Effect.orElseSucceed(() => []));
    const managedThreadIds = yield* completionBridge
      .listManagedThreadIds()
      .pipe(Effect.orElseSucceed(() => new Set<ThreadId>()));

    const activeSubagentsRaw = yield* Effect.forEach(allActiveEntries, (entry) =>
      Effect.gen(function* () {
        if (mainEntry !== undefined && entry.id === mainEntry.id) return null;
        const isChildOfChief =
          mainEntry !== undefined && entry.lineage.parentThreadId === mainEntry.id;
        const isChiefProjectSubagent =
          entry.projectId === project.id && entry.lineage.parentThreadId !== null;
        const isRuntimeManaged = managedThreadIds.has(entry.id);
        const shell = yield* threadManagement
          .getThreadShell(entry.id)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell?.archivedAt != null) return null;
        const isPersistedManaged =
          shell?.tags?.includes(CHIEF_MANAGED_THREAD_TAG) === true && shell.createdBy !== "user";
        if (
          !isChildOfChief &&
          !isChiefProjectSubagent &&
          !isRuntimeManaged &&
          !isPersistedManaged
        ) {
          return null;
        }
        const shellRecords = yield* threadManagement
          .getThreadRecords(entry.id, ["runs"])
          .pipe(Effect.orElseSucceed(() => null));
        const latestRun =
          shellRecords?.runs.find(
            (run) =>
              shell?.latestRunId !== null &&
              shell?.latestRunId !== undefined &&
              run.id === shell.latestRunId,
          ) ??
          (shellRecords?.runs ?? []).reduce<
            NonNullable<typeof shellRecords>["runs"][number] | undefined
          >(
            (latest, run) =>
              latest === undefined ||
              DateTime.toEpochMillis(run.requestedAt) > DateTime.toEpochMillis(latest.requestedAt)
                ? run
                : latest,
            undefined,
          );
        let displayTitle = entry.title;
        if (entry.projectId !== project.id) {
          const targetProjectOpt = yield* projectService
            .getById(entry.projectId, { includeDeleted: true })
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(targetProjectOpt) && targetProjectOpt.value.title.trim()) {
            displayTitle = `[${targetProjectOpt.value.title.trim()}] ${entry.title}`;
          }
        }
        return {
          threadId: entry.id,
          projectId: entry.projectId,
          title: displayTitle,
          status: shell?.activityRunStatus ?? shell?.status ?? "idle",
          ...(latestRun ? { latestRunStatus: latestRun.status } : {}),
          provider: shell?.modelSelection.instanceId ?? "antigravity",
          model: shell?.modelSelection.model ?? "default",
          ...(shell?.branch ? { branch: shell.branch } : {}),
          updatedAt: DateTime.toEpochMillis(entry.updatedAt) || nowMs,
        };
      }),
    );
    const activeSubagents = activeSubagentsRaw.filter(
      (item): item is NonNullable<typeof item> => item !== null,
    );

    const mainShell =
      mainEntry !== undefined
        ? yield* threadManagement
            .getThreadShell(mainEntry.id)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
    const mainRecords =
      mainEntry !== undefined
        ? yield* threadManagement
            .getThreadRecords(mainEntry.id, ["runs"])
            .pipe(Effect.orElseSucceed(() => null))
        : null;
    const mainRunStatus = mainShell?.activityRunStatus ?? null;
    const activeRunId = mainShell?.activeRunId ?? null;
    const queuedCount = mainRecords?.runs.filter((run) => run.status === "queued").length ?? 0;
    const mainThreadRunning =
      (activeRunId !== null && activeRunId !== undefined) ||
      mainRunStatus === "preparing" ||
      mainRunStatus === "starting" ||
      mainRunStatus === "running" ||
      mainRunStatus === "waiting";

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        environmentId,
        workspaceRoot: project.workspaceRoot,
        projectId: project.id,
        projectTitle: project.title,
        threadId: mainEntry?.id ?? null,
        activeRunId,
        status: mainRunStatus ?? (mainThreadRunning ? "running" : "idle"),
        queuedCount,
        mainThreadRunning,
        activeSubagents,
        publicStatuses,
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const launchWorktreeTaskRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/launch-worktree-task",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const projectService = yield* ProjectService.ProjectService;
    const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
    const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const vcsDriverOpt = yield* Effect.serviceOption(VcsDriver.VcsDriver);

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const prompt = readOptionalString(body, "prompt");
    if (!prompt) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: 'Field "prompt" is required.' },
        { status: 400, headers: NO_STORE },
      );
    }

    const requestedProjectId = readOptionalString(body, "projectId");
    const requestedWorkspaceRoot = readOptionalString(body, "workspaceRoot");
    const title = readOptionalString(body, "title") ?? "夜间工场任务";
    const baseRef = readOptionalString(body, "baseRef") ?? "HEAD";
    const branch = readOptionalString(body, "branch");
    const parentThreadId = readOptionalString(body, "parentThreadId");

    let targetProject =
      requestedProjectId !== undefined
        ? Option.getOrUndefined(
            yield* projectService
              .getById(ProjectId.make(requestedProjectId))
              .pipe(Effect.orElseSucceed(() => Option.none())),
          )
        : undefined;

    if (targetProject === undefined && requestedWorkspaceRoot !== undefined) {
      targetProject = Option.getOrUndefined(
        yield* projectService
          .getByWorkspaceRoot(requestedWorkspaceRoot)
          .pipe(Effect.orElseSucceed(() => Option.none())),
      );
      if (targetProject === undefined) {
        const bootstrapped = yield* projectService.bootstrap({
          commandId: CommandId.make(`chief:wt-project:${yield* random.uuidV4()}`),
          projectId: ProjectId.make(`proj-${(yield* random.uuidV4()).slice(0, 12)}`),
          title:
            requestedWorkspaceRoot
              .split(/[/\\]+/)
              .filter(Boolean)
              .pop() ?? "Prismux Workspace",
          workspaceRoot: requestedWorkspaceRoot,
        });
        targetProject = bootstrapped.project;
      }
    }

    if (targetProject === undefined) {
      const ensured = yield* ensureChiefWorkspace({});
      targetProject = ensured.project;
    }

    const providers = yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []));
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    const modelSelection = resolveChiefModelSelection({
      requestedProvider: readOptionalString(body, "provider"),
      requestedModel: readOptionalString(body, "model"),
      requestedEffort: readOptionalString(body, "reasoningEffort"),
      providers,
      fallbackSelection:
        targetProject.defaultModelSelection ?? settings?.defaultModelSelection ?? null,
    });

    const isGitRepo =
      !isChiefWorkspacePath(targetProject.workspaceRoot) &&
      Option.isSome(vcsDriverOpt) &&
      (yield* vcsDriverOpt.value
        .isInsideWorkTree(targetProject.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => false)));

    const workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy = isGitRepo
      ? {
          type: "worktree",
          baseRef,
          ...(branch !== undefined ? { branch } : {}),
        }
      : { type: "root" };

    const launched = yield* threadLaunch.launch({
      commandId: CommandId.make(`chief:launch-wt:${yield* random.uuidV4()}`),
      projectId: targetProject.id,
      title,
      titleRenamed: true,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceStrategy,
      initialMessage: {
        messageId: MessageId.make(`chief:wt-msg:${yield* random.uuidV4()}`),
        text: prompt,
        attachments: [],
        ...(parentThreadId !== undefined ? { senderThreadId: ThreadId.make(parentThreadId) } : {}),
      },
      createdBy: "agent",
      creationSource: "server",
    });

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        projectId: targetProject.id,
        workspaceRoot: targetProject.workspaceRoot,
        threadId: launched.threadId,
        worktreeMode: workspaceStrategy.type,
        providerInstanceId: modelSelection.instanceId,
        model: modelSelection.model,
      },
      { status: 201, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const VALID_APPROVAL_DECISIONS = new Set<ProviderApprovalDecision>([
  "accept",
  "acceptForSession",
  "acceptAlways",
  "decline",
  "cancel",
]);

const approvalRespondRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/approval-respond",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const completionBridge = yield* ChiefCompletionBridge.ChiefCompletionBridge;

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const threadId = readOptionalString(body, "threadId");
    const requestId = readOptionalString(body, "requestId");
    const decisionRaw = readOptionalString(body, "decision") as
      | ProviderApprovalDecision
      | undefined;
    const feedback = readOptionalString(body, "feedback");

    if (!threadId || !requestId || !decisionRaw || !VALID_APPROVAL_DECISIONS.has(decisionRaw)) {
      return HttpServerResponse.jsonUnsafe(
        {
          ok: false,
          error: 'Fields "threadId", "requestId", and valid "decision" are required.',
        },
        { status: 400, headers: NO_STORE },
      );
    }

    const trimmedFeedback = feedback?.trim();
    const effectiveFeedback =
      decisionRaw === "decline" && trimmedFeedback ? trimmedFeedback : undefined;

    const dispatchApproval = Effect.fn("dispatchApproval")(function* (includeFeedback: boolean) {
      const commandId = CommandId.make(`chief:approval-respond:${yield* random.uuidV4()}`);
      return yield* threadManagement.dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId: ThreadId.make(threadId),
        requestId: RuntimeRequestId.make(requestId),
        decision: decisionRaw,
        ...(includeFeedback && effectiveFeedback !== undefined
          ? { feedback: effectiveFeedback }
          : {}),
      });
    });

    if (effectiveFeedback !== undefined) {
      yield* dispatchApproval(true).pipe(
        Effect.catch((error) => {
          const msg = formatChiefError(error);
          if (msg.includes("Feedback requires a live approval")) {
            return dispatchApproval(false);
          }
          return Effect.fail(error);
        }),
      );
    } else {
      yield* dispatchApproval(false);
    }

    // If the owner approved via QQ DM for a run that didn't yet carry an async QQ reply target
    // (e.g. initiated on Desktop or recovered after restart), bind QQ DM delivery so the owner
    // receives the post-approval completion seamlessly on QQ as well.
    const approvalThreadId = ThreadId.make(threadId);
    const postApprovalRecords = yield* threadManagement
      .getThreadRecords(approvalThreadId, ["runs"])
      .pipe(Effect.orElseSucceed(() => null));
    const activeApprovalRun = postApprovalRecords?.runs
      .toSorted((a, b) => b.ordinal - a.ordinal)
      .find(
        (r) =>
          r.status === "running" ||
          r.status === "waiting" ||
          r.status === "starting" ||
          r.status === "preparing",
      );
    if (activeApprovalRun !== undefined) {
      yield* completionBridge.ensureRunReplyTarget({
        runId: activeApprovalRun.id,
        threadId: approvalThreadId,
        correlationId: `chief:approval-followup:${requestId}`,
        source: "qq_private",
        replyTarget: { kind: "qq_private" },
      });
    }

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        threadId,
        requestId,
        decision: decisionRaw,
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const userInputRespondRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/user-input-respond",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const threadId = readOptionalString(body, "threadId");
    const requestId = readOptionalString(body, "requestId");
    const dismiss = body["dismiss"] === true;
    const rawAnswers = isRecord(body["answers"])
      ? (body["answers"] as ProviderUserInputAnswers)
      : undefined;

    if (!threadId || !requestId || (!dismiss && rawAnswers === undefined)) {
      return HttpServerResponse.jsonUnsafe(
        {
          ok: false,
          error:
            'Fields "threadId", "requestId", and either "answers" or "dismiss: true" are required.',
        },
        { status: 400, headers: NO_STORE },
      );
    }

    if (dismiss) {
      const dismissUuid = yield* random.uuidV4();
      const cancelUuid = yield* random.uuidV4();
      const dismissed = yield* threadManagement
        .dispatch({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(`chief:user-input-dismiss:${dismissUuid}`),
          threadId: ThreadId.make(threadId),
          requestId: RuntimeRequestId.make(requestId),
        })
        .pipe(
          Effect.as(true),
          Effect.catch(() =>
            threadManagement
              .dispatch({
                type: "runtime-request.respond",
                commandId: CommandId.make(`chief:user-input-cancel:${cancelUuid}`),
                threadId: ThreadId.make(threadId),
                requestId: RuntimeRequestId.make(requestId),
                decision: "cancel",
              })
              .pipe(Effect.as(true)),
          ),
        );
      return HttpServerResponse.jsonUnsafe(
        {
          ok: dismissed,
          threadId,
          requestId,
          dismissed: true,
        },
        { status: 200, headers: NO_STORE },
      );
    }

    yield* threadManagement.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make(`chief:user-input-respond:${yield* random.uuidV4()}`),
      threadId: ThreadId.make(threadId),
      requestId: RuntimeRequestId.make(requestId),
      answers: rawAnswers,
    });

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        threadId,
        requestId,
        dismissed: false,
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const deleteThreadRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/delete-thread",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const completionBridge = yield* ChiefCompletionBridge.ChiefCompletionBridge;

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const threadId = readOptionalString(body, "threadId");
    if (!threadId) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: 'Field "threadId" is required.' },
        { status: 400, headers: NO_STORE },
      );
    }

    const targetThreadId = ThreadId.make(threadId);
    yield* threadManagement
      .dispatch({
        type: "thread.delete",
        commandId: CommandId.make(`chief:delete-thread:${yield* random.uuidV4()}`),
        threadId: targetThreadId,
      })
      .pipe(Effect.ignore);
    yield* completionBridge.unregisterManagedThread(targetThreadId).pipe(Effect.ignore);

    return HttpServerResponse.jsonUnsafe(
      { ok: true, threadId },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const deleteSubagentRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/delete-subagent",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const projectService = yield* ProjectService.ProjectService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const completionBridge = yield* ChiefCompletionBridge.ChiefCompletionBridge;

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const rawThreadId = readOptionalString(body, "threadId");
    if (!rawThreadId) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: 'Field "threadId" is required.' },
        { status: 400, headers: NO_STORE },
      );
    }
    const targetThreadId = ThreadId.make(rawThreadId);

    const workspaceRoot = resolveChiefWorkspaceRoot();
    const projectOpt = yield* projectService
      .getByWorkspaceRoot(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const chiefProjectId = Option.isSome(projectOpt) ? projectOpt.value.id : null;
    const chiefThreads =
      chiefProjectId !== null
        ? yield* threadManagement
            .listProjectThreads({ projectId: chiefProjectId, includeSubagents: true })
            .pipe(Effect.orElseSucceed(() => []))
        : [];
    const mainEntry = chiefThreads.find((entry) => entry.lineage.parentThreadId === null);

    if (mainEntry !== undefined && mainEntry.id === targetThreadId) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "主秘书持久主会话不可作为子代理删除。" },
        { status: 400, headers: NO_STORE },
      );
    }

    const shell = yield* threadManagement
      .getThreadShell(targetThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt !== null) {
      yield* completionBridge.unregisterManagedThread(targetThreadId).pipe(Effect.ignore);
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          threadId: rawThreadId,
          deleted: true,
          alreadyDeleted: true,
          deletedThreadIds: [],
        },
        { status: 200, headers: NO_STORE },
      );
    }

    const managedThreadIds = yield* completionBridge
      .listManagedThreadIds()
      .pipe(Effect.orElseSucceed(() => new Set<ThreadId>()));
    const isChildOfChief = mainEntry !== undefined && shell.lineage.parentThreadId === mainEntry.id;
    const isChiefProjectSubagent =
      chiefProjectId !== null &&
      shell.projectId === chiefProjectId &&
      shell.lineage.parentThreadId !== null;
    const isRuntimeManaged = managedThreadIds.has(targetThreadId);
    const isPersistedManaged =
      shell.tags?.includes(CHIEF_MANAGED_THREAD_TAG) === true && shell.createdBy !== "user";

    if (!isChildOfChief && !isChiefProjectSubagent && !isRuntimeManaged && !isPersistedManaged) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "目标会话不属于主秘书子代理，拒绝删除。" },
        { status: 403, headers: NO_STORE },
      );
    }

    // Collect descendant subagent threads (children first) so deleting a delegated worker
    // never leaves orphaned nested subagents behind.
    const allActiveEntries = yield* threadManagement
      .listProjectThreads({ includeSubagents: true })
      .pipe(Effect.orElseSucceed(() => []));
    const childrenByParent = new Map<ThreadId, Array<(typeof allActiveEntries)[number]>>();
    for (const entry of allActiveEntries) {
      const parentId = entry.lineage.parentThreadId;
      if (parentId === null) continue;
      const bucket = childrenByParent.get(parentId);
      if (bucket) {
        bucket.push(entry);
      } else {
        childrenByParent.set(parentId, [entry]);
      }
    }

    const bfsOrder: Array<{ readonly id: ThreadId; readonly projectId: ProjectId }> = [
      { id: targetThreadId, projectId: shell.projectId },
    ];
    const visited = new Set<ThreadId>([targetThreadId]);
    for (let index = 0; index < bfsOrder.length; index += 1) {
      const current = bfsOrder[index]!;
      for (const child of childrenByParent.get(current.id) ?? []) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        bfsOrder.push({ id: child.id, projectId: child.projectId });
      }
    }

    const deletedThreadIds: Array<string> = [];
    for (const item of bfsOrder.toReversed()) {
      yield* threadManagement
        .interruptThread({
          projectId: item.projectId,
          commandId: CommandId.make(`chief:delete-subagent-interrupt:${yield* random.uuidV4()}`),
          threadId: item.id,
          reason: "主人手动删除主秘书子代理。",
        })
        .pipe(Effect.ignore);

      const records = yield* threadManagement
        .getThreadRecords(item.id, ["runs"])
        .pipe(Effect.orElseSucceed(() => null));
      for (const queued of records?.runs.filter((run) => run.status === "queued") ?? []) {
        yield* threadManagement
          .dispatch({
            type: "queued-run.cancel",
            commandId: CommandId.make(`chief:delete-subagent-cancel:${yield* random.uuidV4()}`),
            threadId: item.id,
            runId: queued.id,
          })
          .pipe(Effect.ignore);
      }

      yield* threadManagement
        .dispatch({
          type: "thread.delete",
          commandId: CommandId.make(`chief:delete-subagent:${yield* random.uuidV4()}`),
          threadId: item.id,
        })
        .pipe(Effect.ignore);
      yield* completionBridge.unregisterManagedThread(item.id).pipe(Effect.ignore);
      deletedThreadIds.push(item.id);
    }

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        threadId: rawThreadId,
        deleted: true,
        alreadyDeleted: false,
        deletedThreadIds,
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const interruptRoute = HttpRouter.add(
  "POST",
  "/api/internal/chief/interrupt",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const random = yield* SecureRandom.SecureRandom;
    const projectService = yield* ProjectService.ProjectService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;

    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
    const body = isRecord(rawBody) ? rawBody : {};
    const requestedThreadId = readOptionalString(body, "threadId");
    const requestedRunId = readOptionalString(body, "runId");
    const reason = readOptionalString(body, "reason") ?? "主人发送打断指令，中止当前主秘书执行。";
    const clearQueued = body["clearQueued"] !== false;

    const workspaceRoot = readOptionalString(body, "workspaceRoot") ?? resolveChiefWorkspaceRoot();
    const projectOpt = yield* projectService
      .getByWorkspaceRoot(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => Option.none()));

    let targetProjectId: ProjectId | null = Option.isSome(projectOpt) ? projectOpt.value.id : null;
    let targetThreadId: ThreadId | null = requestedThreadId
      ? ThreadId.make(requestedThreadId)
      : null;

    if (targetThreadId !== null) {
      const shell = yield* threadManagement
        .getThreadShell(targetThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell !== null) {
        targetProjectId = shell.projectId;
      }
    } else if (targetProjectId !== null) {
      const threads = yield* threadManagement
        .listProjectThreads({ projectId: targetProjectId, includeSubagents: false })
        .pipe(Effect.orElseSucceed(() => []));
      const mainEntry = threads.find((entry) => entry.lineage.parentThreadId === null);
      if (mainEntry !== undefined) {
        targetThreadId = mainEntry.id;
      }
    }

    if (targetProjectId === null || targetThreadId === null) {
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          interrupted: false,
          status: "no_active_thread",
          threadId: null,
          runId: null,
          cancelledQueuedCount: 0,
        },
        { status: 200, headers: NO_STORE },
      );
    }

    const interruptResult = yield* threadManagement
      .interruptThread({
        projectId: targetProjectId,
        commandId: CommandId.make(`chief:interrupt:${yield* random.uuidV4()}`),
        threadId: targetThreadId,
        ...(requestedRunId ? { runId: RunId.make(requestedRunId) } : {}),
        reason,
      })
      .pipe(Effect.orElseSucceed(() => ({ type: "no_active_run" as const })));

    let cancelledQueuedCount = 0;
    if (clearQueued) {
      const records = yield* threadManagement
        .getThreadRecords(targetThreadId, ["runs"])
        .pipe(Effect.orElseSucceed(() => null));
      const queuedRuns = records?.runs.filter((run) => run.status === "queued") ?? [];
      for (const queued of queuedRuns) {
        const cancelled = yield* threadManagement
          .dispatch({
            type: "queued-run.cancel",
            commandId: CommandId.make(`chief:cancel-queued:${yield* random.uuidV4()}`),
            threadId: targetThreadId,
            runId: queued.id,
          })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        if (cancelled) {
          cancelledQueuedCount += 1;
        }
      }
    }

    const interrupted = interruptResult.type === "interrupt_requested";
    const interruptedRunId =
      interruptResult.type === "interrupt_requested" || interruptResult.type === "already_terminal"
        ? interruptResult.run.id
        : null;

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        interrupted,
        status: interruptResult.type,
        threadId: targetThreadId,
        runId: interruptedRunId,
        cancelledQueuedCount,
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            interrupted: false,
            error: formatChiefError(error),
          },
          { status: 500, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

export const layer = Layer.mergeAll(
  ensureRoute,
  configureRoute,
  dispatchTurnRoute,
  rotateRoute,
  statusRoute,
  interruptRoute,
  launchWorktreeTaskRoute,
  approvalRespondRoute,
  userInputRespondRoute,
  deleteThreadRoute,
  deleteSubagentRoute,
);
