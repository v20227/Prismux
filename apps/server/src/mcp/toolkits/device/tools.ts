import {
  DeviceManageInput,
  DeviceManageResult,
  DeviceToolActInput,
  DeviceToolActResult,
  DeviceToolAppInput,
  DeviceToolAppResult,
  DeviceToolCloseInput,
  DeviceToolError,
  DeviceToolFileInput,
  DeviceToolFileResult,
  DeviceToolInspectInput,
  DeviceToolInspectResult,
  DeviceToolListResult,
  DeviceToolOpenInput,
  DeviceToolOpenResult,
  DeviceToolRecordInput,
  DeviceToolRecordResult,
  DeviceToolScreenshotResult,
  DeviceToolShellInput,
  DeviceToolShellResult,
  DeviceToolStatusResult,
  DeviceToolSystemInput,
  DeviceToolSystemResult,
  DeviceToolTargetInput,
  OrchestratorMcpFailure,
} from "@prismux/core-contracts";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ServerConfig from "../../../config.ts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as DeviceService from "../../../device/DeviceService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  DeviceService.DeviceService,
];

const DeviceToolFailure = Schema.Union([DeviceToolError, OrchestratorMcpFailure]);

const DeviceListTool = Tool.make("device_list", {
  description:
    "List iOS Simulators and Android Emulators on every device host, what each host can run, and what is open in this thread's Device panel. Call before `device_open` when you do not know a device id.",
  // An empty struct serializes as `anyOf [object, array]`, which some
  // providers reject and then drop every tool on the server with it.
  parameters: Schema.Struct({
    hostId: Schema.optional(
      Schema.String.annotate({ description: "Limit to one device host. Defaults to all hosts." }),
    ),
  }),
  success: DeviceToolListResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "List devices")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceOpenTool = Tool.make("device_open", {
  description:
    "Open a simulator or emulator for this thread. Prefer omitting `deviceId` unless the user explicitly requested a specific emulator: Prismux automatically reuses an already-running emulator (in this workspace or currently free) instead of booting redundant instances, and only boots a stopped AVD if none is reusable (or when `preferredVariant: 'root' | 'playstore'` requires a specific edition). Reveals the device in the right-sidebar Device panel (`reveal` defaults to true) and reports exact root/Play Store capabilities in `device` and `quickStart`.",
  parameters: DeviceToolOpenInput,
  success: DeviceToolOpenResult,
  failure: DeviceToolFailure,
  dependencies: [
    ...dependencies,
    FileSystem.FileSystem,
    Path.Path,
    ServerConfig.ServerConfig,
    // The thread's project can name the Expo project a cloud device runs under.
    ProjectService.ProjectService,
  ],
})
  .annotate(Tool.Title, "Open device")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceStatusTool = Tool.make("device_status", {
  description:
    "Read the current control ownership (`agent` | `human` | `unclaimed`), generation counter, root/Play Store capabilities, and live settings/network diagnostics for an open device.",
  parameters: DeviceToolTargetInput,
  success: DeviceToolStatusResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Device status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceInspectTool = Tool.make("device_inspect", {
  description:
    "Inspect an open mobile simulator/emulator directly via MCP: `snapshot` returns the interactive accessibility tree with `@eN` refs, current app metadata and control generation; `logs` returns compact structured Android logcat / iOS simulator logs (supports `level: 'W'|'E'|...`, `hideSystemNoise` default true, and optional `raw: true` for raw text); `apps` lists installed apps; `window_stack` inspects Activity/Window stacks; `processes` lists processes & memory; `network` reports network/proxy/reverse-port diagnostics.",
  parameters: DeviceToolInspectInput,
  success: DeviceToolInspectResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Inspect device")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceActTool = Tool.make("device_act", {
  description:
    "Perform structured UI and app actions on an open simulator/emulator directly via MCP: `launch_app`, `terminate_app`, `open_url`, `tap` (by `@eN` ref or x/y), `type`, `swipe`, `press_key`, `alert`, or `appearance`. Defaults to fast non-blocking `settle: false` (avoids ~10s stalls on pages with continuous requestAnimationFrame/HUD animations); pass `settle: true` only when waiting for navigation transitions. Enforces human takeover locks and fresh snapshot generation checks.",
  parameters: DeviceToolActInput,
  success: DeviceToolActResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Act on device")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceShellTool = Tool.make("device_shell", {
  description:
    "Run a shell command inside an open simulator/emulator with automatic root (`uid=0` via `adb root` / `su 0`) on local root-capable emulators. Supports timeout, output caps, and background streaming jobs (`background: true` -> `jobId` with `jobAction: 'status' | 'logs' | 'stop'`). Respects human takeover locks and remote privilege guard.",
  parameters: DeviceToolShellInput,
  success: DeviceToolShellResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Device shell")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceAppTool = Tool.make("device_app", {
  description:
    "Manage apps on an open device: `install` (local APK/app or HTTP URL), `uninstall`, `clear_data`, `start` (optional Activity), `stop`, `list`, `info`, `permissions`, and `list_data` (reads `/data/data/<pkg>` as root on local Android emulators).",
  parameters: DeviceToolAppInput,
  success: DeviceToolAppResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Manage device apps")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceFileTool = Tool.make("device_file", {
  description:
    "Transfer and inspect files on an open Android emulator (`push`, `pull`, `ls`, `read`, `rm`), with transparent root staging for `/data/data/*` and `/system/*` on local root-capable emulators. When `action='pull'` omits `localPath`, the file is saved into the thread's managed `.prismux/artifacts` `device-files/` folder.",
  parameters: DeviceToolFileInput,
  success: DeviceToolFileResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Device files")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceSystemTool = Tool.make("device_system", {
  description:
    "Read and configure device OS state natively: Android `settings_get`/`settings_put`, `ime_list`/`ime_set`/`ime_restore`, non-hijacking `input_text`/`input_key`, `clipboard_get`/`clipboard_set`, `permission_grant`/`permission_revoke`, `appops`, `proxy_set`/`proxy_sync`, `port_reverse`/`port_reverse_remove`, `locale_set`, `network_diagnostics`, and `broadcast`.",
  parameters: DeviceToolSystemInput,
  success: DeviceToolSystemResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Device system controls")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceManageTool = Tool.make("device_manage", {
  description:
    "Manage local Android emulators/AVDs: `list_avds`, `create` (`imageVariant: 'root' | 'playstore'`), `clone` (copy `prismux_pixel` for isolated experiments), `rename`, `delete` (requires `confirmDefaultDelete: true` for `prismux_pixel`), `reboot`, `shutdown`, and `upgrade_image` (update SDK system images via sdkmanager).",
  parameters: DeviceManageInput,
  success: DeviceManageResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Manage emulator lifecycle")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceRecordTool = Tool.make("device_record", {
  description:
    "Start or stop screen recording on an open simulator/emulator (`start` / `stop`). When `outputPath` is omitted, recordings are automatically saved into the thread's managed `.prismux/artifacts` `recordings/` folder.",
  parameters: DeviceToolRecordInput,
  success: DeviceToolRecordResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Record device screen")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

export const DeviceScreenshotTool = Tool.make("device_screenshot", {
  description:
    "Capture a PNG screenshot of an open device's screen. Returns both an MCP image content block and a saved local `filePath` plus dimensions so agents can inspect pixels directly or reference the file.",
  parameters: DeviceToolTargetInput,
  success: DeviceToolScreenshotResult,
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Screenshot device")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

const DeviceCloseTool = Tool.make("device_close", {
  description:
    "Remove a device from this thread's Device panel. `shutdown=true` turns it off when no other thread shares the device.",
  parameters: DeviceToolCloseInput,
  success: Schema.Record(Schema.String, Schema.Never),
  failure: DeviceToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Close device")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDevice);

export const DeviceStandardToolkit = Toolkit.make(
  DeviceListTool,
  DeviceOpenTool,
  DeviceStatusTool,
  DeviceInspectTool,
  DeviceActTool,
  DeviceShellTool,
  DeviceAppTool,
  DeviceFileTool,
  DeviceSystemTool,
  DeviceManageTool,
  DeviceRecordTool,
  DeviceCloseTool,
);

export const DeviceScreenshotToolkit = Toolkit.make(DeviceScreenshotTool);

export const DeviceToolkit = Toolkit.make(
  DeviceListTool,
  DeviceOpenTool,
  DeviceStatusTool,
  DeviceInspectTool,
  DeviceActTool,
  DeviceShellTool,
  DeviceAppTool,
  DeviceFileTool,
  DeviceSystemTool,
  DeviceManageTool,
  DeviceRecordTool,
  DeviceScreenshotTool,
  DeviceCloseTool,
);
