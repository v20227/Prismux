import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CordisPluginHost,
  CordisStreamingInstaller,
  EncryptedPluginCredentialStore,
  type CordisPluginModule,
} from "@prismux/cordis-kernel";
import {
  createEmbeddingProviderFromEnv,
  parseEmbeddingDimensionsEnv,
  SessionMemoryRecallCache,
  SqliteMemoryStore,
} from "@prismux/memory-core";
import {
  BRAND,
  DEFAULT_APP_VERSION,
  formatPluginScope,
  type ChiefProviderKind,
  type InstalledPluginRecord,
  type MemoryQueryRequest,
  type MemoryQueryResponse,
  type PluginQqOutboundHandlers,
  type PrismuxPluginModule,
} from "@prismux/protocol";
import { SyncVaultEngine } from "@prismux/sync-vault";
import { AppearanceConfigStore } from "./appearance/AppearanceConfigStore.js";
import {
  ChiefThreadManager,
  DEFAULT_CHIEF_RPC_SYNC_TIMEOUT_MS,
} from "./chief/ChiefThreadManager.js";
import { ChiefMemoryDreamEngine } from "./chief/ChiefMemoryDreamEngine.js";
import { ChiefSessionManager } from "./chief/ChiefSessionManager.js";
import { ChiefSecretaryResponder } from "./chief/ChiefSecretaryResponder.js";
import { CoreChiefBridgeClient } from "./chief/CoreChiefBridgeClient.js";
import { evaluateQqGroupComplianceSnapshot } from "./chief/ChiefHeadlessRunner.js";
import { ChiefIngressDispatcher } from "./chief/ChiefIngressDispatcher.js";
import { GroupChatWorkerPool } from "./chief/GroupChatWorkerPool.js";
import { QqGroupPolicyStore } from "./chief/QqGroupPolicyStore.js";
import {
  CoreRpcClient,
  type CoreRpcHandshakeError,
  isNonRetryableCoreHandshakeError,
} from "./core/CoreRpcClient.js";
import { CoreServerSupervisor, sanitizeChildEnv } from "./core/CoreServerSupervisor.js";
import { ArtifactResultBackdoor } from "./dispatch/ArtifactResultBackdoor.js";
import { DesktopIpcDispatchHub } from "./dispatch/DesktopIpcDispatchHub.js";
import { TaskDispatchRouter } from "./dispatch/TaskDispatchRouter.js";
import { HandoffEngine } from "./handoff/HandoffEngine.js";
import { createHeadlessHandoffSummarizer } from "./handoff/headlessSummarizer.js";
import { LifecycleHookBus, registerCredentialAccessGuard } from "./hooks/LifecycleHookBus.js";
import { MemoryHttpService } from "./memory/MemoryHttpHandlers.js";
import { PluginVersionAutoUpdater } from "./plugins/PluginVersionAutoUpdater.js";
import { PersistentPtyPool } from "./pty/PersistentPtyPool.js";
import { WorktreeSandbox } from "./sandbox/WorktreeSandbox.js";
import { SubscriptionOrchestrationGuard } from "./security/AntigravityPolicyGuard.js";
import { SubscriptionWaiverStore } from "./security/AntigravityPolicyStore.js";
import { DaemonBusinessService } from "./server/DaemonBusinessRoutes.js";
import { DaemonRpcServer } from "./server/DaemonRpcServer.js";
import type { OfficialPluginSourceConfig } from "./server/OfficialPluginDownloader.js";
import { OvernightRouteService } from "./server/OvernightRoutes.js";
import { PairingManager } from "./server/PairingManager.js";
import { CliUpdateService } from "./system/CliUpdateService.js";
import { OfficialQuotaService } from "./system/OfficialQuotaService.js";
import { PortScannerService } from "./system/PortScannerService.js";
import { PrismuxProviderProbeService } from "./system/PrismuxProviderProbeService.js";
import { ResourceMonitorService } from "./system/ResourceMonitorService.js";
import { ServiceDiagnosticsService } from "./system/ServiceDiagnosticsService.js";
import {
  StorageQuotaService,
  type StorageQuotaServiceOptions,
} from "./system/StorageQuotaService.js";
import { SystemFontService } from "./system/SystemFontService.js";
import { AppUpdater } from "./updater/AppUpdater.js";
import { WallpaperMediaService } from "./wallpapers/WallpaperMediaService.js";
import {
  OvernightFactory,
  createDefaultOvernightCodingExecutor,
} from "./workflows/OvernightFactory.js";

export * from "./appearance/AppearanceConfigStore.js";
export * from "./plugins/PluginVersionAutoUpdater.js";
export * from "./core/CoreServerSupervisor.js";
export * from "./core/CoreRpcClient.js";
export * from "./dispatch/ArtifactResultBackdoor.js";
export * from "./dispatch/DesktopIpcDispatchHub.js";
export * from "./dispatch/TaskDispatchRouter.js";
export * from "./pty/PersistentPtyPool.js";
export * from "./handoff/HandoffEngine.js";
export * from "./hooks/LifecycleHookBus.js";
export * from "./memory/MemoryHttpHandlers.js";
export * from "./sandbox/WorktreeSandbox.js";
export * from "./security/AntigravityPolicyGuard.js";
export * from "./security/AntigravityPolicyStore.js";
export * from "./workflows/OvernightCircuitBreaker.js";
export * from "./workflows/OvernightFactory.js";
export * from "./chief/ChiefMemoryDreamEngine.js";
export * from "./chief/ChiefHeadlessRunner.js";
export * from "./chief/ChiefSessionManager.js";
export * from "./chief/ChiefThreadManager.js";
export * from "./chief/CoreChiefBridgeClient.js";
export * from "./chief/ChiefIngressDispatcher.js";
export * from "./chief/GroupChatWorkerPool.js";
export * from "./chief/QqGroupPolicyStore.js";
export * from "./server/CorsOrigin.js";
export * from "./server/PairingManager.js";
export * from "./server/CliUpdateRoutes.js";
export * from "./server/DaemonBusinessRoutes.js";
export * from "./server/DispatchRoutes.js";
export * from "./server/OvernightRoutes.js";
export * from "./server/QuotaRoutes.js";
export * from "./server/OfficialPluginDownloader.js";
export * from "./server/DaemonRpcServer.js";
export * from "./system/CliUpdateService.js";
export * from "./system/OfficialQuotaService.js";
export * from "./system/PortScannerService.js";
export * from "./system/PrismuxProviderProbeService.js";
export * from "./system/ResourceMonitorService.js";
export * from "./system/ServiceDiagnosticsService.js";
export * from "./system/StorageQuotaService.js";
export * from "./system/SystemFontService.js";
export * from "./system/WindowsEnvRefresh.js";
export * from "./updater/AppUpdater.js";
export * from "./wallpapers/WallpaperMediaService.js";

const PLUGIN_MASTER_KEY_FILENAME = "credentials-master.key";

/**
 * Resolves the `@prismux/daemon` runtime version from its `package.json`
 * (covering both dev/dist and staged `resources/prismux-daemon/` layouts),
 * falling back cleanly to `DEFAULT_APP_VERSION`.
 */
export function resolveDaemonPackageVersion(): string {
  let cursor = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 4; depth += 1) {
    const pkgPath = join(cursor, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as {
          name?: unknown;
          version?: unknown;
        };
        if (
          (parsed.name === "@prismux/daemon" || parsed.name === "prismux-daemon") &&
          typeof parsed.version === "string" &&
          parsed.version.trim().length > 0
        ) {
          return parsed.version.trim();
        }
      } catch {
        // continue walking up
      }
    }
    const parent = resolve(cursor, "..");
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return DEFAULT_APP_VERSION;
}

