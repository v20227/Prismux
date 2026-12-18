import {
  BrowserNavigationTarget,
  clampedPositiveInt,
  NonNegativeInt,
  OrchestratorMcpFailure,
  PreviewAutomationActInput,
  PreviewAutomationColorScheme,
  PreviewAutomationError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationRecordingStatus,
  PreviewAutomationResizeResult,
  PreviewAutomationSelectResult,
  PreviewAutomationSetColorSchemeResult,
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
  PreviewAutomationStatus,
  PreviewAutomationTabTargetInput,
  PreviewListResult,
  PreviewViewportPresetId,
  PreviewViewportSize,
  ToolActivityIcon,
  TrimmedNonEmptyString,
} from "@prismux/core-contracts";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as PreviewManager from "../../../preview/Manager.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  PreviewAutomationBroker.PreviewAutomationBroker,
];

const PreviewToolFailure = Schema.Union([PreviewAutomationError, OrchestratorMcpFailure]);

const presentationFields = { toolIcon: Schema.optional(ToolActivityIcon) };

const PreviewActionResult = Schema.Struct(presentationFields);

const browserTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutPreview) as T;

const safeBrowserTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutPreview) as T;

const PreviewSessionTool = safeBrowserTool(
  Tool.make("preview_session", {
    description:
      "Manage preview tabs. `action:'status'` reports state/tabs/profiles. `action:'open'` opens/reuses a tab (`url` or dev-server `target`, `open`, `reuseExistingTab`, `profileId`). `action:'navigate'` navigates (`url` or `target`, `readiness`, `timeoutMs`). `action:'list'` lists thread tabs (`cursor`, `limit`; only `runtime:'server'` can be automated). `action:'close'` closes `tabId`. `action:'resize'` sets viewport (`mode`: fill/freeform/preset, `width`, `height`, `preset`, `orientation`). `action:'appearance'` sets `colorScheme` (dark/light/system).",
    parameters: Schema.Struct({
      action: Schema.Literals([
        "status",
        "open",
        "navigate",
        "list",
        "close",
        "resize",
        "appearance",
      ]),
      ...PreviewAutomationTabTargetInput.fields,
      url: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
      target: Schema.optional(BrowserNavigationTarget),
      open: Schema.optional(Schema.Boolean),
      show: Schema.optional(Schema.Boolean),
      reuseExistingTab: Schema.optional(Schema.Boolean),
      profileId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
      readiness: Schema.optional(Schema.Literals(["load", "domContentLoaded", "none"])),
      cursor: Schema.optional(NonNegativeInt),
      limit: Schema.optional(clampedPositiveInt(50)),
      mode: Schema.optional(Schema.Literals(["fill", "freeform", "preset"])),
      preset: Schema.optional(PreviewViewportPresetId),
      width: Schema.optional(PreviewViewportSize.fields.width),
      height: Schema.optional(PreviewViewportSize.fields.height),
      orientation: Schema.optional(Schema.Literals(["portrait", "landscape"])),
      colorScheme: Schema.optional(PreviewAutomationColorScheme),
      timeoutMs: Schema.optional(
        Schema.Int.check(Schema.isGreaterThan(0)).check(Schema.isLessThanOrEqualTo(60_000)),
      ),
    }),
    success: Schema.Union([
      PreviewAutomationStatus,
      Schema.Struct({
        ...PreviewListResult.fields,
        nextCursor: Schema.NullOr(NonNegativeInt),
      }),
      Schema.Struct({ ...PreviewAutomationResizeResult.fields, ...presentationFields }),
      Schema.Struct({ ...PreviewAutomationSetColorSchemeResult.fields, ...presentationFields }),
      Schema.Struct({}),
    ]),
    failure: PreviewToolFailure,
    dependencies: [...dependencies, PreviewManager.PreviewManager],
  }).annotate(Tool.Title, "Manage browser preview session"),
);

/** Wrap non-objects: MCP requires object structuredContent, and Claude Code rejects invalid results entirely. */
export const PreviewEvaluateResult = Schema.Struct({
  ...presentationFields,
  value: Schema.Unknown.annotate({
    description: "The JSON-serializable value the expression produced, or null.",
  }),
});

