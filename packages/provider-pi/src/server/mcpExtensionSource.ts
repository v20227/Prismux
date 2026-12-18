// No T3 imports inside the string; resolve Pi and typebox from the user's Pi install.
import { PRISMUX_ORCHESTRATION_INSTRUCTIONS } from "@prismux/provider-core/server/orchestrationInstructions";
import { PRISMUX_STRUCTURED_PLAN_INSTRUCTIONS } from "@prismux/provider-core/server/proposedPlanExtraction";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@prismux/provider-core/server/runtimeInstructions";

export const PI_PRISMUX_MCP_EXTENSION_FILENAME = "pi-prismux-mcp-extension.ts";

export const PRISMUX_MCP_URL_ENV = "PRISMUX_MCP_URL";
export const PRISMUX_MCP_BEARER_ENV = "PRISMUX_MCP_BEARER_TOKEN";
export const PRISMUX_PI_RUNTIME_MODE_ENV = "PRISMUX_PI_RUNTIME_MODE";
export const PRISMUX_PI_MCP_EXTENSION_PATH_ENV = "PRISMUX_PI_MCP_EXTENSION_PATH";
export const PI_PRISMUX_SERVICE_TIER_COMMAND = "prismux-service-tier";
export const PI_PRISMUX_INTERACTION_MODE_COMMAND = "prismux-interaction-mode";

// These tools trigger file-change approvals, bypassed by Auto-accept edits.
export const PI_FILE_CHANGE_TOOLS = ["edit", "write"] as const;