// Plugin-bridge memory binding: trusted scope is always the loading plugin's own
// `plugin:<id>` scope, derived host-side — payload callerScope claims (including
// `owner_chief`) are ignored entirely. The store's plugin clause allowlists only
// workspace/* and social/qq-group-* namespaces; private/chief is unreachable.
export async function queryMemoryForPluginBridge(
  memoryStore: SqliteMemoryStore,
  request: MemoryQueryRequest,
  pluginId: string,
): Promise<MemoryQueryResponse> {
  return memoryStore.query(request, formatPluginScope(pluginId));
}

/**
 * Strips host-polluting Electron environment variables before spawning provider sessions or sub-shells.
 * Kept for backward compatibility; delegates to `sanitizeChildEnv`.
 */
export function sanitizeProviderEnv(
  env: Record<string, string | undefined>,
): Record<string, string> {
  return sanitizeChildEnv(env);
}

function loadOrGeneratePluginMasterKey(dataDir: string, explicitKey?: string | Uint8Array): Buffer {
  if (explicitKey !== undefined) {
    const keyBuf =
      typeof explicitKey === "string" ? Buffer.from(explicitKey, "utf8") : Buffer.from(explicitKey);
    if (keyBuf.byteLength === 0) {
      throw new Error("pluginMasterKey must not be empty.");
    }
    return keyBuf;
  }

  const keyFilePath = join(dataDir, PLUGIN_MASTER_KEY_FILENAME);
  if (existsSync(keyFilePath)) {
    const existing = readFileSync(keyFilePath);
    if (existing.byteLength > 0) {
      return existing;
    }
  }

  return randomBytes(32);
}

export interface DaemonStartOptions {
  headless: boolean;
  dataDir: string;
  machineId?: string;
  hostVersion?: string;
  portableRoot?: string;
  pluginMasterKey?: string | Uint8Array;
  host?: string;
  port?: number;
  authToken?: string;
  coreUrl?: string;
  coreToken?: string;
  coreCommand?: string;
  coreArgs?: string[];
  coreHealthUrl?: string;
  /** @deprecated Use coreUrl */
  t3Url?: string;
  /** @deprecated Use coreToken */
  t3Token?: string;
  /** @deprecated Use coreCommand */
  t3Command?: string;
  /** @deprecated Use coreArgs */
  t3Args?: string[];
  /** @deprecated Use coreHealthUrl */
  t3HealthUrl?: string;
  defaultChiefProvider?: ChiefProviderKind;
  defaultChiefModel?: string;
  officialCatalogPath?: string;
  officialPluginSources?: OfficialPluginSourceConfig;
  steamRootsDiscoverer?: () => Promise<string[]>;
  storageQuotaOptions?: Omit<StorageQuotaServiceOptions, "dataDir" | "memoryStore" | "appUpdater">;
  disableAutoUpdateCheck?: boolean;
  disablePluginAutoUpgrade?: boolean;
  pluginAutoUpgradeDelayMs?: number;
  onShutdownRequested?: (reason?: string) => void | Promise<void>;
}

export interface DaemonReadyInfo {
  port: number;
  host: string;
  httpUrl: string;
  wsUrl: string;
  pairingCode: string;
  pairingExpiresAt: number;
  t3Connected: boolean;
  coreConnected?: boolean;
  headless: boolean;
  dataDir: string;
  chiefThreadId: string;
}

export class PrismuxDaemon {
  readonly options: DaemonStartOptions;
  readonly machineId: string;
  readonly ptyPool: PersistentPtyPool;
  readonly handoffEngine: HandoffEngine;
  readonly hookBus: LifecycleHookBus;
  readonly sandbox: WorktreeSandbox;
  readonly coreSupervisor: CoreServerSupervisor | undefined;
  readonly coreRpcClient: CoreRpcClient | undefined;
  /** @deprecated Use coreSupervisor */
  readonly t3Supervisor: CoreServerSupervisor | undefined;
  /** @deprecated Use coreRpcClient */
  readonly t3RpcClient: CoreRpcClient | undefined;
  readonly providerProbeService: PrismuxProviderProbeService;
  readonly subscriptionWaiverStore: SubscriptionWaiverStore;
  readonly subscriptionOrchestrationGuard: SubscriptionOrchestrationGuard;
  /** @deprecated Use subscriptionWaiverStore */
  readonly antigravityPolicyStore: SubscriptionWaiverStore;
  /** @deprecated Use subscriptionOrchestrationGuard */
  readonly antigravityPolicyGuard: SubscriptionOrchestrationGuard;
  readonly taskDispatchRouter: TaskDispatchRouter;
  readonly artifactBackdoor: ArtifactResultBackdoor;
  readonly dispatchHub: DesktopIpcDispatchHub;
  readonly overnightFactory: OvernightFactory;
  readonly pluginHost: CordisPluginHost;
  private readonly pluginScopedTokens = new Map<string, string>();
  readonly pluginCredentialStore: EncryptedPluginCredentialStore;
  readonly pluginInstaller: CordisStreamingInstaller;
  readonly pluginAutoUpdater: PluginVersionAutoUpdater;
  readonly appUpdater: AppUpdater;
  readonly memoryStore: SqliteMemoryStore;
  readonly memoryRecallCache: SessionMemoryRecallCache;
  readonly memoryHttpService: MemoryHttpService;
  readonly syncVault: SyncVaultEngine;
  readonly wallpaperService: WallpaperMediaService;
  readonly fontService: SystemFontService;
  readonly appearanceStore: AppearanceConfigStore;
  readonly businessService: DaemonBusinessService;
  readonly overnightRouteService: OvernightRouteService;
  readonly portScannerService: PortScannerService;
  readonly resourceMonitorService: ResourceMonitorService;
  readonly storageQuotaService: StorageQuotaService;
  readonly diagnosticsService: ServiceDiagnosticsService;
  readonly cliUpdateService: CliUpdateService;
  readonly quotaService: OfficialQuotaService;
  readonly chiefManager: ChiefThreadManager;
  readonly chiefSessionManager: ChiefSessionManager;
  readonly chiefDreamEngine: ChiefMemoryDreamEngine;
  readonly chiefResponder: ChiefSecretaryResponder;
  readonly coreChiefBridge: CoreChiefBridgeClient;
  readonly qqGroupPolicyStore: QqGroupPolicyStore;
  readonly groupChatWorkerPool: GroupChatWorkerPool;
  readonly chiefIngress: ChiefIngressDispatcher;
  readonly pairingManager: PairingManager;
  readonly rpcServer: DaemonRpcServer;

  private qqOutboundHandlers: PluginQqOutboundHandlers | undefined;

  private readonly pluginMasterKey: Buffer;
  private readonly pluginModules = new Map<string, PrismuxPluginModule | CordisPluginModule>();
  private readonly pluginEntryUrls = new Map<string, string>();
  private running = false;
  private readyInfo: DaemonReadyInfo | undefined;
  private activeStartPromise: Promise<DaemonReadyInfo> | undefined;
  private activeStopPromise: Promise<void> | undefined;
  private coreConnectRetryTimer: NodeJS.Timeout | undefined;
  private coreConnectStopped = false;
  private coreHandshakeWarningLogged = false;
  private coreStateUnsubscribe: (() => void) | undefined;
  private inflightChiefSyncPromise: Promise<void> | undefined;

