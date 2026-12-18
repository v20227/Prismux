import {
  AlertTriangleIcon,
  BotIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DatabaseIcon,
  FilmIcon,
  FlameIcon,
  FolderGit2Icon,
  FolderOpenIcon,
  FolderSearchIcon,
  HardDriveIcon,
  LayersIcon,
  LockIcon,
  PlayIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { RefreshIcon } from "~/components/ui/refresh-icon";
import { formatBytes } from "../../lib/formatBytes";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import {
  prismuxDaemonClient,
  type DaemonStorageAutoCleanupConfigDto,
  type DaemonStorageCleanResponse,
  type DaemonStorageInventoryResponse,
  type DaemonStorageNodeDto,
  type DaemonStorageSafetyTier,
  type DaemonStorageSurgeEntryDto,
} from "../../prismux/daemonClient";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsSection } from "./settingsLayout";
import {
  buildCompactDatabaseCleanRequest,
  buildScopeDisposableCleanRequest,
  buildScopeManagedCleanRequest,
  collectCleanableNodesByTier,
  computeSquarifiedTreemap,
  DEFAULT_STORAGE_WARNING_THRESHOLD_BYTES,
  findDrillPathForNodeId,
  resolveScopeCategories,
  resolveStorageDrillLevel,
  resolveStorageFootprintTone,
  summarizeStorageTiers,
  type StorageViewScope,
  type TreemapBounds,
} from "./StorageTreemapSection.logic";

const TIER_META: Record<
  DaemonStorageSafetyTier,
  {
    readonly tileClass: string;
    readonly dotClass: string;
    readonly badgeClass: string;
    readonly barClass: string;
    readonly label: string;
    readonly shortLabel: string;
  }
> = {
  disposable: {
    tileClass:
      "border-success/45 bg-success/15 text-foreground hover:border-success/75 hover:bg-success/25 dark:bg-success/20 dark:hover:bg-success/30",
    dotClass: "bg-success",
    badgeClass: "border-success/30 bg-success/12 text-success-foreground",
    barClass: "bg-success/80",
    label: msg("Regenerable cache & old logs"),
    shortLabel: msg("Disposable"),
  },
  managed: {
    tileClass:
      "border-warning/45 bg-warning/15 text-foreground hover:border-warning/75 hover:bg-warning/25 dark:bg-warning/20 dark:hover:bg-warning/30",
    dotClass: "bg-warning",
    badgeClass: "border-warning/35 bg-warning/12 text-warning-foreground",
    barClass: "bg-warning/80",
    label: msg("Managed heavy assets"),
    shortLabel: msg("Managed"),
  },
  protected: {
    tileClass:
      "border-info/45 bg-info/15 text-foreground hover:border-info/75 hover:bg-info/25 dark:bg-info/20 dark:hover:bg-info/30",
    dotClass: "bg-info",
    badgeClass: "border-info/35 bg-info/12 text-info-foreground",
    barClass: "bg-info/80",
    label: msg("Protected databases & credentials"),
    shortLabel: msg("Protected"),
  },
};

const ORPHAN_RETENTION_DAY_OPTIONS = [0, 7, 14, 30, 60] as const;
const ARTIFACT_RETENTION_DAY_OPTIONS = [0, 7, 14, 30, 60, 90] as const;
const SESSION_MEDIA_RETENTION_DAY_OPTIONS = [0, 7, 14, 30, 60] as const;

export interface StorageTreemapSectionProps {
  readonly id?: string | undefined;
  readonly inventory?: DaemonStorageInventoryResponse | null | undefined;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onRefresh?: (() => Promise<void> | void) | undefined;
  readonly onInventoryChange?: ((next: DaemonStorageInventoryResponse) => void) | undefined;
}