export const PI_PRISMUX_MCP_EXTENSION_SOURCE = `\
import { stripFrontmatter, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { Type } from "typebox";

const URL_ENV = ${JSON.stringify(PRISMUX_MCP_URL_ENV)};
const TOKEN_ENV = ${JSON.stringify(PRISMUX_MCP_BEARER_ENV)};
const RUNTIME_MODE_ENV = ${JSON.stringify(PRISMUX_PI_RUNTIME_MODE_ENV)};
const EXTENSION_PATH_ENV = ${JSON.stringify(PRISMUX_PI_MCP_EXTENSION_PATH_ENV)};
const ORCHESTRATION_INSTRUCTIONS = ${JSON.stringify(PRISMUX_ORCHESTRATION_INSTRUCTIONS.trim())};
const PLAN_MODE_INSTRUCTIONS = ${JSON.stringify(PRISMUX_STRUCTURED_PLAN_INSTRUCTIONS.trim())};
const PULL_REQUEST_LINKING_INSTRUCTIONS = ${JSON.stringify(PULL_REQUEST_LINKING_INSTRUCTIONS)};
const SERVICE_TIER_COMMAND = ${JSON.stringify(PI_PRISMUX_SERVICE_TIER_COMMAND)};
const INTERACTION_MODE_COMMAND = ${JSON.stringify(PI_PRISMUX_INTERACTION_MODE_COMMAND)};
const PROTOCOL = "2025-06-18";
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const FILE_CHANGE_TOOLS = new Set(${JSON.stringify(PI_FILE_CHANGE_TOOLS)});
// Latency protection: stateless provider APIs (e.g. Google Interactions / Anthropic / OpenAI)
// re-upload every inline image in conversation history on every LLM step. Prune ancient images
// beyond a recent window once cumulative image base64 exceeds ~1.2 MB raw, and downscale huge
// newly attached or tool-returned screenshots so first-token latency stays fast without mutating
// persisted session JSONL files.
const HISTORY_IMAGE_PRUNE_THRESHOLD_CHARS = 1_600_000;
const KEEP_RECENT_IMAGE_USER_TURNS = 2;
const MAX_RECENT_IMAGE_BASE64_CHARS = 2_400_000;
const AUTO_RESIZE_IMAGE_TRIGGER_CHARS = 550_000;
const AUTO_RESIZE_IMAGE_OPTIONS = {
  maxWidth: 1568,
  maxHeight: 1568,
  maxBytes: 400_000,
  jpegQuality: 80,
};
const PRUNED_IMAGE_PLACEHOLDER =
  "[Earlier image omitted from replay to keep response latency low; inspect the referenced file path again if visual details are still needed.]";

type PiImageResizer = (
  inputBytes: Uint8Array,
  mimeType: string,
  options?: {
    readonly maxWidth?: number;
    readonly maxHeight?: number;
    readonly maxBytes?: number;
    readonly jpegQuality?: number;
  },
) => Promise<{ readonly data: string; readonly mimeType: string; readonly wasResized?: boolean } | null>;

let cachedImageResizerPromise: Promise<PiImageResizer | null> | undefined;

function resolvePiImageResizer(): Promise<PiImageResizer | null> {
  const override = (globalThis as { __prismuxPiResizeImage?: unknown }).__prismuxPiResizeImage;
  if (typeof override === "function") {
    return Promise.resolve(override as PiImageResizer);
  }
  if (cachedImageResizerPromise === undefined) {
    cachedImageResizerPromise = import("@earendil-works/pi-coding-agent")
      .then((mod) => {
        const fn = (mod as { resizeImage?: unknown } | undefined)?.resizeImage;
        return typeof fn === "function" ? (fn as PiImageResizer) : null;
      })
      .catch(() => null);
  }
  return cachedImageResizerPromise;
}

function isOversizedImageBlock(block: unknown): block is {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
  readonly [key: string]: unknown;
} {
  if (typeof block !== "object" || block === null) return false;
  const rec = block as Record<string, unknown>;
  return (
    rec.type === "image" &&
    typeof rec.data === "string" &&
    typeof rec.mimeType === "string" &&
    rec.data.length > AUTO_RESIZE_IMAGE_TRIGGER_CHARS
  );
}

async function downscaleOversizedImageBlocks<T>(
  blocks: ReadonlyArray<T>,
): Promise<{ readonly items: ReadonlyArray<T>; readonly changed: boolean }> {
  if (!blocks.some((block) => isOversizedImageBlock(block))) {
    return { items: blocks, changed: false };
  }
  const resizer = await resolvePiImageResizer();
  if (resizer === null) {
    return { items: blocks, changed: false };
  }
  let changed = false;
  const next: T[] = [];
  for (const block of blocks) {
    if (!isOversizedImageBlock(block)) {
      next.push(block);
      continue;
    }
    try {
      const inputBytes = Buffer.from(block.data, "base64");
      const resized = await resizer(inputBytes, block.mimeType, AUTO_RESIZE_IMAGE_OPTIONS);
      if (
        resized &&
        typeof resized.data === "string" &&
        resized.data.length > 0 &&
        resized.data.length < block.data.length
      ) {
        next.push({
          ...block,
          data: resized.data,
          mimeType: resized.mimeType || block.mimeType,
        } as T);
        changed = true;
        continue;
      }
    } catch {
      // Keep original image block if Photon/WASM resizer fails.
    }
    next.push(block);
  }
  return changed ? { items: next, changed: true } : { items: blocks, changed: false };
}

function messageAnchorFingerprint(msg: Record<string, unknown> | undefined): string {
  if (!msg || typeof msg !== "object") return "";
  const role = typeof msg.role === "string" ? msg.role : "";
  const content = msg.content;
  if (typeof content === "string") {
    return \`\${role}:s:\${content.length}:\${content.slice(0, 48)}\`;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (let i = 0; i < Math.min(content.length, 4); i += 1) {
      const b = content[i] as Record<string, unknown> | null;
      if (!b || typeof b !== "object") continue;
      const t = typeof b.type === "string" ? b.type : "";
      if (t === "text" && typeof b.text === "string") {
        parts.push(\`t:\${b.text.length}:\${b.text.slice(0, 24)}\`);
      } else if (t === "image" && typeof b.data === "string") {
        parts.push(\`i:\${b.data.length}:\${b.data.slice(0, 16)}\`);
      } else {
        parts.push(t);
      }
    }
    return \`\${role}:a:\${content.length}:\${parts.join("|")}\`;
  }
  return role;
}

function countImageCharsFrom(
  messages: ReadonlyArray<Record<string, unknown>>,
  startIdx: number,
): number {
  let totalImageChars = 0;
  for (let i = Math.max(0, startIdx); i < messages.length; i += 1) {
    const content = messages[i]?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (
        typeof block === "object" &&
        block !== null &&
        (block as Record<string, unknown>).type === "image" &&
        typeof (block as Record<string, unknown>).data === "string"
      ) {
        totalImageChars += ((block as Record<string, unknown>).data as string).length;
      }
    }
  }
  return totalImageChars;
}

function createStickyHistoricalImagePruner() {
  let stickyPruneCutoffIdx = 0;
  let headFingerprint = "";
  let boundaryFingerprint = "";

  const reset = () => {
    stickyPruneCutoffIdx = 0;
    headFingerprint = "";
    boundaryFingerprint = "";
  };

  const prune = (
    messages: ReadonlyArray<Record<string, unknown>>,
  ): Array<Record<string, unknown>> | undefined => {
    if (stickyPruneCutoffIdx > 0) {
      const headNow = messageAnchorFingerprint(messages[0]);
      const boundaryNow = messageAnchorFingerprint(messages[stickyPruneCutoffIdx - 1]);
      if (
        stickyPruneCutoffIdx > messages.length ||
        headNow !== headFingerprint ||
        boundaryNow !== boundaryFingerprint
      ) {
        reset();
      }
    }

    const activeImageChars = countImageCharsFrom(messages, stickyPruneCutoffIdx);
    if (stickyPruneCutoffIdx === 0 && activeImageChars <= HISTORY_IMAGE_PRUNE_THRESHOLD_CHARS) {
      return undefined;
    }

    if (activeImageChars > HISTORY_IMAGE_PRUNE_THRESHOLD_CHARS) {
      let seenUserTurns = 0;
      let recentStartIdx = 0;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === "user") {
          seenUserTurns += 1;
          if (seenUserTurns >= KEEP_RECENT_IMAGE_USER_TURNS) {
            recentStartIdx = i;
            break;
          }
        }
      }
      if (recentStartIdx > stickyPruneCutoffIdx) {
        stickyPruneCutoffIdx = recentStartIdx;
        headFingerprint = messageAnchorFingerprint(messages[0]);
        boundaryFingerprint = messageAnchorFingerprint(messages[stickyPruneCutoffIdx - 1]);
      }
    }

    // Preserve recent images after stickyPruneCutoffIdx while still enforcing the single-window
    // 2.4 MB cap (always keeping at least the newest image) so giant bursts cannot stall TTFT.
    const keptBlocks = new Set<string>();
    let keptRecentChars = 0;
    let keptRecentCount = 0;
    for (let i = messages.length - 1; i >= stickyPruneCutoffIdx; i -= 1) {
      const content = messages[i]?.content;
      if (!Array.isArray(content)) continue;
      for (let j = content.length - 1; j >= 0; j -= 1) {
        const block = content[j];
        if (
          typeof block === "object" &&
          block !== null &&
          (block as Record<string, unknown>).type === "image" &&
          typeof (block as Record<string, unknown>).data === "string"
        ) {
          const len = ((block as Record<string, unknown>).data as string).length;
          if (keptRecentCount === 0 || keptRecentChars + len <= MAX_RECENT_IMAGE_BASE64_CHARS) {
            keptBlocks.add(\`\${i}:\${j}\`);
            keptRecentChars += len;
            keptRecentCount += 1;
          }
        }
      }
    }

    let prunedAny = false;
    const nextMessages = messages.map((msg, i) => {
      const content = msg?.content;
      if (!Array.isArray(content)) return msg;
      let msgChanged = false;
      const nextContent = content.map((block, j) => {
        if (
          typeof block === "object" &&
          block !== null &&
          (block as Record<string, unknown>).type === "image" &&
          typeof (block as Record<string, unknown>).data === "string" &&
          (i < stickyPruneCutoffIdx || !keptBlocks.has(\`\${i}:\${j}\`))
        ) {
          msgChanged = true;
          prunedAny = true;
          return { type: "text", text: PRUNED_IMAGE_PLACEHOLDER };
        }
        return block;
      });
      return msgChanged ? { ...msg, content: nextContent } : msg;
    });

    return prunedAny ? nextMessages : undefined;
  };

  return { prune, reset };
}

type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonRpcResponse = {
  readonly id?: number | string;
  readonly result?: JsonValue;
  readonly error?: { readonly message?: string };
};

type McpTool = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly outputSchema?: Record<string, unknown>;
};

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function runtimeMode(): RuntimeMode {
  const value = env(RUNTIME_MODE_ENV);
  return value === "approval-required" ||
    value === "auto-accept-edits" ||
    value === "auto" ||
    value === "full-access"
    ? value
    : "full-access";
}

// T3 keys "Always allow this session" on this text, so a cut summary ends with the
// full input's hash: calls that differ only past the cut get separate grants.
function toolInputSummary(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2) ?? String(input);
  } catch {
    text = String(input);
  }
  if (text.length <= 4_000) return text;
  const hash = NodeCrypto.createHash("sha256").update(text, "utf16le").digest("hex");
  return text.slice(0, 4_000) + "\\n... " + (text.length - 4_000) +
    " more characters not shown (sha256 " + hash + ")";
}

function parseSseOrJson(body: string, contentType: string): JsonRpcResponse {
  if (contentType.includes("text/event-stream")) {
    for (const line of body.split("\\n")) {
      const trimmed = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (trimmed.length === 0) continue;
      const parsed = JSON.parse(trimmed) as JsonRpcResponse;
      if (parsed.id !== undefined || parsed.result !== undefined || parsed.error !== undefined) {
        return parsed;
      }
    }
    throw new Error("MCP SSE response had no JSON-RPC payload.");
  }
  return JSON.parse(body) as JsonRpcResponse;
}

function jsonSchemaToTypebox(schema: Record<string, unknown> | undefined) {
  const unsafe = (Type as { Unsafe?: (value: unknown) => unknown }).Unsafe;
  if (typeof unsafe === "function" && schema !== undefined) {
    // Zero-argument MCP tools may omit "properties", which some OpenAI-compatible
    // servers reject. Declare it, as Pi does for its own MCP tools.
    return unsafe({
      ...schema,
      type: schema.type ?? "object",
      ...(schema.properties === undefined ? { properties: {} } : {}),
    });
  }
  return Type.Object({}, { additionalProperties: true });
}

type ModelContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function mcpModelContent(result: unknown): ModelContent[] {
  if (result === null || result === undefined) return [];
  if (typeof result !== "object") return [{ type: "text", text: String(result) }];
  const record = result as {
    readonly content?: ReadonlyArray<{
      readonly type?: string;
      readonly text?: string;
      readonly data?: string;
      readonly mimeType?: string;
    }>;
    readonly structuredContent?: unknown;
  };
  const content: ModelContent[] = [];
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
      } else if (part?.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
        content.push({ type: "image", data: part.data, mimeType: part.mimeType });
      }
    }
  }
  // Structured output belongs to scripts. Only use it as model text when
  // the server supplied no model-facing blocks, matching Pi's native MCP tools.
  if (content.length === 0) {
    content.push({ type: "text", text: JSON.stringify(record.structuredContent ?? result) });
  }
  return content;
}

function mcpScriptResult(result: JsonValue | undefined) {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  const { _meta: _ignored, ...scriptResult } = result;
  return scriptResult;
}

function mcpOutputSchema(tool: McpTool) {
  return jsonSchemaToTypebox({
    type: "object",
    properties: {
      content: { type: "array", items: { type: "object" } },
      ...(tool.outputSchema === undefined ? {} : { structuredContent: tool.outputSchema }),
      isError: { type: "boolean" },
      _meta: { type: "object" },
    },
    required: ["content"],
  });
}

function isMcpToolError(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "isError" in result &&
    result.isError === true
  );
}

function createMcpClient(endpoint: string, token: string) {
  let nextId = 1;
  let sessionId: string | undefined;

  const headers = (): Record<string, string> => {
    const next: Record<string, string> = {
      accept: "application/json, text/event-stream",
      authorization: token.startsWith("Bearer ") ? token : \`Bearer \${token}\`,
      "content-type": "application/json",
      // Effect's HTTP MCP rejects post-initialize requests without this
      // (400). The worktree client in McpHttpServer tests sends the same
      // header; initialize itself does not require it.
      "mcp-protocol-version": PROTOCOL,
      "prismux-tool-exposure": "gateway",
    };
    if (sessionId !== undefined) next["mcp-session-id"] = sessionId;
    return next;
  };

  const request = async (method: string, params?: unknown, signal?: AbortSignal) => {
    const id = nextId++;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal,
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const body = await response.text();
    if (!response.ok) {
      throw new Error(\`MCP \${method} failed (\${response.status}): \${body.slice(0, 400)}\`);
    }
    if (body.length === 0) return undefined;
    const parsed = parseSseOrJson(body, response.headers.get("content-type") ?? "");
    if (parsed.error) {
      throw new Error(parsed.error.message ?? \`MCP \${method} returned an error\`);
    }
    return parsed.result;
  };

  const notify = async (method: string, params?: unknown, signal?: AbortSignal) => {
    await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      signal,
    });
  };

  return {
    async connect(signal?: AbortSignal) {
      await request(
        "initialize",
        {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: "prismux-pi-mcp", version: "1.0.0" },
        },
        signal,
      );
      await notify("notifications/initialized", {}, signal).catch(() => undefined);
    },
    async listTools(signal?: AbortSignal) {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      do {
        const result = (await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          signal,
        )) as { tools?: McpTool[]; nextCursor?: string } | undefined;
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
      } while (cursor);
      return tools;
    },
    async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
      return request("tools/call", { name, arguments: args }, signal);
    },
  };
}

export default async function prismuxMcpExtension(pi: ExtensionAPI) {
  // RPC has no trust prompt, so Pi skips an untrusted folder's protected resources. Session
  // replacement reruns this factory without project_trust, and T3 drops notices outside a turn,
  // so check each session's first turn. An explicit --no-approve is deliberate and stays quiet.
  let projectTrustChecked = false;
  pi.on("before_agent_start", (_event, ctx) => {
    if (projectTrustChecked) return;
    projectTrustChecked = true;
    if (ctx.isProjectTrusted() || process.argv.some((arg) => arg === "--no-approve" || arg === "-na")) return;
    ctx.ui.notify(
      \`Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for \${ctx.cwd} because the folder is not trusted. To load them, run the configured Pi binary there with the same PI_CODING_AGENT_DIR (if set), trust the folder or its parent with /trust, then start a new thread in that same worktree. To trust every project, add --approve to Pi's launch arguments in Prismux settings; to keep them off without this notice, add --no-approve.\`,
      "warning",
    );
  });

  // Keep skill chips in the request and downscale oversized newly attached screenshots
  // before Pi stores and uploads them. Pi expands only one leading /skill: command, so
  // use its own frontmatter loader for every selected chip here.
  pi.on("input", async (event, ctx) => {
    const blocks: string[] = [];
    if (event.text.includes("$")) {
      const commands = pi.getCommands().filter((command) => command.source === "skill");
      const nativeSkill = /^\\/skill:([^ ]+)(?: |$)/.exec(event.text)?.[1];
      const seen = new Set<string>(nativeSkill === undefined ? [] : [nativeSkill]);
      for (const match of event.text.matchAll(/(^|\\s)\\$([^\\s]+)(?=\\s|$)/g)) {
        const name = match[2];
        if (name === undefined || seen.has(name)) continue;
        const command = commands.find((candidate) => candidate.name === "skill:" + name);
        if (command === undefined) continue;
        seen.add(name);
        const path = command.sourceInfo.path;
        try {
          const body = stripFrontmatter(await NodeFSP.readFile(path, "utf8")).trim();
          blocks.push(
            \`<skill name="\${name}" location="\${path}">\\nReferences are relative to \${NodePath.dirname(path)}.\\n\\n\${body}\\n</skill>\`,
          );
        } catch {
          ctx.ui.notify(\`Could not load skill \${name} from \${path}.\`, "error");
        }
      }
    }
    const imagePass = Array.isArray(event.images)
      ? await downscaleOversizedImageBlocks(event.images)
      : { items: event.images, changed: false };
    if (blocks.length === 0 && !imagePass.changed) return;
    return {
      action: "transform",
      text: blocks.length > 0 ? event.text + "\\n\\n" + blocks.join("\\n\\n") : event.text,
      images: imagePass.items,
    };
  });

  // Downscale oversized images returned by read / MCP tools before they bloat session JSONL.
  pi.on("tool_result", async (event) => {
    if (!Array.isArray(event.content)) return;
    const imagePass = await downscaleOversizedImageBlocks(event.content);
    if (!imagePass.changed) return;
    return {
      content: imagePass.items,
      ...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }),
    };
  });

  // Prune ancient historical images using a per-session sticky watermark so follow-up text
  // turns stay append-only and preserve KV Cache prefixes while still bounding recent images.
  const stickyImagePruner = createStickyHistoricalImagePruner();
  pi.on("context", (event) => {
    if (!Array.isArray(event.messages)) return;
    const pruned = stickyImagePruner.prune(event.messages as ReadonlyArray<Record<string, unknown>>);
    if (pruned === undefined) return;
    return { messages: pruned };
  });

  // Pi has no service tier setting, so T3 sets one through this command before each turn.
  // Only a tier the active model advertises is sent; Standard sends none.
  let serviceTier: string | undefined;
  pi.registerCommand(SERVICE_TIER_COMMAND, {
    description: "Set the service tier Prismux sends with provider requests",
    handler: async (args) => {
      serviceTier = args.trim() || undefined;
    },
  });

  // Pi has no native Plan mode; Prismux switches interaction mode via this internal command
  // so before_agent_start injects structured plan guidance and tool_call stays read-only.
  let interactionMode: "default" | "plan" = "default";
  pi.registerCommand(INTERACTION_MODE_COMMAND, {
    description: "Set the interaction mode Prismux enforces for Pi turns",
    handler: async (args) => {
      interactionMode = args.trim() === "plan" ? "plan" : "default";
    },
  });

  pi.on("before_provider_request", (event, ctx) => {
    const payload = event.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
    const replacement = { ...payload } as Record<string, unknown>;
    let changed = false;
    // Workaround for an upstream Pi context-budgeting bug: pi-ai reuses the
    // previous response's usage even when a fork's instructions/tools differ,
    // then reserves almost all remaining context for output. OpenRouter can
    // reject even a short conversation. Remove this cap when Pi accounts for
    // the current request prefix reliably (api/simple-options + utils/estimate).
    if (ctx.model?.provider === "openrouter") {
      for (const key of ["max_tokens", "max_completion_tokens"]) {
        const limit = replacement[key];
        if (typeof limit === "number" && Number.isFinite(limit) && limit > 32_768) {
          replacement[key] = 32_768;
          changed = true;
        }
      }
    }
    const tiers = (ctx.model as { serviceTiers?: unknown } | undefined)?.serviceTiers;
    if (
      serviceTier !== undefined &&
      Array.isArray(tiers) &&
      tiers.some((tier) => tier?.id === serviceTier)
    ) {
      replacement.service_tier = serviceTier;
      changed = true;
    }
    if (changed) return replacement;
  });

  // Pi deliberately leaves permission policy to extensions. T3's injected
  // bridge uses Pi's public blocking tool hook so the shared runtime modes
  // keep their normal meaning without replacing or shadowing Pi's runtime.
  // Only Pi's own search is known to be read-only. An extension that replaces
  // it keeps the name, and cannot discover deferred tools either.
  // OmO reports Pi's builtin search with angle brackets around the same path.
  const BUILTIN_TOOL_SEARCH_PATHS = new Set(["builtin:tool-search", "<builtin:tool-search>"]);
  const hasBuiltinToolSearch = () =>
    typeof pi.getAllTools === "function" &&
    pi.getAllTools().some((tool) => tool.name === "tool_search" && BUILTIN_TOOL_SEARCH_PATHS.has(tool.sourceInfo?.path ?? ""));

  const readOnlyMcpTools = new Set<string>();
  const isReadOnlyMcpTool = (name: string) => {
    const extensionPath = env(EXTENSION_PATH_ENV);
    if (extensionPath === undefined || !readOnlyMcpTools.has(name) || typeof pi.getAllTools !== "function") return false;
    // A user extension may own the same name. Only our registered HTTP bridge
    // may inherit the canonical T3 server's read-only annotation.
    return pi.getAllTools().some((tool) => tool.name === name &&
      typeof tool.sourceInfo?.path === "string" &&
      NodePath.resolve(tool.sourceInfo.path) === NodePath.resolve(extensionPath));
  };

  pi.on("tool_call", async (event, ctx) => {
    const isReadOnlyTool =
      (event.toolName === "tool_search" ? hasBuiltinToolSearch() : READ_ONLY_TOOLS.has(event.toolName)) ||
      isReadOnlyMcpTool(event.toolName);
    if (interactionMode === "plan") {
      if (isReadOnlyTool) return;
      return {
        block: true,
        reason: \`\${event.toolName} is blocked in Plan mode. Stay read-only and output your <proposed_plan> instead.\`,
      };
    }
    const mode = runtimeMode();
    if (mode === "full-access") return;
    if (isReadOnlyTool) {
      return;
    }
    if (mode === "auto-accept-edits" && FILE_CHANGE_TOOLS.has(event.toolName)) {
      return;
    }
    const approved = await ctx.ui.confirm(
      \`Allow \${event.toolName}?\`,
      toolInputSummary(event.input),
      { signal: ctx.signal },
    );
    if (!approved) {
      return { block: true, reason: \`\${event.toolName} was declined in Prismux.\` };
    }
  });

  const endpoint = env(URL_ENV);
  const token = env(TOKEN_ENV);
  if (endpoint === undefined || token === undefined) {
    pi.on("session_start", async (_event, ctx) => {
      ctx.ui.notify(
        "prismux MCP unavailable: PRISMUX_MCP_URL or PRISMUX_MCP_BEARER_TOKEN is missing.",
        "warning",
      );
    });
    return;
  }

  // Tool exposure arrived with registerMcpServer in Pi 0.99. Keep the HTTP
  // bridge as the credential owner: mcp.json overrides native registrations.
  const supportsExposure = "registerMcpServer" in pi && typeof pi.registerMcpServer === "function";
  const directTools = new Set(["orchestrator_capabilities", "delegate_task", "task_status"]);
  const TOOL_PREFIX = "mcp__prismux__";
  let deferOptionalTools = supportsExposure;
  const isDeferred = (name: string) => deferOptionalTools && !directTools.has(name);
  let catalog: ReadonlyArray<McpTool> = [];

  const client = createMcpClient(endpoint, token);
  let started: Promise<void> | undefined;

  const registerTools = () => {
    // Register canonical mcp__prismux__* tool names once so Pi owns the
    // Prismux namespace directly without duplicate alias declarations.
    readOnlyMcpTools.clear();
    for (const tool of catalog) {
      const name = tool.name;
      const toolName = \`\${TOOL_PREFIX}\${name}\`;
      if (tool.annotations?.readOnlyHint === true) readOnlyMcpTools.add(toolName);
      const exposure = isDeferred(name) ? "deferred" : "direct";
      pi.registerTool({
        name: toolName,
        label: name,
        description: tool.description ?? name,
        parameters: jsonSchemaToTypebox(tool.inputSchema),
        ...(supportsExposure ? { outputSchema: mcpOutputSchema(tool) } : {}),
        ...(supportsExposure ? { exposure } : {}),
        async execute(_toolCallId, params, signal) {
          const result = await client.callTool(
            name,
            (params ?? {}) as Record<string, unknown>,
            signal,
          );
          const content = mcpModelContent(result);
          if (isMcpToolError(result) && !content.some((part) => part.type === "text" && part.text.length > 0)) {
            content.push({ type: "text", text: "MCP tool prismux/" + name + " returned an error" });
          }
          return {
            content,
            structuredContent: mcpScriptResult(result),
            details: { server: "prismux", tool: name },
            ...(isMcpToolError(result) ? { isError: true } : {}),
          };
        },
      });
    }
  };

  const ensureStarted = () => {
    if (started !== undefined) return started;
    const attempt = (async () => {
      const signal = AbortSignal.timeout(10_000);
      await client.connect(signal);
      catalog = await client.listTools(signal);
      registerTools();
    })();
    started = attempt;
    void attempt.catch(() => {
      if (started === attempt) started = undefined;
    });
    return attempt;
  };

  // CLI extensions load before builtins, and Pi keeps the first registration
  // of a tool name. Register now so the bridge owns the Prismux namespace even
  // when mcp.json configures it; retry a failed connection at session_start.
  await ensureStarted().catch(() => undefined);

  const reconcileDiscovery = (ctx: Pick<ExtensionContext, "model">) => {
    if (!supportsExposure) return;
    // A disabled or replaced search builtin cannot discover deferred tools.
    const hasToolSearch = hasBuiltinToolSearch();
    const exposureChanged = deferOptionalTools !== hasToolSearch;
    deferOptionalTools = hasToolSearch;
    if (exposureChanged) registerTools();
    // Completion gateways can silently drop calls to undeclared tools named
    // in history or guidance. Eagerly load Prismux schemas, including after
    // tree restores, while retaining deferred exposure for Pi's allowlist rules.
    // Pi still applies --tools/--exclude-tools to this active loadout.
    const required = [
      ...(hasToolSearch ? ["tool_search"] : []),
      ...(ctx.model?.api === "openai-completions" ? catalog.map((tool) => TOOL_PREFIX + tool.name) : []),
    ];
    const current = pi.getActiveTools();
    const missing = required.filter((name) => !current.includes(name));
    if (missing.length > 0) pi.setActiveTools([...current, ...missing]);
  };

  // Tree navigation restores its saved loadout after session_start.
  pi.on("session_tree", (_event, ctx) => {
    stickyImagePruner.reset();
    reconcileDiscovery(ctx);
  });
  pi.on("model_select", (_event, ctx) => reconcileDiscovery(ctx));
  pi.on("session_start", async (_event, ctx) => {
    stickyImagePruner.reset();
    reconcileDiscovery(ctx);
    try {
      await ensureStarted();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(\`prismux MCP unavailable: \${message}\`, "warning");
    }
  });

  // Keep guidance in the system prompt so leading slash commands still expand.
  pi.on("before_agent_start", (event, ctx) => {
    reconcileDiscovery(ctx);
    const instructions =
      interactionMode === "plan"
        ? ORCHESTRATION_INSTRUCTIONS +
          "\\n\\n" +
          PULL_REQUEST_LINKING_INSTRUCTIONS +
          "\\n\\n" +
          PLAN_MODE_INSTRUCTIONS
        : ORCHESTRATION_INSTRUCTIONS + "\\n\\n" + PULL_REQUEST_LINKING_INSTRUCTIONS;
    const sections = event.systemPromptOptions?.sections;
    if (sections && typeof sections === "object" && event.systemPromptOptions?.forceSystemPrompt === undefined) {
      // A full prompt override bypasses Pi's later section rendering.
      sections.prismux_orchestration = instructions;
      return undefined;
    }
    return { systemPrompt: event.systemPrompt + "\\n\\n" + instructions };
  });
}
`;