  constructor(options: DaemonStartOptions) {
    this.options = options;
    this.machineId = options.machineId ?? "local";
    this.ptyPool = new PersistentPtyPool({
      persistDir: join(options.dataDir, "data", "pty-history"),
    });
    this.hookBus = new LifecycleHookBus();
    registerCredentialAccessGuard(this.hookBus);
    this.sandbox = new WorktreeSandbox();

    const resolvedCoreCommand = options.coreCommand ?? options.t3Command;
    const resolvedCoreArgs = options.coreArgs ?? options.t3Args;
    const resolvedCoreHealthUrl = options.coreHealthUrl ?? options.t3HealthUrl;
    const resolvedCoreUrl = options.coreUrl ?? options.t3Url;
    const resolvedCoreToken = options.coreToken ?? options.t3Token;

    if (
      resolvedCoreCommand !== undefined ||
      resolvedCoreArgs !== undefined ||
      resolvedCoreHealthUrl !== undefined
    ) {
      this.coreSupervisor = new CoreServerSupervisor({
        command: resolvedCoreCommand,
        args: resolvedCoreArgs,
        healthUrl: resolvedCoreHealthUrl,
      });
    }
    this.t3Supervisor = this.coreSupervisor;

    if (resolvedCoreUrl !== undefined && resolvedCoreUrl.trim().length > 0) {
      this.coreRpcClient = new CoreRpcClient({
        url: resolvedCoreUrl,
        token: resolvedCoreToken,
      });
    }
    this.t3RpcClient = this.coreRpcClient;

    this.providerProbeService = new PrismuxProviderProbeService({
      coreRpcClient: this.coreRpcClient,
    });

    this.subscriptionWaiverStore = new SubscriptionWaiverStore({
      dataDir: options.dataDir,
    });
    this.antigravityPolicyStore = this.subscriptionWaiverStore;
    this.subscriptionOrchestrationGuard = new SubscriptionOrchestrationGuard(
      this.subscriptionWaiverStore,
      { probeService: this.providerProbeService },
    );
    this.antigravityPolicyGuard = this.subscriptionOrchestrationGuard;
    this.taskDispatchRouter = new TaskDispatchRouter({
      dataDir: this.options.dataDir,
      providerProbeService: this.providerProbeService,
      chiefSlotProvider: () => {
        try {
          return this.chiefManager?.getSlot() ?? null;
        } catch {
          return null;
        }
      },
    });
    const embeddingProvider = createEmbeddingProviderFromEnv(process.env);
    this.memoryStore = new SqliteMemoryStore({
      dbPath: join(options.dataDir, "data", "memory.db"),
      machineId: this.machineId,
      embeddingDimensions: parseEmbeddingDimensionsEnv(process.env) ?? 768,
      enableWal: true,
      ...(embeddingProvider ? { embeddingProvider } : {}),
    });
    this.chiefSessionManager = new ChiefSessionManager({
      dataDir: options.dataDir,
      memoryStore: this.memoryStore,
      machineId: this.machineId,
      onExternalRefDeleted: async (source, externalRefId) => {
        if (source === "overnight_factory") {
          this.overnightRouteService?.deleteRunByIdInternal(externalRefId);
          this.dispatchHub?.deleteTask(externalRefId);
        } else if (source === "dispatch_task") {
          this.dispatchHub?.deleteTask(externalRefId);
        }
        // M10.1: Keep Chief session deletion strictly synchronized with apps/server native thread cleanup.
        const looksLikeServerThreadId =
          externalRefId.startsWith("chief-main-") ||
          externalRefId.startsWith("thread-") ||
          source === "chief_direct" ||
          source === "qq_private";
        if (looksLikeServerThreadId && this.coreChiefBridge?.isConfigured()) {
          await this.coreChiefBridge.deleteThread(externalRefId).catch(() => undefined);
        }
      },
    });
    this.chiefDreamEngine = new ChiefMemoryDreamEngine({
      dataDir: options.dataDir,
      memoryStore: this.memoryStore,
      getPolicy: () => this.chiefSessionManager.getDreamPolicy(),
      updateDreamPolicy: (patch) => this.chiefSessionManager.updateDreamPolicy(patch),
      getLastActivityAt: () => this.chiefSessionManager.getLastActivityAt(),
      onDreamCompleted: (report) => {
        const triggerLabel =
          report.trigger === "nightly"
            ? "每晚定时做梦"
            : report.trigger === "idle"
              ? "空闲自动做梦"
              : "手动触发做梦";
        this.chiefSessionManager.upsertTraceSession({
          scopeKey: `chief_dream:${report.runId}`,
          callerScope: "owner_chief",
          source: "chief_dream",
          title: `${triggerLabel} · 整理 ${report.scannedEntries} 条记忆`,
          summary: report.summary,
          provider: "local-dream",
          externalRefId: report.runId,
          status: "archived",
          archiveReason: "completed",
          turns: [
            {
              role: "system",
              content: [
                report.summary,
                `覆盖命名空间：${report.namespacesProcessed.join("、") || "无"}`,
                `三类降噪统计：废弃历史叙事 ${report.noiseCounts.obsoleteHistory} 处、纯负向约束 ${report.noiseCounts.pureNegativeConstraint} 处、机械格式脚手架 ${report.noiseCounts.mechanicalScaffold} 处`,
                ...report.actions
                  .slice(0, 12)
                  .map((act) => `- [${act.namespace}] (${act.action}) ${act.title}：${act.note}`),
              ].join("\n"),
              timestamp: report.completedAt,
            },
          ],
        });
      },
    });
    this.artifactBackdoor = new ArtifactResultBackdoor({
      policyGuard: this.subscriptionOrchestrationGuard,
    });
    this.dispatchHub = new DesktopIpcDispatchHub({
      dataDir: options.dataDir,
      router: this.taskDispatchRouter,
      policyGuard: this.subscriptionOrchestrationGuard,
      artifactBackdoor: this.artifactBackdoor,
      chiefSessionManager: this.chiefSessionManager,
    });

    // Official plugins (qq) are NEVER preinstalled by default.
    // Provide the typed host bridge so Daemon plugins (e.g. @prismux/plugin-qq) can talk
    // directly to the Chief Secretary, physically-isolated SQLite memory, and Dispatch Hub.
    const pluginDataRoot = join(options.dataDir, "plugin-data");
    this.pluginHost = new CordisPluginHost("daemon", {
      pluginDataRoot,
      adapters: {
        workerIsolation: true,
        pluginSandboxDenyReadPaths: [
          join(options.dataDir, "data"),
          join(options.dataDir, PLUGIN_MASTER_KEY_FILENAME),
        ],
        pluginSandboxEgressForPlugin: (pluginId) => {
          const permissions = this.pluginHost.getRecord(pluginId)?.manifest.permissions ?? [];
          return permissions.includes("network:outbound") ? "allow" : "localhost-only";
        },
        hostBridgeForPlugin: (pluginId) => {
          const previousToken = this.pluginScopedTokens.get(pluginId);
          if (previousToken !== undefined) {
            this.pairingManager.revokeToken(previousToken);
          }
          const scopedToken = randomBytes(32).toString("hex");
          this.pairingManager.registerScopedToken(
            scopedToken,
            formatPluginScope(pluginId),
            pluginId,
          );
          this.pluginScopedTokens.set(pluginId, scopedToken);
          return {
            getDaemonUrl: () => this.readyInfo?.httpUrl,
            getScopedDaemonToken: () => scopedToken,
            getQqGroupCompliance: () => {
              const slot = this.chiefManager.getSlot();
              return evaluateQqGroupComplianceSnapshot({
                activeProvider: slot.activeProvider,
                activeModel: slot.model,
                fallbackProvider: slot.qqGroupFallbackProvider,
                fallbackModel: slot.qqGroupFallbackModel,
                policyGuard: this.subscriptionOrchestrationGuard,
              });
            },
            queryMemory: async (request) =>
              queryMemoryForPluginBridge(this.memoryStore, request, pluginId),
            askChief: async (request) => this.chiefResponder.reply(request),
            sendQqPrivateMessage: async (userId, text, meta) => {
              if (!this.qqOutboundHandlers) {
                return { ok: false, error: "QQ plugin outbound handler is not active." };
              }
              return this.qqOutboundHandlers.sendPrivateMessage(userId, text, meta);
            },
            sendQqGroupMessage: async (groupId, text, meta) => {
              if (!this.qqOutboundHandlers?.sendGroupMessage) {
                return { ok: false, error: "QQ plugin group outbound handler is not active." };
              }
              return this.qqOutboundHandlers.sendGroupMessage(groupId, text, meta);
            },
            executeQqNativeAction: async (request) => {
              if (!this.qqOutboundHandlers?.executeNativeAction) {
                return { ok: false, error: "QQ plugin native action handler is not active." };
              }
              return this.qqOutboundHandlers.executeNativeAction(request);
            },
            sendQqGroupAnnouncement: async (groupId, text, options) => {
              if (!this.qqOutboundHandlers) {
                return {
                  ok: false,
                  mode: "local_only" as const,
                  error: "QQ plugin outbound handler is not active.",
                };
              }
              return this.qqOutboundHandlers.sendGroupAnnouncement(groupId, text, options);
            },
            registerQqOutboundHandlers: (handlers) => {
              this.qqOutboundHandlers = handlers;
              return () => {
                if (this.qqOutboundHandlers === handlers) {
                  this.qqOutboundHandlers = undefined;
                }
              };
            },
            dispatchThread: async (request) => {
              try {
                const dispatched = await this.dispatchHub.dispatchThread(request);
                return {
                  ok: true,
                  httpStatus: 200,
                  envelope: dispatched.envelope,
                };
              } catch (error: unknown) {
                const errRecord =
                  typeof error === "object" && error !== null
                    ? (error as { code?: unknown; statusCode?: unknown; message?: unknown })
                    : {};
                return {
                  ok: false,
                  httpStatus: typeof errRecord.statusCode === "number" ? errRecord.statusCode : 403,
                  errorCode: typeof errRecord.code === "string" ? errRecord.code : "DISPATCH_ERROR",
                  errorMessage:
                    typeof errRecord.message === "string" ? errRecord.message : String(error),
                };
              }
            },
          };
        },
        revokeHostBridgeForPlugin: (pluginId) => {
          const token = this.pluginScopedTokens.get(pluginId);
          if (token !== undefined) {
            this.pairingManager.revokeToken(token);
            this.pluginScopedTokens.delete(pluginId);
          }
        },
      },
    });
    this.pluginMasterKey = loadOrGeneratePluginMasterKey(options.dataDir, options.pluginMasterKey);
    this.pluginCredentialStore = new EncryptedPluginCredentialStore({
      dataDir: options.dataDir,
      masterKey: this.pluginMasterKey,
    });
    const resolvedHostVersion = options.hostVersion ?? resolveDaemonPackageVersion();
    this.pluginInstaller = new CordisStreamingInstaller({
      pluginsDir: join(options.dataDir, "plugins"),
      pluginDataRoot,
      hostVersion: resolvedHostVersion,
      ...(options.officialPluginSources?.allowInsecureLoopbackForTesting === true
        ? { allowInsecureLoopbackForTesting: true }
        : {}),
    });
    this.appUpdater = new AppUpdater({
      currentVersion: resolvedHostVersion,
      dataDir: options.dataDir,
      portableMode: Boolean(options.portableRoot),
    });

    this.memoryRecallCache = new SessionMemoryRecallCache(this.memoryStore);
    this.handoffEngine = new HandoffEngine({
      summarizer: createHeadlessHandoffSummarizer({
        getActiveProviderModel: () => {
          const slot = this.chiefManager.getSlot();
          return { provider: slot.activeProvider, model: slot.model };
        },
        getDefaultCwd: () => this.chiefManager.workspacePath,
      }),
      threadLauncher: async (input) => {
        const bridge = this.coreChiefBridge;
        if (!bridge.isConfigured() || !input.workspaceRoot) return null;
        const launched = await bridge.launchWorktreeTask({
          workspaceRoot: input.workspaceRoot,
          title: input.title,
          prompt: input.prompt,
          ...(input.branch ? { branch: input.branch } : {}),
          parentThreadId: input.sourceThreadId,
        });
        return launched.ok && launched.threadId ? { threadId: launched.threadId } : null;
      },
      onPersistHandoffNote: async (note) => {
        if (this.running) {
          await this.memoryStore.upsert({
            namespace: "private/chief",
            kind: "handoff_note",
            title: `Handoff: ${note.summary.goal}`,
            content: note.continuationPrompt,
            sourceRef: `thread:${note.newThreadId}`,
            machineId: this.machineId,
          });
        }
      },
    });
    this.overnightFactory = new OvernightFactory({
      memoryStore: this.memoryStore,
      handoffEngine: this.handoffEngine,
      hookBus: this.hookBus,
      sandbox: this.sandbox,
      policyGuard: this.subscriptionOrchestrationGuard,
      dispatchRouter: this.taskDispatchRouter,
      artifactBackdoor: this.artifactBackdoor,
      dispatchHub: this.dispatchHub,
      codingExecutor: createDefaultOvernightCodingExecutor(),
    });
    const syncCredHandle = this.pluginCredentialStore.openForPlugin("sync-vault");
    this.syncVault = new SyncVaultEngine({
      machineId: this.machineId,
      resolveSecret: async (secretRef: string) => {
        const prefix = "sync-vault:";
        const val = secretRef.startsWith(prefix)
          ? await syncCredHandle.get(secretRef.slice(prefix.length))
          : await syncCredHandle.get(secretRef);
        return val ?? undefined;
      },
      ...(options.portableRoot !== undefined
        ? {
            portable: {
              executableDir: options.portableRoot,
              defaultDataDir: options.dataDir,
            },
          }
        : {}),
    });

    this.coreChiefBridge = new CoreChiefBridgeClient({
      coreHttpUrl: resolvedCoreHealthUrl,
      coreUrl: resolvedCoreUrl,
      coreToken: resolvedCoreToken,
    });
    this.qqGroupPolicyStore = new QqGroupPolicyStore(options.dataDir);
    this.chiefManager = new ChiefThreadManager({
      dataDir: options.dataDir,
      defaultProvider: options.defaultChiefProvider,
      defaultModel: options.defaultChiefModel,
      rpcClient: this.coreRpcClient,
      coreBridge: this.coreChiefBridge,
    });
    this.chiefResponder = new ChiefSecretaryResponder({
      chiefManager: this.chiefManager,
      sessionManager: this.chiefSessionManager,
      memoryStore: this.memoryStore,
      dispatchHub: this.dispatchHub,
      policyGuard: this.subscriptionOrchestrationGuard,
    });
    this.groupChatWorkerPool = new GroupChatWorkerPool({
      chiefManager: this.chiefManager,
      sessionManager: this.chiefSessionManager,
      memoryStore: this.memoryStore,
      policyStore: this.qqGroupPolicyStore,
      policyGuard: this.subscriptionOrchestrationGuard,
      getPublicTaskStatuses: async () => {
        if (!this.coreChiefBridge.isConfigured()) return [];
        const st = await this.coreChiefBridge.getStatus();
        return st.publicStatuses;
      },
    });
    this.chiefIngress = new ChiefIngressDispatcher({
      chiefManager: this.chiefManager,
      coreBridge: this.coreChiefBridge,
      groupPool: this.groupChatWorkerPool,
      policyGuard: this.subscriptionOrchestrationGuard,
      shouldSkipAutoEmailReply: (input) =>
        this.overnightRouteService.hasInboundEmailBeenReplied(input.inReplyTo, input.recipient),
      onInboundEmailSettled: (input) => this.overnightRouteService.markInboundEmailSettled(input),
      fallbackOwnerReply: (req) => this.chiefResponder.replyDirectFallback(req),
      onPushOwnerOutbound: async (payload) => {
        if (payload.channel === "qq_private") {
          const targetId = payload.targetId || this.readLiveQqChannelStatus().ownerQqId || "";
          if (!this.qqOutboundHandlers || !targetId) {
            return { ok: false, error: "QQ 插件未在线或未绑定主人 QQ 号。" };
          }
          return this.qqOutboundHandlers.sendPrivateMessage(targetId, payload.message, {
            correlationId: payload.correlationId,
            source: payload.source ?? "chief_async_settled",
            ...(payload.segmented !== undefined ? { segmented: payload.segmented } : {}),
            ...(payload.replyToMessageId ? { replyToMessageId: payload.replyToMessageId } : {}),
            ...(payload.deliveryMode ? { deliveryMode: payload.deliveryMode } : {}),
            ...(payload.forwardTitle ? { forwardTitle: payload.forwardTitle } : {}),
            ...(payload.attachments ? { attachments: payload.attachments } : {}),
          });
        }
        if (payload.channel === "qq_group") {
          const groupId = payload.targetId?.trim() || "";
          if (!this.qqOutboundHandlers?.sendGroupMessage || !groupId) {
            return { ok: false, error: "QQ 插件未在线或缺少目标群号。" };
          }
          return this.qqOutboundHandlers.sendGroupMessage(groupId, payload.message, {
            correlationId: payload.correlationId,
            source: payload.source ?? "chief_group_owner_async_settled",
            ...(payload.segmented !== undefined ? { segmented: payload.segmented } : {}),
            ...(payload.replyToMessageId ? { replyToMessageId: payload.replyToMessageId } : {}),
            ...(payload.atUserId ? { atUserId: payload.atUserId } : {}),
            ...(payload.deliveryMode ? { deliveryMode: payload.deliveryMode } : {}),
            ...(payload.forwardTitle ? { forwardTitle: payload.forwardTitle } : {}),
            ...(payload.attachments ? { attachments: payload.attachments } : {}),
            ownerAuthorized: payload.ownerAuthorized === true,
          });
        }
        return this.overnightRouteService.sendChiefOutboundEmail({
          recipient: payload.recipient,
          subject: payload.subject,
          text: payload.message,
          inReplyTo: payload.inReplyTo,
          skipIfAlreadyReplied: true,
        });
      },
    });
    this.chiefResponder.setIngressDispatcher(this.chiefIngress);

    this.pairingManager = new PairingManager({
      initialAuthToken: options.authToken,
    });

    this.memoryHttpService = new MemoryHttpService({
      dataDir: options.dataDir,
      memoryStore: this.memoryStore,
      recallCache: this.memoryRecallCache,
      pairingManager: this.pairingManager,
    });

    this.appearanceStore = new AppearanceConfigStore({
      dataDir: options.dataDir,
    });
    const initialAppearance = this.appearanceStore.get().config;
    this.wallpaperService = new WallpaperMediaService({
      dataDir: options.dataDir,
      customDirs: initialAppearance.wallpaper.customDirs,
      steamRootOverride: initialAppearance.wallpaper.steamRootOverride,
      advancedEngineEnabled: initialAppearance.wallpaper.advancedEngineEnabled,
      ...(options.steamRootsDiscoverer !== undefined
        ? { steamRootsDiscoverer: options.steamRootsDiscoverer }
        : {}),
    });
    this.fontService = new SystemFontService();
    const daemonStartedAt = Date.now();
    this.portScannerService = new PortScannerService({
      ptyPool: this.ptyPool,
      t3Supervisor: this.coreSupervisor,
    });
    this.resourceMonitorService = new ResourceMonitorService({
      ptyPool: this.ptyPool,
      t3Supervisor: this.coreSupervisor,
      t3RpcClient: this.coreRpcClient,
      ...(resolvedCoreHealthUrl !== undefined || resolvedCoreUrl !== undefined
        ? { t3ServerUrl: resolvedCoreHealthUrl ?? resolvedCoreUrl }
        : {}),
    });
    this.storageQuotaService = new StorageQuotaService({
      ...options.storageQuotaOptions,
      dataDir: options.dataDir,
      memoryStore: this.memoryStore,
      appUpdater: this.appUpdater,
    });
    this.diagnosticsService = new ServiceDiagnosticsService({
      dataDir: options.dataDir,
      version: resolvedHostVersion,
      headless: options.headless,
      startedAt: daemonStartedAt,
      memoryStore: this.memoryStore,
      memoryDbPath: join(options.dataDir, "data", "memory.db"),
      syncVault: this.syncVault,
      coreSupervisor: this.coreSupervisor,
      coreRpcClient: this.coreRpcClient,
      coreServerUrl: resolvedCoreHealthUrl ?? resolvedCoreUrl,
      coreToken: resolvedCoreToken,
      providerProbeService: this.providerProbeService,
      ptyPool: this.ptyPool,
      resourceMonitor: this.resourceMonitorService,
      appUpdater: this.appUpdater,
      wallpaperService: this.wallpaperService,
      overnightFactory: this.overnightFactory,
      hookBus: this.hookBus,
      sandbox: this.sandbox,
    });
    this.cliUpdateService = new CliUpdateService({
      appUpdater: this.appUpdater,
      onAfterUpdate: () => this.diagnosticsService.clearCache(),
    });
    this.quotaService = new OfficialQuotaService({
      providerProbeService: this.providerProbeService,
    });
    this.businessService = new DaemonBusinessService({
      dataDir: options.dataDir,
      hostVersion: resolvedHostVersion,
      machineId: this.machineId,
      officialCatalogPath: options.officialCatalogPath,
      chiefManager: this.chiefManager,
      chiefSessionManager: this.chiefSessionManager,
      handoffEngine: this.handoffEngine,
      policyGuard: this.subscriptionOrchestrationGuard,
      t3RpcClient: this.coreRpcClient,
      memoryStore: this.memoryStore,
      memoryDbPath: join(options.dataDir, "data", "memory.db"),
      syncVault: this.syncVault,
      pluginHost: this.pluginHost,
      pluginInstaller: this.pluginInstaller,
      pluginCredentialStore: this.pluginCredentialStore,
      appUpdater: this.appUpdater,
      ...(options.officialPluginSources !== undefined
        ? { officialPluginSources: options.officialPluginSources }
        : {}),
      resourceMonitorService: this.resourceMonitorService,
      onMountPlugin: (record, mod) => this.mountPluginModule(record, mod),
      onMountPluginFromEntry: (record, entryUrl) =>
        this.mountPluginModuleFromEntry(record, entryUrl),
      onTogglePlugin: (pluginId, enabled) => this.togglePlugin(pluginId, enabled),
      onUninstallPlugin: (pluginId, opts) => this.uninstallPlugin(pluginId, opts),
      getPluginAutoUpgradeStatus: () => this.pluginAutoUpdater.getStatus(),
    });
    this.pluginAutoUpdater = new PluginVersionAutoUpdater({
      stateDir: this.pluginInstaller.getPluginsDir(),
      hostVersion: resolvedHostVersion,
      isEnabled: () => this.appUpdater.getPolicy().pluginAutoUpgradeEnabled !== false,
      listInstalledPlugins: () => this.pluginInstaller.listInstalled(),
      loadOfficialCatalog: () => this.businessService.loadOfficialCatalogForAutoUpgrade(),
      upgradeOfficialPlugin: (pluginId, opts) =>
        this.businessService.silentUpgradeOfficialPlugin(pluginId, opts),
      recordPluginLog: (pluginId, level, source, message) =>
        this.businessService.recordAutoUpgradeLog(pluginId, level, source, message),
    });
    this.businessService.restorePersistedSyncConfig();
    this.overnightRouteService = new OvernightRouteService({
      dataDir: options.dataDir,
      overnightFactory: this.overnightFactory,
      credentialStore: this.pluginCredentialStore,
      memoryStore: this.memoryStore,
      policyGuard: this.subscriptionOrchestrationGuard,
      dispatchHub: this.dispatchHub,
      chiefManager: this.chiefManager,
      chiefSessionManager: this.chiefSessionManager,
      coreChiefBridge: this.coreChiefBridge,
      chiefIngress: this.chiefIngress,
      onConfigChanged: () => this.diagnosticsService.clearCache(),
    });

    this.rpcServer = new DaemonRpcServer({
      host: options.host ?? "127.0.0.1",
      port: options.port ?? 0,
      headless: options.headless,
      version: resolvedHostVersion,
      machineId: this.machineId,
      ptyPool: this.ptyPool,
      chiefManager: this.chiefManager,
      chiefSessionManager: this.chiefSessionManager,
      chiefDreamEngine: this.chiefDreamEngine,
      chiefResponder: this.chiefResponder,
      coreChiefBridge: this.coreChiefBridge,
      chiefIngress: this.chiefIngress,
      qqGroupPolicyStore: this.qqGroupPolicyStore,
      onSendQqPrivateMessage: async (userId, text, meta) => {
        if (!this.qqOutboundHandlers) {
          return { ok: false, error: "QQ 插件未在线。" };
        }
        return this.qqOutboundHandlers.sendPrivateMessage(userId, text, meta);
      },
      onSendQqGroupMessage: async (groupId, text, meta) => {
        if (!this.qqOutboundHandlers?.sendGroupMessage) {
          return { ok: false, error: "QQ 插件未在线或未注册群聊发送能力。" };
        }
        return this.qqOutboundHandlers.sendGroupMessage(groupId, text, meta);
      },
      onExecuteQqNativeAction: async (request) => {
        if (!this.qqOutboundHandlers?.executeNativeAction) {
          return { ok: false, error: "QQ 插件未在线或未注册原生动作能力。" };
        }
        return this.qqOutboundHandlers.executeNativeAction(request);
      },
      onSendQqGroupAnnouncement: async (groupId, text, opts) => {
        if (!this.qqOutboundHandlers) {
          return { ok: false, mode: "local_only", error: "QQ 插件未在线。" };
        }
        return this.qqOutboundHandlers.sendGroupAnnouncement(groupId, text, opts);
      },
      getQqChannelStatus: () => this.readLiveQqChannelStatus(),
      getQqGroupCompliance: () => {
        const slot = this.chiefManager.getSlot();
        return evaluateQqGroupComplianceSnapshot({
          activeProvider: slot.activeProvider,
          activeModel: slot.model,
          fallbackProvider: slot.qqGroupFallbackProvider,
          fallbackModel: slot.qqGroupFallbackModel,
          policyGuard: this.subscriptionOrchestrationGuard,
        });
      },
      onChiefEnabledChanged: (enabled) => {
        if (enabled) {
          this.chiefDreamEngine.startScheduler();
          this.overnightRouteService.startSchedulerIfEnabled();
        } else {
          this.chiefDreamEngine.stopScheduler();
        }
      },
      pairingManager: this.pairingManager,
      pluginHost: this.pluginHost,
      onTogglePlugin: (pluginId, enabled) => this.togglePlugin(pluginId, enabled),
      appUpdater: this.appUpdater,
      memoryStore: this.memoryStore,
      memoryHttpService: this.memoryHttpService,
      handoffEngine: this.handoffEngine,
      hookBus: this.hookBus,
      coreSupervisor: this.coreSupervisor,
      coreRpcClient: this.coreRpcClient,
      wallpaperService: this.wallpaperService,
      fontService: this.fontService,
      appearanceStore: this.appearanceStore,
      businessService: this.businessService,
      overnightService: this.overnightRouteService,
      diagnosticsService: this.diagnosticsService,
      providerProbeService: this.providerProbeService,
      cliUpdateService: this.cliUpdateService,
      quotaService: this.quotaService,
      portScannerService: this.portScannerService,
      resourceMonitorService: this.resourceMonitorService,
      storageQuotaService: this.storageQuotaService,
      subscriptionWaiverStore: this.subscriptionWaiverStore,
      dispatchHub: this.dispatchHub,
      startedAt: daemonStartedAt,
      onRequestShutdown: options.onShutdownRequested,
      onUpdateCoreToken: (coreToken) => this.updateCoreToken(coreToken),
    });
  }

