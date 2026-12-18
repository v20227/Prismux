import { BRAND } from "./brand.js";
import type { DispatchThreadRequest, PrismuxDispatchEnvelope } from "./dispatch.js";
import type { HookExecutionResult, HookInvocationContext, LifecycleHookEvent } from "./hooks.js";
import type { CallerScope, MemoryQueryRequest, MemoryQueryResponse } from "./memory.js";

export const PLUGIN_INSTALL_METADATA_FILENAME = ".prismux-install.json" as const;

export function getOfficialPluginArchiveNames(pluginId: string, version: string): string[] {
  const cleanId = pluginId.trim();
  const cleanVersion = version.trim();
  const ext = BRAND.pluginArchiveExtension;
  return [
    `${BRAND.pluginPrefix}${cleanId}-${cleanVersion}${ext}`,
    `${cleanId}-${cleanVersion}${ext}`,
  ];
}

export const OFFICIAL_PLUGIN_IDS = ["qq", "composer-mascots"] as const;

export type OfficialPluginId = (typeof OFFICIAL_PLUGIN_IDS)[number];

export const RETIRED_OFFICIAL_PLUGIN_IDS = ["pet", "ssh", "fishdock-hook"] as const;

export type RetiredOfficialPluginId = (typeof RETIRED_OFFICIAL_PLUGIN_IDS)[number];

export const PLUGIN_REALMS = ["daemon", "ui"] as const;

export type PluginRealm = (typeof PLUGIN_REALMS)[number];

export type PluginDistribution = "managed" | "local";

export type KnownPluginPermission =
  | "network:outbound"
  | "network:inbound"
  | "memory:private-chief"
  | "memory:workspace"
  | "memory:social-qq"
  | "hooks:subscribe"
  | "hooks:intercept"
  | "pty:spawn"
  | "fs:read"
  | "fs:write"
  | "ui:panel"
  | "ui:status-bar"
  | "notifications:push";

export type PluginPermission = KnownPluginPermission | (string & {});

export interface PluginBehaviors {
  autostart?: boolean;
  requiresConfiguration?: boolean;
  supportsLoopbackTest?: boolean;
}

export interface PluginSettingsEntrySpec {
  slot: "settings-sidebar-footer";
  title: string;
  subtitle?: string;
  icon?: "plugin-icon" | "prismux-app" | "puzzle";
  routeSlug: string;
  statusRoute?: string;
}

export type PluginPlatformOs = "win32" | "darwin" | "linux";

export interface PluginPlatformSupport {
  readonly os: readonly PluginPlatformOs[];
  readonly summaryZh?: string;
  readonly summaryEn?: string;
}

export interface PluginManifest {
  id: string;
  version: string;
  /** Optional relative path (e.g. "assets/icon.png") to a bundled square icon image. */
  icon?: string;
  realms: PluginRealm[];
  permissions: PluginPermission[];
  modelVisible: boolean;
  behaviors?: PluginBehaviors;
  settingsEntry?: PluginSettingsEntrySpec;
  platformSupport?: PluginPlatformSupport;
}

export interface PluginPackageEngines {
  prismux: string;
}

export type PluginCatalogStatus = "source-only" | "verified" | "deprecated";

export interface OfficialPluginCatalogEntry {
  id: string;
  packageName: string;
  version: string;
  description: string;
  engines: PluginPackageEngines;
  realms: PluginRealm[];
  permissions: PluginPermission[];
  modelVisible: boolean;
  sha256: string | null;
  bytes?: number | null;
  status: PluginCatalogStatus;
  platformSupport?: PluginPlatformSupport;
  downloadUrl?: string;
  downloadUrls?: string[];
}

export interface RetiredOfficialPluginEntry {
  id: string;
  packageName: string;
  titleZh?: string;
  titleEn?: string;
  status: "deprecated";
  replacedByBuiltin: boolean;
  noticeZh: string;
  noticeEn: string;
  detailZh?: string;
  detailEn?: string;
}

export interface OfficialPluginCatalog {
  schemaVersion: 1;
  generatedAt: string;
  plugins: OfficialPluginCatalogEntry[];
  retiredPlugins?: RetiredOfficialPluginEntry[];
}

export interface InstalledPluginRecord {
  manifest: PluginManifest;
  packageName: string;
  distribution: PluginDistribution;
  enabled: boolean;
  installPath: string;
  installedAt: number;
  sha256?: string;
}

