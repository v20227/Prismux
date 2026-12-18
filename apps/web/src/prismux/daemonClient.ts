export interface DaemonConnectionInfo {
  baseUrl: string;
  token: string;
  ready: boolean;
}

// @effect-diagnostics-next-line extendsNativeError:off -- Standard HTTP client error outside Effect runtime.
export class PrismuxDaemonError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, options: { status: number; code: string; details?: unknown }) {
    super(message);
    this.name = "PrismuxDaemonError";
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
  }
}

export interface WallpaperImportPayload {
  sourcePath?: string;
  fileName?: string;
  base64?: string;
  title?: string;
}

export interface DaemonWallpaperItemDto {
  id: string;
  title: string;
  type: "scene" | "web" | "video" | "image";
  source: "steam" | "custom" | "builtin";
  previewUrl: string | null;
  mediaUrl: string | null;
  webEntryUrl?: string | null;
  filePath: string | null;
  dirPath?: string | null;
  width: number | null;
  height: number | null;
  orientation: "landscape" | "portrait" | "square" | "unknown";
  contentRating: "everyone" | "pg13" | "mature" | "unrated";
  userProperties?: Array<{
    name: string;
    ptype: string;
    text: string;
    order: number;
    value: string | number | boolean | null;
    defaultValue: string | number | boolean | null;
    overridden: boolean;
    condition?: string;
    min?: number;
    max?: number;
    step?: number;
    options?: Array<{
      label: string;
      value: string | number | boolean;
      condition?: string;
    }>;
    fileType?: string;
  }>;
  tags?: string[];
  schemeColor?: string | null;
  builtinSceneId?: "aurora-prism" | "midnight-abyss" | "liquid-silk" | "cyber-twilight";
  sceneLiveSupported?: boolean;
  webLiveSupported?: boolean;
  fileSize?: number;
  mtimeMs?: number;
}

export interface DaemonWallpaperInventoryResponse {
  ok?: boolean;
  schemaVersion: number;
  scannedAt: number;
  customWallpaperDir: string;
  customDirs: string[];
  steamRootOverride: string;
  steamRoots: string[];
  workshopDirs: string[];
  items: DaemonWallpaperItemDto[];
  totalCount: number;
}

export interface DaemonWallpaperImportResponse {
  ok: boolean;
  item: DaemonWallpaperItemDto;
  inventory?: DaemonWallpaperInventoryResponse;
}

export interface DaemonSystemFontsResponse {
  ok?: boolean;
  fonts: string[];
  approximate?: boolean;
  source?: string;
  cached?: boolean;
}

export interface DaemonThinkingGifUploadPayload {
  gifBase64: string;
  staticPngBase64?: string;
  width?: number;
  height?: number;
  originalWidth?: number;
  originalHeight?: number;
  originalBytes?: number;
  optimizedBytes?: number;
  frameCount?: number;
  pixelCrisp?: boolean;
  displaySizePx?: number;
}