  getChiefWorkspacePath(): string {
    return join(this.options.dataDir, BRAND.chiefWorkspaceDir);
  }

  /**
   * Reads live QQ private/group binding status from the mounted QQ plugin.
   * Prefers `qqOutboundHandlers.getStatus()`, with a backwards-compatible fallback to the
   * mounted `GET /plugins/qq/status` route so older installed `@prismux/plugin-qq` builds
   * still report live owner binding and authorized group counts immediately.
   */
  private readLiveQqChannelStatus(): {
    connected: boolean;
    ownerQqId?: string;
    authorizedGroupCount: number;
    authorizedGroups: string[];
  } {
    let connected = false;
    let ownerQqId: string | undefined;
    const mergedGroups = new Set<string>(
      this.qqGroupPolicyStore.listPolicies().map((p) => p.groupId),
    );

    const directStatus = this.qqOutboundHandlers?.getStatus?.();
    if (directStatus) {
      connected = directStatus.connected === true;
      if (typeof directStatus.ownerQqId === "string" && directStatus.ownerQqId.trim().length > 0) {
        ownerQqId = directStatus.ownerQqId.trim();
      }
      for (const gid of directStatus.authorizedGroups ?? []) {
        if (typeof gid === "string" && gid.trim().length > 0) {
          mergedGroups.add(gid.trim());
        }
      }
    }

    if (!directStatus || (!ownerQqId && !connected)) {
      try {
        const matched = this.pluginHost.matchRoute("GET", "/plugins/qq/status");
        if (matched && matched.pluginId === "qq" && typeof matched.handler === "function") {
          const raw = (matched.handler as () => unknown)();
          if (
            typeof raw === "object" &&
            raw !== null &&
            !("then" in raw && typeof (raw as { then?: unknown }).then === "function")
          ) {
            const snap = raw as {
              wsConnected?: unknown;
              config?: { ownerQqId?: unknown; authorizedGroups?: unknown };
            };
            if (snap.wsConnected === true) {
              connected = true;
            }
            if (
              !ownerQqId &&
              typeof snap.config?.ownerQqId === "string" &&
              snap.config.ownerQqId.trim().length > 0
            ) {
              ownerQqId = snap.config.ownerQqId.trim();
            }
            if (Array.isArray(snap.config?.authorizedGroups)) {
              for (const gid of snap.config.authorizedGroups) {
                if (typeof gid === "string" && gid.trim().length > 0) {
                  mergedGroups.add(gid.trim());
                }
              }
            }
          }
        }
      } catch {
        // Non-fatal if plugin route is unavailable during teardown.
      }
    }

    const authorizedGroupCount = Math.max(
      directStatus?.authorizedGroupCount ?? 0,
      mergedGroups.size,
    );
    return {
      connected,
      ...(ownerQqId ? { ownerQqId } : {}),
      authorizedGroupCount,
      authorizedGroups: Array.from(mergedGroups),
    };
  }

