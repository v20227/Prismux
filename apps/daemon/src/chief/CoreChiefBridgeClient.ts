import type {
  ChiefActiveSubagentSummary,
  ChiefPublicTaskStatusEntry,
  InboundMediaAttachment,
} from "@prismux/protocol";

export interface CoreChiefBridgeClientOptions {
  readonly coreHttpUrl?: string | undefined;
  readonly coreUrl?: string | undefined;
  readonly coreToken?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface CoreChiefEnsureRequest {
  readonly secretaryName?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly preferredThreadId?: string | undefined;
  readonly maxConcurrentSubagents?: number | undefined;
}

export interface CoreChiefEnsureResponse {
  readonly ok: boolean;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly threadId?: string;
  readonly workspaceRoot?: string;
  readonly title?: string;
  readonly providerInstanceId?: string;
  readonly model?: string;
  readonly createdProject?: boolean;
  readonly createdThread?: boolean;
  readonly error?: string;
}

export interface CoreChiefDispatchTurnRequest {
  readonly text: string;
  readonly attachments?: ReadonlyArray<InboundMediaAttachment> | undefined;
  readonly source:
    | "qq_private"
    | "qq_group_owner"
    | "email"
    | "overnight_factory"
    | "desktop"
    | "generic";
  readonly correlationId: string;
  readonly senderLabel?: string | undefined;
  readonly waitTimeoutMs?: number | undefined;
  readonly mode?: "auto" | "queue" | "steer" | "restart" | undefined;
  readonly preferredThreadId?: string | undefined;
  readonly secretaryName?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly replyTarget?: {
    readonly kind: "qq_private" | "qq_group" | "email" | "overnight_factory" | "desktop";
    readonly targetId?: string | undefined;
    readonly messageId?: string | undefined;
    readonly senderId?: string | undefined;
    readonly groupName?: string | undefined;
    readonly recipient?: string | undefined;
    readonly subject?: string | undefined;
    readonly inReplyTo?: string | undefined;
  };
}

export interface CoreChiefDispatchTurnResponse {
  readonly ok: boolean;
  readonly settled: boolean;
  readonly fastAck: boolean;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly threadId?: string;
  readonly runId?: string;
  readonly delivery?: string;
  readonly correlationId?: string;
  readonly status?: string;
  readonly replyText?: string;
  readonly error?: string;
}

export interface CoreChiefInterruptRequest {
  readonly threadId?: string | undefined;
  readonly runId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly reason?: string | undefined;
  readonly clearQueued?: boolean | undefined;
}

export interface CoreChiefInterruptResponse {
  readonly ok: boolean;
  readonly interrupted: boolean;
  readonly status?: string;
  readonly threadId?: string | null;
  readonly runId?: string | null;
  readonly cancelledQueuedCount?: number;
  readonly error?: string;
}

export interface CoreChiefRotateResponse {
  readonly ok: boolean;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly archivedThreadId?: string;
  readonly threadId?: string;
  readonly error?: string;
}

export interface CoreChiefStatusResponse {
  readonly ok: boolean;
  readonly environmentId?: string;
  readonly workspaceRoot?: string;
  readonly projectId?: string | null;
  readonly projectTitle?: string;
  readonly threadId?: string | null;
  readonly activeRunId?: string | null;
  readonly status?: string;
  readonly queuedCount?: number;
  readonly mainThreadRunning: boolean;
  readonly activeSubagents: ChiefActiveSubagentSummary[];
  readonly publicStatuses: ChiefPublicTaskStatusEntry[];
  readonly error?: string;
}

export interface CoreChiefLaunchWorktreeTaskRequest {
  readonly workspaceRoot?: string | undefined;
  readonly projectId?: string | undefined;
  readonly title: string;
  readonly prompt: string;
  readonly baseRef?: string | undefined;
  readonly branch?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly parentThreadId?: string | undefined;
}

export interface CoreChiefLaunchWorktreeTaskResponse {
  readonly ok: boolean;
  readonly projectId?: string;
  readonly workspaceRoot?: string;
  readonly threadId?: string;
  readonly worktreeMode?: "worktree" | "root";
  readonly providerInstanceId?: string;
  readonly model?: string;
  readonly error?: string;
}

export interface CoreChiefApprovalRespondRequest {
  readonly threadId: string;
  readonly requestId: string;
  readonly decision: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
  readonly feedback?: string | undefined;
}

export interface CoreChiefApprovalRespondResponse {
  readonly ok: boolean;
  readonly threadId?: string;
  readonly requestId?: string;
  readonly decision?: string;
  readonly error?: string;
}

export interface CoreChiefUserInputRespondRequest {
  readonly threadId: string;
  readonly requestId: string;
  readonly answers?: Record<string, string | readonly string[]>;
  readonly dismiss?: boolean;
}

export interface CoreChiefUserInputRespondResponse {
  readonly ok: boolean;
  readonly threadId?: string;
  readonly requestId?: string;
  readonly dismissed?: boolean;
  readonly error?: string;
}

export interface CoreChiefDeleteSubagentResponse {
  readonly ok: boolean;
  readonly status?: number;
  readonly threadId?: string;
  readonly deleted?: boolean;
  readonly alreadyDeleted?: boolean;
  readonly deletedThreadIds?: readonly string[];
  readonly error?: string;
}

/**
 * Derives a loopback HTTP base URL from either an explicit HTTP health/base URL or a WS URL.
 */
export function deriveLoopbackCoreHttpUrl(
  coreHttpUrl?: string | null,
  coreUrl?: string | null,
): string | null {
  const candidates = [coreHttpUrl, coreUrl];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed = new URL(trimmed);
      const protocol =
        parsed.protocol === "ws:"
          ? "http:"
          : parsed.protocol === "wss:"
            ? "https:"
            : parsed.protocol;
      if (protocol !== "http:" && protocol !== "https:") {
        continue;
      }
      const host = parsed.hostname.toLowerCase();
      if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
        continue;
      }
      const portPart = parsed.port ? `:${parsed.port}` : "";
      const hostOut = host === "::1" || host === "[::1]" ? "[::1]" : host;
      return `${protocol}//${hostOut}${portPart}`;
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * Authenticated loopback HTTP client from Prismux Daemon to `apps/server`
 * `/api/internal/chief/*` routes (replaces legacy JSON-RPC `chief.ensureThread`
 * and eliminates frontend simulated-input composer hijacking).
 */
export class CoreChiefBridgeClient {
  private readonly baseUrl: string | null;
  private token: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: CoreChiefBridgeClientOptions) {
    this.baseUrl = deriveLoopbackCoreHttpUrl(options.coreHttpUrl, options.coreUrl);
    this.token = typeof options.coreToken === "string" ? options.coreToken.trim() : "";
    this.fetchFn = options.fetchImpl ?? globalThis.fetch;
  }