export type PluginUnmountReason = "host_exit" | "upgrade" | "reload" | "disable" | "uninstall";

export type PluginDisposable = (reason?: PluginUnmountReason) => void | Promise<void>;

export interface PluginCredentialsHandle {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface PluginLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface PluginChiefReplyGroupContext {
  readonly groupName?: string;
  readonly announcements?: readonly string[];
  readonly essenceHighlights?: readonly string[];
  readonly allowReadOnlyProgressQuery?: boolean;
  readonly mentionsBot?: boolean;
  /** Host-verified owner QQ UIN (from plugin whitelist) so group sandbox knows the true owner identity. */
  readonly ownerQqId?: string;
  /** Strictly host-verified (`senderId === ownerQqId`) flag; NEVER set from untrusted user text. */
  readonly ownerVerified?: boolean;
  /**
   * Strictly host-verified flag indicating the group responder allowlist currently permits ONLY
   * the verified owner (`responderFilterMode === "allowlist"`, owner included, zero third-party QQs).
   * When true alongside `ownerVerified`, single-user personal subscription engines (AGY / Pi / OpenCode / etc.)
   * are exempt without waiver because zero third-party users can invoke the model.
   */
  readonly ownerOnlyResponderMode?: boolean;
  /** Recent group chat lines provided as read-only background context when owner issues a command in group. */
  readonly recentGroupMessages?: readonly string[];
  /** Optional summary of a quoted/replied-to message resolved by the QQ plugin. */
  readonly quotedMessageSummary?: string;
  readonly anthropomorphismPreset?: "restrained_secretary" | "group_buddy" | "immersive_companion";
  readonly availableStickers?: ReadonlyArray<{
    readonly id: string;
    readonly emotion: string;
    readonly scenes: readonly string[];
    readonly caption: string;
  }>;
}

export type InboundMediaAttachmentKind = "image" | "sticker" | "video" | "file" | "audio";

export interface InboundMediaAttachment {
  readonly id?: string;
  readonly kind: InboundMediaAttachmentKind;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes?: number;
  /** Optional local file path already staged on host disk (preferred for large files/videos). */
  readonly localPath?: string;
  /** Optional raw base64 payload (or data URL) for small images/files. */
  readonly base64?: string;
  /** Optional remote URL fallback if neither localPath nor base64 was pre-downloaded. */
  readonly url?: string;
  /** Optional extracted video keyframe JPEG paths on disk for vision-capable models. */
  readonly keyframePaths?: readonly string[];
  /** Optional descriptive caption (e.g. sticker summary or email cid context). */
  readonly caption?: string;
  /** Optional QQ face/sticker ID. */
  readonly emojiId?: string;
}

export type OutboundFileAttachmentKind = "auto" | "image" | "file" | "video" | "audio";

export interface OutboundFileAttachment {
  readonly path: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly kind?: OutboundFileAttachmentKind;
}

export interface PluginChiefReplyRequest {
  /** Verified caller scope enforced at the plugin boundary (`owner_chief` or `qq_group:<gid>`). */
  readonly callerScope: CallerScope;
  /** Inbound user message plain text (may be empty when `attachments` is non-empty). */
  readonly message: string;
  /** Origin channel identifier for tone and formatting guidance. */
  readonly channel: "qq_private" | "qq_group" | "generic";
  readonly senderId?: string;
  readonly senderName?: string;
  readonly senderRole?: "owner" | "admin" | "member";
  /**
   * Strictly host-verified owner identity flag (`true` ONLY when plugin/daemon verified
   * `senderId === configuredOwnerQqId` on a trusted channel; stripped to `false` for untrusted callers).
   */
  readonly ownerVerified?: boolean;
  readonly groupId?: string;
  readonly messageId?: string;
  readonly correlationId?: string;
  readonly intent?: string;
  readonly groupContext?: PluginChiefReplyGroupContext;
  readonly attachments?: ReadonlyArray<InboundMediaAttachment>;
  /** Scope-filtered sticker catalog available for this turn (supports both private DM and group). */
  readonly availableStickers?: ReadonlyArray<{
    readonly id: string;
    readonly emotion: string;
    readonly scenes: readonly string[];
    readonly caption: string;
  }>;
}

export interface PluginChiefReplyResult {
  readonly ok: boolean;
  readonly reply: string;
  readonly accepted?: boolean;
  readonly fastAck?: boolean;
  readonly correlationId?: string;
  readonly threadId?: string;
  readonly runId?: string;
  readonly secretaryName?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly sessionId?: string;
  readonly error?: string;
}

export type QqOutboundDeliveryMode = "auto" | "text" | "forward" | "card";

export interface PluginQqGroupMessageMeta {
  readonly correlationId?: string;
  readonly source?: string;
  readonly segmented?: boolean;
  readonly replyToMessageId?: string;
  readonly atUserId?: string;
  readonly deliveryMode?: QqOutboundDeliveryMode;
  readonly forwardTitle?: string;
  readonly ownerAuthorized?: boolean;
  readonly voice?: boolean;
  readonly voiceText?: string;
  readonly attachments?: ReadonlyArray<OutboundFileAttachment>;
}

export interface PluginQqPrivateMessageMeta {
  readonly correlationId?: string;
  readonly source?: string;
  readonly segmented?: boolean;
  readonly replyToMessageId?: string;
  readonly deliveryMode?: QqOutboundDeliveryMode;
  readonly forwardTitle?: string;
  readonly voice?: boolean;
  readonly voiceText?: string;
  readonly attachments?: ReadonlyArray<OutboundFileAttachment>;
}

export interface PluginQqNativeActionRequest {
  readonly action:
    | "get_group_list"
    | "get_group_info"
    | "get_group_member_list"
    | "get_group_member_info"
    | "get_group_msg_history"
    | "get_msg"
    | "get_forward_msg"
    | "send_forward"
    | "send_forward_msg"
    | "send_poke"
    | "react_emoji"
    | "set_msg_emoji_like"
    | "delete_msg"
    | "set_essence_msg"
    | "delete_essence_msg"
    | "set_group_card"
    | "set_group_ban"
    | "set_group_whole_ban"
    | "upload_group_file"
    | "get_friend_list"
    | "get_stranger_info";
  readonly groupId?: string;
  readonly userId?: string;
  readonly messageId?: string;
  readonly forwardId?: string;
  readonly emojiId?: string;
  readonly card?: string;
  readonly text?: string;
  readonly filePath?: string;
  readonly fileName?: string;
  readonly durationSec?: number;
  readonly durationSeconds?: number;
  readonly enable?: boolean;
  readonly count?: number;
  readonly title?: string;
  readonly nodes?: ReadonlyArray<{
    readonly senderName?: string;
    readonly senderId?: string;
    readonly text?: string;
    readonly imagePath?: string;
  }>;
}

export interface PluginQqNativeActionResult {
  readonly ok: boolean;
  readonly action?: string;
  readonly unsupported?: boolean;
  readonly data?: unknown;
  readonly detail?: string;
  readonly error?: string;
}

export interface PluginQqOutboundHandlers {
  readonly sendPrivateMessage: (
    userId: string,
    text: string,
    meta?: PluginQqPrivateMessageMeta,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly sendGroupMessage?: (
    groupId: string,
    text: string,
    meta?: PluginQqGroupMessageMeta,
  ) => Promise<{ readonly ok: boolean; readonly mode?: string; readonly error?: string }>;
  readonly sendGroupAnnouncement: (
    groupId: string,
    text: string,
    options?: { readonly title?: string; readonly preferQqNotice?: boolean },
  ) => Promise<{
    readonly ok: boolean;
    readonly mode?: "qq_notice" | "group_broadcast" | "local_only";
    readonly noticeId?: string;
    readonly error?: string;
  }>;
  readonly executeNativeAction?: (
    request: PluginQqNativeActionRequest,
  ) => Promise<PluginQqNativeActionResult>;
  readonly getStatus?: () => {
    readonly connected: boolean;
    readonly ownerQqId?: string;
    readonly authorizedGroupCount: number;
    readonly authorizedGroups?: readonly string[];
  };
}

export interface QqGroupComplianceSnapshot {
  readonly effectiveProvider: string;
  readonly effectiveModel?: string;
  readonly usesFallbackEngine: boolean;
  readonly authMode:
    | "api_or_custom"
    | "local"
    | "subscription_oauth"
    | "unauthenticated"
    | "unknown";
  readonly isPersonalSubscription: boolean;
  readonly isGooglePersonalSubscription: boolean;
  readonly waiverSigned: boolean;
  readonly allowExternalSubscriptionAgentsInSwarm: boolean;
  /** True when the effective QQ group engine requires strictly owner-only responder allowlist (cannot add others or switch to "all"). */
  readonly ownerOnlyLockRequired: boolean;
  readonly canAddOtherResponders: boolean;
  readonly multiUserBlockedReason?: string;
  readonly summary: string;
}

export interface PluginHostBridge {
  /** Local Daemon HTTP base URL (e.g. `http://127.0.0.1:<port>`). */
  readonly getDaemonUrl?: () => string | undefined;
  /**
   * Local Daemon Bearer token for loopback requests (standalone/out-of-process hosts only).
   * The in-process hosted bridge intentionally omits it: plugins use scoped bridge calls instead of the full owner token.
   */
  readonly getDaemonToken?: () => string | undefined;
  /** Per-plugin scoped Daemon token (revoked on unload); preferred over the full owner token for HTTP fallbacks. */
  readonly getScopedDaemonToken?: () => string | undefined;
  /** Authoritative single source of truth for QQ group subscription compliance & responder allowlist lock. */
  readonly getQqGroupCompliance?: () =>
    | Promise<QqGroupComplianceSnapshot>
    | QqGroupComplianceSnapshot;
  /** Scope-isolated memory query executed against the Daemon SQLite memory engine. */
  readonly queryMemory?: (request: MemoryQueryRequest) => Promise<MemoryQueryResponse>;
  /** Invokes the configured Chief Secretary engine with AGENTS.md identity & scoped memory. */
  readonly askChief?: (request: PluginChiefReplyRequest) => Promise<PluginChiefReplyResult>;
  /** Pushes an async owner-scoped QQ private message back through the active QQ plugin bridge. */
  readonly sendQqPrivateMessage?: (
    userId: string,
    text: string,
    meta?: PluginQqPrivateMessageMeta,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  /** Pushes an owner-authorized message/forward/attachments to a whitelisted QQ group. */
  readonly sendQqGroupMessage?: (
    groupId: string,
    text: string,
    meta?: PluginQqGroupMessageMeta,
  ) => Promise<{ readonly ok: boolean; readonly mode?: string; readonly error?: string }>;
  /** Publishes an owner-authorized announcement to a whitelisted QQ group (never callable by group chat). */
  readonly sendQqGroupAnnouncement?: (
    groupId: string,
    text: string,
    options?: { readonly title?: string; readonly preferQqNotice?: boolean },
  ) => Promise<{
    readonly ok: boolean;
    readonly mode?: "qq_notice" | "group_broadcast" | "local_only";
    readonly noticeId?: string;
    readonly error?: string;
  }>;
  /** Executes a whitelisted native OneBot v11 action on behalf of the owner Chief Secretary. */
  readonly executeQqNativeAction?: (
    request: PluginQqNativeActionRequest,
  ) => Promise<PluginQqNativeActionResult>;
  /** Registers active QQ plugin outbound handlers with the Daemon host (returns cleanup disposer). */
  readonly registerQqOutboundHandlers?: (handlers: PluginQqOutboundHandlers) => () => void;
  /** Dispatches a coding/factory thread through Daemon's dual-track Parameter Backdoor. */
  readonly dispatchThread?: (request: DispatchThreadRequest) => Promise<{
    readonly ok: boolean;
    readonly httpStatus: number;
    readonly envelope?: PrismuxDispatchEnvelope;
    readonly errorCode?: string;
    readonly errorMessage?: string;
  }>;
}

export interface PluginContext {
  readonly manifest: PluginManifest;
  readonly realm: PluginRealm;
  readonly distribution: PluginDistribution;
  /**
   * Persistent per-plugin user data directory (e.g. `~/.prismux/plugin-data/<pluginId>`),
   * physically decoupled from the atomically-replaced code directory (`installPath`) so
   * plugin upgrades never wipe user configuration or runtime state.
   */
  readonly dataDir?: string;
  /** Optional host runtime bridge supplied by Prismux Daemon for Chief/Memory/Dispatch access. */
  readonly host?: PluginHostBridge;
  effect(disposable: PluginDisposable): void;
  credentials: PluginCredentialsHandle;
  logger: PluginLogger;
  onHook?(
    event: LifecycleHookEvent,
    handler: (
      context: HookInvocationContext,
    ) => Promise<HookExecutionResult | void> | HookExecutionResult | void,
  ): void;
  registerRoute?(method: "GET" | "POST" | "PUT" | "DELETE", path: string, handler: unknown): void;
  registerPanel?(panelId: string, definition: { title: string; component?: unknown }): void;
}

export interface PrismuxPluginModule {
  manifest: PluginManifest;
  apply(ctx: PluginContext): void | Promise<void>;
}