  isRunning(): boolean {
    return this.running;
  }

  getReadyInfo(): DaemonReadyInfo | undefined {
    return this.readyInfo;
  }

  async mountPluginModule(
    record: InstalledPluginRecord,
    module: PrismuxPluginModule | CordisPluginModule,
  ): Promise<void> {
    const pluginId = record.manifest.id;
    this.pluginModules.set(pluginId, module);
    this.pluginEntryUrls.delete(pluginId);
    const credentials = this.pluginCredentialStore.openForPlugin(pluginId);
    await this.pluginHost.mountPlugin(record, module, credentials);
    this.diagnosticsService.clearCache();
  }

  async mountPluginModuleFromEntry(record: InstalledPluginRecord, entryUrl: string): Promise<void> {
    const pluginId = record.manifest.id;
    this.pluginEntryUrls.set(pluginId, entryUrl);
    this.pluginModules.delete(pluginId);
    const credentials = this.pluginCredentialStore.openForPlugin(pluginId);
    await this.pluginHost.mountPluginFromEntry(record, entryUrl, credentials);
    this.diagnosticsService.clearCache();
  }

  async togglePlugin(
    pluginId: string,
    enabled: boolean,
  ): Promise<{ pluginId: string; enabled: boolean }> {
    const record = this.pluginHost.getRecord(pluginId);
    if (record === undefined) {
      throw new Error(`Plugin "${pluginId}" is not installed.`);
    }

    if (!enabled) {
      await this.pluginHost.unmountPlugin(pluginId, { reason: "disable" });
      this.diagnosticsService.clearCache();
      return { pluginId, enabled: false };
    }

    const entryUrl = this.pluginEntryUrls.get(pluginId);
    const module = this.pluginModules.get(pluginId);
    if (entryUrl === undefined && module === undefined) {
      throw new Error(
        `Cannot enable plugin "${pluginId}": module definition is not loaded in memory.`,
      );
    }

    const credentials = this.pluginCredentialStore.openForPlugin(pluginId);
    if (entryUrl !== undefined) {
      await this.pluginHost.mountPluginFromEntry(
        { ...record, enabled: true },
        entryUrl,
        credentials,
      );
    } else {
      await this.pluginHost.mountPlugin({ ...record, enabled: true }, module!, credentials);
    }
    this.diagnosticsService.clearCache();
    return { pluginId, enabled: true };
  }

