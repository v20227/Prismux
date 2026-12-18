import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@prismux/core-contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";

const ToolSearchTool = Tool.make(McpToolExposure.TOOL_SEARCH, {
  description:
    "Discover Prismux tools on demand by name or purpose: threads (`prismux_thread_*`), projects (`prismux_project`), worktrees, browser `preview_*`, `device_*`, `html_preview`/`html_render`, scheduled tasks (`prismux_scheduled_task`), pull requests (`pr_*`), issues (`prismux_issue_*`), memory, environment links. In gateway mode, call discovered tools via `prismux_invoke`.",
  parameters: Schema.Struct({ query: Schema.String.check(Schema.isMaxLength(500)) }),
  success: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        inputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, McpToolExposure.McpToolExposure],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PrismuxInvokeTool = Tool.make(McpToolExposure.PRISMUX_INVOKE, {
  description:
    "Call any Prismux tool discovered via `tool_search`. Pass the exact tool `name` and JSON `arguments` object matching its `inputSchema`.",
  parameters: Schema.Struct({
    tool: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  success: Schema.Struct({
    tool: Schema.String,
    isError: Schema.optional(Schema.Boolean),
    result: Schema.Unknown,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, McpToolExposure.McpToolExposure],
})
  .annotate(Tool.Title, "Invoke a discovered Prismux tool")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ToolSearchOnlyToolkit = Toolkit.make(ToolSearchTool);

export const ToolSearchToolkit = Toolkit.make(ToolSearchTool, PrismuxInvokeTool);

export { PrismuxInvokeTool, ToolSearchTool };