export interface DaemonThinkingGifUploadResponse {
  ok: boolean;
  revision?: string;
  animatedUrl?: string;
  gifUrl?: string;
  staticUrl?: string;
  meta?: {
    revision?: string;
    width?: number;
    height?: number;
    gifBytes?: number;
    staticPngBytes?: number;
  };
  thinkingIndicator?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DaemonThinkingGifDeleteResponse {
  ok: boolean;
  deleted?: boolean;
  removed?: boolean;
  thinkingIndicator?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DaemonChiefSlotDto {
  threadId: string;
  provider: string;
  activeProvider?: string;
  secretaryName?: string;
  avatarRevision?: string | null;
  serverEnvironmentId?: string;
  serverProjectId?: string;
  serverThreadId?: string;
  agentsMdPath?: string;
  workspacePath?: string;
  model?: string;
  reasoningEffort?: string;
  defaultEffort?: string;
  qqGroupFallbackProvider?: string;
  qqGroupFallbackModel?: string;
  status?: string;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface DaemonChiefStatusResponse {
  ok: boolean;
  slot: DaemonChiefSlotDto;
  secretaryName?: string;
  avatarRevision?: string | null;
  agentsMdPath?: string;
  dialMode: "agent" | "oracle" | "review";
  availableProviders?: string[];
  availableDialModes?: Array<"agent" | "oracle" | "review">;
  coreConnected?: boolean;
  t3Connected?: boolean;
}

export interface DaemonChiefProfileUpdateResponse {
  ok: boolean;
  slot: DaemonChiefSlotDto;
  secretaryName: string;
  avatarRevision?: string | null;
  agentsMdPath: string;
}

export interface DaemonChiefAvatarUploadResponse {
  ok: boolean;
  avatarRevision: string;
  meta?: {
    revision: string;
    sha256: string;
    bytes: number;
    contentType: string;
    width?: number;
    height?: number;
    updatedAt: number;
  };
  slot?: DaemonChiefSlotDto;
}

export interface DaemonChiefAvatarDeleteResponse {
  ok: boolean;
  removed?: boolean;
  avatarRevision: null;
  slot?: DaemonChiefSlotDto;
}

export interface DaemonChiefAgentsMdResponse {
  ok: boolean;
  path: string;
  content: string;
  secretaryName: string;
  updatedAt: number;
  exists: boolean;
  isDefaultTemplate?: boolean;
}

export interface DaemonMemoryStatsResponse {
  ok: boolean;
  callerScope: string;
  totalEntries: number;
  vectorSearchEnabled: boolean;
  retrievalMode?: "fts5+sqlite-vec" | "fts5-only";
  sqliteVecLoaded?: boolean;
  byNamespace: Record<string, number>;
  byKind: Record<string, number>;
  latestUpdatedAt: number | null;
  dbSizeBytes?: number | null;
  dbPath?: string;
}

export type DaemonMemoryKind =
  | "episodic"
  | "fact"
  | "preference"
  | "member_profile"
  | "handoff_note";

export interface DaemonMemorySearchItemDto {
  id: string;
  namespace: string;
  kind: DaemonMemoryKind | string;
  title?: string;
  content: string;
  tags?: string[];
  sourceRef?: string | null;
  importance?: number;
  score?: number;
  createdAt?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface DaemonMemorySearchResponse {
  ok: boolean;
  callerScope?: string;
  query?: string;
  hits?: DaemonMemorySearchItemDto[];
  results: DaemonMemorySearchItemDto[];
  items?: DaemonMemorySearchItemDto[];
  total?: number;
  totalCandidates?: number;
  degradedToFtsOnly?: boolean;
}

export interface DaemonMemoryUpsertRequest {
  id?: string;
  namespace: string;
  kind: DaemonMemoryKind;
  title: string;
  content: string;
  tags?: string[];
  sourceRef?: string | null;
  dedupeBySourceRef?: boolean;
  importance?: number;
  machineId?: string;
  callerScope?: string;
}

export interface DaemonMemoryUpsertResponse {
  ok: boolean;
  entry?: DaemonMemorySearchItemDto;
  id?: string;
  [key: string]: unknown;
}

export interface DaemonMemoryDeleteResponse {
  ok: boolean;
  deleted?: boolean;
  id?: string;
  deletedAt?: number;
  [key: string]: unknown;
}

export type DaemonChiefSessionSource =
  | "chief_direct"
  | "qq_private"
  | "qq_group"
  | "email"
  | "overnight_factory"
  | "dispatch_task"
  | "chief_dream";

export type DaemonChiefSessionRoutingMode = "chief_main_thread" | "isolated_session";

export type DaemonChiefSessionStatus = "active" | "archived";

export type DaemonChiefSessionArchiveReason =
  | "token_limit"
  | "turn_limit"
  | "size_limit"
  | "idle_timeout"
  | "quota_pressure"
  | "provider_switch"
  | "manual"
  | "completed";

export type DaemonChiefDreamMode = "nightly" | "idle" | "off";

export type DaemonChiefMemoryNoiseCategory =
  | "obsolete_history"
  | "pure_negative_constraint"
  | "mechanical_scaffold";

export interface DaemonChiefDreamPolicyDto {
  mode: DaemonChiefDreamMode;
  nightlyTime: string;
  activeWindowStart: string;
  activeWindowEnd: string;
  idleTriggerMinutes: number;
  idleCooldownMinutes: number;
}

export interface DaemonChiefDreamRunActionDto {
  entryId: string;
  namespace: string;
  title: string;
  action: "cleaned" | "merged" | "removed";
  categories: DaemonChiefMemoryNoiseCategory[];
  mergedFromIds?: string[];
  note: string;
}

export interface DaemonChiefDreamRunReportDto {
  runId: string;
  trigger: "nightly" | "idle" | "manual";
  startedAt: number;
  completedAt: number;
  namespacesProcessed: string[];
  scannedEntries: number;
  cleanedEntries: number;
  mergedClusters: number;
  mergedRemovedEntries: number;
  removedNoiseEntries: number;
  noiseCounts: {
    obsoleteHistory: number;
    pureNegativeConstraint: number;
    mechanicalScaffold: number;
  };
  actions: DaemonChiefDreamRunActionDto[];
  summary: string;
}

export interface DaemonChiefDreamStatusResponse {
  ok: boolean;
  policy: DaemonChiefDreamPolicyDto;
  running: boolean;
  lastRunAt: number | null;
  lastReport: DaemonChiefDreamRunReportDto | null;
  history: DaemonChiefDreamRunReportDto[];
  lastSecretaryActivityAt: number | null;
  nextScheduledHint: string;
}

export interface DaemonChiefDreamMutateResponse {
  ok: boolean;
  policy?: DaemonChiefDreamPolicyDto;
  report?: DaemonChiefDreamRunReportDto;
  status?: DaemonChiefDreamStatusResponse;
}

export interface DaemonChiefSessionTurnDto {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  provider?: string;
  model?: string;
  senderName?: string;
  cacheReused?: boolean;
  estimatedTokens: number;
  bytes: number;
}

export interface DaemonChiefSessionSummaryDto {
  id: string;
  scopeKey: string;
  callerScope: string;
  source: DaemonChiefSessionSource;
  routingMode?: DaemonChiefSessionRoutingMode;
  status: DaemonChiefSessionStatus;
  title: string;
  summary: string;
  secretaryName: string;
  provider: string;
  model?: string;
  providerSessionId?: string | null;
  externalRefId?: string | null;
  groupId?: string | null;
  workspacePath?: string | null;
  turnCount: number;
  cacheReuseCount: number;
  estimatedTokens: number;
  sizeBytes: number;
  createdAt: number;
  lastActiveAt: number;
  archivedAt: number | null;
  archiveReason?: DaemonChiefSessionArchiveReason | null;
  memoryDistilledEntryId?: string | null;
  directRememberedCount?: number;
}

export interface DaemonChiefSessionDetailDto extends DaemonChiefSessionSummaryDto {
  turns: DaemonChiefSessionTurnDto[];
}

export interface DaemonChiefSessionPolicyDto {
  autoCleanupEnabled: boolean;
  cleanupIntervalMinutes: number;
  maxSessionTokens: number;
  maxSessionTurns: number;
  maxSessionBytes: number;
  idleArchiveHours: number;
  maxTotalStorageMb: number;
  archiveRetentionDays: number;
  maxArchivedSessions: number;
  distillMemoryOnArchive: boolean;
  autoRememberExplicitIntent: boolean;
  dream: DaemonChiefDreamPolicyDto;
}

export interface DaemonChiefSessionSweepResultDto {
  ranAt: number;
  archivedCount: number;
  purgedCount: number;
  freedTokens: number;
  freedBytes: number;
  memoryNotesDistilled: number;
  totalTokensAfter: number;
  totalBytesAfter: number;
}

export interface DaemonChiefSessionStorageSummaryDto {
  totalTokens: number;
  activeTokens: number;
  archivedTokens: number;
  singleSessionTokenLimit: number;
  totalBytes: number;
  activeBytes: number;
  archivedBytes: number;
  quotaBytes: number;
  usagePercent: number;
  archiveCountCap: number;
  archiveCountPercent: number;
  archiveRetentionDays: number;
  activeCount: number;
  archivedCount: number;
  totalSessions: number;
  chiefMainRoutedCount?: number;
  chiefMainRoutedBytes?: number;
  totalTurns: number;
  totalCacheReuseHits: number;
  lastSweepAt: number | null;
  lastSweepResult: DaemonChiefSessionSweepResultDto | null;
}

export interface DaemonChiefSessionListResponse {
  ok: boolean;
  sessions: DaemonChiefSessionSummaryDto[];
  storage: DaemonChiefSessionStorageSummaryDto;
  policy: DaemonChiefSessionPolicyDto;
}

export interface DaemonChiefSessionDetailResponse {
  ok: boolean;
  session: DaemonChiefSessionDetailDto;
}

export interface DaemonChiefSessionMutateResponse {
  ok: boolean;
  session?: DaemonChiefSessionSummaryDto;
  policy?: DaemonChiefSessionPolicyDto;
  sweep?: DaemonChiefSessionSweepResultDto;
  deletedCount?: number;
  freedTokens?: number;
  freedBytes?: number;
  storage?: DaemonChiefSessionStorageSummaryDto;
}

export interface DaemonSyncStatusResponse {
  ok: boolean;
  status: Record<string, unknown>;
  syncMatrix: Record<string, { upload: boolean; download: boolean }>;
  vaultPaths?: Record<string, unknown>;
  channels: {
    webdav: (Record<string, unknown> & { enabled?: boolean; hasSecret?: boolean }) | null;
    s3: (Record<string, unknown> & { enabled?: boolean; hasSecret?: boolean }) | null;
    github: (Record<string, unknown> & { enabled?: boolean; hasSecret?: boolean }) | null;
  };
  hasPassphrase?: boolean;
  configPath?: string;
}

export interface DaemonPluginCatalogEntryDto {
  id: string;
  name?: string;
  title?: string;
  packageName?: string;
  description?: string;
  version: string;
  engines?: Record<string, string>;
  realms?: string[];
  permissions?: string[];
  modelVisible?: boolean;
  sha256?: string;
  bytes?: number;
  status?: string;
  installed?: boolean;
  enabled?: boolean;
  mounted?: boolean;
  installedVersion?: string;
  distribution?: string;
  [key: string]: unknown;
}

export interface DaemonRetiredPluginEntryDto {
  id: string;
  packageName: string;
  titleZh?: string;
  titleEn?: string;
  status: "deprecated";
  replacedByBuiltin: true;
  noticeZh: string;
  noticeEn: string;
  detailZh?: string;
  detailEn?: string;
}

export interface DaemonPluginCatalogResponse {
  ok: boolean;
  schemaVersion?: number;
  generatedAt?: string;
  officialCatalogPath?: string;
  plugins: DaemonPluginCatalogEntryDto[];
  retiredPlugins?: DaemonRetiredPluginEntryDto[];
  installedCount?: number;
}

export interface DaemonInstalledPluginDto {
  manifest: {
    id: string;
    name?: string;
    version: string;
    description?: string;
    realms?: string[];
    permissions?: string[];
    modelVisible?: boolean;
    [key: string]: unknown;
  };
  enabled: boolean;
  mounted?: boolean;
  distribution?: string;
  installedAt?: string | number;
  source?: string;
  [key: string]: unknown;
}

export interface DaemonInstalledPluginsResponse {
  ok: boolean;
  plugins: DaemonInstalledPluginDto[];
  totalCount: number;
}

export type DaemonDiagnosticsStatus = "ok" | "degraded" | "error";

export interface DaemonDiagnosticsItemDto {
  id: string;
  category: string;
  name: string;
  status: DaemonDiagnosticsStatus;
  summary: string;
  detail?: string;
  fixAction?: string;
  fixCommand?: string;
  settingsRoute?: string;
  version?: string | null;
  latencyMs?: number | null;
  [key: string]: unknown;
}

export interface DaemonDiagnosticsGroupDto {
  id: string;
  label?: string;
  title?: string;
  status?: DaemonDiagnosticsStatus;
  items: DaemonDiagnosticsItemDto[];
  [key: string]: unknown;
}

export interface DaemonDiagnosticsServicesResponse {
  ok?: boolean;
  checkedAt: number;
  durationMs?: number;
  cached?: boolean;
  groups?: DaemonDiagnosticsGroupDto[];
  items: DaemonDiagnosticsItemDto[];
  summary?: {
    total?: number;
    ok?: number;
    degraded?: number;
    error?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface DaemonSyncTriggerRequest {
  channels?: Array<"webdav" | "s3" | "github">;
  direction?: "both" | "upload" | "download";
  force?: boolean;
  [key: string]: unknown;
}

export interface DaemonSyncChannelResultDto {
  channel: string;
  ok: boolean;
  latencyMs?: number | null;
  message?: string;
  error?: string;
  uploaded?: number;
  downloaded?: number;
  [key: string]: unknown;
}

export interface DaemonSyncNowResponse {
  ok: boolean;
  syncedAt?: number;
  timestamp?: number;
  uploaded?: number;
  downloaded?: number;
  channels?: DaemonSyncChannelResultDto[] | Record<string, unknown>;
  results?: DaemonSyncChannelResultDto[] | Record<string, unknown>;
  error?: string;
  message?: string;
  [key: string]: unknown;
}

export interface DaemonSyncTestRequest {
  channels?: Array<"webdav" | "s3" | "github">;
  [key: string]: unknown;
}

export interface DaemonSyncTestResponse {
  ok: boolean;
  testedAt?: number;
  timestamp?: number;
  channels?: DaemonSyncChannelResultDto[] | Record<string, unknown>;
  results?: DaemonSyncChannelResultDto[] | Record<string, unknown>;
  error?: string;
  message?: string;
  [key: string]: unknown;
}

export type DaemonUpdateChannel = "stable" | "prerelease";

export type DaemonUpdatePackageKind =
  | "setup-exe"
  | "portable-zip"
  | "split-7z-exe"
  | "mac-dmg"
  | "mac-zip"
  | "linux-appimage"
  | "linux-deb";

export interface DaemonUpdateSplitPartDto {
  name: string;
  url: string;
  size?: number;
}

export interface DaemonUpdateAssetDto {
  name: string;
  kind: DaemonUpdatePackageKind | string;
  downloadUrl?: string;
  effectiveUrl: string;
  sizeBytes?: number | null;
  totalBytes?: number | null;
  sha256?: string | null;
  expectedSha256?: string | null;
  sha256Url?: string;
  sha256SourceUrl?: string;
  expectedExeName?: string;
  parts?: DaemonUpdateSplitPartDto[];
  source: "github" | "gitee" | string;
  [key: string]: unknown;
}

export interface DaemonUpdateDownloadProgressDto {
  stage?: "idle" | "downloading" | "extracting" | "verifying" | "ready" | "error" | string;
  phase?: string;
  percent?: number | null;
  bytesDownloaded?: number;
  totalBytes?: number | null;
  currentPart?: number;
  totalParts?: number;
  partName?: string;
  message?: string;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface DaemonUpdateDownloadResultDto {
  downloadedAt?: number;
  version?: string;
  assetName?: string;
  filePath: string;
  bytesDownloaded?: number;
  totalBytes?: number | null;
  resumedFromBytes?: number;
  sha256: string;
  verified?: boolean;
  sourceUsed?: "github" | "gitee" | string;
  usedFallbackSource?: boolean;
  downloadUrl?: string;
  [key: string]: unknown;
}

export interface DaemonUpdaterStatusResponse {
  ok?: boolean;
  currentVersion?: string;
  portableMode?: boolean;
  policy?: Record<string, unknown>;
  route?: Record<string, unknown>;
  checking?: boolean;
  downloading?: boolean;
  installState?: string;
  progress?: DaemonUpdateDownloadProgressDto | null;
  downloadedFilePath?: string | null;
  downloadedSha256?: string | null;
  lastCheck?: Record<string, unknown> | null;
  lastDownload?: DaemonUpdateDownloadResultDto | null;
  lastProbe?: Record<string, unknown> | null;
  lastError?: string | null;
  autoCheckEnabled?: boolean;
  nextAutoCheckAt?: number | null;
  [key: string]: unknown;
}

export interface DaemonUpdaterDownloadRequest {
  kind?: DaemonUpdatePackageKind;
  destDir?: string;
  sourceOverride?: "github" | "gitee";
  assetName?: string;
  [key: string]: unknown;
}

export interface DaemonUpdaterEvent {
  event: string;
  id?: string;
  data: unknown;
  rawData: string;
  receivedAt: number;
}

export interface DaemonUpdaterEventsOptions {
  onError?: (error: unknown) => void;
  onOpen?: () => void;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  maxReconnectAttempts?: number;
  signal?: AbortSignal;
}

export interface DaemonSystemPortEntryDto {
  id?: string;
  port: number;
  pid: number;
  processName: string;
  host?: string;
  bindHost?: string;
  connectHost?: string;
  address?: string;
  protocol?: string;
  serviceProtocol?: "http" | "https" | "unknown";
  url?: string;
  cwd?: string | null;
  scope: "workspace" | "external";
  workspace?: string | null;
  attributionConfidence?: "cwd" | "command" | "none";
  isContainer?: boolean;
  isDeviceToolchain?: boolean;
  deviceRole?:
    | "emulator-adb"
    | "emulator-console"
    | "emulator-grpc"
    | "emulator-netsim"
    | "adb-server"
    | "device-hub"
    | "agent-device";
  protected: boolean;
  protectedReason?: string;
  [key: string]: unknown;
}

export interface DaemonSystemPortsResponse {
  ok?: boolean;
  scannedAt?: number;
  workspace?: string | null;
  unavailableReason?: string | null;
  ports: DaemonSystemPortEntryDto[];
  [key: string]: unknown;
}

export interface DaemonKillSystemPortResponse {
  ok: boolean;
  pid: number;
  killed?: boolean;
  message?: string;
  error?: string;
  [key: string]: unknown;
}

export type DaemonOvernightInboundMode = "gmail-oauth2" | "imap";
export type DaemonOvernightEmailProvider = "imap_smtp" | "gmail_oauth2" | "agent_mail";
export type DaemonOvernightMailPreset =
  | "gmail"
  | "qq"
  | "agent_mail"
  | "outlook"
  | "netease"
  | "163"
  | "126"
  | "custom";
export type DaemonOvernightWindowMode = "scheduled" | "always";
export type DaemonOvernightExecutionStage =
  | "queued"
  | "preparing_worktree"
  | "running_agent"
  | "verifying"
  | "reporting"
  | "completed"
  | "failed"
  | "cancelled";
export type DaemonOvernightRunStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "blocked_whitelist"
  | "blocked_policy"
  | "awaiting_human_confirmation"
  | "skipped";

export interface DaemonOvernightGmailConfigDto {
  clientId: string;
  redirectUri: string;
  boundEmail: string;
  connected: boolean;
  connectedAt: number | null;
  lastHistoryId?: string;
}

export interface DaemonOvernightImapSmtpConfigDto {
  preset: DaemonOvernightMailPreset;
  email: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUsername: string;
  mailbox: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUsername: string;
  fromName: string;
  useSeparateSmtpPassword?: boolean;
}

export interface DaemonOvernightCircuitBreakerConfigDto {
  taskTimeoutMinutes: number;
  maxRetries: number;
  cooldownSeconds: number;
  consecutiveFailureThreshold: number;
  tripPauseMinutes: number;
  dailyTaskCap: number;
}

export interface DaemonOvernightCircuitBreakerStateDto {
  dayKey: string;
  dailyRuns: number;
  consecutiveFailures: number;
  lastRunStartedAt: number | null;
  lastRunCompletedAt: number | null;
  pausedUntil: number | null;
  lastTripReason: string | null;
}

export interface DaemonOvernightCircuitBreakerSnapshotDto {
  config: DaemonOvernightCircuitBreakerConfigDto;
  state: DaemonOvernightCircuitBreakerStateDto;
  tripped: boolean;
  effectiveDailyCapForAgy: number;
  remainingDailyRuns: number;
  cooldownRemainingMs: number;
  pauseRemainingMs: number;
}

export type DaemonOvernightEmailIntakeMode = "unified_chief" | "factory_tag_only";

export interface DaemonOvernightStrategyConfigDto {
  triggerTag: string;
  emailIntakeMode?: DaemonOvernightEmailIntakeMode;
  allowedSenders: string[];
  windowMode: DaemonOvernightWindowMode;
  windowStart: string;
  windowEnd: string;
  pollIntervalMinutes: number;
  targetWorkspaceDir: string;
  agentProvider: string;
  agentModel: string;
  oracleReviewEnabled: boolean;
  localWorktreeOnlyNoPush: boolean;
  circuitBreaker?: DaemonOvernightCircuitBreakerConfigDto;
}

export interface DaemonOvernightConfigDto {
  schemaVersion: 1;
  updatedAt: number;
  enabled: boolean;
  emailEnabled?: boolean;
  mode: DaemonOvernightInboundMode;
  emailProvider?: DaemonOvernightEmailProvider;
  agentMailAddress?: string;
  testRecipient?: string;
  gmail: DaemonOvernightGmailConfigDto;
  imapSmtp: DaemonOvernightImapSmtpConfigDto;
  strategy: DaemonOvernightStrategyConfigDto;
}

export interface DaemonOvernightAgentMailStatusDto {
  cliInstalled: boolean;
  installed?: boolean;
  version?: string | null;
  cliPath?: string;
  binaryPath?: string | null;
  loggedIn?: boolean;
  authorizedEmail?: string | null;
  address?: string | null;
  configured?: boolean;
  scopes?: string[];
  dailySendQuota?: number | null;
  authInProgress?: boolean;
  pendingAuthUrl?: string | null;
  lastError?: string | null;
}

export interface DaemonOvernightMailStatusDto {
  activeProvider: DaemonOvernightEmailProvider;
  configured: boolean;
  ready: boolean;
  address: string | null;
  inboundReady: boolean;
  outboundReady: boolean;
  detectedAgentMailReady: boolean;
  detectedAgentMailAddress: string | null;
  label: string;
  summary: string;
}

export interface DaemonOvernightSecretPresenceDto {
  hasGmailClientSecret: boolean;
  hasGmailRefreshToken: boolean;
  hasImapPassword: boolean;
  hasSmtpPassword: boolean;
}

export interface DaemonOvernightMailProbeChannelDto {
  ok: boolean;
  latencyMs: number;
  message: string;
  detail?: string;
  hint?: string;
}

export interface DaemonOvernightMailTestResponse {
  ok: boolean;
  mode: DaemonOvernightInboundMode;
  emailProvider?: DaemonOvernightEmailProvider;
  checkedAt: number;
  durationMs: number;
  inbound: DaemonOvernightMailProbeChannelDto;
  outbound: DaemonOvernightMailProbeChannelDto;
  message: string;
  installed?: boolean;
  version?: string | null;
  cliPath?: string;
  binaryPath?: string | null;
  loggedIn?: boolean;
  configured?: boolean;
  authorizedEmail?: string | null;
  address?: string | null;
  authUrl?: string | null;
  authInProgress?: boolean;
  stdout?: string;
  stderr?: string;
  agentMail?: DaemonOvernightAgentMailStatusDto;
}

export interface DaemonOvernightConfigSnapshot {
  ok: true;
  config: DaemonOvernightConfigDto;
  secrets: DaemonOvernightSecretPresenceDto;
  credentialsFile: string;
  agentMail?: DaemonOvernightAgentMailStatusDto;
  mailStatus?: DaemonOvernightMailStatusDto;
  runtime: {
    pollerActive: boolean;
    emailPollerActive?: boolean;
    factoryActive?: boolean;
    inAllowedWindow: boolean;
    oauthPending: boolean;
    lastPollAt: number | null;
    lastPollError: string | null;
    lastTestResult: DaemonOvernightMailTestResponse | null;
    runsCount: number;
    activeRunsCount?: number;
    tasksCount?: number;
    circuitBreaker?: DaemonOvernightCircuitBreakerSnapshotDto;
  };
}

export interface DaemonOvernightConfigPatch {
  enabled?: boolean;
  emailEnabled?: boolean;
  mode?: DaemonOvernightInboundMode;
  emailProvider?: DaemonOvernightEmailProvider;
  agentMailAddress?: string;
  testRecipient?: string;
  agentMailAction?: "status" | "install" | "login";
  gmail?: Partial<Pick<DaemonOvernightGmailConfigDto, "clientId" | "redirectUri" | "boundEmail">>;
  imapSmtp?: Partial<DaemonOvernightImapSmtpConfigDto>;
  strategy?: Partial<DaemonOvernightStrategyConfigDto>;
  secrets?: {
    gmailClientSecret?: string;
    gmailRefreshToken?: string;
    imapPassword?: string;
    smtpPassword?: string;
  };
  clearSecrets?: {
    gmailClientSecret?: boolean;
    gmailRefreshToken?: boolean;
    imapPassword?: boolean;
    smtpPassword?: boolean;
  };
}

export interface DaemonOvernightTestReportResponse {
  ok: true;
  messageId: string;
  recipient: string;
  testRecipient?: string;
  provider: string;
  sentAt: number;
  subject: string;
  htmlPreviewLength: number;
  message: string;
}

export interface DaemonOvernightRunLogEntryDto {
  timestamp: number;
  level: "info" | "warn" | "error";
  stage: DaemonOvernightExecutionStage;
  message: string;
}

export interface DaemonOvernightChangedFileDto {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
}

export interface DaemonOvernightRunRecordDto {
  id: string;
  jobId: string;
  messageId: string;
  threadId: string;
  subject: string;
  sender: string;
  status: DaemonOvernightRunStatus;
  stage?: DaemonOvernightExecutionStage;
  source?: "email" | "manual" | "scheduled";
  taskId?: string | null;
  workspaceDir?: string | null;
  provider?: string | null;
  model?: string | null;
  prompt?: string | null;
  verifyCommand?: string | null;
  branchName: string | null;
  commitSha?: string | null;
  changedFilesCount: number;
  changedFiles?: DaemonOvernightChangedFileDto[];
  diffSummary?: string | null;
  testPassed: boolean | null;
  oracleSummary: string;
  reviewComments: string[];
  deepLink: string | null;
  serverEnvironmentId?: string | null;
  serverProjectId?: string | null;
  serverThreadId?: string | null;
  reportSent: boolean;
  reportRecipient?: string | null;
  logs?: DaemonOvernightRunLogEntryDto[];
  createdAt: number;
  startedAt?: number | null;
  completedAt: number;
  errorMessage: string | null;
}

export interface DaemonOvernightTaskDto {
  id: string;
  title: string;
  prompt: string;
  workspaceDir: string;
  provider: string;
  model: string;
  verifyCommand: string;
  triggerMode: "manual" | "scheduled" | "email";
  scheduleKind?: "once" | "recurring";
  source?: "manual" | "chief_email" | "chief_chat";
  sourceMessageId?: string | null;
  sendEmailReport: boolean;
  reportRecipient: string;
  allowNoFileChanges: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastRunId: string | null;
  lastRunStatus: DaemonOvernightRunStatus | null;
  lastRunAt: number | null;
}

export interface DaemonEmailInboxRecordDto {
  id: string;
  messageId: string;
  threadId: string;
  serverProjectId?: string | null;
  serverThreadId?: string | null;
  subject: string;
  sender: string;
  status: "running" | "completed" | "failed" | "blocked_whitelist";
  prompt: string;
  summary: string;
  deepLink: string | null;
  replied: boolean;
  recipient: string | null;
  taggedFactory?: boolean;
  routedTaskId?: string | null;
  createdAt: number;
  completedAt: number | null;
  errorMessage: string | null;
}

export interface DaemonEmailInboxResponse {
  ok: true;
  records: DaemonEmailInboxRecordDto[];
  total: number;
  lastPollAt: number | null;
  lastPollError: string | null;
}

export interface DaemonOvernightTasksResponse {
  ok: true;
  tasks: DaemonOvernightTaskDto[];
  total: number;
}

export interface DaemonOvernightTaskMutationResponse {
  ok: true;
  task: DaemonOvernightTaskDto;
}

export interface DaemonOvernightRunNowRequest {
  taskId?: string;
  title?: string;
  prompt: string;
  workspaceDir?: string;
  provider?: string;
  model?: string;
  verifyCommand?: string;
  sendEmailReport?: boolean;
  reportRecipient?: string;
  allowNoFileChanges?: boolean;
  wait?: boolean;
}

export interface DaemonOvernightRunMutationResponse {
  ok: true;
  run: DaemonOvernightRunRecordDto;
  message: string;
}

export interface DaemonOvernightRunsResponse {
  ok: true;
  runs: DaemonOvernightRunRecordDto[];
  total: number;
  activeRunsCount?: number;
  lastPollAt: number | null;
  lastPollError: string | null;
}

export interface DaemonOvernightPollNowResponse {
  ok: true;
  polledAt: number;
  fetchedCount: number;
  matchedCount: number;
  executedCount: number;
  blockedByWhitelistCount: number;
  skippedDuplicateCount: number;
  runs: DaemonOvernightRunRecordDto[];
  message: string;
}

export interface DaemonOvernightGmailOAuthStartResponse {
  ok: true;
  authUrl: string;
  state: string;
  redirectUri: string;
  expiresAt: number;
}

export interface DaemonPtyResourceDto {
  sessionId: string;
  pid?: number | null;
  workspace?: string | null;
  cwd?: string | null;
  command?: string | null;
  title?: string | null;
  cpuPercent?: number | null;
  memoryBytes?: number | null;
  stale?: boolean;
  alive?: boolean;
  idleMs?: number | null;
  [key: string]: unknown;
}

export interface DaemonWorkspaceResourceDto {
  workspace: string;
  label?: string;
  cpuPercent?: number | null;
  memoryBytes?: number | null;
  ptyCount?: number;
  ptys?: DaemonPtyResourceDto[];
  [key: string]: unknown;
}

export interface DaemonProcessResourceDto {
  pid: number;
  parentPid?: number | null;
  name: string;
  processName?: string;
  commandLine?: string | null;
  role:
    | "electron-main"
    | "electron-renderer"
    | "electron-gpu"
    | "electron-utility"
    | "core-server"
    | "daemon"
    | "agent"
    | "terminal"
    | "pty"
    | "child"
    | string;
  category: "desktop" | "core" | "terminal" | "agent" | string;
  cpuPercent?: number | null;
  memoryBytes?: number | null;
  privateMemoryBytes?: number | null;
  alive?: boolean;
  source?: string;
  sessionId?: string | null;
  workspace?: string | null;
  stale?: boolean;
  [key: string]: unknown;
}

export interface DaemonDesktopResourceSummaryDto {
  pid?: number | null;
  cpuPercent?: number | null;
  memoryBytes?: number | null;
  privateMemoryBytes?: number | null;
  processCount?: number;
  source?: string;
  [key: string]: unknown;
}

export interface DaemonSystemResourcesResponse {
  ok?: boolean;
  collectedAt?: number;
  sampledAt?: number;
  totalCpuPercent?: number | null;
  totalMemoryBytes?: number | null;
  totalPrivateMemoryBytes?: number | null;
  hostMemoryTotalBytes?: number | null;
  processMemoryMetric?: "working-set" | "footprint" | "rss" | string;
  orphanCount?: number;
  hasLocalSamples?: boolean;
  history?: number[];
  host?: {
    cpuCores?: number;
    cpuPercent?: number | null;
    memoryBytes?: number | null;
    totalMemoryBytes?: number | null;
    [key: string]: unknown;
  };
  daemon?: {
    pid?: number;
    cpuPercent?: number | null;
    memoryBytes?: number | null;
    privateMemoryBytes?: number | null;
    [key: string]: unknown;
  };
  coreServer?: {
    pid?: number | null;
    cpuPercent?: number | null;
    memoryBytes?: number | null;
    privateMemoryBytes?: number | null;
    state?: string;
    hostedBy?: "electron" | "electron-in-process" | "daemon-supervisor" | "external" | string;
    label?: string;
    childCount?: number;
    [key: string]: unknown;
  } | null;
  desktop?: DaemonDesktopResourceSummaryDto | null;
  processes?: DaemonProcessResourceDto[];
  processCount?: number;
  activeAgentCount?: number;
  activeTerminalCount?: number;
  hostMetricsSource?: string;
  hostMetricsUpdatedAt?: number | null;
  workspaces?: DaemonWorkspaceResourceDto[];
  ptys?: DaemonPtyResourceDto[];
  [key: string]: unknown;
}

export interface DaemonKillStalePtyResponse {
  ok: boolean;
  sessionId: string;
  killed?: boolean;
  message?: string;
  error?: string;
  [key: string]: unknown;
}

export type DaemonStorageSafetyTier = "disposable" | "managed" | "protected";

export type DaemonStorageCleanAction =
  | "clean-cache"
  | "clean-logs"
  | "clean-updates"
  | "clean-legacy"
  | "clean-artifacts"
  | "clean-session-media"
  | "clean-worktrees"
  | "clean-wallpapers"
  | "clean-tools"
  | "clean-plugin-data"
  | "clean-attachments"
  | "clean-models"
  | "clean-agent-cache"
  | "clean-agent-managed"
  | "clean-project-assets"
  | "compact-db";

export type DaemonStorageScope = "prismux" | "agent" | "project";
export type DaemonStorageSurgeLevel = "none" | "rising" | "surging";

export interface DaemonStorageRootDto {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly bytes: number;
  readonly exists: boolean;
}

export interface DaemonStorageNodeDto {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly bytes: number;
  readonly fileCount: number;
  readonly tier: DaemonStorageSafetyTier;
  readonly categoryId: string;
  readonly cleanable: boolean;
  readonly cleanAction?: DaemonStorageCleanAction | undefined;
  readonly scope?: DaemonStorageScope | undefined;
  readonly delta24hBytes?: number | undefined;
  readonly delta7dBytes?: number | undefined;
  readonly surgeLevel?: DaemonStorageSurgeLevel | undefined;
  readonly safetyNote?: string | undefined;
  readonly children?: readonly DaemonStorageNodeDto[] | undefined;
}

export interface DaemonStorageSurgeEntryDto {
  readonly id: string;
  readonly scope: DaemonStorageScope;
  readonly name: string;
  readonly path: string;
  readonly bytes: number;
  readonly delta7dBytes: number;
  readonly delta24hBytes: number;
  readonly surgeLevel: DaemonStorageSurgeLevel;
  readonly tier: DaemonStorageSafetyTier;
  readonly cleanable: boolean;
}

export interface DaemonStorageAutoCleanupConfigDto {
  readonly stateDbWalMaintenance: boolean;
  readonly orphanAttachmentRetentionDays: number;
  readonly archivedArtifactRetentionDays: number;
  readonly sessionMediaRetentionDays?: number | undefined;
  readonly autoCleanDisposableOverQuota: boolean;
  readonly lastRunAt?: string | null | undefined;
  readonly lastRunFreedBytes?: number | undefined;
  readonly lastRunRemovedCount?: number | undefined;
}

export interface DaemonStorageAutoCleanupRunResponse {
  readonly ok: boolean;
  readonly ranAt: string;
  readonly freedBytes: number;
  readonly removedCount: number;
  readonly actionsExecuted: readonly string[];
  readonly errors: readonly string[];
  readonly config: DaemonStorageAutoCleanupConfigDto;
  readonly inventory: DaemonStorageInventoryResponse;
}

export interface DaemonStoragePolicyDto {
  readonly id: string;
  readonly label: string;
  readonly limitLabel: string;
  readonly active: boolean;
}

export interface DaemonStorageInventoryResponse {
  readonly ok?: boolean;
  readonly scannedAt: string;
  readonly durationMs: number;
  readonly totalBytes: number;
  readonly reclaimableDisposableBytes: number;
  readonly reclaimableManagedBytes: number;
  readonly protectedBytes: number;
  readonly warningThresholdBytes: number;
  readonly roots: readonly DaemonStorageRootDto[];
  readonly categories: readonly DaemonStorageNodeDto[];
  readonly agentCategories?: readonly DaemonStorageNodeDto[] | undefined;
  readonly agentTotalBytes?: number | undefined;
  readonly projectCategories?: readonly DaemonStorageNodeDto[] | undefined;
  readonly projectTotalBytes?: number | undefined;
  readonly surgingHighlights?: readonly DaemonStorageSurgeEntryDto[] | undefined;
  readonly autoCleanup?: DaemonStorageAutoCleanupConfigDto | undefined;
  readonly policies: readonly DaemonStoragePolicyDto[];
}

export interface DaemonStorageCleanRequest {
  readonly targetIds?: readonly string[];
  readonly actions?: readonly (DaemonStorageCleanAction | string)[];
}

export interface DaemonStorageCleanResponse {
  readonly ok: boolean;
  readonly freedBytes: number;
  readonly removedCount: number;
  readonly errors: readonly string[];
  readonly inventory: DaemonStorageInventoryResponse;
}

export interface DaemonDiagnosticsQueryOptions {
  readonly force?: boolean | undefined;
  readonly providers?: readonly string[] | undefined;
  readonly includeAll?: boolean | undefined;
}

export interface DaemonProviderProbesQueryOptions {
  readonly refresh?: boolean | undefined;
  readonly providers?: readonly string[] | undefined;
  readonly includeAll?: boolean | undefined;
}

export interface DaemonProviderProbeItemDto {
  readonly providerId: string;
  readonly displayName?: string | undefined;
  readonly installed?: boolean | undefined;
  readonly version?: string | null | undefined;
  readonly binaryPath?: string | null | undefined;
  readonly status?: string | undefined;
  readonly authMode:
    | "api_or_custom"
    | "subscription_oauth"
    | "local"
    | "unauthenticated"
    | "unknown"
    | string;
  readonly authSource: string;
  readonly endpoint?: string | null | undefined;
  readonly authLabel?: string | undefined;
  readonly checkedAt?: string | undefined;
}

export interface DaemonProviderProbesResponse {
  readonly ok?: boolean;
  readonly providers?: readonly DaemonProviderProbeItemDto[];
  readonly [key: string]: unknown;
}

export type DaemonCliInstallMethod = "npm-global" | "native-self-update" | "unsupported";

export interface DaemonCliUpdateItemDto {
  provider: string;
  canonicalProvider: string | null;
  command: string | null;
  packageName: string | null;
  installed: boolean;
  installedPath: string | null;
  currentVersion: string | null;
  rawVersion: string | null;
  latestVersion: string | null;
  hasUpdate: boolean;
  updateSupported: boolean;
  installMethod: DaemonCliInstallMethod;
  registryUsed: string | null;
  checkedAt: number;
  cached: boolean;
  error?: string;
}

export interface DaemonCliUpdatesCheckResponse {
  ok: true;
  checkedAt: number;
  cached: boolean;
  items: DaemonCliUpdateItemDto[];
  item?: DaemonCliUpdateItemDto;
}

export interface DaemonCliUpdateInstallResponse {
  ok: true;
  provider: string;
  packageName: string | null;
  method: Exclude<DaemonCliInstallMethod, "unsupported">;
  previousVersion: string | null;
  newVersion: string | null;
  latestVersion: string | null;
  registryUsed: string | null;
  durationMs: number;
  item: DaemonCliUpdateItemDto;
  message: string;
}

export type DaemonOfficialQuotaWindowKind = "weekly" | "5h" | "other";

export interface DaemonOfficialQuotaWindowDto {
  id: string;
  group: string;
  groupId: string;
  window: DaemonOfficialQuotaWindowKind;
  shortLabel: string;
  detailLabel: string;
  remainingPercent: number;
  usedPercent: number;
  resetAtIso: string | null;
  resetAtMs: number | null;
  rawGroup?: string;
  rawWindow?: string;
}

export type DaemonOfficialQuotaProviderStatus =
  | "ok"
  | "not_installed"
  | "unauthenticated"
  | "timeout"
  | "error";

export interface DaemonOfficialQuotaProviderDto {
  id: "antigravity" | string;
  providerId: string;
  displayName: string;
  source: "official-cli" | string;
  command: string;
  status: DaemonOfficialQuotaProviderStatus;
  available: boolean;
  executablePath: string | null;
  windows: DaemonOfficialQuotaWindowDto[];
  remainingCredits: number | null;
  fetchedAt: number;
  fetchedAtIso: string;
  error: string | null;
}

export interface DaemonOfficialQuotaSummaryResponse {
  ok: true;
  cached: boolean;
  cacheTtlMs: number;
  fetchedAt: number;
  fetchedAtIso: string;
  providers: DaemonOfficialQuotaProviderDto[];
  antigravity: DaemonOfficialQuotaProviderDto;
}

const EMPTY_CONNECTION_INFO: DaemonConnectionInfo = {
  baseUrl: "",
  token: "",
  ready: false,
};

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function encodeSubPath(subPath: string): string {
  return subPath
    .replace(/^\/+/, "")
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function normalizeProviderQueryList(providers?: readonly string[]): string | null {
  if (!providers || providers.length === 0) return null;
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of providers) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(trimmed);
  }
  return deduped.length > 0 ? deduped.join(",") : null;
}

export class PrismuxDaemonClient {
  private cachedInfo: DaemonConnectionInfo = { ...EMPTY_CONNECTION_INFO };
  private inflightInfo: Promise<DaemonConnectionInfo> | null = null;

  getCachedConnectionInfo(): DaemonConnectionInfo {
    return { ...this.cachedInfo };
  }

  seedConnectionInfo(info: DaemonConnectionInfo): DaemonConnectionInfo {
    const normalized: DaemonConnectionInfo = {
      baseUrl: typeof info.baseUrl === "string" ? normalizeBaseUrl(info.baseUrl) : "",
      token: typeof info.token === "string" ? info.token : "",
      ready: Boolean(info.ready && info.baseUrl),
    };
    this.cachedInfo = normalized;
    return { ...normalized };
  }

  async getConnectionInfo(forceRefresh = false): Promise<DaemonConnectionInfo> {
    if (!forceRefresh && this.cachedInfo.ready && this.cachedInfo.baseUrl.length > 0) {
      return { ...this.cachedInfo };
    }
    if (!forceRefresh && this.inflightInfo) {
      return this.inflightInfo;
    }

    const probe = async (): Promise<DaemonConnectionInfo> => {
      try {
        const bridge = typeof window !== "undefined" ? window.desktopBridge?.prismux : undefined;
        if (bridge && typeof bridge.getDaemonInfo === "function") {
          const info = await bridge.getDaemonInfo();
          const normalized: DaemonConnectionInfo = {
            baseUrl: typeof info?.baseUrl === "string" ? normalizeBaseUrl(info.baseUrl) : "",
            token: typeof info?.token === "string" ? info.token : "",
            ready: Boolean(info?.ready && info?.baseUrl),
          };
          this.cachedInfo = normalized;
          return { ...normalized };
        }
      } catch {
        // Non-Electron or transient bridge unavailability degrades smoothly.
      }

      const fallbackGlobal = globalThis as {
        __PRISMUX_DAEMON_URL__?: unknown;
        __PRISMUX_DAEMON_TOKEN__?: unknown;
      };
      if (
        typeof fallbackGlobal.__PRISMUX_DAEMON_URL__ === "string" &&
        fallbackGlobal.__PRISMUX_DAEMON_URL__.trim().length > 0
      ) {
        const normalized: DaemonConnectionInfo = {
          baseUrl: normalizeBaseUrl(fallbackGlobal.__PRISMUX_DAEMON_URL__),
          token:
            typeof fallbackGlobal.__PRISMUX_DAEMON_TOKEN__ === "string"
              ? fallbackGlobal.__PRISMUX_DAEMON_TOKEN__
              : "",
          ready: true,
        };
        this.cachedInfo = normalized;
        return { ...normalized };
      }

      this.cachedInfo = { ...EMPTY_CONNECTION_INFO };
      return { ...EMPTY_CONNECTION_INFO };
    };

    const promise = probe().finally(() => {
      if (this.inflightInfo === promise) {
        this.inflightInfo = null;
      }
    });
    this.inflightInfo = promise;
    return promise;
  }

  async requestJson<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    let info = await this.getConnectionInfo(false);
    if (!info.ready || !info.baseUrl) {
      info = await this.getConnectionInfo(true);
    }
    if (!info.ready || !info.baseUrl) {
      throw new PrismuxDaemonError("Prismux Daemon is unavailable in the current environment.", {
        status: 503,
        code: "DAEMON_UNAVAILABLE",
      });
    }

    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const url = `${info.baseUrl}${normalizedPath}`;
    const headers = new Headers(init.headers);
    if (!headers.has("Accept")) {
      headers.set("Accept", "application/json");
    }
    if (
      init.body !== undefined &&
      !(init.body instanceof FormData) &&
      !headers.has("Content-Type")
    ) {
      headers.set("Content-Type", "application/json");
    }
    if (info.token) {
      headers.set("Authorization", `Bearer ${info.token}`);
      headers.set("X-Prismux-Token", info.token);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers,
      });
    } catch (error) {
      throw new PrismuxDaemonError(
        error instanceof Error ? error.message : "Failed to reach Prismux Daemon.",
        {
          status: 0,
          code: "DAEMON_NETWORK_ERROR",
          details: error,
        },
      );
    }

    const rawText = await response.text();
    let parsed: unknown = null;
    if (rawText.length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { raw: rawText };
      }
    }

    if (!response.ok) {
      const record =
        parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      const errObj =
        record && record.error && typeof record.error === "object"
          ? (record.error as Record<string, unknown>)
          : record;
      const message =
        typeof errObj?.message === "string"
          ? errObj.message
          : typeof record?.message === "string"
            ? record.message
            : `Daemon request failed (${response.status} ${response.statusText})`;
      const code =
        typeof errObj?.code === "string"
          ? errObj.code
          : typeof record?.code === "string"
            ? record.code
            : `HTTP_${response.status}`;
      if (
        code === "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED" &&
        typeof window !== "undefined" &&
        typeof window.dispatchEvent === "function"
      ) {
        const detail = {
          code: "ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED" as const,
          ...(typeof record?.reasonCode === "string" ? { reasonCode: record.reasonCode } : {}),
          providerId:
            typeof record?.providerId === "string" && record.providerId.trim().length > 0
              ? record.providerId.trim()
              : "agent",
          authMode: "subscription_oauth" as const,
          authLabel:
            typeof record?.authLabel === "string" && record.authLabel.trim().length > 0
              ? record.authLabel.trim()
              : // oxlint-disable-next-line prismux/no-untranslated-copy -- Prismux v3 spec fallback Chinese auth label for personal subscription OAuth
                "官方个人订阅 OAuth",
          settingsRoute:
            typeof record?.settingsRoute === "string" && record.settingsRoute.trim().length > 0
              ? record.settingsRoute.trim()
              : "/settings/providers#subscription-risk-waiver",
          message,
        };
        if (typeof CustomEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("prismux:subscription-orchestration-blocked", { detail }),
          );
        }
      }
      throw new PrismuxDaemonError(message, {
        status: response.status,
        code,
        details: parsed,
      });
    }

    return parsed as T;
  }

  buildMediaUrl(kind: "media" | "preview" | "web" | "scene", id: string, subPath?: string): string {
    const encodedId = encodeURIComponent(id);
    const tail = subPath && subPath.trim().length > 0 ? `/${encodeSubPath(subPath)}` : "";
    const base = this.cachedInfo.baseUrl ? normalizeBaseUrl(this.cachedInfo.baseUrl) : "";
    const token = this.cachedInfo.token;
    if ((kind === "web" || kind === "scene") && token) {
      // Embed token in URL path so Chromium iframes hosted on cross-site `prismux://`
      // authenticate every relative subresource (JS/CSS/Spine/WebGL/video/audio) without cookies.
      const entryTail = tail || "/index.html";
      return `${base}/v1/wallpapers/${kind}-t/${encodeURIComponent(token)}/${encodedId}${entryTail}`;
    }
    const route = `/v1/wallpapers/${kind}/${encodedId}${tail}`;
    const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : "";
    return `${base}${route}${tokenQuery}`;
  }

  resolveMediaUrl(rawUrl: string | null | undefined): string | null {
    if (!rawUrl || typeof rawUrl !== "string") {
      return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      return null;
    }
    if (trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
      return trimmed;
    }
    const base = this.cachedInfo.baseUrl ? normalizeBaseUrl(this.cachedInfo.baseUrl) : "";
    const token = this.cachedInfo.token;

    const rewriteKindToTokenPath = (kind: "web" | "scene", relPathWithQuery: string): string => {
      const qIdx = relPathWithQuery.indexOf("?");
      const pathPart = qIdx >= 0 ? relPathWithQuery.slice(0, qIdx) : relPathWithQuery;
      const queryPart = qIdx >= 0 ? relPathWithQuery.slice(qIdx + 1) : "";
      const params = new URLSearchParams(queryPart);
      params.delete("token");
      const remainingQuery = params.toString();
      const suffix = remainingQuery ? `?${remainingQuery}` : "";
      const rest = pathPart.slice(`/v1/wallpapers/${kind}/`.length);
      if (!token) {
        return `${base}${pathPart}${suffix}`;
      }
      return `${base}/v1/wallpapers/${kind}-t/${encodeURIComponent(token)}/${rest}${suffix}`;
    };

    for (const kind of ["web", "scene"] as const) {
      if (trimmed.startsWith(`/v1/wallpapers/${kind}-t/`)) {
        return base ? `${base}${trimmed}` : trimmed;
      }
      if (base && trimmed.startsWith(`${base}/v1/wallpapers/${kind}-t/`)) {
        return trimmed;
      }
      if (trimmed.startsWith(`/v1/wallpapers/${kind}/`)) {
        return rewriteKindToTokenPath(kind, trimmed);
      }
      if (base && trimmed.startsWith(`${base}/v1/wallpapers/${kind}/`)) {
        return rewriteKindToTokenPath(kind, trimmed.slice(base.length));
      }
    }

    if (trimmed.startsWith("/v1/wallpapers/")) {
      const prefix = base ? `${base}${trimmed}` : trimmed;
      if (!token || /[?&]token=/.test(prefix)) {
        return prefix;
      }
      const sep = prefix.includes("?") ? "&" : "?";
      return `${prefix}${sep}token=${encodeURIComponent(token)}`;
    }

    if (base && trimmed.startsWith(`${base}/v1/wallpapers/`)) {
      if (!token || /[?&]token=/.test(trimmed)) {
        return trimmed;
      }
      const sep = trimmed.includes("?") ? "&" : "?";
      return `${trimmed}${sep}token=${encodeURIComponent(token)}`;
    }

    return trimmed;
  }

  getWallpaperInventory(): Promise<DaemonWallpaperInventoryResponse> {
    return this.requestJson<DaemonWallpaperInventoryResponse>("/v1/wallpapers/inventory");
  }

  rescanWallpapers(
    customDirs?: string[],
    steamRootOverride?: string,
  ): Promise<DaemonWallpaperInventoryResponse> {
    const body: Record<string, unknown> = {};
    if (customDirs !== undefined) {
      body.customDirs = customDirs;
    }
    if (steamRootOverride !== undefined) {
      body.steamRootOverride = steamRootOverride;
    }
    return this.requestJson<DaemonWallpaperInventoryResponse>("/v1/wallpapers/rescan", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  importWallpaperFile(
    sourcePathOrPayload: string | WallpaperImportPayload,
  ): Promise<DaemonWallpaperImportResponse> {
    const body: WallpaperImportPayload =
      typeof sourcePathOrPayload === "string"
        ? { sourcePath: sourcePathOrPayload }
        : sourcePathOrPayload;
    return this.requestJson<DaemonWallpaperImportResponse>("/v1/wallpapers/import", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  getSystemFonts(refresh = false): Promise<DaemonSystemFontsResponse> {
    const suffix = refresh ? "?refresh=true" : "";
    return this.requestJson<DaemonSystemFontsResponse>(`/v1/system/fonts${suffix}`);
  }

  getAppearance<T = Record<string, unknown>>(): Promise<T> {
    return this.requestJson<T>("/v1/appearance");
  }

  saveAppearance<T = Record<string, unknown>>(payload: unknown): Promise<T> {
    return this.requestJson<T>("/v1/appearance", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  buildThinkingGifUrls(revision?: string): { animatedUrl: string; staticUrl: string } {
    const base = this.cachedInfo.baseUrl ? normalizeBaseUrl(this.cachedInfo.baseUrl) : "";
    const token = this.cachedInfo.token;
    const params = new URLSearchParams();
    if (revision && revision.trim().length > 0) {
      params.set("v", revision.trim());
    }
    if (token) {
      params.set("token", token);
    }
    const query = params.toString();
    const suffix = query ? `?${query}` : "";
    return {
      animatedUrl: `${base}/v1/appearance/thinking-gif${suffix}`,
      staticUrl: `${base}/v1/appearance/thinking-gif/static${suffix}`,
    };
  }

  uploadThinkingGif(
    payload: DaemonThinkingGifUploadPayload,
  ): Promise<DaemonThinkingGifUploadResponse> {
    return this.requestJson<DaemonThinkingGifUploadResponse>("/v1/appearance/thinking-gif", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  deleteThinkingGif(): Promise<DaemonThinkingGifDeleteResponse> {
    return this.requestJson<DaemonThinkingGifDeleteResponse>("/v1/appearance/thinking-gif", {
      method: "DELETE",
    });
  }

  getChief(): Promise<DaemonChiefStatusResponse> {
    return this.requestJson<DaemonChiefStatusResponse>("/v1/chief");
  }

  switchChief(payload: {
    provider?: string;
    model?: string;
    dialMode?: string;
    reasoningEffort?: string;
    defaultEffort?: string;
    secretaryName?: string;
    qqGroupFallbackProvider?: string;
    qqGroupFallbackModel?: string;
  }): Promise<DaemonChiefStatusResponse> {
    return this.requestJson<DaemonChiefStatusResponse>("/v1/chief/switch", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  updateChiefProfile(payload: {
    secretaryName: string;
  }): Promise<DaemonChiefProfileUpdateResponse> {
    return this.requestJson<DaemonChiefProfileUpdateResponse>("/v1/chief/profile", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  buildChiefAvatarUrl(revision?: string | null): string | null {
    const cleanRev = typeof revision === "string" ? revision.trim() : "";
    if (!cleanRev) {
      return null;
    }
    const base = this.cachedInfo.baseUrl ? normalizeBaseUrl(this.cachedInfo.baseUrl) : "";
    if (!base) {
      return null;
    }
    const params = new URLSearchParams();
    params.set("v", cleanRev);
    if (this.cachedInfo.token) {
      params.set("token", this.cachedInfo.token);
    }
    return `${base}/v1/chief/avatar?${params.toString()}`;
  }

  buildQqAvatarUrl(type: "group" | "user", id?: string | null): string | null {
    const cleanId = typeof id === "string" ? id.trim() : "";
    if (!/^\d{5,15}$/.test(cleanId)) {
      return null;
    }
    const base = this.cachedInfo.baseUrl ? normalizeBaseUrl(this.cachedInfo.baseUrl) : "";
    if (!base) {
      return null;
    }
    const params = new URLSearchParams();
    params.set("type", type);
    params.set("id", cleanId);
    if (this.cachedInfo.token) {
      params.set("token", this.cachedInfo.token);
    }
    return `${base}/v1/plugins/runtime/qq/avatar?${params.toString()}`;
  }

  uploadChiefAvatar(payload: { imageBase64: string }): Promise<DaemonChiefAvatarUploadResponse> {
    return this.requestJson<DaemonChiefAvatarUploadResponse>("/v1/chief/avatar", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  deleteChiefAvatar(): Promise<DaemonChiefAvatarDeleteResponse> {
    return this.requestJson<DaemonChiefAvatarDeleteResponse>("/v1/chief/avatar", {
      method: "DELETE",
    });
  }

  getChiefAgentsMd(): Promise<DaemonChiefAgentsMdResponse> {
    return this.requestJson<DaemonChiefAgentsMdResponse>("/v1/chief/agents-md");
  }

  saveChiefAgentsMd(payload: {
    content?: string;
    reset?: boolean;
  }): Promise<DaemonChiefAgentsMdResponse> {
    return this.requestJson<DaemonChiefAgentsMdResponse>("/v1/chief/agents-md", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  getMemoryStats(): Promise<DaemonMemoryStatsResponse> {
    return this.requestJson<DaemonMemoryStatsResponse>("/v1/memory/stats");
  }

  async searchMemory(payload: {
    query: string;
    limit?: number;
    namespace?: string;
    namespaces?: string[];
    kinds?: string[];
    callerScope?: string;
  }): Promise<DaemonMemorySearchResponse> {
    const normalizedNamespaces =
      Array.isArray(payload.namespaces) && payload.namespaces.length > 0
        ? payload.namespaces.map((ns) => ns.trim()).filter((ns) => ns.length > 0)
        : typeof payload.namespace === "string" && payload.namespace.trim().length > 0
          ? [payload.namespace.trim()]
          : undefined;
    const body: Record<string, unknown> = {
      query: payload.query,
      ...(payload.limit !== undefined ? { limit: payload.limit } : {}),
      ...(normalizedNamespaces && normalizedNamespaces.length > 0
        ? { namespaces: normalizedNamespaces }
        : {}),
      ...(Array.isArray(payload.kinds) && payload.kinds.length > 0 ? { kinds: payload.kinds } : {}),
      ...(payload.callerScope ? { callerScope: payload.callerScope } : {}),
    };
    const raw = await this.requestJson<DaemonMemorySearchResponse>("/v1/memory/search", {
      method: "POST",
      body: JSON.stringify(body),
    });
    const list = Array.isArray(raw?.hits)
      ? raw.hits
      : Array.isArray(raw?.results)
        ? raw.results
        : Array.isArray(raw?.items)
          ? raw.items
          : [];
    return {
      ...raw,
      hits: list,
      results: list,
      items: list,
      total: typeof raw?.total === "number" ? raw.total : list.length,
    };
  }

  upsertMemory(payload: DaemonMemoryUpsertRequest): Promise<DaemonMemoryUpsertResponse> {
    return this.requestJson<DaemonMemoryUpsertResponse>("/v1/memory/upsert", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  deleteMemory(id: string): Promise<DaemonMemoryDeleteResponse> {
    return this.requestJson<DaemonMemoryDeleteResponse>(
      `/v1/memory/entries/${encodeURIComponent(id.trim())}`,
      {
        method: "DELETE",
      },
    );
  }

  getSyncStatus(): Promise<DaemonSyncStatusResponse> {
    return this.requestJson<DaemonSyncStatusResponse>("/v1/sync/status");
  }

  updateSyncConfig(payload: Record<string, unknown>): Promise<DaemonSyncStatusResponse> {
    return this.requestJson<DaemonSyncStatusResponse>("/v1/sync/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  triggerSyncNow(payload?: DaemonSyncTriggerRequest): Promise<DaemonSyncNowResponse> {
    return this.requestJson<DaemonSyncNowResponse>("/v1/sync/now", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  testSyncConnection(payload?: DaemonSyncTestRequest): Promise<DaemonSyncTestResponse> {
    return this.requestJson<DaemonSyncTestResponse>("/v1/sync/test", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  fetchDiagnosticsServices(
    forceOrOptions: boolean | DaemonDiagnosticsQueryOptions = false,
  ): Promise<DaemonDiagnosticsServicesResponse> {
    const opts: DaemonDiagnosticsQueryOptions =
      typeof forceOrOptions === "boolean" ? { force: forceOrOptions } : forceOrOptions;
    const params = new URLSearchParams();
    if (opts.force) {
      params.set("force", "1");
    }
    const providers = normalizeProviderQueryList(opts.providers);
    if (providers) {
      params.set("providers", providers);
    }
    if (opts.includeAll) {
      params.set("includeAll", "1");
    }
    const query = params.toString();
    return this.requestJson<DaemonDiagnosticsServicesResponse>(
      query.length > 0 ? `/v1/diagnostics/services?${query}` : "/v1/diagnostics/services",
    );
  }

  async refreshDiagnosticsServices(
    options: Omit<DaemonDiagnosticsQueryOptions, "force"> = {},
  ): Promise<DaemonDiagnosticsServicesResponse> {
    const params = new URLSearchParams();
    const providers = normalizeProviderQueryList(options.providers);
    if (providers) {
      params.set("providers", providers);
    }
    if (options.includeAll) {
      params.set("includeAll", "1");
    }
    const query = params.toString();
    const path = query.length > 0 ? `/v1/diagnostics/refresh?${query}` : "/v1/diagnostics/refresh";
    try {
      return await this.requestJson<DaemonDiagnosticsServicesResponse>(path, { method: "POST" });
    } catch (error) {
      if (error instanceof PrismuxDaemonError && (error.status === 404 || error.status === 405)) {
        return this.fetchDiagnosticsServices({ ...options, force: true });
      }
      throw error;
    }
  }

  runDiagnostics(
    options: DaemonDiagnosticsQueryOptions = {},
  ): Promise<DaemonDiagnosticsServicesResponse> {
    if (options.force) {
      return this.refreshDiagnosticsServices({
        providers: options.providers,
        includeAll: options.includeAll,
      });
    }
    return this.fetchDiagnosticsServices(options);
  }

  getProviderProbes(
    options: DaemonProviderProbesQueryOptions = {},
  ): Promise<DaemonProviderProbesResponse> {
    const params = new URLSearchParams();
    if (options.refresh) {
      params.set("refresh", "1");
    }
    const providers = normalizeProviderQueryList(options.providers);
    if (providers) {
      params.set("providers", providers);
    }
    if (options.includeAll) {
      params.set("includeAll", "1");
    }
    const query = params.toString();
    return this.requestJson<DaemonProviderProbesResponse>(
      query.length > 0 ? `/v1/providers/probe?${query}` : "/v1/providers/probe",
    );
  }

  fetchSystemPorts(workspace?: string): Promise<DaemonSystemPortsResponse> {
    const trimmed = workspace?.trim();
    const suffix = trimmed ? `?workspace=${encodeURIComponent(trimmed)}` : "";
    return this.requestJson<DaemonSystemPortsResponse>(`/v1/system/ports${suffix}`);
  }

  killSystemPort(pid: number): Promise<DaemonKillSystemPortResponse> {
    return this.requestJson<DaemonKillSystemPortResponse>("/v1/system/ports/kill", {
      method: "POST",
      body: JSON.stringify({ pid }),
    });
  }

  fetchSystemResources(forceRefresh = false): Promise<DaemonSystemResourcesResponse> {
    const suffix = forceRefresh ? "?refresh=1" : "";
    return this.requestJson<DaemonSystemResourcesResponse>(`/v1/system/resources${suffix}`);
  }

  getStorageInventory(refresh = false): Promise<DaemonStorageInventoryResponse> {
    const suffix = refresh ? "?refresh=1" : "";
    return this.requestJson<DaemonStorageInventoryResponse>(`/v1/system/storage${suffix}`);
  }

  cleanStorage(payload: DaemonStorageCleanRequest): Promise<DaemonStorageCleanResponse> {
    return this.requestJson<DaemonStorageCleanResponse>("/v1/system/storage/clean", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  getStorageAutoCleanupConfig(): Promise<{
    readonly ok: boolean;
    readonly config: DaemonStorageAutoCleanupConfigDto;
  }> {
    return this.requestJson("/v1/system/storage/auto-cleanup");
  }

  updateStorageAutoCleanupConfig(
    patch: Partial<DaemonStorageAutoCleanupConfigDto>,
  ): Promise<{ readonly ok: boolean; readonly config: DaemonStorageAutoCleanupConfigDto }> {
    return this.requestJson("/v1/system/storage/auto-cleanup", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
  }

  runStorageAutoCleanupNow(): Promise<DaemonStorageAutoCleanupRunResponse> {
    return this.requestJson<DaemonStorageAutoCleanupRunResponse>(
      "/v1/system/storage/auto-cleanup/run",
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
  }

  killStalePty(sessionId: string): Promise<DaemonKillStalePtyResponse> {
    return this.requestJson<DaemonKillStalePtyResponse>("/v1/system/pty/kill", {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    });
  }

  fetchOvernightConfig(forceRefresh = false): Promise<DaemonOvernightConfigSnapshot> {
    const suffix = forceRefresh ? "?refresh=1" : "";
    return this.requestJson<DaemonOvernightConfigSnapshot>(`/v1/overnight/config${suffix}`);
  }

  fetchOvernightStatus(forceRefresh = false): Promise<DaemonOvernightConfigSnapshot> {
    const suffix = forceRefresh ? "?refresh=1" : "";
    return this.requestJson<DaemonOvernightConfigSnapshot>(`/v1/overnight/status${suffix}`);
  }

  updateOvernightConfig(
    payload: DaemonOvernightConfigPatch,
  ): Promise<DaemonOvernightConfigSnapshot> {
    return this.requestJson<DaemonOvernightConfigSnapshot>("/v1/overnight/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  resetOvernightCircuitBreaker(): Promise<{
    ok: boolean;
    circuitBreaker?: DaemonOvernightCircuitBreakerSnapshotDto;
    message?: string;
  }> {
    return this.requestJson<{
      ok: boolean;
      circuitBreaker?: DaemonOvernightCircuitBreakerSnapshotDto;
      message?: string;
    }>("/v1/overnight/circuit-breaker/reset", {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  testOvernightMail(
    payload?: DaemonOvernightConfigPatch,
  ): Promise<DaemonOvernightMailTestResponse> {
    return this.requestJson<DaemonOvernightMailTestResponse>("/v1/overnight/test-mail", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  sendOvernightTestReport(
    payload?: DaemonOvernightConfigPatch & { recipient?: string },
  ): Promise<DaemonOvernightTestReportResponse> {
    return this.requestJson<DaemonOvernightTestReportResponse>("/v1/overnight/send-test-report", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  pollOvernightNow(payload?: DaemonOvernightConfigPatch): Promise<DaemonOvernightPollNowResponse> {
    return this.requestJson<DaemonOvernightPollNowResponse>("/v1/overnight/poll-now", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  pollEmailChannelNow(
    payload?: DaemonOvernightConfigPatch,
  ): Promise<DaemonOvernightPollNowResponse> {
    return this.requestJson<DaemonOvernightPollNowResponse>("/v1/email/poll-now", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  fetchEmailInbox(limit = 30): Promise<DaemonEmailInboxResponse> {
    return this.requestJson<DaemonEmailInboxResponse>(
      `/v1/email/inbox?limit=${encodeURIComponent(String(limit))}`,
    );
  }

  deleteEmailInboxRecord(recordId: string): Promise<{ ok: true; deletedId: string }> {
    return this.requestJson<{ ok: true; deletedId: string }>(
      `/v1/email/inbox/${encodeURIComponent(recordId)}`,
      { method: "DELETE" },
    );
  }

  fetchOvernightTasks(): Promise<DaemonOvernightTasksResponse> {
    return this.requestJson<DaemonOvernightTasksResponse>("/v1/overnight/tasks");
  }

  createOvernightTask(
    payload: Omit<DaemonOvernightRunNowRequest, "taskId" | "wait"> & {
      triggerMode?: "manual" | "scheduled" | "email";
      scheduleKind?: "once" | "recurring";
      source?: "manual" | "chief_email" | "chief_chat";
      sourceMessageId?: string | null;
      enabled?: boolean;
    },
  ): Promise<DaemonOvernightTaskMutationResponse> {
    return this.requestJson<DaemonOvernightTaskMutationResponse>("/v1/overnight/tasks", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  deleteOvernightTask(taskId: string): Promise<{ ok: true; deletedId: string }> {
    return this.requestJson<{ ok: true; deletedId: string }>(
      `/v1/overnight/tasks/${encodeURIComponent(taskId)}`,
      { method: "DELETE" },
    );
  }

  runOvernightTask(
    taskId: string,
    options?: { wait?: boolean },
  ): Promise<DaemonOvernightRunMutationResponse> {
    return this.requestJson<DaemonOvernightRunMutationResponse>(
      `/v1/overnight/tasks/${encodeURIComponent(taskId)}/run`,
      {
        method: "POST",
        body: JSON.stringify(options ?? {}),
      },
    );
  }

  runOvernightNow(
    payload: DaemonOvernightRunNowRequest,
  ): Promise<DaemonOvernightRunMutationResponse> {
    return this.requestJson<DaemonOvernightRunMutationResponse>("/v1/overnight/run-now", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  fetchOvernightRuns(limit = 30): Promise<DaemonOvernightRunsResponse> {
    return this.requestJson<DaemonOvernightRunsResponse>(
      `/v1/overnight/runs?limit=${encodeURIComponent(String(limit))}`,
    );
  }

  cancelOvernightRun(runId: string): Promise<DaemonOvernightRunMutationResponse> {
    return this.requestJson<DaemonOvernightRunMutationResponse>(
      `/v1/overnight/runs/${encodeURIComponent(runId)}/cancel`,
      { method: "POST", body: JSON.stringify({}) },
    );
  }

  retryOvernightRun(
    runId: string,
    options?: { wait?: boolean },
  ): Promise<DaemonOvernightRunMutationResponse> {
    return this.requestJson<DaemonOvernightRunMutationResponse>(
      `/v1/overnight/runs/${encodeURIComponent(runId)}/retry`,
      { method: "POST", body: JSON.stringify(options ?? {}) },
    );
  }

  deleteOvernightRun(runId: string): Promise<{ ok: true; deletedId: string }> {
    return this.requestJson<{ ok: true; deletedId: string }>(
      `/v1/overnight/runs/${encodeURIComponent(runId)}`,
      { method: "DELETE" },
    );
  }

  startOvernightGmailOAuth(payload?: {
    clientId?: string;
    clientSecret?: string;
    redirectUri?: string;
  }): Promise<DaemonOvernightGmailOAuthStartResponse> {
    return this.requestJson<DaemonOvernightGmailOAuthStartResponse>(
      "/v1/overnight/oauth/gmail/start",
      {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      },
    );
  }

  disconnectOvernightGmail(): Promise<DaemonOvernightConfigSnapshot> {
    return this.requestJson<DaemonOvernightConfigSnapshot>("/v1/overnight/oauth/gmail/disconnect", {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  getPluginCatalog(): Promise<DaemonPluginCatalogResponse> {
    return this.requestJson<DaemonPluginCatalogResponse>("/v1/plugins/catalog");
  }

  getInstalledPlugins(): Promise<DaemonInstalledPluginsResponse> {
    return this.requestJson<DaemonInstalledPluginsResponse>("/v1/plugins/installed");
  }

  installPlugin<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>("/v1/plugins/install", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  togglePlugin<T = Record<string, unknown>>(payload: {
    pluginId: string;
    enabled: boolean;
  }): Promise<T> {
    return this.requestJson<T>("/v1/plugins/toggle", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  uninstallPlugin<T = Record<string, unknown>>(payload: { pluginId: string }): Promise<T> {
    return this.requestJson<T>("/v1/plugins/uninstall", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  fetchUpdaterStatus(): Promise<DaemonUpdaterStatusResponse> {
    return this.requestJson<DaemonUpdaterStatusResponse>("/v1/updater/status");
  }

  getUpdaterStatus(): Promise<DaemonUpdaterStatusResponse> {
    return this.fetchUpdaterStatus();
  }

  probeUpdaterSources<T = Record<string, unknown>>(): Promise<T> {
    return this.requestJson<T>("/v1/updater/probe", {
      method: "POST",
    });
  }

  checkForUpdates<T = Record<string, unknown>>(payload?: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>("/v1/updater/check", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  downloadUpdate(payload?: DaemonUpdaterDownloadRequest): Promise<DaemonUpdateDownloadResultDto> {
    return this.requestJson<DaemonUpdateDownloadResultDto>("/v1/updater/download", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  updateUpdaterPolicy<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>("/v1/updater/policy", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  checkCliUpdates(
    options: { force?: boolean; provider?: string } = {},
  ): Promise<DaemonCliUpdatesCheckResponse> {
    const params = new URLSearchParams();
    if (options.force) {
      params.set("force", "1");
    }
    const provider = options.provider?.trim();
    if (provider) {
      params.set("provider", provider);
    }
    const query = params.toString();
    return this.requestJson<DaemonCliUpdatesCheckResponse>(
      query.length > 0 ? `/v1/cli-updates/check?${query}` : "/v1/cli-updates/check",
    );
  }

  installCliUpdate(provider: string): Promise<DaemonCliUpdateInstallResponse> {
    return this.requestJson<DaemonCliUpdateInstallResponse>("/v1/cli-updates/install", {
      method: "POST",
      body: JSON.stringify({ provider }),
    });
  }

  fetchQuotaSummary(force = false): Promise<DaemonOfficialQuotaSummaryResponse> {
    const suffix = force ? "?force=1" : "";
    return this.requestJson<DaemonOfficialQuotaSummaryResponse>(`/v1/quota/summary${suffix}`);
  }

  subscribeUpdaterEvents(
    onEvent: (event: DaemonUpdaterEvent) => void,
    options: DaemonUpdaterEventsOptions = {},
  ): () => void {
    const initialDelay = Math.max(250, options.reconnectDelayMs ?? 1500);
    const maxDelay = Math.max(initialDelay, options.maxReconnectDelayMs ?? 15_000);
    const maxAttempts = options.maxReconnectAttempts ?? Number.POSITIVE_INFINITY;

    let disposed = false;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let activeAbort: AbortController | null = null;

    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      options.signal?.removeEventListener("abort", cleanup);
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      activeAbort?.abort();
      activeAbort = null;
    };

    if (options.signal) {
      if (options.signal.aborted) {
        disposed = true;
        return cleanup;
      }
      options.signal.addEventListener("abort", cleanup, { once: true });
    }

    const emitSseBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      let eventName = "message";
      let eventId: string | undefined;
      const dataLines: string[] = [];

      for (const line of lines) {
        if (!line || line.startsWith(":")) {
          continue;
        }
        const colonIdx = line.indexOf(":");
        const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
        let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
        if (value.startsWith(" ")) {
          value = value.slice(1);
        }
        if (field === "event" && value.length > 0) {
          eventName = value;
        } else if (field === "id") {
          eventId = value;
        } else if (field === "data") {
          dataLines.push(value);
        }
      }

      if (dataLines.length === 0) {
        return;
      }
      const rawData = dataLines.join("\n");
      let parsed: unknown = rawData;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        // Plain-text SSE payload is delivered as raw string.
      }
      onEvent({
        event: eventName,
        ...(eventId !== undefined ? { id: eventId } : {}),
        data: parsed,
        rawData,
        receivedAt: Date.now(),
      });
    };

    const scheduleReconnect = () => {
      if (disposed || attempt >= maxAttempts) {
        return;
      }
      const delay = Math.min(maxDelay, Math.round(initialDelay * 2 ** Math.min(attempt, 5)));
      attempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, delay);
    };

    const connect = async () => {
      if (disposed) return;

      let info = await this.getConnectionInfo(false);
      if (!info.ready || !info.baseUrl) {
        info = await this.getConnectionInfo(true);
      }
      if (disposed) return;

      if (!info.ready || !info.baseUrl) {
        options.onError?.(
          new PrismuxDaemonError("Prismux Daemon is unavailable for updater SSE stream.", {
            status: 503,
            code: "DAEMON_UNAVAILABLE",
          }),
        );
        scheduleReconnect();
        return;
      }

      const controller = new AbortController();
      activeAbort = controller;

      const tokenQuery = info.token ? `?token=${encodeURIComponent(info.token)}` : "";
      const url = `${info.baseUrl}/v1/updater/events${tokenQuery}`;
      // Use only CORS-safelisted Accept header + Fetch `cache: "no-store"` (token travels in query,
      // authenticated by DaemonRpcServer `allowQueryToken=true`) so Electron's `prismux://app` origin
      // opens the SSE stream as a zero-preflight simple GET request without `Cache-Control` CORS errors.
      const headers = new Headers({
        Accept: "text/event-stream",
      });

      try {
        const response = await fetch(url, {
          method: "GET",
          headers,
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          throw new PrismuxDaemonError(
            `Updater SSE stream failed (${response.status} ${response.statusText})`,
            {
              status: response.status,
              code: `HTTP_${response.status}`,
            },
          );
        }

        attempt = 0;
        options.onOpen?.();

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        for (;;) {
          if (disposed) {
            break;
          }
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            if (block.trim().length > 0) {
              emitSseBlock(block);
            }
          }
        }

        buffer += decoder.decode();
        if (buffer.trim().length > 0) {
          emitSseBlock(buffer);
        }
      } catch (error) {
        if (!disposed) {
          options.onError?.(error);
        }
      } finally {
        if (activeAbort === controller) {
          activeAbort = null;
        }
        if (!disposed) {
          scheduleReconnect();
        }
      }
    };

    void connect();

    return cleanup;
  }
}

export const prismuxDaemonClient = new PrismuxDaemonClient();

export const fetchDiagnosticsServices = (
  forceOrOptions?: boolean | DaemonDiagnosticsQueryOptions,
): Promise<DaemonDiagnosticsServicesResponse> =>
  prismuxDaemonClient.fetchDiagnosticsServices(forceOrOptions);

export const runDiagnostics = (
  options?: DaemonDiagnosticsQueryOptions,
): Promise<DaemonDiagnosticsServicesResponse> => prismuxDaemonClient.runDiagnostics(options);

export const getProviderProbes = (
  options?: DaemonProviderProbesQueryOptions,
): Promise<DaemonProviderProbesResponse> => prismuxDaemonClient.getProviderProbes(options);

export const getStorageInventory = (refresh = false): Promise<DaemonStorageInventoryResponse> =>
  prismuxDaemonClient.getStorageInventory(refresh);

export const cleanStorage = (
  payload: DaemonStorageCleanRequest,
): Promise<DaemonStorageCleanResponse> => prismuxDaemonClient.cleanStorage(payload);

export const triggerSyncNow = (
  payload?: DaemonSyncTriggerRequest,
): Promise<DaemonSyncNowResponse> => prismuxDaemonClient.triggerSyncNow(payload);

export const testSyncConnection = (
  payload?: DaemonSyncTestRequest,
): Promise<DaemonSyncTestResponse> => prismuxDaemonClient.testSyncConnection(payload);

export const fetchUpdaterStatus = (): Promise<DaemonUpdaterStatusResponse> =>
  prismuxDaemonClient.fetchUpdaterStatus();

export const subscribeUpdaterEvents = (
  onEvent: (event: DaemonUpdaterEvent) => void,
  options?: DaemonUpdaterEventsOptions,
): (() => void) => prismuxDaemonClient.subscribeUpdaterEvents(onEvent, options);

export const downloadUpdate = (
  payload?: DaemonUpdaterDownloadRequest,
): Promise<DaemonUpdateDownloadResultDto> => prismuxDaemonClient.downloadUpdate(payload);

export const fetchSystemPorts = (workspace?: string): Promise<DaemonSystemPortsResponse> =>
  prismuxDaemonClient.fetchSystemPorts(workspace);

export const killSystemPort = (pid: number): Promise<DaemonKillSystemPortResponse> =>
  prismuxDaemonClient.killSystemPort(pid);

export const fetchSystemResources = (
  forceRefresh = false,
): Promise<DaemonSystemResourcesResponse> => prismuxDaemonClient.fetchSystemResources(forceRefresh);

export const killStalePty = (sessionId: string): Promise<DaemonKillStalePtyResponse> =>
  prismuxDaemonClient.killStalePty(sessionId);

export const checkCliUpdates = (options?: {
  force?: boolean;
  provider?: string;
}): Promise<DaemonCliUpdatesCheckResponse> => prismuxDaemonClient.checkCliUpdates(options);

export const installCliUpdate = (provider: string): Promise<DaemonCliUpdateInstallResponse> =>
  prismuxDaemonClient.installCliUpdate(provider);

export const fetchQuotaSummary = (force = false): Promise<DaemonOfficialQuotaSummaryResponse> =>
  prismuxDaemonClient.fetchQuotaSummary(force);

// Read-only Multi-Agent Native Auxiliary Runtime Inspector (AGY / CC / Codex)

export type DaemonAgentAuxKind =
  | "agy-swarm"
  | "agy-subagents"
  | "claude-team"
  | "codex-collab"
  | "provider-subagents";

export interface DaemonAgentAuxSwarmFailureDto {
  readonly kind: "quota" | "error";
  readonly text: string;
}

export interface DaemonAgentAuxSwarmMemberDto {
  readonly name: string;
  readonly conversationId: string;
  readonly model: string;
  readonly role: string;
  readonly wakeMode: string;
  readonly status: "working" | "waiting" | "killed";
  readonly waitSince: number;
  readonly lastReadSeq: number;
  readonly unread: number;
  readonly killed: boolean;
  readonly steps: number;
  readonly activity: string;
  readonly activityKind: "tool" | "thinking" | "";
  readonly replied: boolean;
  readonly replyAsk: string;
  readonly narrator: boolean;
  readonly roleWorker: boolean;
  readonly failure: DaemonAgentAuxSwarmFailureDto | null;
  readonly transcriptMtime: number;
  readonly posts: number;
  readonly lastPostSeq: number;
  readonly lastPostTime: string;
  readonly lastPostTs: number | null;
  readonly workspace?: string;
  readonly workspaceMode?: string;
  readonly forkedFrom?: string;
  readonly spawnedAt?: number;
  readonly killedAt?: number;
  readonly channels?: readonly string[];
}

export interface DaemonAgentAuxSwarmMessageDto {
  readonly seq: number;
  readonly agent: string;
  readonly text: string;
  readonly time: string;
  readonly ts: number | null;
  readonly mentions: readonly string[];
  readonly all: boolean;
  readonly kind?: string;
  readonly channel?: string;
  readonly viaChannel?: readonly string[];
  readonly channelMentions?: readonly string[];
  readonly control?: Record<string, unknown>;
}

export interface DaemonAgentAuxEdgeDto {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly direct: number;
  readonly viaAll: number;
}

export interface DaemonAgentAuxSystemAttentionDto {
  readonly id: string;
  readonly kind: "quota" | "error" | "stuck";
  readonly member: string;
  readonly conversationId: string;
  readonly text: string;
  readonly detail: string;
  readonly since?: number;
}

export interface DaemonAgentAuxSwarmPlanDto {
  readonly goal?: { readonly title?: string; readonly line?: string } | null;
  readonly tasks?: Readonly<Record<string, string>>;
  readonly threads?: ReadonlyArray<{
    readonly id?: string;
    readonly title: string;
    readonly goal?: string;
    readonly tasks: readonly string[];
  }>;
}

export interface DaemonAgentAuxSwarmViewDto {
  readonly as_of_seq?: number;
  readonly updated_at?: string;
  readonly headline?: string;
  readonly running_summary?: string;
  readonly phase?: { readonly label?: string; readonly index?: number; readonly total?: number };
  readonly goal?: { readonly title?: string; readonly line?: string };
  readonly now?: Readonly<Record<string, string>>;
  readonly attention?: ReadonlyArray<{
    readonly id?: string;
    readonly kind?: string;
    readonly severity?: string;
    readonly title?: string;
    readonly why?: string;
    readonly refs?: ReadonlyArray<{ readonly seq?: number; readonly member?: string }>;
    readonly actions?: ReadonlyArray<{
      readonly type?: string;
      readonly target?: string | number;
      readonly label?: string;
    }>;
  }>;
  readonly workstreams?: ReadonlyArray<{
    readonly id?: string;
    readonly title?: string;
    readonly owners?: readonly string[];
    readonly state?: string;
    readonly note?: string;
    readonly progress?:
      | { readonly done?: number; readonly total?: number; readonly label?: string }
      | number;
    readonly blocked_on?: string;
    readonly refs?: ReadonlyArray<{ readonly seq?: number; readonly member?: string }>;
  }>;
  readonly threads?: ReadonlyArray<{
    readonly id?: string;
    readonly title?: string;
    readonly goal?: string;
    readonly now?: string;
    readonly state?: string;
    readonly workstreams?: readonly string[];
    readonly attention?: readonly string[];
  }>;
  readonly milestones?: ReadonlyArray<{ readonly id?: string; readonly text?: string }>;
  readonly risks?: ReadonlyArray<{ readonly id?: string; readonly text?: string }>;
}

export interface DaemonAgentAuxSwarmSnapshotDto {
  readonly id: string;
  readonly title: string;
  readonly selfMember: string | null;
  readonly head: number;
  readonly channels?: readonly string[];
  readonly createdAt?: number;
  readonly members: readonly DaemonAgentAuxSwarmMemberDto[];
  readonly messages: readonly DaemonAgentAuxSwarmMessageDto[];
  readonly edges: readonly DaemonAgentAuxEdgeDto[];
  readonly plan: DaemonAgentAuxSwarmPlanDto | null;
  readonly view: DaemonAgentAuxSwarmViewDto | null;
  readonly systemAttention: readonly DaemonAgentAuxSystemAttentionDto[];
}

export interface DaemonAgentAuxNativeStepDto {
  readonly index: number;
  readonly type: string;
  readonly status: string | null;
  readonly text: string | null;
  readonly toolCalls: ReadonlyArray<{ readonly name: string; readonly summary: string }>;
}

export interface DaemonAgentAuxNativeSubagentDto {
  readonly conversationId: string;
  readonly role: string;
  readonly state: string;
  readonly status: "working" | "waiting" | "done" | "killed";
  readonly stepsCount: number;
  readonly activity: string;
  readonly activityKind: "tool" | "thinking" | "";
  readonly steps: readonly DaemonAgentAuxNativeStepDto[];
  readonly transcriptMtime: number;
}

export interface DaemonAgentAuxClaudeTeamMemberDto {
  readonly agentId: string;
  readonly name: string;
  readonly agentType: string;
  readonly model: string;
  readonly color: string;
  readonly cwd: string;
  readonly backendType: string;
  readonly status: "working" | "waiting" | "done";
  readonly isLead: boolean;
  readonly joinedAt?: number;
}

export interface DaemonAgentAuxClaudeTeamMessageDto {
  readonly seq: number;
  readonly agent: string;
  readonly recipient: string;
  readonly text: string;
  readonly summary: string;
  readonly time: string;
  readonly ts: number | null;
  readonly mentions: readonly string[];
  readonly all: boolean;
  readonly read: boolean;
  readonly color?: string;
}

export interface DaemonAgentAuxClaudeTeamSnapshotDto {
  readonly teamName: string;
  readonly description: string;
  readonly leadSessionId: string;
  readonly members: readonly DaemonAgentAuxClaudeTeamMemberDto[];
  readonly messages: readonly DaemonAgentAuxClaudeTeamMessageDto[];
  readonly edges: readonly DaemonAgentAuxEdgeDto[];
}

export interface DaemonAgentAuxCodexGoalDto {
  readonly threadId: string;
  readonly goalId: string;
  readonly objective: string;
  readonly status:
    | "active"
    | "paused"
    | "blocked"
    | "usage_limited"
    | "budget_limited"
    | "complete";
  readonly tokenBudget: number | null;
  readonly tokensUsed: number;
  readonly timeUsedSeconds: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface DaemonAgentAuxCodexSpawnedThreadDto {
  readonly threadId: string;
  readonly parentThreadId: string;
  readonly status: string;
  readonly title: string;
  readonly nickname: string;
  readonly role: string;
  readonly model: string;
  readonly reasoningEffort: string;
  readonly cwd: string;
  readonly updatedAtMs: number;
}

export interface DaemonAgentAuxCodexSnapshotDto {
  readonly goals: readonly DaemonAgentAuxCodexGoalDto[];
  readonly spawnedThreads: readonly DaemonAgentAuxCodexSpawnedThreadDto[];
}

export interface DaemonAgentAuxTaskItemDto {
  readonly id: string;
  readonly subject: string;
  readonly description: string;
  readonly activeForm?: string;
  readonly status: "pending" | "in_progress" | "completed" | "blocked";
  readonly owner: string;
  readonly blockedBy: readonly string[];
  readonly blocks: readonly string[];
  readonly source: "claude-tasks" | "codex-goals";
  readonly progressLabel?: string;
}

export interface DaemonAgentAuxInspectResponse {
  readonly ok: boolean;
  readonly active: boolean;
  readonly hasLiveWork: boolean;
  readonly kind: DaemonAgentAuxKind | null;
  readonly title: string;
  readonly activationKey: string | null;
  readonly etag?: string;
  readonly unchanged?: boolean;
  readonly swarm?: DaemonAgentAuxSwarmSnapshotDto;
  readonly agySubagents?: readonly DaemonAgentAuxNativeSubagentDto[];
  readonly claudeTeam?: DaemonAgentAuxClaudeTeamSnapshotDto;
  readonly codex?: DaemonAgentAuxCodexSnapshotDto;
  readonly tasks?: readonly DaemonAgentAuxTaskItemDto[];
  readonly updatedAt: number;
}

export interface InspectAgentAuxParams {
  readonly provider?: string | null;
  readonly sessionId?: string | null;
  readonly cwd?: string | null;
  readonly etag?: string | null;
  readonly signal?: AbortSignal;
}

export const inspectAgentAux = (
  params: InspectAgentAuxParams,
): Promise<DaemonAgentAuxInspectResponse> => {
  const query = new URLSearchParams();
  if (params.provider && params.provider.trim().length > 0) {
    query.set("provider", params.provider.trim());
  }
  if (params.sessionId && params.sessionId.trim().length > 0) {
    query.set("sessionId", params.sessionId.trim());
  }
  if (params.cwd && params.cwd.trim().length > 0) {
    query.set("cwd", params.cwd.trim());
  }
  if (params.etag && params.etag.trim().length > 0) {
    query.set("etag", params.etag.trim());
  }
  const qs = query.toString();
  return prismuxDaemonClient.requestJson<DaemonAgentAuxInspectResponse>(
    `/v1/agent-aux/inspect${qs ? `?${qs}` : ""}`,
    {
      method: "GET",
      ...(params.signal ? { signal: params.signal } : {}),
    },
  );
};

export interface SubscribeAgentAuxEventsOptions {
  readonly signal?: AbortSignal;
  readonly onOpen?: () => void;
  readonly onError?: (error: unknown) => void;
}

/**
 * Opens a zero-preflight SSE stream against `GET /v1/agent-aux/events` for ~250ms live
 * push updates when AGY swarm or local team artifacts change on disk.
 * Returns a cleanup function that aborts the active fetch stream immediately.
 */
export const subscribeAgentAuxEvents = (
  params: Omit<InspectAgentAuxParams, "etag" | "signal">,
  onSnapshot: (snapshot: DaemonAgentAuxInspectResponse) => void,
  options: SubscribeAgentAuxEventsOptions = {},
): (() => void) => {
  let disposed = false;
  let activeAbort: AbortController | null = null;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    options.signal?.removeEventListener("abort", cleanup);
    activeAbort?.abort();
    activeAbort = null;
  };

  if (options.signal) {
    if (options.signal.aborted) {
      disposed = true;
      return cleanup;
    }
    options.signal.addEventListener("abort", cleanup, { once: true });
  }

  const run = async () => {
    if (disposed) return;
    let info = await prismuxDaemonClient.getConnectionInfo(false);
    if (!info.ready || !info.baseUrl) {
      info = await prismuxDaemonClient.getConnectionInfo(true);
    }
    if (disposed) return;

    if (!info.ready || !info.baseUrl) {
      options.onError?.(
        new PrismuxDaemonError("Prismux Daemon is unavailable for agent-aux SSE stream.", {
          status: 503,
          code: "DAEMON_UNAVAILABLE",
        }),
      );
      return;
    }

    const query = new URLSearchParams();
    if (params.provider && params.provider.trim().length > 0) {
      query.set("provider", params.provider.trim());
    }
    if (params.sessionId && params.sessionId.trim().length > 0) {
      query.set("sessionId", params.sessionId.trim());
    }
    if (params.cwd && params.cwd.trim().length > 0) {
      query.set("cwd", params.cwd.trim());
    }
    if (info.token) {
      query.set("token", info.token);
    }

    const controller = new AbortController();
    activeAbort = controller;
    const url = `${info.baseUrl}/v1/agent-aux/events?${query.toString()}`;

    try {
      const response = await fetch(url, {
        method: "GET",
        headers: new Headers({ Accept: "text/event-stream" }),
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw new PrismuxDaemonError(
          `AgentAux SSE stream failed (${response.status} ${response.statusText})`,
          { status: response.status, code: `HTTP_${response.status}` },
        );
      }

      options.onOpen?.();

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        if (disposed) break;
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (;;) {
          const match = /\r?\n\r?\n/.exec(buffer);
          if (!match || match.index === undefined) break;
          const block = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          const lines = block.split(/\r?\n/);
          const dataLines: string[] = [];
          for (const line of lines) {
            if (!line || line.startsWith(":")) continue;
            if (line.startsWith("data:")) {
              const val = line.slice(5);
              dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
            }
          }
          if (dataLines.length === 0) continue;
          try {
            const parsed = JSON.parse(dataLines.join("\n")) as DaemonAgentAuxInspectResponse;
            if (parsed && typeof parsed === "object" && "ok" in parsed) {
              onSnapshot(parsed);
            }
          } catch {
            // Skip malformed SSE payloads
          }
        }
      }
      if (!disposed) {
        options.onError?.(new Error("AgentAux SSE stream closed"));
      }
    } catch (error) {
      if (!disposed) {
        options.onError?.(error);
      }
    }
  };

  void run();
  return cleanup;
};
