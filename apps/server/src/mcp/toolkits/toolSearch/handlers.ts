import { OrchestratorMcpFailure } from "@prismux/core-contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import { ToolSearchOnlyToolkit, ToolSearchToolkit } from "./tools.ts";

export function extractGatewayToolErrorMessage(
  tool: string,
  outcome: {
    readonly structuredContent?: unknown;
    readonly content?: ReadonlyArray<unknown>;
  },
): string {
  const structured = outcome.structuredContent;
  if (typeof structured === "object" && structured !== null) {
    const rec = structured as Record<string, unknown>;
    if (typeof rec.error === "object" && rec.error !== null) {
      const errRec = rec.error as Record<string, unknown>;
      if (typeof errRec.message === "string" && errRec.message.trim().length > 0) {
        return errRec.message.trim();
      }
      if (typeof errRec.reason === "string" && errRec.reason.trim().length > 0) {
        return errRec.reason.trim();
      }
    }
    if (typeof rec.message === "string" && rec.message.trim().length > 0) {
      return rec.message.trim();
    }
    if (typeof rec.reason === "string" && rec.reason.trim().length > 0) {
      return rec.reason.trim();
    }
    if (typeof rec.summary === "string" && rec.summary.trim().length > 0) {
      return rec.summary.trim();
    }
  }
  if (Array.isArray(outcome.content)) {
    const texts = outcome.content
      .flatMap((part) => {
        if (typeof part !== "object" || part === null) return [];
        const rec = part as Record<string, unknown>;
        return rec.type === "text" && typeof rec.text === "string" && rec.text.trim().length > 0
          ? [rec.text.trim()]
          : [];
      })
      .join("\n")
      .trim();
    if (texts.length > 0) return texts;
  }
  if (structured !== undefined) {
    try {
      return JSON.stringify(structured);
    } catch {}
  }
  return `Tool '${tool}' returned an error.`;
}

const toolSearchHandler = McpToolAccess.readsAsCaller(({ query }: { readonly query: string }) =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
      Effect.flatMap((current) => McpInvocationContext.requireThreadScope(current, "tool_search")),
    );
    const exposure = yield* McpToolExposure.McpToolExposure;
    const mode = scope.toolExposureMode === "gateway" ? "gateway" : "deferred";
    return {
      tools: yield* exposure.search(scope.thread.providerSessionId, query, { mode }),
    };
  }),
);

export const layerToolSearchOnly = McpToolAccess.toLayer(ToolSearchOnlyToolkit, {
  tool_search: toolSearchHandler,
});

export const layer = McpToolAccess.toLayer(ToolSearchToolkit, {
  tool_search: toolSearchHandler,
  prismux_invoke: McpToolAccess.readsAsCaller(({ tool, arguments: args }) =>
    Effect.gen(function* () {
      const exposure = yield* McpToolExposure.McpToolExposure;
      const outcome = yield* exposure.invoke(tool, args ?? {}).pipe(
        Effect.mapError(
          (err) =>
            new OrchestratorMcpFailure({
              code: err.code === "invalid_request" ? "invalid_request" : "orchestration_error",
              message: err.message,
            }),
        ),
      );
      // Always propagate underlying tool errors as a real MCP failure (`CallToolResult.isError=true`)
      // so gateway-mode agents (Antigravity / ACP) reliably perceive and recover from failures.
      if (outcome.isError === true) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `${tool} failed: ${extractGatewayToolErrorMessage(tool, outcome)}`,
        });
      }
      return {
        tool,
        result: outcome.structuredContent ?? outcome.content ?? {},
      };
    }),
  ),
});