  async uninstallPlugin(pluginId: string, options?: { purgeData?: boolean }): Promise<void> {
    await this.pluginHost.uninstallPlugin(pluginId);
    await this.pluginInstaller.uninstall(pluginId, options);
    this.pluginModules.delete(pluginId);
    this.pluginEntryUrls.delete(pluginId);
    this.diagnosticsService.clearCache();
  }

  async start(): Promise<DaemonReadyInfo> {
    if (this.activeStopPromise !== undefined) {
      await this.activeStopPromise;
    }
    if (this.running && this.readyInfo !== undefined) {
      return this.readyInfo;
    }
    if (this.activeStartPromise !== undefined) {
      return this.activeStartPromise;
    }

    const startRun = this.performStart().finally(() => {
      this.activeStartPromise = undefined;
    });
    this.activeStartPromise = startRun;
    return startRun;
  }

  async stop(): Promise<void> {
    if (this.activeStopPromise !== undefined) {
      return this.activeStopPromise;
    }

    const stopRun = this.performStop().finally(() => {
      this.activeStopPromise = undefined;
    });
    this.activeStopPromise = stopRun;
    return stopRun;
  }

  private ensureMasterKeyPersisted(): void {
    if (this.options.pluginMasterKey !== undefined) {
      return;
    }
    const keyFilePath = join(this.options.dataDir, PLUGIN_MASTER_KEY_FILENAME);
    if (existsSync(keyFilePath)) {
      return;
    }
    mkdirSync(this.options.dataDir, { recursive: true });
    const tmpPath = join(
      this.options.dataDir,
      `.tmp-${PLUGIN_MASTER_KEY_FILENAME}-${process.pid}-${randomUUID()}`,
    );
    let fd: number | undefined;
    try {
      fd = openSync(tmpPath, "wx", 0o600);
      writeSync(fd, this.pluginMasterKey);
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      try {
        chmodSync(tmpPath, 0o600);
      } catch {
        // Best-effort POSIX permission lock on Windows.
      }
      try {
        linkSync(tmpPath, keyFilePath);
      } catch (linkErr: unknown) {
        const code = (linkErr as { code?: unknown })?.code;
        if (code === "EEXIST") {
          return;
        }
        try {
          writeFileSync(keyFilePath, this.pluginMasterKey, { flag: "wx", mode: 0o600 });
          try {
            chmodSync(keyFilePath, 0o600);
          } catch {
            // Best-effort POSIX permission lock on Windows.
          }
        } catch (wxErr: unknown) {
          if ((wxErr as { code?: unknown })?.code !== "EEXIST") {
            throw wxErr;
          }
        }
      }
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // ignore close error
        }
      }
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }

  private async unmountAllActivePlugins(): Promise<void> {
    for (const record of this.pluginHost.listInstalled()) {
      if (this.pluginHost.isMounted(record.manifest.id)) {
        try {
          await this.pluginHost.unmountPlugin(record.manifest.id, { reason: "host_exit" });
        } catch {
          // Continue tearing down remaining plugins during shutdown.
        }
      }
    }
  }

  private clearCoreConnectLoop(): void {
    this.coreConnectStopped = true;
    if (this.coreConnectRetryTimer !== undefined) {
      clearTimeout(this.coreConnectRetryTimer);
      this.coreConnectRetryTimer = undefined;
    }
    this.coreStateUnsubscribe?.();
    this.coreStateUnsubscribe = undefined;
  }

  private async tryEnsureChiefThread(slot?: {
    workspacePath: string;
    activeProvider: ChiefProviderKind;
    model?: string;
  }): Promise<void> {
    if (!this.chiefManager.isEnabled()) {
      return;
    }
    const client = this.coreRpcClient;
    if (!client || !client.isConnected()) {
      return;
    }
    if (!client.isLegacyMethodAvailable("chief.ensureThread")) {
      return;
    }
    if (this.inflightChiefSyncPromise !== undefined) {
      return this.inflightChiefSyncPromise;
    }
    const targetSlot = (() => {
      try {
        return this.chiefManager.getSlot();
      } catch {
        return slot;
      }
    })();
    if (targetSlot === undefined) {
      return;
    }

    const run = (async () => {
      try {
        await client.ensureChiefThread(
          targetSlot.workspacePath,
          targetSlot.activeProvider,
          targetSlot.model,
          DEFAULT_CHIEF_RPC_SYNC_TIMEOUT_MS,
        );
      } catch {
        // Optional legacy chief.ensureThread sync degraded (e.g. Effect RPC server or transient timeout).
      }
    })().finally(() => {
      if (this.inflightChiefSyncPromise === run) {
        this.inflightChiefSyncPromise = undefined;
      }
    });

    this.inflightChiefSyncPromise = run;
    return run;
  }

  updateCoreToken(coreToken: string): void {
    const trimmed = coreToken.trim();
    if (trimmed.length === 0) {
      return;
    }
    this.coreChiefBridge.setToken(trimmed);
    this.diagnosticsService.setCoreToken(trimmed);
    if (this.coreRpcClient !== undefined) {
      this.coreRpcClient.setAuthToken(trimmed);
      if (!this.coreRpcClient.isConnected()) {
        if (this.coreConnectRetryTimer !== undefined) {
          clearTimeout(this.coreConnectRetryTimer);
          this.coreConnectRetryTimer = undefined;
        }
        this.coreHandshakeWarningLogged = false;
        this.startCoreConnectLoop();
      }
    }
  }

  private handleNonRetryableCoreHandshakeError(error: CoreRpcHandshakeError): void {
    this.coreConnectStopped = true;
    if (this.coreConnectRetryTimer !== undefined) {
      clearTimeout(this.coreConnectRetryTimer);
      this.coreConnectRetryTimer = undefined;
    }
    if (this.readyInfo !== undefined) {
      this.readyInfo = {
        ...this.readyInfo,
        t3Connected: false,
        coreConnected: false,
      };
    }
    if (!this.coreHandshakeWarningLogged) {
      this.coreHandshakeWarningLogged = true;
      console.warn(
        `[prismux-daemon] Stopping Core RPC reconnect loop after HTTP ${error.statusCode} handshake rejection: ${error.message}`,
      );
    }
  }

  private startCoreConnectLoop(): void {
    const client = this.coreRpcClient;
    if (!client) {
      return;
    }

    this.coreConnectStopped = false;
    this.coreStateUnsubscribe?.();
    this.coreStateUnsubscribe = client.onStateChange((connected) => {
      if (this.readyInfo !== undefined) {
        this.readyInfo = {
          ...this.readyInfo,
          t3Connected: connected,
          coreConnected: connected,
        };
      }
      if (connected && !this.coreConnectStopped) {
        void this.tryEnsureChiefThread();
      }
    });

    const backoffDelays = [250, 500, 1_000, 2_000, 5_000] as const;
    let attempt = 0;

    const scheduleNext = () => {
      if (this.coreConnectStopped || client.isConnected()) {
        return;
      }
      const delayMs = backoffDelays[Math.min(attempt, backoffDelays.length - 1)] ?? 5_000;
      attempt += 1;
      this.coreConnectRetryTimer = setTimeout(() => {
        this.coreConnectRetryTimer = undefined;
        void attemptConnect();
      }, delayMs);
    };

    const attemptConnect = async () => {
      if (this.coreConnectStopped || client.isConnected()) {
        return;
      }
      try {
        await client.connect();
        if (this.coreConnectStopped) {
          return;
        }
        attempt = 0;
        this.coreHandshakeWarningLogged = false;
        if (this.readyInfo !== undefined) {
          this.readyInfo = {
            ...this.readyInfo,
            t3Connected: true,
            coreConnected: true,
          };
        }
        await this.tryEnsureChiefThread();
      } catch (error: unknown) {
        if (isNonRetryableCoreHandshakeError(error)) {
          this.handleNonRetryableCoreHandshakeError(error);
          return;
        }
        scheduleNext();
      }
    };

    scheduleNext();
  }

  private async performStart(): Promise<DaemonReadyInfo> {
    try {
      this.ensureMasterKeyPersisted();
      await this.memoryStore.initialize();
      await this.businessService.hydrateInstalledPlugins();
      const slot = await this.chiefManager.init();
      this.handoffEngine.setDialMode(slot.threadId, this.chiefManager.getDialMode());

      if (this.coreSupervisor !== undefined) {
        await this.coreSupervisor.start();
      }

      // Bind HTTP & WebSocket RPC server first so /health and API routes are ready in <150ms.
      await this.rpcServer.start();
      const httpUrl = this.rpcServer.getHttpUrl();
      const wsUrl = this.rpcServer.getWsUrl();
      const pairing = this.pairingManager.createPairingCode(undefined, httpUrl);

      this.coreConnectStopped = false;
      this.coreHandshakeWarningLogged = false;
      if (this.coreRpcClient !== undefined) {
        // Fast bounded probe: succeeds immediately if Core Server is already listening
        // (preserving deterministic readiness), or falls back to non-blocking background backoff.
        let initialTimer: NodeJS.Timeout | undefined;
        let initialHandshakeError: CoreRpcHandshakeError | undefined;
        let initialRaceSettled = false;
        const initialAttempt = this.coreRpcClient
          .connect()
          .then(async () => {
            if (!this.coreConnectStopped) {
              await this.tryEnsureChiefThread();
            }
          })
          .catch((error: unknown) => {
            if (isNonRetryableCoreHandshakeError(error)) {
              initialHandshakeError = error;
              if (initialRaceSettled) {
                this.handleNonRetryableCoreHandshakeError(error);
              }
            }
            // Other errors are handled below via background reconnect loop.
          });
        try {
          await Promise.race([
            initialAttempt,
            new Promise<void>((resolveWait) => {
              initialTimer = setTimeout(resolveWait, 350);
            }),
          ]);
        } finally {
          initialRaceSettled = true;
          if (initialTimer !== undefined) {
            clearTimeout(initialTimer);
          }
        }

        if (initialHandshakeError !== undefined) {
          this.handleNonRetryableCoreHandshakeError(initialHandshakeError);
        } else if (!this.coreRpcClient.isConnected()) {
          this.startCoreConnectLoop();
        } else {
          this.coreStateUnsubscribe?.();
          this.coreStateUnsubscribe = this.coreRpcClient.onStateChange((connected) => {
            if (this.readyInfo !== undefined) {
              this.readyInfo = {
                ...this.readyInfo,
                t3Connected: connected,
                coreConnected: connected,
              };
            }
            if (connected && !this.coreConnectStopped) {
              void this.tryEnsureChiefThread();
            }
          });
        }
      }

      const connected = this.coreRpcClient?.isConnected() ?? false;
      const info: DaemonReadyInfo = {
        port: this.rpcServer.getPort(),
        host: this.options.host ?? "127.0.0.1",
        httpUrl,
        wsUrl,
        pairingCode: pairing.pairingCode,
        pairingExpiresAt: pairing.expiresAt,
        t3Connected: connected,
        coreConnected: connected,
        headless: this.options.headless,
        dataDir: this.options.dataDir,
        chiefThreadId: slot.threadId,
      };

      this.readyInfo = info;
      this.running = true;
      // Plugins hydrated before the HTTP server bound captured an undefined
      // daemonUrl snapshot; push the real URL to their workers now.
      for (const mountedPluginId of this.pluginHost.getMountedPluginIds()) {
        this.pluginHost.updatePluginHostSnapshot(mountedPluginId, { daemonUrl: info.httpUrl });
      }
      this.resourceMonitorService.start();
      this.overnightRouteService.startSchedulerIfEnabled();
      this.chiefSessionManager.startPeriodicCleanup();
      if (this.chiefManager.isEnabled()) {
        this.chiefDreamEngine.startScheduler();
      }
      // Non-blocking startup C-drive guardrails: prune old downloaded installers and crashed >24h factory worktrees.
      void this.appUpdater.cleanupUpdateCache().catch(() => {
        // Non-fatal startup cache pruning
      });
      void this.overnightFactory.sweepStaleWorktrees().catch(() => {
        // Non-fatal startup worktree sweep
      });
      this.overnightFactory.startPeriodicWorktreeSweep();
      this.storageQuotaService.startPeriodicAutoCleanup();
      if (
        !this.options.disableAutoUpdateCheck &&
        process.env["PRISMUX_DISABLE_AUTO_UPDATE_CHECK"] !== "1"
      ) {
        this.appUpdater.startAutoCheck();
      }
      if (
        !this.options.disablePluginAutoUpgrade &&
        process.env["PRISMUX_DISABLE_PLUGIN_AUTO_UPGRADE"] !== "1"
      ) {
        this.pluginAutoUpdater.scheduleIfHostVersionChanged(
          this.options.pluginAutoUpgradeDelayMs ?? 3_500,
        );
      }
      return info;
    } catch (error) {
      await this.performStop();
      throw error;
    }
  }

  private async performStop(): Promise<void> {
    this.pluginAutoUpdater.dispose();
    this.chiefDreamEngine.stopScheduler();
    this.chiefSessionManager.stopPeriodicCleanup();
    this.overnightFactory.stopPeriodicWorktreeSweep();
    this.storageQuotaService.stopPeriodicAutoCleanup();
    this.overnightRouteService.stop();
    this.resourceMonitorService.stop();
    this.appUpdater.stopAutoCheck();
    this.clearCoreConnectLoop();
    try {
      await this.rpcServer.stop();
    } finally {
      try {
        await this.unmountAllActivePlugins();
      } finally {
        try {
          if (this.coreRpcClient !== undefined) {
            await this.coreRpcClient.close();
          }
        } finally {
          try {
            if (this.coreSupervisor !== undefined) {
              await this.coreSupervisor.stop();
            }
          } finally {
            try {
              await this.ptyPool.dispose();
            } finally {
              await this.memoryStore.close();
              this.running = false;
              this.readyInfo = undefined;
            }
          }
        }
      }
    }
  }
}