// Not read-only: snapshot with save=true writes PNG to disk; evaluate can mutate page state.
export const PreviewInspectTool = safeBrowserTool(
  Tool.make("preview_inspect", {
    description:
      "Inspect a preview tab. `action:'snapshot'` returns page state/elements/diagnostics (use only when asked for browser work; `includeImage=true` to see image; `save=true` writes PNG and returns `screenshotPath`). `action:'wait_for'` waits for `locator`/`selector`/`text`/`urlIncludes` (`timeoutMs`). `action:'evaluate'` runs JS `expression` (`awaitPromise`, returns `{value}` up to 64 KB; own/unclaimed tab only).",
    parameters: Schema.Struct({
      action: Schema.Literals(["snapshot", "wait_for", "evaluate"]),
      ...PreviewAutomationTabTargetInput.fields,
      includeImage: Schema.optional(Schema.Boolean),
      save: Schema.optional(Schema.Boolean),
      selector: Schema.optional(TrimmedNonEmptyString),
      locator: Schema.optional(TrimmedNonEmptyString),
      text: Schema.optional(TrimmedNonEmptyString),
      urlIncludes: Schema.optional(TrimmedNonEmptyString),
      expression: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64_000))),
      awaitPromise: Schema.optional(Schema.Boolean),
      timeoutMs: Schema.optional(
        Schema.Int.check(Schema.isGreaterThan(0)).check(Schema.isLessThanOrEqualTo(60_000)),
      ),
    }),
    success: Schema.Union([
      PreviewAutomationSnapshot,
      PreviewAutomationSnapshotMetadata,
      PreviewEvaluateResult,
      PreviewActionResult,
    ]),
    failure: PreviewToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Inspect browser preview page"),
);

const PreviewActTool = browserTool(
  Tool.make("preview_act", {
    description:
      "Act on the chosen tab. Target with `locator='aria-ref=<ref>'` from `preview_inspect(snapshot)` or `x`/`y`. Actions: click (`button`, `clickCount`), type (`text`, `clear`), hover, select (`values`), drag (`source`, `target`), upload (`paths`), press (`key`, `modifiers`), scroll (`deltaX`, `deltaY`), dialog (`accept`, `promptText`). `timeoutMs` defaults to 15000.",
    parameters: Schema.Struct({
      ...PreviewAutomationActInput.fields,
      action: Schema.Literals([
        "click",
        "type",
        "hover",
        "select",
        "drag",
        "upload",
        "press",
        "scroll",
        "dialog",
      ]),
      accept: Schema.optional(Schema.Boolean),
      promptText: Schema.optional(Schema.String),
    }),
    success: Schema.Union([
      Schema.Struct({ ...PreviewAutomationSelectResult.fields, ...presentationFields }),
      PreviewAutomationStatus,
      PreviewActionResult,
    ]),
    failure: PreviewToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Act in preview page"),
);

const PreviewRecordTool = safeBrowserTool(
  Tool.make("preview_record", {
    description:
      "Record the chosen preview tab. `action:'start'` begins recording; `action:'stop'` stops and returns the local recording file path (max 50 MiB).",
    parameters: Schema.Struct({
      action: Schema.Literals(["start", "stop"]),
      ...PreviewAutomationTabTargetInput.fields,
    }),
    success: Schema.Union([
      Schema.Struct({ ...PreviewAutomationRecordingStatus.fields, ...presentationFields }),
      Schema.Struct({ ...PreviewAutomationRecordingArtifact.fields, ...presentationFields }),
    ]),
    failure: PreviewToolFailure,
    dependencies: [...dependencies, FileSystem.FileSystem, ServerConfig.ServerConfig],
  }).annotate(Tool.Title, "Record browser preview"),
);

export const PreviewToolkit = Toolkit.make(
  PreviewSessionTool,
  PreviewInspectTool,
  PreviewActTool,
  PreviewRecordTool,
);

export const PreviewStandardToolkit = Toolkit.make(
  PreviewSessionTool,
  PreviewActTool,
  PreviewRecordTool,
);

export const PreviewInspectToolkit = Toolkit.make(PreviewInspectTool);