  setToken(token: string): void {
    this.token = token.trim();
  }

  isConfigured(): boolean {
    return this.baseUrl !== null && this.token.length > 0;
  }

  getBaseUrl(): string | null {
    return this.baseUrl;
  }

  async ensure(request: CoreChiefEnsureRequest): Promise<CoreChiefEnsureResponse> {
    const res = await this.requestJson("POST", "/api/internal/chief/ensure", request, 15_000);
    if (!res.ok) {
      return { ok: false, error: res.error ?? `HTTP ${res.status || "unreachable"}` };
    }
    return res.data as CoreChiefEnsureResponse;
  }

  async configure(request: CoreChiefEnsureRequest): Promise<CoreChiefEnsureResponse> {
    const res = await this.requestJson("POST", "/api/internal/chief/configure", request, 15_000);
    if (!res.ok) {
      return { ok: false, error: res.error ?? `HTTP ${res.status || "unreachable"}` };
    }
    return res.data as CoreChiefEnsureResponse;
  }

  async dispatchTurn(
    request: CoreChiefDispatchTurnRequest,
  ): Promise<CoreChiefDispatchTurnResponse> {
    const timeoutMs = Math.max(15_000, (request.waitTimeoutMs ?? 12_000) + 8_000);
    const res = await this.requestJson(
      "POST",
      "/api/internal/chief/dispatch-turn",
      request,
      timeoutMs,
    );
    if (!res.ok && res.status !== 202) {
      return {
        ok: false,
        settled: false,
        fastAck: false,
        error: res.error ?? `HTTP ${res.status || "unreachable"}`,
      };
    }
    const data = (res.data ?? {}) as Partial<CoreChiefDispatchTurnResponse>;
    return {
      ok: data.ok !== false,
      settled: data.settled === true,
      fastAck: data.fastAck === true || data.settled !== true,
      ...(data.environmentId !== undefined ? { environmentId: data.environmentId } : {}),
      ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
      ...(data.threadId !== undefined ? { threadId: data.threadId } : {}),
      ...(data.runId !== undefined ? { runId: data.runId } : {}),
      ...(data.delivery !== undefined ? { delivery: data.delivery } : {}),
      ...(data.correlationId !== undefined ? { correlationId: data.correlationId } : {}),
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.replyText !== undefined ? { replyText: data.replyText } : {}),
      ...(data.error !== undefined ? { error: data.error } : {}),
    };
  }

  async rotate(request: CoreChiefEnsureRequest): Promise<CoreChiefRotateResponse> {
    const res = await this.requestJson("POST", "/api/internal/chief/rotate", request, 15_000);
    if (!res.ok) {
      return { ok: false, error: res.error ?? `HTTP ${res.status || "unreachable"}` };
    }
    return res.data as CoreChiefRotateResponse;
  }

  async getStatus(): Promise<CoreChiefStatusResponse> {
    const res = await this.requestJson("GET", "/api/internal/chief/status", undefined, 8_000);
    if (!res.ok) {
      return {
        ok: false,
        mainThreadRunning: false,
        activeSubagents: [],
        publicStatuses: [],
        error: res.error ?? `HTTP ${res.status || "unreachable"}`,
      };
    }
    const data = (res.data ?? {}) as Partial<CoreChiefStatusResponse>;
    return {
      ok: data.ok !== false,
      ...(data.environmentId !== undefined ? { environmentId: data.environmentId } : {}),
      ...(data.workspaceRoot !== undefined ? { workspaceRoot: data.workspaceRoot } : {}),
      ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
      ...(data.projectTitle !== undefined ? { projectTitle: data.projectTitle } : {}),
      ...(data.threadId !== undefined ? { threadId: data.threadId } : {}),
      ...(data.activeRunId !== undefined ? { activeRunId: data.activeRunId } : {}),
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(typeof data.queuedCount === "number" ? { queuedCount: data.queuedCount } : {}),
      mainThreadRunning: data.mainThreadRunning === true,
      activeSubagents: Array.isArray(data.activeSubagents) ? data.activeSubagents : [],
      publicStatuses: Array.isArray(data.publicStatuses) ? data.publicStatuses : [],
    };
  }

  async getChiefStatus(): Promise<CoreChiefStatusResponse> {
    return this.getStatus();
  }

  async interruptChief(
    request: CoreChiefInterruptRequest = {},
  ): Promise<CoreChiefInterruptResponse> {
    const res = await this.requestJson("POST", "/api/internal/chief/interrupt", request, 10_000);
    if (!res.ok) {
      return {
        ok: false,
        interrupted: false,
        error: res.error ?? `HTTP ${res.status || "unreachable"}`,
      };
    }
    const data = (res.data ?? {}) as Partial<CoreChiefInterruptResponse>;
    return {
      ok: data.ok !== false,
      interrupted: data.interrupted === true,
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.threadId !== undefined ? { threadId: data.threadId } : {}),
      ...(data.runId !== undefined ? { runId: data.runId } : {}),
      ...(typeof data.cancelledQueuedCount === "number"
        ? { cancelledQueuedCount: data.cancelledQueuedCount }
        : {}),
      ...(data.error !== undefined ? { error: data.error } : {}),
    };
  }

  async launchWorktreeTask(
    request: CoreChiefLaunchWorktreeTaskRequest,
  ): Promise<CoreChiefLaunchWorktreeTaskResponse> {
    const res = await this.requestJson(
      "POST",
      "/api/internal/chief/launch-worktree-task",
      request,
      20_000,
    );
    if (!res.ok) {
      return { ok: false, error: res.error ?? `HTTP ${res.status || "unreachable"}` };
    }
    return res.data as CoreChiefLaunchWorktreeTaskResponse;
  }

  async respondChiefApproval(
    request: CoreChiefApprovalRespondRequest,
  ): Promise<CoreChiefApprovalRespondResponse> {
    const res = await this.requestJson(
      "POST",
      "/api/internal/chief/approval-respond",
      request,
      15_000,
    );
    if (!res.ok) {
      return { ok: false, error: res.error ?? `HTTP ${res.status || "unreachable"}` };
    }
    const data = (res.data ?? {}) as Partial<CoreChiefApprovalRespondResponse>;
    return {
      ok: data.ok !== false,
      ...(data.threadId !== undefined ? { threadId: data.threadId } : {}),
      ...(data.requestId !== undefined ? { requestId: data.requestId } : {}),
      ...(data.decision !== undefined ? { decision: data.decision } : {}),
      ...(data.error !== undefined ? { error: data.error } : {}),
    };
  }

  async respondUserInput(
    request: CoreChiefUserInputRespondRequest,
  ): Promise<CoreChiefUserInputRespondResponse> {
    const res = await this.requestJson(
      "POST",
      "/api/internal/chief/user-input-respond",
      request,
      15_000,
    );
    if (!res.ok) {
      return { ok: false, error: res.error ?? `HTTP ${res.status || "unreachable"}` };
    }
    const data = (res.data ?? {}) as Partial<CoreChiefUserInputRespondResponse>;
    return {
      ok: data.ok !== false,
      ...(data.threadId !== undefined ? { threadId: data.threadId } : {}),
      ...(data.requestId !== undefined ? { requestId: data.requestId } : {}),
      ...(data.dismissed !== undefined ? { dismissed: data.dismissed } : {}),
      ...(data.error !== undefined ? { error: data.error } : {}),
    };
  }

  async deleteThread(threadId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const trimmed = threadId.trim();
    if (!trimmed) {
      return { ok: false, error: "threadId is required." };
    }
    const res = await this.requestJson(
      "POST",
      "/api/internal/chief/delete-thread",
      { threadId: trimmed },
      10_000,
    );
    if (!res.ok) {
      return { ok: false, error: res.error ?? `HTTP ${res.status || "unreachable"}` };
    }
    return { ok: true };
  }

  async deleteSubagent(threadId: string): Promise<CoreChiefDeleteSubagentResponse> {
    const trimmed = threadId.trim();
    if (!trimmed) {
      return { ok: false, status: 400, error: "threadId is required." };
    }
    const res = await this.requestJson(
      "POST",
      "/api/internal/chief/delete-subagent",
      { threadId: trimmed },
      15_000,
    );
    const data = (res.data ?? {}) as Partial<CoreChiefDeleteSubagentResponse>;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status || 502,
        error: data.error ?? res.error ?? `HTTP ${res.status || "unreachable"}`,
      };
    }
    return {
      ok: data.ok !== false,
      status: res.status || 200,
      threadId: data.threadId ?? trimmed,
      deleted: data.deleted !== false,
      alreadyDeleted: data.alreadyDeleted === true,
      ...(Array.isArray(data.deletedThreadIds) ? { deletedThreadIds: data.deletedThreadIds } : {}),
      ...(data.error !== undefined ? { error: data.error } : {}),
    };
  }

  private async requestJson(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    timeoutMs: number,
  ): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly data: unknown;
    readonly error?: string;
  }> {
    if (!this.isConfigured() || this.baseUrl === null) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: "Core server HTTP bridge is not configured.",
      };
    }
    try {
      const headers: Record<string, string> = {
        Accept: "application/json",
        Authorization: `Bearer ${this.token}`,
      };
      let serialized: string | undefined;
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        serialized = JSON.stringify(body);
      }
      const response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(serialized !== undefined ? { body: serialized } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      let parsed: unknown = null;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      const errorMsg =
        !response.ok && typeof parsed === "object" && parsed !== null && "error" in parsed
          ? String((parsed as { error: unknown }).error)
          : !response.ok
            ? `Core server returned HTTP ${response.status}.`
            : undefined;
      return {
        ok: response.ok,
        status: response.status,
        data: parsed,
        ...(errorMsg !== undefined ? { error: errorMsg } : {}),
      };
    } catch (error: unknown) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