export function StorageTreemapSection({
  id = "storage-treemap",
  inventory: controlledInventory,
  loading: controlledLoading,
  error: controlledError,
  onRefresh: controlledRefresh,
  onInventoryChange,
}: StorageTreemapSectionProps) {
  const gt = useGT();
  const messages = useMessages();
  const isControlled = controlledInventory !== undefined || controlledRefresh !== undefined;

  const [internalInventory, setInternalInventory] = useState<DaemonStorageInventoryResponse | null>(
    null,
  );
  const [internalLoading, setInternalLoading] = useState<boolean>(!isControlled);
  const [internalError, setInternalError] = useState<string | null>(null);

  const inventory = isControlled ? (controlledInventory ?? null) : internalInventory;
  const loading = isControlled ? Boolean(controlledLoading) : internalLoading;
  const error = isControlled ? (controlledError ?? null) : internalError;

  const [activeScope, setActiveScope] = useState<StorageViewScope>("prismux");
  const [drillPathIds, setDrillPathIds] = useState<readonly string[]>([]);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [cleaningMode, setCleaningMode] = useState<
    "disposable" | "managed" | "compact" | "single" | "auto" | null
  >(null);
  const [managedConfirmOpen, setManagedConfirmOpen] = useState(false);
  const [selectedManagedIds, setSelectedManagedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pendingSingleCleanNode, setPendingSingleCleanNode] = useState<DaemonStorageNodeDto | null>(
    null,
  );
  const [autoRulesOpen, setAutoRulesOpen] = useState(false);
  const [autoCleanupOverride, setAutoCleanupOverride] =
    useState<DaemonStorageAutoCleanupConfigDto | null>(null);
  const [savingAutoRules, setSavingAutoRules] = useState(false);
  const [lastCleanSummary, setLastCleanSummary] = useState<{
    readonly freedBytes: number;
    readonly removedCount: number;
    readonly errors: readonly string[];
  } | null>(null);

  const treemapHostRef = useRef<HTMLDivElement | null>(null);
  const [treemapBounds, setTreemapBounds] = useState<TreemapBounds>({ width: 1000, height: 320 });

  const canRevealInFolder =
    typeof window !== "undefined" &&
    typeof window.desktopBridge?.shell?.showItemInFolder === "function";

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- loads initial local storage inventory from daemon when component runs standalone
  useEffect(() => {
    if (isControlled) return;
    let cancelled = false;
    void prismuxDaemonClient
      .getStorageInventory(false)
      .then((data) => {
        if (cancelled) return;
        setInternalInventory(data);
        setInternalError(null);
        setInternalLoading(false);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setInternalError(
          cause instanceof Error ? cause.message : gt("Unable to scan local storage."),
        );
        setInternalLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [gt, isControlled]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- observes treemap container dimensions via observeResize so Squarified Treemap aspect ratios match actual viewport width
  useEffect(() => {
    const element = treemapHostRef.current;
    if (!element) return;
    return observeResize(element, (entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 120 || rect.height < 80) return;
      const nextWidth = Math.round(rect.width);
      const nextHeight = Math.round(rect.height);
      setTreemapBounds((prev) =>
        Math.abs(prev.width - nextWidth) < 8 && Math.abs(prev.height - nextHeight) < 8
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    });
  }, []);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- handles Escape key dismissal for 2-step destructive confirmation panels
  useEffect(() => {
    if ((!managedConfirmOpen && !pendingSingleCleanNode) || typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setManagedConfirmOpen(false);
      setPendingSingleCleanNode(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [managedConfirmOpen, pendingSingleCleanNode]);

  const handleRefresh = async () => {
    if (controlledRefresh) {
      await controlledRefresh();
      return;
    }
    setInternalLoading(true);
    try {
      const data = await prismuxDaemonClient.getStorageInventory(true);
      setInternalInventory(data);
      setInternalError(null);
      setAutoCleanupOverride(null);
    } catch (cause: unknown) {
      setInternalError(
        cause instanceof Error ? cause.message : gt("Unable to scan local storage."),
      );
    }
    setInternalLoading(false);
  };

  const applyInventoryUpdate = (next: DaemonStorageInventoryResponse) => {
    setAutoCleanupOverride(null);
    if (isControlled) {
      onInventoryChange?.(next);
    } else {
      setInternalInventory(next);
      setInternalError(null);
    }
  };

  const runCleanAction = async (
    mode: "disposable" | "managed" | "compact" | "single",
    execute: () => Promise<DaemonStorageCleanResponse>,
  ) => {
    if (cleaningMode !== null) return;
    setCleaningMode(mode);
    setLastCleanSummary(null);
    try {
      const result = await execute();
      if (result.inventory) {
        applyInventoryUpdate(result.inventory);
      } else {
        await handleRefresh();
      }
      setLastCleanSummary({
        freedBytes: result.freedBytes,
        removedCount: result.removedCount,
        errors: result.errors,
      });
      if (mode === "managed") {
        setManagedConfirmOpen(false);
        setSelectedManagedIds(new Set());
      }
      if (mode === "single") {
        setPendingSingleCleanNode(null);
      }
      toastManager.add({
        type: result.errors.length > 0 ? "warning" : "success",
        title:
          mode === "compact" ? gt("Database compaction complete") : gt("Storage cleanup complete"),
        description:
          result.errors.length > 0
            ? result.errors[0]
            : gt("Freed {bytes} across {count} items.", {
                bytes: formatBytes(result.freedBytes),
                count: result.removedCount,
              }),
      });
    } catch (cause: unknown) {
      toastManager.add({
        type: "error",
        title: gt("Storage cleanup failed"),
        description:
          cause instanceof Error ? cause.message : gt("Could not clean local storage items."),
      });
    }
    setCleaningMode(null);
  };

  const handleUpdateAutoCleanup = async (patch: Partial<DaemonStorageAutoCleanupConfigDto>) => {
    if (savingAutoRules) return;
    setSavingAutoRules(true);
    try {
      const res = await prismuxDaemonClient.updateStorageAutoCleanupConfig(patch);
      setAutoCleanupOverride(res.config);
      toastManager.add({
        type: "success",
        title: gt("Auto-cleanup rules updated"),
      });
    } catch (cause: unknown) {
      toastManager.add({
        type: "error",
        title: gt("Failed to update auto-cleanup rules"),
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
    setSavingAutoRules(false);
  };

  const handleRunAutoCleanupNow = async () => {
    if (cleaningMode !== null) return;
    setCleaningMode("auto");
    setLastCleanSummary(null);
    try {
      const result = await prismuxDaemonClient.runStorageAutoCleanupNow();
      setAutoCleanupOverride(result.config);
      if (result.inventory) {
        applyInventoryUpdate(result.inventory);
      }
      setLastCleanSummary({
        freedBytes: result.freedBytes,
        removedCount: result.removedCount,
        errors: result.errors,
      });
      toastManager.add({
        type: result.errors.length > 0 ? "warning" : "success",
        title: gt("Auto-cleanup guardrails finished"),
        description: gt("Freed {bytes} across {count} items.", {
          bytes: formatBytes(result.freedBytes),
          count: result.removedCount,
        }),
      });
    } catch (cause: unknown) {
      toastManager.add({
        type: "error",
        title: gt("Auto-cleanup run failed"),
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
    setCleaningMode(null);
  };

  const handleRevealPath = (targetPath: string) => {
    if (!canRevealInFolder) return;
    void window.desktopBridge?.shell?.showItemInFolder(targetPath);
  };

  const handleRequestNodeClean = (node: DaemonStorageNodeDto) => {
    if (!node.cleanable || node.tier === "protected" || cleaningMode !== null) return;
    if (node.tier === "disposable") {
      void runCleanAction("single", () =>
        prismuxDaemonClient.cleanStorage({ targetIds: [node.id] }),
      );
      return;
    }
    setManagedConfirmOpen(false);
    setPendingSingleCleanNode(node);
  };

  const switchScope = (scope: StorageViewScope) => {
    setActiveScope(scope);
    setDrillPathIds([]);
    setHoveredNodeId(null);
    setSelectedNodeId(null);
    setManagedConfirmOpen(false);
    setPendingSingleCleanNode(null);
  };

  const jumpToSurgeHighlight = (entry: DaemonStorageSurgeEntryDto) => {
    const targetScope: StorageViewScope =
      entry.scope === "agent" ? "agents" : entry.scope === "project" ? "projects" : "prismux";
    const scopeNodes = resolveScopeCategories(inventory, targetScope);
    const { drillPath } = findDrillPathForNodeId(scopeNodes, entry.id);
    setActiveScope(targetScope);
    setDrillPathIds(drillPath);
    setHoveredNodeId(entry.id);
    setSelectedNodeId(entry.id);
    setManagedConfirmOpen(false);
    setPendingSingleCleanNode(null);
  };

  const scopeCategories = resolveScopeCategories(inventory, activeScope);
  const drillLevel = resolveStorageDrillLevel(scopeCategories, drillPathIds);
  const treemapRects = computeSquarifiedTreemap(drillLevel.nodes, treemapBounds);
  const tierStats = summarizeStorageTiers(scopeCategories);

  const inspectedNode: DaemonStorageNodeDto | null =
    drillLevel.nodes.find((node) => node.id === hoveredNodeId) ??
    drillLevel.nodes.find((node) => node.id === selectedNodeId) ??
    drillLevel.nodes[0] ??
    null;

  const warningThreshold =
    inventory?.warningThresholdBytes && inventory.warningThresholdBytes > 0
      ? inventory.warningThresholdBytes
      : DEFAULT_STORAGE_WARNING_THRESHOLD_BYTES;
  const prismuxTotalBytes = inventory?.totalBytes ?? 0;
  const agentTotalBytes = inventory?.agentTotalBytes ?? 0;
  const projectTotalBytes = inventory?.projectTotalBytes ?? 0;
  const combinedTotalBytes = prismuxTotalBytes + agentTotalBytes + projectTotalBytes;

  const quotaRatioPercent = Math.min(100, Math.round((prismuxTotalBytes / warningThreshold) * 100));
  const footprintTone = resolveStorageFootprintTone(prismuxTotalBytes, warningThreshold);

  const disposableRequest = buildScopeDisposableCleanRequest(scopeCategories);
  const cleanableDisposableBytes = collectCleanableNodesByTier(
    scopeCategories,
    "disposable",
  ).reduce((sum, item) => sum + item.bytes, 0);
  const cleanableManagedItems = collectCleanableNodesByTier(scopeCategories, "managed");
  const allManagedItems = collectCleanableNodesByTier(
    resolveScopeCategories(inventory, "all"),
    "managed",
  );
  const cleanableSessionMediaItems = allManagedItems.filter(
    (item) => item.cleanAction === "clean-session-media",
  );
  const cleanableSessionMediaBytes = cleanableSessionMediaItems.reduce(
    (sum, item) => sum + item.bytes,
    0,
  );
  const managedRequest = buildScopeManagedCleanRequest(scopeCategories, selectedManagedIds);

  const surgingHighlights = inventory?.surgingHighlights ?? [];
  const surgingDisposableIds = surgingHighlights
    .filter((item) => item.tier === "disposable" && item.cleanable)
    .map((item) => item.id);

  const autoCleanupConfig: DaemonStorageAutoCleanupConfigDto = autoCleanupOverride ??
    inventory?.autoCleanup ?? {
      stateDbWalMaintenance: true,
      orphanAttachmentRetentionDays: 14,
      archivedArtifactRetentionDays: 30,
      sessionMediaRetentionDays: 14,
      autoCleanDisposableOverQuota: true,
      lastRunAt: null,
      lastRunFreedBytes: 0,
      lastRunRemovedCount: 0,
    };

  const openManagedConfirm = () => {
    if (cleanableManagedItems.length === 0) return;
    setPendingSingleCleanNode(null);
    setSelectedManagedIds(new Set(cleanableManagedItems.map((entry) => entry.id)));
    setManagedConfirmOpen(true);
  };

  const openSessionMediaConfirm = () => {
    if (cleanableSessionMediaItems.length === 0) return;
    setPendingSingleCleanNode(null);
    const inCurrentScope = cleanableManagedItems.filter(
      (item) => item.cleanAction === "clean-session-media",
    );
    if (inCurrentScope.length < cleanableSessionMediaItems.length) {
      setActiveScope("all");
      setDrillPathIds([]);
    }
    setSelectedManagedIds(new Set(cleanableSessionMediaItems.map((entry) => entry.id)));
    setManagedConfirmOpen(true);
  };

  const toggleManagedSelection = (targetId: string) => {
    setSelectedManagedIds((prev) => {
      const next = new Set(prev);
      if (next.has(targetId)) {
        next.delete(targetId);
      } else {
        next.add(targetId);
      }
      return next;
    });
  };

  const formatRetentionOptionLabel = (days: number) =>
    days === 0 ? gt("Disabled") : gt("{days} days", { days });

  const scopeTabs: readonly {
    readonly id: StorageViewScope;
    readonly label: string;
    readonly bytes: number;
    readonly icon: typeof HardDriveIcon;
  }[] = [
    { id: "prismux", label: gt("Prismux core"), bytes: prismuxTotalBytes, icon: HardDriveIcon },
    { id: "agents", label: gt("Agent artifacts"), bytes: agentTotalBytes, icon: BotIcon },
    { id: "projects", label: gt("Project assets"), bytes: projectTotalBytes, icon: FolderGit2Icon },
    { id: "all", label: gt("All overview"), bytes: combinedTotalBytes, icon: LayersIcon },
  ];

  const activeScopeRootLabel =
    activeScope === "agents"
      ? gt("All agent artifacts")
      : activeScope === "projects"
        ? gt("All project assets")
        : activeScope === "all"
          ? gt("All tracked storage")
          : gt("All local storage");

  return (
    <SettingsSection
      id={id}
      title={gt("Local storage & directory footprint")}
      description={gt(
        "Proportional disk map across Prismux data, third-party Agent C-drive artifacts, and registered project worktrees & Plan files. Click any container block to drill down.",
      )}
      icon={<HardDriveIcon className="size-4 text-muted-foreground" />}
      headerAction={
        <div className="flex items-center gap-2">
          {inventory ? (
            <span className="font-mono text-2xs tabular-nums text-muted-foreground">
              {gt("{bytes} total · {ms} ms", {
                bytes: formatBytes(
                  activeScope === "prismux"
                    ? prismuxTotalBytes
                    : activeScope === "agents"
                      ? agentTotalBytes
                      : activeScope === "projects"
                        ? projectTotalBytes
                        : combinedTotalBytes,
                ),
                ms: Math.round(inventory.durationMs),
              })}
            </span>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost"
                  disabled={loading || cleaningMode !== null}
                  onClick={() => void handleRefresh()}
                  aria-label={gt("Rescan local storage")}
                >
                  <RefreshIcon size="xs" refreshing={loading} />
                </Button>
              }
            />
            <TooltipPopup side="top">
              <T>Rescan local storage</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      }
    >
      <div className="overflow-hidden rounded-[inherit]">
        {/* 4-Scope Segmented View Switcher (Light / Dark / Liquid Glass tri-mode) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/10 px-4 py-2.5 sm:px-5">
          <div
            role="tablist"
            aria-label={gt("Storage view scope")}
            className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border/60 bg-muted/25 p-1"
          >
            {scopeTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeScope === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  data-testid={`storage-scope-tab-${tab.id}`}
                  onClick={() => switchScope(tab.id)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                    isActive
                      ? "border-border/70 bg-card/90 text-foreground shadow-xs"
                      : "border-transparent text-muted-foreground hover:bg-muted/45 hover:text-foreground",
                  )}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  <span>{tab.label}</span>
                  {inventory ? (
                    <span className="font-mono text-3xs tabular-nums text-muted-foreground">
                      {formatBytes(tab.bytes)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {activeScope === "agents" ? (
            <span className="text-3xs text-muted-foreground">
              <T>Credentials, settings, skills, and databases are strictly read-only protected.</T>
            </span>
          ) : activeScope === "projects" ? (
            <span className="text-3xs text-muted-foreground">
              <T>
                Worktrees with uncommitted local changes are automatically blocked from deletion.
              </T>
            </span>
          ) : null}
        </div>

        {/* Recent 7-day Disk Surge Insights Bar */}
        {surgingHighlights.length > 0 ? (
          <div
            data-testid="storage-surge-banner"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/30 bg-warning/8 px-4 py-2.5 text-xs sm:px-5"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-warning-foreground">
                <FlameIcon className="size-3.5 shrink-0" aria-hidden />
                <T>Recent disk growth alerts (7d)</T>
              </span>
              {surgingHighlights.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => jumpToSurgeHighlight(item)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/60 bg-card/75 px-2.5 py-0.5 text-3xs text-foreground transition-colors hover:border-warning/60 hover:bg-card"
                >
                  <span className={cn("size-1.5 rounded-full", TIER_META[item.tier].dotClass)} />
                  <span className="max-w-36 truncate font-medium">{item.name}</span>
                  <span className="font-mono tabular-nums text-warning-foreground">
                    +{formatBytes(item.delta7dBytes)}
                  </span>
                </button>
              ))}
            </div>
            {surgingDisposableIds.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={cleaningMode !== null}
                onClick={() =>
                  void runCleanAction("disposable", () =>
                    prismuxDaemonClient.cleanStorage({ targetIds: surgingDisposableIds }),
                  )
                }
              >
                <Trash2Icon className="size-3" />
                <T>Clean surging caches</T>
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* Top legend + breadcrumb bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 bg-muted/15 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setDrillPathIds([]);
                setHoveredNodeId(null);
                setSelectedNodeId(null);
              }}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                drillLevel.breadcrumbs.length === 0
                  ? "bg-muted/80 text-foreground"
                  : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
              )}
            >
              <LayersIcon className="size-3.5 shrink-0" />
              <span>{activeScopeRootLabel}</span>
            </button>
            {drillLevel.breadcrumbs.map((crumb, index) => (
              <span key={crumb.id} className="inline-flex items-center gap-1">
                <ChevronRightIcon className="size-3 text-muted-foreground/60" aria-hidden />
                <button
                  type="button"
                  onClick={() => {
                    setDrillPathIds(drillLevel.breadcrumbs.slice(0, index + 1).map((c) => c.id));
                    setHoveredNodeId(null);
                    setSelectedNodeId(null);
                  }}
                  className={cn(
                    "cursor-pointer rounded-md px-2 py-1 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                    index === drillLevel.breadcrumbs.length - 1
                      ? "bg-muted/80 text-foreground"
                      : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                  )}
                >
                  {crumb.name}
                </button>
              </span>
            ))}
            {drillLevel.breadcrumbs.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setDrillPathIds((prev) => prev.slice(0, -1));
                  setHoveredNodeId(null);
                  setSelectedNodeId(null);
                }}
              >
                <ChevronLeftIcon className="size-3.5" />
                <T>Up one level</T>
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-3xs text-muted-foreground">
            {(["disposable", "managed", "protected"] as const).map((tier) => (
              <span key={tier} className="inline-flex items-center gap-1.5">
                <span className={cn("size-2 rounded-full", TIER_META[tier].dotClass)} />
                <span>{messages(TIER_META[tier].label)}</span>
                <span className="font-mono tabular-nums text-foreground/85">
                  {formatBytes(tierStats[tier].bytes)}
                </span>
              </span>
            ))}
          </div>
        </div>

        {error ? (
          <div className="flex items-start gap-2 border-b border-destructive/25 bg-destructive/5 px-4 py-3 text-xs text-destructive sm:px-5">
            <AlertTriangleIcon className="size-3.5 h-lh shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {lastCleanSummary ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-success/25 bg-success/10 px-4 py-2.5 text-xs text-success-foreground sm:px-5">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2Icon className="size-3.5 shrink-0" />
              {gt("Reclaimed {bytes} ({count} items removed).", {
                bytes: formatBytes(lastCleanSummary.freedBytes),
                count: lastCleanSummary.removedCount,
              })}
              {lastCleanSummary.errors.length > 0 ? (
                <span className="text-warning-foreground">· {lastCleanSummary.errors[0]}</span>
              ) : null}
            </span>
            <Button
              type="button"
              size="icon-micro"
              variant="ghost"
              aria-label={gt("Dismiss cleanup notice")}
              onClick={() => setLastCleanSummary(null)}
            >
              <XIcon className="size-3" />
            </Button>
          </div>
        ) : null}

        {/* WizTree Squarified Treemap Canvas */}
        <div className="px-4 py-4 sm:px-5">
          <div
            ref={treemapHostRef}
            data-testid="storage-treemap-canvas"
            className="relative h-72 w-full overflow-hidden rounded-xl border border-border/65 bg-muted/20"
          >
            {loading && !inventory ? (
              <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                <T>Scanning local Prismux storage directories…</T>
              </div>
            ) : treemapRects.length === 0 ? (
              <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                {activeScope === "agents" ? (
                  <T>No third-party Agent artifact directories detected.</T>
                ) : activeScope === "projects" ? (
                  <T>
                    No managed worktrees, Plan artifacts, or scratch files detected across
                    registered projects.
                  </T>
                ) : (
                  <T>No occupied local storage blocks detected.</T>
                )}
              </div>
            ) : (
              treemapRects.map((rect) => {
                const node = rect.item;
                const tierStyle = TIER_META[node.tier];
                const hasChildren = Boolean(node.children && node.children.length > 0);
                const showTitle = rect.widthPercent >= 7 && rect.heightPercent >= 12;
                const showMetrics = rect.widthPercent >= 10 && rect.heightPercent >= 18;
                const isSelected = selectedNodeId === node.id;
                const isSurging =
                  (node.surgeLevel === "surging" || node.surgeLevel === "rising") &&
                  (node.delta7dBytes ?? 0) > 0;

                return (
                  <Tooltip key={node.id}>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          data-testid={`treemap-block-${node.id}`}
                          data-tier={node.tier}
                          aria-label={gt("{name}: {bytes} ({percent}%)", {
                            name: node.name,
                            bytes: formatBytes(node.bytes),
                            percent: rect.sharePercent.toFixed(1),
                          })}
                          onMouseEnter={() => setHoveredNodeId(node.id)}
                          onMouseLeave={() =>
                            setHoveredNodeId((prev) => (prev === node.id ? null : prev))
                          }
                          onFocus={() => setHoveredNodeId(node.id)}
                          onClick={() => {
                            if (hasChildren) {
                              setDrillPathIds((prev) => [...prev, node.id]);
                              setHoveredNodeId(null);
                              setSelectedNodeId(null);
                            } else {
                              setSelectedNodeId(node.id);
                            }
                          }}
                          style={{
                            left: `${rect.xPercent}%`,
                            top: `${rect.yPercent}%`,
                            width: `${rect.widthPercent}%`,
                            height: `${rect.heightPercent}%`,
                          }}
                          className={cn(
                            "absolute flex cursor-pointer flex-col justify-between overflow-hidden border p-2 text-left transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                            tierStyle.tileClass,
                            isSelected && "ring-2 ring-inset ring-ring",
                          )}
                        >
                          {showTitle ? (
                            <div className="flex min-w-0 items-center justify-between gap-1">
                              <div className="flex min-w-0 items-center gap-1">
                                {node.tier === "protected" ? (
                                  <LockIcon
                                    className="size-3 shrink-0 text-info-foreground"
                                    aria-hidden
                                  />
                                ) : null}
                                <span className="min-w-0 truncate text-xs font-semibold leading-tight">
                                  {node.name}
                                </span>
                              </div>
                              {isSurging && showMetrics ? (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/25 px-1 py-0.25 font-mono text-3xs font-medium text-warning-foreground">
                                  <FlameIcon className="size-2.5" aria-hidden />+
                                  {formatBytes(node.delta7dBytes ?? 0)}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                          {showMetrics ? (
                            <div className="flex items-baseline justify-between gap-2 font-mono text-2xs tabular-nums text-foreground/85">
                              <span className="truncate font-medium">
                                {formatBytes(node.bytes)}
                              </span>
                              <span className="shrink-0 text-3xs text-muted-foreground">
                                {rect.sharePercent.toFixed(1)}%
                              </span>
                            </div>
                          ) : null}
                        </button>
                      }
                    />
                    <TooltipPopup side="top" className="max-w-sm text-left">
                      <div className="space-y-1 text-2xs">
                        <div className="flex items-center justify-between gap-3 font-semibold text-foreground">
                          <span className="truncate">{node.name}</span>
                          <span className="font-mono tabular-nums">
                            {formatBytes(node.bytes)} ({rect.sharePercent.toFixed(1)}%)
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                          <span>{messages(tierStyle.shortLabel)}</span>
                          <span>·</span>
                          <span className="font-mono tabular-nums">
                            {gt("{count} files", { count: node.fileCount })}
                          </span>
                          {isSurging ? (
                            <>
                              <span>·</span>
                              <span className="font-mono text-warning-foreground">
                                +{formatBytes(node.delta7dBytes ?? 0)} / 7d
                              </span>
                            </>
                          ) : null}
                          {hasChildren ? (
                            <>
                              <span>·</span>
                              <span>
                                <T>Click to drill down</T>
                              </span>
                            </>
                          ) : null}
                        </div>
                        {node.safetyNote ? (
                          <div className="text-3xs text-foreground/80">{node.safetyNote}</div>
                        ) : null}
                        <div className="break-all font-mono text-3xs text-muted-foreground/85">
                          {node.path}
                        </div>
                      </div>
                    </TooltipPopup>
                  </Tooltip>
                );
              })
            )}
          </div>

          {/* Live inspector bar for hovered/focused/selected treemap block */}
          {inspectedNode ? (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/55 bg-muted/15 px-3 py-2 text-2xs">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    TIER_META[inspectedNode.tier].dotClass,
                  )}
                />
                <span className="truncate font-medium text-foreground">{inspectedNode.name}</span>
                {(inspectedNode.delta7dBytes ?? 0) > 0 && inspectedNode.surgeLevel !== "none" ? (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-0.25 font-mono text-3xs text-warning-foreground">
                    <FlameIcon className="size-2.5" aria-hidden />+
                    {formatBytes(inspectedNode.delta7dBytes ?? 0)} / 7d
                  </span>
                ) : null}
                <span className="hidden truncate font-mono text-3xs text-muted-foreground md:inline">
                  {inspectedNode.path}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums text-foreground/90">
                <span>{formatBytes(inspectedNode.bytes)}</span>
                <span className="text-muted-foreground">
                  {drillLevel.totalBytes > 0
                    ? `${((inspectedNode.bytes / drillLevel.totalBytes) * 100).toFixed(1)}%`
                    : "0.0%"}
                </span>
                <span className="text-muted-foreground">
                  {gt("{count} files", { count: inspectedNode.fileCount })}
                </span>
                {canRevealInFolder ? (
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost"
                    aria-label={gt("Open in Explorer")}
                    onClick={() => handleRevealPath(inspectedNode.path)}
                  >
                    <FolderSearchIcon className="size-3.5" />
                  </Button>
                ) : null}
                {inspectedNode.cleanable && inspectedNode.tier !== "protected" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={cleaningMode !== null}
                    onClick={() => handleRequestNodeClean(inspectedNode)}
                  >
                    <Trash2Icon className="size-3" />
                    <T>Clean</T>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {/* C-Drive Auto Quota Guard Bar + Safe Cleanup Actions */}
        <div
          data-storage-quota-guard="1"
          className="border-t border-border/60 bg-muted/10 px-4 py-4 sm:px-5"
        >
          <div className="flex flex-col gap-3">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <ShieldCheckIcon className="size-3.5 text-muted-foreground" />
                  <T>Auto storage quota guard</T>
                </span>
                <span
                  className={cn(
                    "font-mono text-2xs tabular-nums",
                    footprintTone === "danger"
                      ? "text-destructive"
                      : footprintTone === "warning"
                        ? "text-warning-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {gt("{used} / {limit} alert threshold ({percent}%)", {
                    used: formatBytes(prismuxTotalBytes),
                    limit: formatBytes(warningThreshold),
                    percent: quotaRatioPercent,
                  })}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted/70">
                <div
                  className={cn(
                    "h-full rounded-full transition-all motion-reduce:transition-none",
                    footprintTone === "danger"
                      ? "bg-destructive"
                      : footprintTone === "warning"
                        ? "bg-warning"
                        : "bg-success/80",
                  )}
                  style={{ width: `${quotaRatioPercent}%` }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="inline-flex">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!disposableRequest || cleaningMode !== null}
                        onClick={() => {
                          if (!disposableRequest) return;
                          void runCleanAction("disposable", () =>
                            prismuxDaemonClient.cleanStorage(disposableRequest),
                          );
                        }}
                      >
                        <Trash2Icon className="size-3.5" />
                        {cleaningMode === "disposable"
                          ? gt("Cleaning cache…")
                          : gt("Clean regenerable cache")}
                        {cleanableDisposableBytes > 0 ? (
                          <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                            ({formatBytes(cleanableDisposableBytes)})
                          </span>
                        ) : null}
                      </Button>
                    </span>
                  }
                />
                <TooltipPopup side="top">
                  {!disposableRequest
                    ? gt("No reclaimable cache or expired logs to clean right now.")
                    : gt(
                        "Safely removes regenerable browser caches, old logs, and stale installer archives.",
                      )}
                </TooltipPopup>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="inline-flex">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={cleanableSessionMediaItems.length === 0 || cleaningMode !== null}
                        onClick={openSessionMediaConfirm}
                      >
                        <FilmIcon className="size-3.5" />
                        <T>Clean recordings & screenshots…</T>
                        {cleanableSessionMediaBytes > 0 ? (
                          <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                            ({formatBytes(cleanableSessionMediaBytes)})
                          </span>
                        ) : null}
                      </Button>
                    </span>
                  }
                />
                <TooltipPopup side="top">
                  {cleanableSessionMediaItems.length === 0
                    ? gt("No session recordings, screenshots, or pulled device files detected.")
                    : gt(
                        "Clean browser/device recordings, screenshots, and pulled device files while keeping Plans and Walkthroughs intact.",
                      )}
                </TooltipPopup>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="inline-flex">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={cleanableManagedItems.length === 0 || cleaningMode !== null}
                        onClick={() => {
                          if (managedConfirmOpen) {
                            setManagedConfirmOpen(false);
                          } else {
                            openManagedConfirm();
                          }
                        }}
                      >
                        <FolderOpenIcon className="size-3.5" />
                        <T>Clean managed assets…</T>
                      </Button>
                    </span>
                  }
                />
                <TooltipPopup side="top">
                  {cleanableManagedItems.length === 0
                    ? gt("No cleanable managed asset directories detected.")
                    : gt("Select worktrees, recordings, wallpapers, or artifacts to reclaim.")}
                </TooltipPopup>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="inline-flex">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={cleaningMode !== null}
                        onClick={() =>
                          void runCleanAction("compact", () =>
                            prismuxDaemonClient.cleanStorage(buildCompactDatabaseCleanRequest()),
                          )
                        }
                      >
                        <DatabaseIcon className="size-3.5" />
                        {cleaningMode === "compact" ? gt("Compacting…") : gt("Compact database")}
                      </Button>
                    </span>
                  }
                />
                <TooltipPopup side="top">
                  <T>Runs SQLite WAL checkpoint and VACUUM without deleting any saved data.</T>
                </TooltipPopup>
              </Tooltip>

              <Button
                type="button"
                size="sm"
                variant={autoRulesOpen ? "secondary" : "ghost"}
                onClick={() => setAutoRulesOpen((prev) => !prev)}
                aria-expanded={autoRulesOpen}
              >
                <SlidersHorizontalIcon className="size-3.5" />
                <T>Auto-cleanup rules</T>
              </Button>
            </div>

            {inventory && inventory.policies.length > 0 ? (
              <div
                data-storage-guardrail-grid="1"
                className="grid grid-cols-1 gap-2 pt-0.5 sm:grid-cols-2 xl:grid-cols-3"
              >
                {inventory.policies.map((policy) => (
                  <div
                    key={policy.id}
                    className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/70 px-2.5 py-1.5 text-3xs text-muted-foreground"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          policy.active ? "bg-success" : "bg-muted-foreground/45",
                        )}
                      />
                      <span className="truncate text-foreground/90">{policy.label}</span>
                    </span>
                    <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                      {policy.limitLabel}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {/* Configurable Auto-Cleanup Guardrail Drawer */}
          {autoRulesOpen ? (
            <div
              role="region"
              aria-label={gt("Auto-cleanup guardrail settings")}
              className="mt-3 rounded-xl border border-border/65 bg-card/70 p-3.5 backdrop-blur-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2.5">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-foreground">
                    <T>Automatic storage cleanup guardrails</T>
                  </div>
                  <div className="text-3xs text-muted-foreground">
                    <T>
                      Runs periodically in the background. Protected databases, credentials, active
                      threads, and dirty Git worktrees are never touched.
                    </T>
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={cleaningMode !== null || savingAutoRules}
                  onClick={() => void handleRunAutoCleanupNow()}
                >
                  <PlayIcon className="size-3" />
                  {cleaningMode === "auto" ? gt("Running…") : gt("Run guardrails now")}
                </Button>
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="flex items-center justify-between gap-3 rounded-lg border border-border/55 bg-muted/15 px-3 py-2 text-xs">
                  <span className="space-y-0.5">
                    <span className="block font-medium text-foreground">
                      <T>State database WAL auto-maintenance</T>
                    </span>
                    <span className="block text-3xs text-muted-foreground">
                      <T>Periodically checkpoints statev2.sqlite WAL to prevent disk bloat.</T>
                    </span>
                  </span>
                  <Switch
                    checked={autoCleanupConfig.stateDbWalMaintenance}
                    disabled={savingAutoRules}
                    onCheckedChange={(checked) =>
                      void handleUpdateAutoCleanup({ stateDbWalMaintenance: checked })
                    }
                  />
                </label>

                <label className="flex items-center justify-between gap-3 rounded-lg border border-border/55 bg-muted/15 px-3 py-2 text-xs">
                  <span className="space-y-0.5">
                    <span className="block font-medium text-foreground">
                      <T>Auto-clean regenerable caches over quota</T>
                    </span>
                    <span className="block text-3xs text-muted-foreground">
                      <T>
                        Only sweeps disposable caches and old logs when C-drive usage exceeds 5 GiB.
                      </T>
                    </span>
                  </span>
                  <Switch
                    checked={autoCleanupConfig.autoCleanDisposableOverQuota}
                    disabled={savingAutoRules}
                    onCheckedChange={(checked) =>
                      void handleUpdateAutoCleanup({ autoCleanDisposableOverQuota: checked })
                    }
                  />
                </label>

                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/55 bg-muted/15 px-3 py-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="font-medium text-foreground">
                      <T>Orphan attachment retention</T>
                    </div>
                    <div className="text-3xs text-muted-foreground">
                      <T>Removes unreferenced thread attachments older than the selected window.</T>
                    </div>
                  </div>
                  <Select
                    value={String(autoCleanupConfig.orphanAttachmentRetentionDays)}
                    disabled={savingAutoRules}
                    onValueChange={(value) => {
                      const days = Number(value);
                      if (Number.isFinite(days)) {
                        void handleUpdateAutoCleanup({ orphanAttachmentRetentionDays: days });
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="w-28 shrink-0">
                      <SelectValue>
                        {formatRetentionOptionLabel(
                          autoCleanupConfig.orphanAttachmentRetentionDays,
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end">
                      {ORPHAN_RETENTION_DAY_OPTIONS.map((days) => (
                        <SelectItem key={days} value={String(days)}>
                          {formatRetentionOptionLabel(days)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/55 bg-muted/15 px-3 py-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="font-medium text-foreground">
                      <T>Session media retention</T>
                    </div>
                    <div className="text-3xs text-muted-foreground">
                      <T>
                        Prunes recordings, screenshots, and pulled device files older than the
                        selected window while keeping Plans intact.
                      </T>
                    </div>
                  </div>
                  <Select
                    value={String(autoCleanupConfig.sessionMediaRetentionDays ?? 14)}
                    disabled={savingAutoRules}
                    onValueChange={(value) => {
                      const days = Number(value);
                      if (Number.isFinite(days)) {
                        void handleUpdateAutoCleanup({ sessionMediaRetentionDays: days });
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="w-28 shrink-0">
                      <SelectValue>
                        {formatRetentionOptionLabel(
                          autoCleanupConfig.sessionMediaRetentionDays ?? 14,
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end">
                      {SESSION_MEDIA_RETENTION_DAY_OPTIONS.map((days) => (
                        <SelectItem key={days} value={String(days)}>
                          {formatRetentionOptionLabel(days)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/55 bg-muted/15 px-3 py-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="font-medium text-foreground">
                      <T>Archived session artifact retention</T>
                    </div>
                    <div className="text-3xs text-muted-foreground">
                      <T>
                        Prunes Plans, Walkthroughs, recordings, and screenshots for archived or
                        deleted threads.
                      </T>
                    </div>
                  </div>
                  <Select
                    value={String(autoCleanupConfig.archivedArtifactRetentionDays)}
                    disabled={savingAutoRules}
                    onValueChange={(value) => {
                      const days = Number(value);
                      if (Number.isFinite(days)) {
                        void handleUpdateAutoCleanup({ archivedArtifactRetentionDays: days });
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="w-28 shrink-0">
                      <SelectValue>
                        {formatRetentionOptionLabel(
                          autoCleanupConfig.archivedArtifactRetentionDays,
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end">
                      {ARTIFACT_RETENTION_DAY_OPTIONS.map((days) => (
                        <SelectItem key={days} value={String(days)}>
                          {formatRetentionOptionLabel(days)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              {autoCleanupConfig.lastRunAt ? (
                <div className="mt-2.5 flex flex-wrap items-center gap-2 text-3xs text-muted-foreground">
                  <span>
                    {gt("Last guardrail run: {time} · Freed {bytes} ({count} items)", {
                      time: new Date(autoCleanupConfig.lastRunAt).toLocaleString(),
                      bytes: formatBytes(autoCleanupConfig.lastRunFreedBytes ?? 0),
                      count: autoCleanupConfig.lastRunRemovedCount ?? 0,
                    })}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Inline 2-step confirmation for single managed item */}
          {pendingSingleCleanNode ? (
            <div
              role="region"
              aria-label={gt("Confirm single managed item cleanup")}
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 font-semibold text-foreground">
                  <AlertTriangleIcon className="size-4 shrink-0 text-warning-foreground" />
                  <span className="truncate">
                    {gt("Confirm cleanup of {name} ({bytes})?", {
                      name: pendingSingleCleanNode.name,
                      bytes: formatBytes(pendingSingleCleanNode.bytes),
                    })}
                  </span>
                </div>
                {pendingSingleCleanNode.safetyNote ? (
                  <div className="text-3xs text-muted-foreground">
                    {pendingSingleCleanNode.safetyNote}
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setPendingSingleCleanNode(null)}
                >
                  <T>Cancel</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  disabled={cleaningMode !== null}
                  onClick={() =>
                    void runCleanAction("single", () =>
                      prismuxDaemonClient.cleanStorage({
                        targetIds: [pendingSingleCleanNode.id],
                      }),
                    )
                  }
                >
                  {cleaningMode === "single" ? gt("Cleaning…") : gt("Confirm cleanup")}
                </Button>
              </div>
            </div>
          ) : null}

          {/* 2-step confirmation panel for managed heavy assets (Esc to cancel) */}
          {managedConfirmOpen ? (
            <div
              role="region"
              aria-label={gt("Confirm managed storage cleanup")}
              className="mt-3 rounded-xl border border-warning/40 bg-warning/10 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <AlertTriangleIcon className="size-4 text-warning-foreground" />
                  <T>Select managed directories to clean (press Esc to cancel)</T>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setManagedConfirmOpen(false)}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    disabled={!managedRequest || cleaningMode !== null}
                    onClick={() => {
                      if (!managedRequest) return;
                      void runCleanAction("managed", () =>
                        prismuxDaemonClient.cleanStorage(managedRequest),
                      );
                    }}
                  >
                    {cleaningMode === "managed" ? gt("Cleaning…") : gt("Confirm cleanup")}
                  </Button>
                </div>
              </div>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {cleanableManagedItems.map((item) => {
                  const checked = selectedManagedIds.has(item.id);
                  return (
                    <label
                      key={item.id}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/80 px-3 py-2 text-xs"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() => toggleManagedSelection(item.id)}
                        />
                        <span className="truncate font-medium text-foreground">{item.label}</span>
                      </span>
                      <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                        {formatBytes(item.bytes)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        {/* Sorted category breakdown list */}
        <div className="border-t border-border/60">
          <div className="divide-y divide-border/50">
            {drillLevel.nodes.length === 0 ? (
              <div className="px-4 py-4 text-xs text-muted-foreground sm:px-5">
                {loading ? gt("Scanning storage categories…") : gt("No storage categories found.")}
              </div>
            ) : (
              drillLevel.nodes.map((node) => {
                const tierStyle = TIER_META[node.tier];
                const share =
                  drillLevel.totalBytes > 0 ? (node.bytes / drillLevel.totalBytes) * 100 : 0;
                const hasChildren = Boolean(node.children && node.children.length > 0);
                const isSurging =
                  (node.surgeLevel === "surging" || node.surgeLevel === "rising") &&
                  (node.delta7dBytes ?? 0) > 0;
                return (
                  <div
                    key={node.id}
                    className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-xs transition-colors hover:bg-muted/20 motion-reduce:transition-none sm:px-5"
                  >
                    <div className="min-w-48 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className={cn("size-2 shrink-0 rounded-full", tierStyle.dotClass)} />
                        {node.tier === "protected" ? (
                          <LockIcon className="size-3 shrink-0 text-info-foreground" aria-hidden />
                        ) : null}
                        <span className="truncate font-medium text-foreground">{node.name}</span>
                        <span
                          className={cn(
                            "hidden shrink-0 rounded-full border px-2 py-0.5 text-3xs font-medium sm:inline-flex",
                            tierStyle.badgeClass,
                          )}
                        >
                          {messages(tierStyle.shortLabel)}
                        </span>
                        {isSurging ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-0.25 font-mono text-3xs text-warning-foreground">
                            <FlameIcon className="size-2.5" aria-hidden />+
                            {formatBytes(node.delta7dBytes ?? 0)} / 7d
                          </span>
                        ) : null}
                      </div>
                      {node.safetyNote ? (
                        <div className="truncate pl-4 text-3xs text-muted-foreground">
                          {node.safetyNote}
                        </div>
                      ) : null}
                    </div>

                    <div className="hidden w-32 items-center gap-2 lg:flex">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted/70">
                        <div
                          className={cn("h-full rounded-full", tierStyle.barClass)}
                          style={{ width: `${Math.max(2, Math.min(100, share))}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 font-mono text-2xs tabular-nums">
                      <span className="min-w-18 whitespace-nowrap text-right text-muted-foreground">
                        {gt("{count} files", { count: node.fileCount })}
                      </span>
                      <span className="min-w-18 whitespace-nowrap text-right font-medium text-foreground">
                        {formatBytes(node.bytes)}
                      </span>
                      <span className="w-12 whitespace-nowrap text-right text-muted-foreground">
                        {share.toFixed(1)}%
                      </span>
                      {canRevealInFolder ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-micro"
                                variant="ghost-muted"
                                aria-label={gt("Open {name} in Explorer", { name: node.name })}
                                onClick={() => handleRevealPath(node.path)}
                              >
                                <FolderSearchIcon className="size-3.5" />
                              </Button>
                            }
                          />
                          <TooltipPopup side="top">
                            <T>Open in Explorer</T>
                          </TooltipPopup>
                        </Tooltip>
                      ) : null}
                      {node.cleanable && node.tier !== "protected" ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-micro"
                                variant="ghost-muted"
                                disabled={cleaningMode !== null}
                                aria-label={gt("Clean {name}", { name: node.name })}
                                onClick={() => handleRequestNodeClean(node)}
                              >
                                <Trash2Icon className="size-3.5" />
                              </Button>
                            }
                          />
                          <TooltipPopup side="top">
                            {node.tier === "disposable"
                              ? gt("Clean immediately (safe regenerable cache)")
                              : gt("Clean with confirmation")}
                          </TooltipPopup>
                        </Tooltip>
                      ) : (
                        <span className="inline-block w-6 shrink-0" aria-hidden />
                      )}
                      {hasChildren ? (
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-muted"
                          aria-label={gt("Open {name}", { name: node.name })}
                          onClick={() => {
                            setDrillPathIds((prev) => [...prev, node.id]);
                            setHoveredNodeId(null);
                            setSelectedNodeId(null);
                          }}
                        >
                          <ChevronRightIcon className="size-3.5" />
                        </Button>
                      ) : (
                        <span className="inline-block w-6 shrink-0" aria-hidden />
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}
