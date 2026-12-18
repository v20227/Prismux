/* oxlint-disable prismux/no-untranslated-copy -- Prismux-native Chinese overnight factory settings UI */
import { useAtomValue } from "@effect/atom-react";
import type { ServerProvider } from "@prismux/core-contracts";
import type { UnifiedSettings } from "@prismux/core-contracts/settings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowRightLeftIcon,
  BanIcon,
  BookOpenIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleIcon,
  Clock3Icon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GitBranchIcon,
  KeyRoundIcon,
  ListTodoIcon,
  LockIcon,
  MailCheckIcon,
  MailIcon,
  MoonStarIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  SearchCheckIcon,
  SendIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
  Unlink2Icon,
  WifiIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { SettingsPageContainer, SettingsSection } from "../../components/settings/settingsLayout";
import { useNavigateToMainApp } from "../../components/sidebar/mainAppLocation";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { TimePicker } from "../../components/ui/time-picker";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { CHIEF_SLOT_UPDATED_EVENT, type ChiefSlotBroadcastDetail } from "../PrismuxChiefStatusPill";
import { getAnchorHighlightProps, useAnchorHighlight } from "./useAnchorHighlight";
import {
  PrismuxStageFrame,
  useWorkspaceTopbarPortal,
} from "../../components/workspace/WorkspaceTopbarPortalContext";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { isChiefWorkspaceProject } from "../../components/sidebar/sidebarWorkspaceGrouping";
import { primaryServerProvidersAtom } from "../../state/server";
import { AgentBrandLogo } from "../agentBrand";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import {
  prismuxDaemonClient,
  type DaemonEmailInboxRecordDto,
  type DaemonOvernightCircuitBreakerSnapshotDto,
  type DaemonOvernightConfigSnapshot,
  type DaemonOvernightInboundMode,
  type DaemonOvernightMailTestResponse,
  type DaemonOvernightRunRecordDto,
  type DaemonOvernightTaskDto,
  type PrismuxDaemonClient,
} from "../daemonClient";
import { useOptionalPrismuxRuntime } from "../PrismuxRuntimeProvider";
import {
  SUBSCRIPTION_WAIVER_ANCHOR_ID,
  useSubscriptionWaiverState,
  type SubscriptionWaiverState,
} from "../SubscriptionRiskWaiverSection";
import {
  AGENT_MAIL_DOC_URL,
  AGENT_MAIL_INSTALL_CMD,
  AGENT_MAIL_OFFICIAL_PROMPT,
  AGENT_MAIL_PORTAL_URL,
  GMAIL_APP_PASSWORD_LINKS,
  GMAIL_OAUTH_QUICK_LINKS,
  GMAIL_OAUTH_SCOPES_TEXT,
  GMAIL_OAUTH_TUTORIAL_STEPS,
  NETEASE_DOMAIN_PRESETS,
  OVERNIGHT_DEFAULT_MODEL_SENTINEL,
  OVERNIGHT_MAIL_PRESETS,
  applyNeteaseDomain,
  applyOvernightEmailInput,
  applyOvernightMailPreset,
  buildAgentMailActionTestPayload,
  buildOvernightConnectionChecklist,
  buildOvernightEmailPolicySavePayload,
  buildOvernightLiveProviderOptions,
  buildOvernightMailSavePayload,
  buildOvernightModelOptions,
  buildOvernightStrategySavePayload,
  createDefaultOvernightDraft,
  evaluateGmailOAuthReadiness,
  evaluateOvernightAgyCompliance,
  extractAgentMailStatusFromSnapshot,
  formatOvernightExecutionStageLabel,
  formatOvernightRunStatusBadge,
  formatOvernightTimestamp,
  hydrateOvernightDraftFromSnapshot,
  isMailChannelConfigured,
  isSafeHttpsUrl,
  isValidPersistedTestRecipient,
  parseAgentMailTestResponse,
  parseAllowedSendersInput,
  resolveDefaultTestRecipient,
  resolveEffectiveTestRecipientForSave,
  resolveFallbackTestRecipient,
  resolveGmailOAuthRedirectUri,
  resolveMailSectionViewMode,
  resolveNextTestRecipientInputOnBackgroundSync,
  resolveNextTestRecipientInputOnSnapshot,
  resolveTestReportRecipientState,
  shouldAutoCollapseAgentMailSetup,
  shouldDefaultExpandMailChannel,
  shouldDefaultExpandStrategy,
  toDaemonOvernightPatch,
  toggleMailSectionState,
  toggleTutorialStepCompletion,
  type GmailOAuthTutorialStepNumber,
  type OvernightFactoryDraft,
  type OvernightNeteaseDomain,
} from "./overnightFactory.logic";

const PMX_ACCENT_ICON_STYLE = {
  color: "var(--pmx-accent-text, var(--primary))",
} as const;
const PMX_ACCENT_BADGE_STYLE = {
  backgroundColor: "var(--pmx-accent-soft, color-mix(in srgb, var(--primary) 14%, transparent))",
  color: "var(--pmx-accent-text, var(--primary))",
} as const;

type OvernightDaemonSubset = Pick<
  PrismuxDaemonClient,
  | "fetchOvernightConfig"
  | "updateOvernightConfig"
  | "testOvernightMail"
  | "sendOvernightTestReport"
  | "pollOvernightNow"
  | "fetchOvernightRuns"
  | "startOvernightGmailOAuth"
  | "disconnectOvernightGmail"
> &
  Partial<
    Pick<
      PrismuxDaemonClient,
      | "fetchOvernightStatus"
      | "fetchEmailInbox"
      | "deleteEmailInboxRecord"
      | "pollEmailChannelNow"
      | "fetchOvernightTasks"
      | "createOvernightTask"
      | "deleteOvernightTask"
      | "runOvernightTask"
      | "runOvernightNow"
      | "cancelOvernightRun"
      | "retryOvernightRun"
      | "deleteOvernightRun"
      | "resetOvernightCircuitBreaker"
      | "requestJson"
    >
  >;

export type OvernightWorkspaceViewMode = "factory" | "email";

export interface PrismuxOvernightFactorySettingsPageProps {
  /** Render inside a standalone work-panel PrismuxStageFrame (auto-enabled on `/overnight-factory`). */
  readonly standalone?: boolean;
  /** Optional initial decoupled workspace panel mode (`"email"` or `"factory"`). */
  readonly initialViewModeOverride?: OvernightWorkspaceViewMode;
  /** Lock the view strictly to `"factory"` (pure Nightly Factory) or `"email"` (Chief Email Channel). */
  readonly lockedViewMode?: OvernightWorkspaceViewMode;
  /** Optional overrides for isolated unit tests without full runtime context. */
  readonly daemonOverride?: OvernightDaemonSubset;
  readonly daemonReadyOverride?: boolean;
  readonly daemonBaseUrlOverride?: string;
  readonly serverProvidersOverride?: ReadonlyArray<ServerProvider>;
  readonly settingsOverride?: UnifiedSettings | null;
  readonly waiverOverride?: SubscriptionWaiverState;
  readonly chiefProviderOverride?: string;
  readonly initialSnapshotOverride?: DaemonOvernightConfigSnapshot;
  readonly initialRunsOverride?: readonly DaemonOvernightRunRecordDto[];
  readonly initialTasksOverride?: readonly DaemonOvernightTaskDto[];
  readonly initialMailSetupExpandedOverride?: boolean;
  readonly workspaceOptionsOverride?: ReadonlyArray<{
    readonly title: string;
    readonly cwd: string;
  }>;
  readonly onOpenExternalUrl?: (url: string) => void;
}

function defaultOpenExternalUrl(url: string): void {
  if (typeof window === "undefined") return;
  try {
    window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    // Fallback ignored in restricted environments.
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document !== "undefined") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}

function isOvernightFactoryEscapeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  return target.isContentEditable || target.closest("[role='dialog']") !== null;
}

function OvernightSectionCard({
  standalone,
  embeddedInSettingsCard = false,
  id,
  title,
  description,
  icon,
  headerAction,
  className,
  children,
}: {
  readonly standalone: boolean;
  readonly embeddedInSettingsCard?: boolean;
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly icon: ReactNode;
  readonly headerAction?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  if (embeddedInSettingsCard || standalone) {
    return (
      <section
        id={id}
        data-pmx-work-panel-card="1"
        className={cn(
          "overflow-hidden rounded-xl border border-border/60 bg-foreground/[0.025] dark:bg-white/[0.03]",
          className,
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/50 px-3.5 py-3">
          <div className="min-w-0 space-y-0.5">
            <h2 className="flex min-w-0 items-center gap-2 text-xs font-semibold tracking-tight text-foreground">
              {icon}
              <span className="truncate">{title}</span>
            </h2>
            {description ? (
              <p className="text-[11px] leading-relaxed text-muted-foreground">{description}</p>
            ) : null}
          </div>
          {headerAction ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
              {headerAction}
            </div>
          ) : null}
        </div>
        {children}
      </section>
    );
  }

  return (
    <SettingsSection
      id={id}
      title={title}
      icon={icon}
      headerAction={headerAction}
      className={className}
    >
      {children}
    </SettingsSection>
  );
}

function PrismuxOvernightFactoryShell({
  standalone,
  initialViewMode,
  lockedViewMode,
  daemon,
  daemonReady,
  daemonBaseUrl,
  serverProviders,
  settings,
  waiver,
  chiefProvider,
  initialSnapshotOverride,
  initialRunsOverride,
  initialTasksOverride,
  initialMailSetupExpandedOverride,
  workspaceOptions,
  onOpenExternalUrl,
}: {
  readonly standalone: boolean;
  readonly initialViewMode: OvernightWorkspaceViewMode;
  readonly lockedViewMode?: OvernightWorkspaceViewMode;
  readonly daemon: OvernightDaemonSubset;
  readonly daemonReady: boolean;
  readonly daemonBaseUrl: string;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly settings: UnifiedSettings | null;
  readonly waiver: SubscriptionWaiverState;
  readonly chiefProvider: string;
  readonly initialSnapshotOverride?: DaemonOvernightConfigSnapshot;
  readonly initialRunsOverride?: readonly DaemonOvernightRunRecordDto[];
  readonly initialTasksOverride?: readonly DaemonOvernightTaskDto[];
  readonly initialMailSetupExpandedOverride?: boolean;
  readonly workspaceOptions: ReadonlyArray<{ readonly title: string; readonly cwd: string }>;
  readonly onOpenExternalUrl: (url: string) => void;
}) {
  const navigate = useNavigate();
  const routeHash = useLocation({ select: (loc) => loc.hash });
  const highlightedAnchor = useAnchorHighlight(routeHash, [
    "email-routing",
    "email-routing-policy",
  ]);
  const primaryEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const [chiefEnabled, setChiefEnabled] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;
    if (daemonReady && typeof daemon.requestJson === "function") {
      void daemon
        .requestJson<{ enabled?: boolean }>("/v1/chief/status")
        .then((res) => {
          if (!cancelled && res) {
            setChiefEnabled(res.enabled !== false);
          }
        })
        .catch(() => undefined);
    }
    const handleChiefUpdated = (event: Event) => {
      const detail = (event as CustomEvent<ChiefSlotBroadcastDetail | undefined>).detail;
      if (detail?.enabled !== undefined) {
        setChiefEnabled(detail.enabled);
      }
    };
    window.addEventListener(CHIEF_SLOT_UPDATED_EVENT, handleChiefUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener(CHIEF_SLOT_UPDATED_EVENT, handleChiefUpdated);
    };
  }, [daemon, daemonReady]);
  const navigateToMainApp = useNavigateToMainApp();
  const topbarPortal = useWorkspaceTopbarPortal();
  const [draft, setDraft] = useState<OvernightFactoryDraft>(() =>
    initialSnapshotOverride
      ? hydrateOvernightDraftFromSnapshot(initialSnapshotOverride)
      : createDefaultOvernightDraft(),
  );
  const [runs, setRuns] = useState<readonly DaemonOvernightRunRecordDto[]>(
    () => initialRunsOverride ?? [],
  );
  const [emailInbox, setEmailInbox] = useState<readonly DaemonEmailInboxRecordDto[]>([]);
  const [busyInboxId, setBusyInboxId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<readonly DaemonOvernightTaskDto[]>(
    () => initialTasksOverride ?? [],
  );
  const [credentialsFile, setCredentialsFile] = useState<string>(
    initialSnapshotOverride?.credentialsFile ?? "~/.prismux/credentials/overnight-factory.enc",
  );
  const [lastPollAt, setLastPollAt] = useState<number | null>(
    initialSnapshotOverride?.runtime.lastPollAt ?? null,
  );
  const [lastPollError, setLastPollError] = useState<string | null>(
    initialSnapshotOverride?.runtime.lastPollError ?? null,
  );
  const [testResult, setTestResult] = useState<DaemonOvernightMailTestResponse | null>(
    initialSnapshotOverride?.runtime.lastTestResult ?? null,
  );
  const [testRecipientInput, setTestRecipientInput] = useState<string>(() =>
    initialSnapshotOverride
      ? resolveDefaultTestRecipient(hydrateOvernightDraftFromSnapshot(initialSnapshotOverride))
      : "",
  );
  const [oauthPendingUrl, setOauthPendingUrl] = useState<string | null>(null);

  // Mail channel expand state: standalone defaults expanded for unconfigured mailboxes, while
  // verified Agent Mail automatically collapses to the compact verified + test-only view unless
  // the user explicitly clicks "展开配置 / 切换邮箱" (`userExpandedSetup`).
  const [mailExpanded, setMailExpanded] = useState<boolean>(() =>
    standalone
      ? true
      : initialSnapshotOverride
        ? shouldDefaultExpandMailChannel(initialSnapshotOverride, false)
        : false,
  );
  const [userExpandedSetup, setUserExpandedSetup] = useState<boolean>(
    () => initialMailSetupExpandedOverride ?? false,
  );
  const [strategyExpanded, setStrategyExpanded] = useState<boolean>(() =>
    initialSnapshotOverride ? shouldDefaultExpandStrategy(initialSnapshotOverride) : false,
  );

  // Interactive Google OAuth2 guided tutorial state (default open when Gmail OAuth2 is unconnected).
  const [oauthTutorialOpen, setOauthTutorialOpen] = useState<boolean>(
    () => !(initialSnapshotOverride?.config.gmail.connected ?? false),
  );
  const [activeTutorialStep, setActiveTutorialStep] = useState<GmailOAuthTutorialStepNumber>(1);
  const [completedTutorialSteps, setCompletedTutorialSteps] = useState<
    GmailOAuthTutorialStepNumber[]
  >([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFocusProbeAtRef = useRef<number>(0);
  const testRecipientSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const testRecipientInputRef = useRef<string>(testRecipientInput);
  const lastPersistedTestRecipientRef = useRef<string>(draft.testRecipient.trim());
  const testRecipientDirtyRef = useRef<boolean>(false);
  const userClearedTestRecipientRef = useRef<boolean>(false);
  const inFlightTestRecipientRef = useRef<string | null>(null);

  const [loading, setLoading] = useState<boolean>(false);
  const [detectingEnv, setDetectingEnv] = useState<boolean>(false);
  const [savingMail, setSavingMail] = useState<boolean>(false);
  const [savingEmailPolicy, setSavingEmailPolicy] = useState<boolean>(false);
  const [workspaceViewMode, setWorkspaceViewMode] = useState<OvernightWorkspaceViewMode>(
    lockedViewMode ?? initialViewMode,
  );
  // Sync view mode when external route navigation changes URL hash (`#email` <-> `#factory`).
  const effectiveInitialMode = lockedViewMode ?? initialViewMode;
  const [prevInitialViewMode, setPrevInitialViewMode] =
    useState<OvernightWorkspaceViewMode>(effectiveInitialMode);
  if (prevInitialViewMode !== effectiveInitialMode) {
    setPrevInitialViewMode(effectiveInitialMode);
    setWorkspaceViewMode(effectiveInitialMode);
  }
  const handleSelectWorkspaceViewMode = (nextMode: OvernightWorkspaceViewMode) => {
    if (lockedViewMode === "factory" && nextMode === "email") {
      void navigate({ to: "/settings/memory", hash: "email" });
      return;
    }
    if (lockedViewMode === "email" && nextMode === "factory") {
      void navigate({ to: "/overnight-factory" });
      return;
    }
    setWorkspaceViewMode(nextMode);
    if (nextMode === "email") {
      setMailExpanded(true);
    }
    // IMPORTANT: Never mutate `window.history.replaceState` directly with `#email` / `#factory`.
    // In Electron (`createHashHistory()`), the route path lives inside `window.location.hash`
    // (`#/overnight-factory`); overwriting `location.hash` wipes the route path and kicks
    // TanStack Router to a nonexistent `/email` or `/factory` route (blank screen).
    if (standalone) {
      void navigate({
        to: "/overnight-factory",
        hash: nextMode,
        replace: true,
        resetScroll: false,
      });
    }
  };
  const [testingMail, setTestingMail] = useState<boolean>(false);
  const [sendingReport, setSendingReport] = useState<boolean>(false);
  const [startingOAuth, setStartingOAuth] = useState<boolean>(false);
  const [disconnectingGmail, setDisconnectingGmail] = useState<boolean>(false);
  const [savingStrategy, setSavingStrategy] = useState<boolean>(false);
  const [pollingNow, setPollingNow] = useState<boolean>(false);
  const [circuitBreakerStatus, setCircuitBreakerStatus] =
    useState<DaemonOvernightCircuitBreakerSnapshotDto | null>(
      () => initialSnapshotOverride?.runtime?.circuitBreaker ?? null,
    );
  const [resettingCircuitBreaker, setResettingCircuitBreaker] = useState<boolean>(false);

  // Task Workbench composer & run action states
  const [taskComposerOpen, setTaskComposerOpen] = useState<boolean>(true);
  const [taskAdvancedOpen, setTaskAdvancedOpen] = useState<boolean>(false);
  const [taskTitle, setTaskTitle] = useState<string>("");
  const [taskPrompt, setTaskPrompt] = useState<string>("");
  const [taskWorkspaceDir, setTaskWorkspaceDir] = useState<string>(
    () =>
      initialSnapshotOverride?.config.strategy.targetWorkspaceDir || workspaceOptions[0]?.cwd || "",
  );
  const [taskProviderOverride, setTaskProviderOverride] = useState<string>("__default__");
  const [taskVerifyCommand, setTaskVerifyCommand] = useState<string>("");
  const [taskSendReport, setTaskSendReport] = useState<boolean>(true);
  const [taskAllowNoFileChanges, setTaskAllowNoFileChanges] = useState<boolean>(false);
  const [runningNow, setRunningNow] = useState<boolean>(false);
  const [creatingTask, setCreatingTask] = useState<boolean>(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [busyRunId, setBusyRunId] = useState<string | null>(null);
  const [expandedRunLogs, setExpandedRunLogs] = useState<Record<string, boolean>>({});

  // Tencent Agent Mail (agently-cli) interactive setup state
  const [installingAgentMail, setInstallingAgentMail] = useState<boolean>(false);
  const [loggingInAgentMail, setLoggingInAgentMail] = useState<boolean>(false);
  const [checkingAgentMail, setCheckingAgentMail] = useState<boolean>(false);
  const [agentMailPromptOpen, setAgentMailPromptOpen] = useState<boolean>(false);
  const [agentMailActionDetail, setAgentMailActionDetail] = useState<string | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- cleanup pending clipboard copy & test recipient debounce timers on unmount
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      if (testRecipientSaveTimerRef.current !== null) {
        clearTimeout(testRecipientSaveTimerRef.current);
      }
    };
  }, []);

  const updateTestRecipientInput = (nextValue: string) => {
    testRecipientInputRef.current = nextValue;
    setTestRecipientInput(nextValue);
  };

  const fillTestRecipientIfEmpty = (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed || testRecipientDirtyRef.current || userClearedTestRecipientRef.current) return;
    setTestRecipientInput((prev) => {
      const next = prev.trim().length > 0 ? prev : trimmed;
      testRecipientInputRef.current = next;
      return next;
    });
  };

  const persistTestRecipient = async (
    rawValue: string,
    options: { readonly strictDomain?: boolean } = {},
  ) => {
    if (testRecipientSaveTimerRef.current !== null) {
      clearTimeout(testRecipientSaveTimerRef.current);
      testRecipientSaveTimerRef.current = null;
    }
    const trimmed = rawValue.trim();
    if (!isValidPersistedTestRecipient(trimmed, options)) {
      return;
    }
    if (trimmed === lastPersistedTestRecipientRef.current) {
      if (trimmed === testRecipientInputRef.current.trim()) {
        testRecipientDirtyRef.current = false;
      }
      return;
    }
    if (inFlightTestRecipientRef.current === trimmed) {
      return;
    }
    inFlightTestRecipientRef.current = trimmed;
    try {
      const updated = await daemon.updateOvernightConfig({ testRecipient: trimmed });
      const saved =
        typeof updated.config.testRecipient === "string"
          ? updated.config.testRecipient.trim()
          : trimmed;
      lastPersistedTestRecipientRef.current = saved;
      setDraft((prev) => ({ ...prev, testRecipient: saved }));
      if (testRecipientInputRef.current.trim() === trimmed) {
        testRecipientDirtyRef.current = false;
      }
    } catch {
      // Keep user's typed recipient intact on transient daemon errors.
    }
    if (inFlightTestRecipientRef.current === trimmed) {
      inFlightTestRecipientRef.current = null;
    }
  };

  const handleTestRecipientChange = (nextValue: string) => {
    testRecipientDirtyRef.current = true;
    userClearedTestRecipientRef.current = nextValue.trim().length === 0;
    updateTestRecipientInput(nextValue);
    if (testRecipientSaveTimerRef.current !== null) {
      clearTimeout(testRecipientSaveTimerRef.current);
      testRecipientSaveTimerRef.current = null;
    }
    const trimmed = nextValue.trim();
    if (
      isValidPersistedTestRecipient(trimmed, { strictDomain: true }) &&
      trimmed !== lastPersistedTestRecipientRef.current
    ) {
      testRecipientSaveTimerRef.current = setTimeout(() => {
        testRecipientSaveTimerRef.current = null;
        void persistTestRecipient(testRecipientInputRef.current, { strictDomain: true });
      }, 800);
    }
  };

  const handleTestRecipientBlur = () => {
    if (!testRecipientDirtyRef.current) return;
    void persistTestRecipient(testRecipientInputRef.current, { strictDomain: false });
  };

  const handleOpenWaiverSettings = () => {
    void navigate({
      to: "/settings/providers",
      hash: SUBSCRIPTION_WAIVER_ANCHOR_ID,
    });
  };

  const handleOpenProvidersSettings = () => {
    void navigate({
      to: "/settings/providers",
    });
  };

  const handleOpenHttpsUrl = (url: string) => {
    if (!isSafeHttpsUrl(url)) return;
    onOpenExternalUrl(url);
  };

  const handleCopyText = async (key: string, value: string, label: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedKey(key);
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = setTimeout(() => {
        setCopiedKey(null);
        copiedTimerRef.current = null;
      }, 2000);
      setStatusMsg(`已复制${label}到剪贴板。`);
    } else {
      setErrorMsg(`无法自动复制${label}，请手动选中文本框内容复制。`);
    }
  };

  const applySnapshot = (snapshot: DaemonOvernightConfigSnapshot, syncCollapse = false) => {
    const nextDraft = hydrateOvernightDraftFromSnapshot(snapshot);
    setDraft(nextDraft);
    setCredentialsFile(snapshot.credentialsFile);
    setLastPollAt(snapshot.runtime.lastPollAt);
    setLastPollError(snapshot.runtime.lastPollError);
    setCircuitBreakerStatus(snapshot.runtime.circuitBreaker ?? null);
    if (snapshot.runtime.lastTestResult) {
      setTestResult(snapshot.runtime.lastTestResult);
    }
    const persistedTestRecipient = nextDraft.testRecipient.trim();
    lastPersistedTestRecipientRef.current = persistedTestRecipient;
    const recipientResolution = resolveNextTestRecipientInputOnSnapshot({
      currentInput: testRecipientInputRef.current,
      isDirty: testRecipientDirtyRef.current,
      userCleared: userClearedTestRecipientRef.current,
      nextDraft,
    });
    if (recipientResolution.clearDirty) {
      testRecipientDirtyRef.current = false;
    }
    if (recipientResolution.clearUserCleared) {
      userClearedTestRecipientRef.current = false;
    }
    if (recipientResolution.nextInput !== testRecipientInputRef.current) {
      updateTestRecipientInput(recipientResolution.nextInput);
    }
    if (nextDraft.targetWorkspaceDir) {
      setTaskWorkspaceDir((prev) => (prev.trim().length > 0 ? prev : nextDraft.targetWorkspaceDir));
    }
    if (syncCollapse) {
      setMailExpanded(shouldDefaultExpandMailChannel(snapshot, standalone));
      setUserExpandedSetup(false);
      setStrategyExpanded(shouldDefaultExpandStrategy(snapshot));
      setOauthTutorialOpen(!snapshot.config.gmail.connected);
    }
    return nextDraft;
  };

  const loadAll = async (syncCollapse = false, forceRefresh = false) => {
    if (forceRefresh) {
      setDetectingEnv(true);
    } else {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const [snap, runsResp, tasksResp, inboxResp] = await Promise.all([
        daemon.fetchOvernightConfig(forceRefresh),
        daemon.fetchOvernightRuns(30),
        daemon.fetchOvernightTasks
          ? daemon.fetchOvernightTasks().catch(() => ({ ok: true as const, tasks: [] }))
          : Promise.resolve({ ok: true as const, tasks: [] as DaemonOvernightTaskDto[] }),
        daemon.fetchEmailInbox
          ? daemon.fetchEmailInbox(30).catch(() => ({ ok: true as const, records: [] }))
          : Promise.resolve({ ok: true as const, records: [] as DaemonEmailInboxRecordDto[] }),
      ]);
      const nextDraft = applySnapshot(snap, syncCollapse);
      setRuns(runsResp.runs);
      setTasks(tasksResp.tasks);
      setEmailInbox(inboxResp.records);
      setLastPollAt(runsResp.lastPollAt ?? snap.runtime.lastPollAt);
      setLastPollError(runsResp.lastPollError ?? snap.runtime.lastPollError);
      if (forceRefresh) {
        const am = extractAgentMailStatusFromSnapshot(snap);
        if (am.cliInstalled && am.authorizedEmail) {
          setStatusMsg(
            `环境检测完成：已检测到 agently-cli${am.version ? ` v${am.version}` : ""}，Agent 邮箱已配置（${am.authorizedEmail}）。`,
          );
        } else if (isMailChannelConfigured(nextDraft)) {
          setStatusMsg("环境检测完成：邮箱通道已配置并处于就绪状态。");
        } else if (am.cliInstalled) {
          setStatusMsg(
            `环境检测完成：已检测到 agently-cli${am.version ? ` v${am.version}` : ""}，请点击「发起 OAuth 浏览器授权」完成登录。`,
          );
        } else {
          setStatusMsg("环境检测完成：暂未检测到已登录的 Agent 邮箱或已保存的邮箱凭据。");
        }
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "加载夜间工场与邮箱配置失败，请确认 Daemon 已启动。",
      );
    }
    setLoading(false);
    setDetectingEnv(false);
  };

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- fetch initial daemon overnight config, tasks, and runs once on mount with active environment probe
  useEffect(() => {
    if (initialSnapshotOverride) return;
    let cancelled = false;
    void (async () => {
      try {
        const [snap, runsResp, tasksResp, inboxResp] = await Promise.all([
          daemon.fetchOvernightConfig(true),
          daemon.fetchOvernightRuns(30),
          daemon.fetchOvernightTasks
            ? daemon.fetchOvernightTasks().catch(() => ({ ok: true as const, tasks: [] }))
            : Promise.resolve({ ok: true as const, tasks: [] as DaemonOvernightTaskDto[] }),
          daemon.fetchEmailInbox
            ? daemon.fetchEmailInbox(30).catch(() => ({ ok: true as const, records: [] }))
            : Promise.resolve({ ok: true as const, records: [] as DaemonEmailInboxRecordDto[] }),
        ]);
        if (cancelled) return;
        const nextDraft = hydrateOvernightDraftFromSnapshot(snap);
        setDraft(nextDraft);
        setCredentialsFile(snap.credentialsFile);
        setLastPollAt(runsResp.lastPollAt ?? snap.runtime.lastPollAt);
        setLastPollError(runsResp.lastPollError ?? snap.runtime.lastPollError);
        if (snap.runtime.lastTestResult) {
          setTestResult(snap.runtime.lastTestResult);
        }
        const persistedTestRecipient = nextDraft.testRecipient.trim();
        lastPersistedTestRecipientRef.current = persistedTestRecipient;
        const recipientResolution = resolveNextTestRecipientInputOnSnapshot({
          currentInput: testRecipientInputRef.current,
          isDirty: testRecipientDirtyRef.current,
          userCleared: userClearedTestRecipientRef.current,
          nextDraft,
        });
        if (recipientResolution.clearDirty) {
          testRecipientDirtyRef.current = false;
        }
        if (recipientResolution.clearUserCleared) {
          userClearedTestRecipientRef.current = false;
        }
        if (recipientResolution.nextInput !== testRecipientInputRef.current) {
          testRecipientInputRef.current = recipientResolution.nextInput;
          setTestRecipientInput(recipientResolution.nextInput);
        }
        if (nextDraft.targetWorkspaceDir) {
          setTaskWorkspaceDir((prev) =>
            prev.trim().length > 0 ? prev : nextDraft.targetWorkspaceDir,
          );
        }
        setMailExpanded(shouldDefaultExpandMailChannel(snap, standalone));
        setStrategyExpanded(shouldDefaultExpandStrategy(snap));
        setOauthTutorialOpen(!snap.config.gmail.connected);
        setRuns(runsResp.runs);
        setTasks(tasksResp.tasks);
        setEmailInbox(inboxResp.records);
      } catch (err) {
        if (cancelled) return;
        setErrorMsg(
          err instanceof Error ? err.message : "加载夜间工场与邮箱配置失败，请确认 Daemon 已启动。",
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [daemon, initialSnapshotOverride, standalone]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- silently re-probe external CLI/config changes when window regains focus
  useEffect(() => {
    if (initialSnapshotOverride || typeof window === "undefined") return;
    let cancelled = false;
    const syncExternalEnv = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastFocusProbeAtRef.current < 3000) return;
      lastFocusProbeAtRef.current = now;
      void (async () => {
        try {
          const snap = await daemon.fetchOvernightConfig(true);
          if (cancelled) return;
          const am = extractAgentMailStatusFromSnapshot(snap);
          const snapTestRecipient =
            typeof snap.config.testRecipient === "string"
              ? snap.config.testRecipient.trim()
              : undefined;
          if (
            snapTestRecipient !== undefined &&
            !testRecipientDirtyRef.current &&
            inFlightTestRecipientRef.current === null
          ) {
            lastPersistedTestRecipientRef.current = snapTestRecipient;
          }
          setDraft((prev) => {
            const hasTypedImapSecret = prev.imapPasswordInput.trim().length > 0;
            const hasTypedSmtpSecret = prev.smtpPasswordInput.trim().length > 0;
            const hasTypedGmailSecret = prev.gmailClientSecretInput.trim().length > 0;
            const shouldPromoteAgentMail =
              !hasTypedImapSecret &&
              !hasTypedSmtpSecret &&
              !hasTypedGmailSecret &&
              !isMailChannelConfigured(prev) &&
              am.cliInstalled &&
              Boolean(am.authorizedEmail);
            return {
              ...prev,
              ...(shouldPromoteAgentMail
                ? {
                    mode: "imap" as const,
                    emailProvider: "agent_mail" as const,
                    preset: "agent_mail" as const,
                  }
                : {}),
              ...(snapTestRecipient !== undefined &&
              !testRecipientDirtyRef.current &&
              inFlightTestRecipientRef.current === null
                ? { testRecipient: snapTestRecipient }
                : {}),
              agentMailCliInstalled: am.cliInstalled,
              agentMailVersion: am.version ?? prev.agentMailVersion,
              agentMailCliPath: am.cliPath ?? prev.agentMailCliPath,
              agentMailLoggedIn: Boolean(am.loggedIn || (am.cliInstalled && am.authorizedEmail)),
              agentMailConfigured: Boolean(
                am.configured || (am.cliInstalled && am.authorizedEmail),
              ),
              agentMailAuthorizedEmail: am.authorizedEmail,
              agentMailAddress: am.authorizedEmail || prev.agentMailAddress,
              agentMailScopes: am.scopes ? [...am.scopes] : prev.agentMailScopes,
              agentMailDailySendQuota: am.dailySendQuota ?? prev.agentMailDailySendQuota,
              agentMailAuthInProgress: am.authInProgress,
              agentMailPendingAuthUrl: am.pendingAuthUrl,
              agentMailLastError: am.lastError,
              gmailConnected: snap.config.gmail.connected,
              gmailBoundEmail: snap.config.gmail.boundEmail || prev.gmailBoundEmail,
              gmailConnectedAt: snap.config.gmail.connectedAt,
              hasImapPassword: snap.secrets.hasImapPassword,
              hasSmtpPassword: snap.secrets.hasSmtpPassword,
              hasGmailClientSecret: snap.secrets.hasGmailClientSecret,
              hasGmailRefreshToken: snap.secrets.hasGmailRefreshToken,
            };
          });
          const nextFocusRecipient = resolveNextTestRecipientInputOnBackgroundSync({
            currentInput: testRecipientInputRef.current,
            isDirty: testRecipientDirtyRef.current,
            userCleared: userClearedTestRecipientRef.current,
            snapshotTestRecipient: snapTestRecipient ?? null,
            agentMailAuthorizedEmail: am.authorizedEmail,
          });
          if (nextFocusRecipient !== testRecipientInputRef.current) {
            testRecipientInputRef.current = nextFocusRecipient;
            setTestRecipientInput(nextFocusRecipient);
          }
        } catch {
          // Ignore transient background focus refresh failures.
        }
      })();
    };
    window.addEventListener("focus", syncExternalEnv);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", syncExternalEnv);
    }
    return () => {
      cancelled = true;
      window.removeEventListener("focus", syncExternalEnv);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", syncExternalEnv);
      }
    };
  }, [daemon, initialSnapshotOverride]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- poll daemon config every 3s while agently-cli OAuth browser authorization is in progress
  useEffect(() => {
    if (!draft.agentMailAuthInProgress || initialSnapshotOverride) return;
    let cancelled = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      inFlight = true;
      void (async () => {
        try {
          const snap = await daemon.fetchOvernightConfig(true);
          if (!cancelled) {
            const am = extractAgentMailStatusFromSnapshot(snap);
            setDraft((prev) => ({
              ...prev,
              ...(am.authorizedEmail
                ? {
                    mode: "imap" as const,
                    emailProvider: "agent_mail" as const,
                    preset: "agent_mail" as const,
                  }
                : {}),
              agentMailCliInstalled: am.cliInstalled,
              agentMailVersion: am.version ?? prev.agentMailVersion,
              agentMailCliPath: am.cliPath ?? prev.agentMailCliPath,
              agentMailLoggedIn: Boolean(am.loggedIn || (am.cliInstalled && am.authorizedEmail)),
              agentMailConfigured: Boolean(
                am.configured || (am.cliInstalled && am.authorizedEmail),
              ),
              agentMailAuthorizedEmail: am.authorizedEmail,
              agentMailAddress: am.authorizedEmail || prev.agentMailAddress,
              agentMailScopes: am.scopes ? [...am.scopes] : prev.agentMailScopes,
              agentMailDailySendQuota: am.dailySendQuota ?? prev.agentMailDailySendQuota,
              agentMailAuthInProgress: am.authInProgress,
              agentMailPendingAuthUrl: am.pendingAuthUrl,
              agentMailLastError: am.lastError,
            }));
            if (!am.authInProgress) {
              if (am.authorizedEmail) {
                const snapTestRecipient =
                  typeof snap.config.testRecipient === "string"
                    ? snap.config.testRecipient.trim()
                    : "";
                const nextOauthRecipient = resolveNextTestRecipientInputOnBackgroundSync({
                  currentInput: testRecipientInputRef.current,
                  isDirty: testRecipientDirtyRef.current,
                  userCleared: userClearedTestRecipientRef.current,
                  snapshotTestRecipient: snapTestRecipient || null,
                  agentMailAuthorizedEmail: am.authorizedEmail,
                });
                if (nextOauthRecipient !== testRecipientInputRef.current) {
                  testRecipientInputRef.current = nextOauthRecipient;
                  setTestRecipientInput(nextOauthRecipient);
                }
                setStatusMsg(
                  `邮箱地址 ${am.authorizedEmail} 已授权并配置完成，可以直接收发邮件了。`,
                );
                setErrorMsg(null);
              } else if (am.lastError) {
                setErrorMsg(am.lastError);
              }
            }
          }
        } catch {
          // Transient polling error ignored; next tick retries.
        }
        inFlight = false;
      })();
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [daemon, draft.agentMailAuthInProgress, initialSnapshotOverride]);

  const hasActiveRuns = runs.some((r) => r.status === "queued" || r.status === "running");

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- poll runs & tasks every 2s while an overnight task is queued or actively running
  useEffect(() => {
    if (!hasActiveRuns || initialSnapshotOverride) return;
    let cancelled = false;
    let runsInFlight = false;
    const timer = setInterval(() => {
      if (runsInFlight) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      runsInFlight = true;
      void (async () => {
        try {
          const [runsResp, tasksResp] = await Promise.all([
            daemon.fetchOvernightRuns(30),
            daemon.fetchOvernightTasks
              ? daemon.fetchOvernightTasks().catch(() => null)
              : Promise.resolve(null),
          ]);
          if (!cancelled) {
            setRuns(runsResp.runs);
            if (tasksResp) {
              setTasks(tasksResp.tasks);
            }
          }
        } catch {
          // Transient live polling error ignored; next tick retries.
        }
        runsInFlight = false;
      })();
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [daemon, hasActiveRuns, initialSnapshotOverride]);

  const providerOptions = buildOvernightLiveProviderOptions({
    serverProviders,
    settings,
    waiver,
  });
  const liveConfiguredProviders = providerOptions.filter((item) => !item.isChief);
  const firstCompliantProvider = liveConfiguredProviders.find((item) => !item.isAntigravity);
  const activeProviderOption = providerOptions.find((item) => item.id === draft.agentProvider);
  const modelOptions = buildOvernightModelOptions({
    selectedProvider: activeProviderOption,
    currentModel: draft.agentModel,
    waiver,
  });
  const parsedAllowedSenders = parseAllowedSendersInput(draft.allowedSendersText);
  const agyCompliance = evaluateOvernightAgyCompliance({
    agentProvider: draft.agentProvider,
    agentModel: draft.agentModel,
    chiefProvider,
    allowedSenders: parsedAllowedSenders,
    waiver,
  });

  const handleResetCircuitBreaker = async () => {
    if (!daemon.resetOvernightCircuitBreaker) {
      setErrorMsg("当前 Daemon 版本不支持手动复位熔断器。");
      return;
    }
    setResettingCircuitBreaker(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await daemon.resetOvernightCircuitBreaker();
      if (res.circuitBreaker) {
        setCircuitBreakerStatus(res.circuitBreaker);
      }
      setStatusMsg(res.message || "已手动复位夜间工场防死循环熔断器。");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "复位熔断器失败。");
    }
    setResettingCircuitBreaker(false);
  };

  const handleSaveMail = async () => {
    if (testRecipientSaveTimerRef.current !== null) {
      clearTimeout(testRecipientSaveTimerRef.current);
      testRecipientSaveTimerRef.current = null;
    }
    setSavingMail(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const trimmedRecipientInput = testRecipientInputRef.current.trim();
      const effectiveTestRecipient = resolveEffectiveTestRecipientForSave({
        currentInput: testRecipientInputRef.current,
        isDirty: testRecipientDirtyRef.current,
        userCleared: userClearedTestRecipientRef.current,
        lastPersisted: lastPersistedTestRecipientRef.current,
      });
      const payload = toDaemonOvernightPatch(
        buildOvernightMailSavePayload(draft, effectiveTestRecipient),
      );
      const updated = await daemon.updateOvernightConfig(payload);
      if (testRecipientInputRef.current.trim() === trimmedRecipientInput) {
        testRecipientDirtyRef.current = false;
      }
      applySnapshot(updated, false);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("prismux:overnight-config-updated"));
      }
      setStatusMsg(
        draft.preset === "agent_mail"
          ? "Agent 邮箱配置已保存。"
          : "邮箱配置已保存，敏感授权码/密钥已以 0600 权限加密密封写入本地凭据库。",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存邮箱配置失败。");
    }
    setSavingMail(false);
  };

  const applyAgentMailParsedResult = (parsed: ReturnType<typeof parseAgentMailTestResponse>) => {
    setDraft((prev) => ({
      ...prev,
      ...(parsed.authorizedEmail
        ? {
            mode: "imap" as const,
            emailProvider: "agent_mail" as const,
            preset: "agent_mail" as const,
          }
        : {}),
      agentMailCliInstalled: parsed.installed || prev.agentMailCliInstalled,
      agentMailVersion: parsed.version ?? prev.agentMailVersion,
      agentMailCliPath: parsed.cliPath ?? prev.agentMailCliPath,
      agentMailLoggedIn: Boolean(parsed.loggedIn || parsed.authorizedEmail),
      agentMailConfigured: Boolean(parsed.configured || parsed.authorizedEmail),
      agentMailAuthorizedEmail: parsed.authorizedEmail ?? prev.agentMailAuthorizedEmail,
      agentMailAddress: parsed.authorizedEmail || prev.agentMailAddress,
      agentMailScopes: parsed.agentMail?.scopes
        ? [...parsed.agentMail.scopes]
        : prev.agentMailScopes,
      agentMailDailySendQuota: parsed.agentMail?.dailySendQuota ?? prev.agentMailDailySendQuota,
      agentMailAuthInProgress: parsed.authInProgress,
      agentMailPendingAuthUrl: parsed.authUrl,
      agentMailLastError: parsed.ok ? null : parsed.message,
    }));
    if (parsed.authorizedEmail) {
      fillTestRecipientIfEmpty(parsed.authorizedEmail);
    }
  };

  const handleTestMail = async () => {
    setTestingMail(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const payload = toDaemonOvernightPatch(buildOvernightMailSavePayload(draft));
      const res = await daemon.testOvernightMail(payload);
      setTestResult(res);
      if (draft.preset === "agent_mail" || draft.emailProvider === "agent_mail") {
        const parsed = parseAgentMailTestResponse(res);
        applyAgentMailParsedResult(parsed);
      }
      if (res.ok) {
        setStatusMsg(res.message);
      } else {
        setErrorMsg(res.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "邮箱收发连通性测试失败。");
    }
    setTestingMail(false);
  };

  const handleInstallAgentMail = async () => {
    setInstallingAgentMail(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setAgentMailActionDetail(null);
    try {
      const res = await daemon.testOvernightMail(buildAgentMailActionTestPayload("install"));
      const parsed = parseAgentMailTestResponse(res);
      applyAgentMailParsedResult(parsed);
      const outputSnippet = (parsed.stdout || parsed.stderr).trim();
      if (outputSnippet) {
        setAgentMailActionDetail(outputSnippet);
      }
      if (parsed.ok) {
        setStatusMsg(parsed.message);
      } else {
        setErrorMsg(parsed.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "安装 agently-cli 失败。");
    }
    setInstallingAgentMail(false);
  };

  const handleStartAgentMailLogin = async () => {
    setLoggingInAgentMail(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await daemon.testOvernightMail(buildAgentMailActionTestPayload("login"));
      const parsed = parseAgentMailTestResponse(res);
      applyAgentMailParsedResult(parsed);
      if (parsed.ok) {
        setStatusMsg(parsed.message);
      } else {
        setErrorMsg(parsed.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "发起 Agent 邮箱 OAuth 授权失败。");
    }
    setLoggingInAgentMail(false);
  };

  const handleCheckAgentMailStatus = async () => {
    setCheckingAgentMail(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await daemon.testOvernightMail(buildAgentMailActionTestPayload("status"));
      const parsed = parseAgentMailTestResponse(res);
      setTestResult(res);
      applyAgentMailParsedResult(parsed);
      if (parsed.ok) {
        setStatusMsg(parsed.message);
      } else {
        setErrorMsg(parsed.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "检测 agently-cli 授权身份失败。");
    }
    setCheckingAgentMail(false);
  };

  const handleSendTestReport = async () => {
    if (testRecipientSaveTimerRef.current !== null) {
      clearTimeout(testRecipientSaveTimerRef.current);
      testRecipientSaveTimerRef.current = null;
    }
    setSendingReport(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const explicitInput = testRecipientInputRef.current.trim();
      if (
        explicitInput.length === 0 &&
        userClearedTestRecipientRef.current &&
        lastPersistedTestRecipientRef.current.length > 0
      ) {
        await daemon.updateOvernightConfig({ testRecipient: "" }).catch(() => undefined);
        lastPersistedTestRecipientRef.current = "";
        setDraft((prev) => ({ ...prev, testRecipient: "" }));
        testRecipientDirtyRef.current = false;
      }

      const fallbackRecipient = resolveFallbackTestRecipient(draft);
      const hasConfiguredMailboxAddr = Boolean(
        draft.email.trim() ||
        draft.gmailBoundEmail.trim() ||
        (draft.agentMailAuthorizedEmail || draft.agentMailAddress).trim(),
      );
      const { hasCustomRecipient, effectiveTestRecipient, recipientToPass } =
        resolveTestReportRecipientState({
          currentInput: testRecipientInputRef.current,
          isDirty: testRecipientDirtyRef.current,
          userCleared: userClearedTestRecipientRef.current,
          lastPersisted: lastPersistedTestRecipientRef.current,
          fallbackRecipient,
          hasConfiguredMailboxAddr,
        });

      const isValidCustomEmail =
        hasCustomRecipient &&
        isValidPersistedTestRecipient(explicitInput) &&
        explicitInput.length > 0;
      if (isValidCustomEmail) {
        setDraft((prev) =>
          prev.testRecipient === explicitInput ? prev : { ...prev, testRecipient: explicitInput },
        );
      }

      const payload = toDaemonOvernightPatch({
        ...buildOvernightMailSavePayload(draft, effectiveTestRecipient),
        ...(recipientToPass ? { recipient: recipientToPass } : {}),
      });
      const res = await daemon.sendOvernightTestReport(payload);
      if (isValidCustomEmail) {
        const persistedRecipient = res.testRecipient?.trim() || explicitInput;
        lastPersistedTestRecipientRef.current = persistedRecipient;
        setDraft((prev) => ({ ...prev, testRecipient: persistedRecipient }));
        if (testRecipientInputRef.current.trim() === explicitInput) {
          testRecipientDirtyRef.current = false;
        }
      }
      setStatusMsg(`${res.message}（Message-ID: ${res.messageId}）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "发送测试早报失败。");
    }
    setSendingReport(false);
  };

  const handleStartGmailOAuth = async () => {
    setStartingOAuth(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await daemon.startOvernightGmailOAuth({
        ...(draft.gmailClientId.trim() ? { clientId: draft.gmailClientId.trim() } : {}),
        ...(draft.gmailClientSecretInput.trim()
          ? { clientSecret: draft.gmailClientSecretInput.trim() }
          : {}),
        ...(draft.gmailRedirectUri.trim() ? { redirectUri: draft.gmailRedirectUri.trim() } : {}),
      });
      setOauthPendingUrl(res.authUrl);
      setDraft((prev) => ({
        ...prev,
        gmailRedirectUri: res.redirectUri,
        gmailClientSecretInput: "",
        hasGmailClientSecret: true,
      }));
      onOpenExternalUrl(res.authUrl);
      setStatusMsg(
        "已在系统浏览器打开 Google OAuth2 授权页面，完成同意后点击「刷新状态」即可同步绑定邮箱。",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "启动 Gmail OAuth2 授权失败。");
    }
    setStartingOAuth(false);
  };

  const handleDisconnectGmail = async () => {
    setDisconnectingGmail(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await daemon.disconnectOvernightGmail();
      applySnapshot(updated, false);
      setOauthPendingUrl(null);
      setOauthTutorialOpen(true);
      setStatusMsg("已解除 Gmail OAuth2 绑定并清除本地密封的 Refresh Token。");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "解除 Gmail 绑定失败。");
    }
    setDisconnectingGmail(false);
  };

  const handleSaveStrategy = async () => {
    if (agyCompliance.blocked) {
      setErrorMsg(agyCompliance.warningMessage);
      return;
    }
    if (agyCompliance.hasWildcardSenders && agyCompliance.senderWhitelistWarning) {
      setErrorMsg(agyCompliance.senderWhitelistWarning);
      return;
    }
    setSavingStrategy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const payload = buildOvernightStrategySavePayload(draft);
      const updated = await daemon.updateOvernightConfig(payload);
      applySnapshot(updated, false);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("prismux:overnight-config-updated"));
      }
      setStatusMsg(
        updated.config.enabled
          ? "夜间工场执行策略已保存并启动后台轮询调度。"
          : "夜间工场执行策略已保存（当前保持关闭待命状态）。",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存执行策略失败。");
    }
    setSavingStrategy(false);
  };

  const handleToggleMasterEnabled = async (nextEnabled: boolean) => {
    setDraft((prev) => ({ ...prev, enabled: nextEnabled }));
    if (nextEnabled) {
      setStrategyExpanded(true);
    }
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await daemon.updateOvernightConfig({ enabled: nextEnabled });
      applySnapshot(updated, false);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("prismux:overnight-config-updated"));
      }
      setStatusMsg(
        nextEnabled
          ? "已独立开启夜间全自动工场（将在允许时段执行定时任务与 #factory 邮件任务）。"
          : "已关闭夜间全自动工场（邮箱通道保持独立状态不变）。",
      );
    } catch (err) {
      setDraft((prev) => ({ ...prev, enabled: !nextEnabled }));
      setErrorMsg(err instanceof Error ? err.message : "切换夜间工场启用状态失败。");
    }
  };

  const handleToggleEmailEnabled = async (nextEnabled: boolean) => {
    setDraft((prev) => ({ ...prev, emailEnabled: nextEnabled }));
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      // Strictly decoupled: ONLY updates `emailEnabled` without touching Nightly Factory (`enabled`).
      const updated = await daemon.updateOvernightConfig({ emailEnabled: nextEnabled });
      applySnapshot(updated, false);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("prismux:overnight-config-updated"));
      }
      setStatusMsg(
        nextEnabled
          ? "已独立开启邮箱通道与 24h 后台收信轮询（无需开启夜间工场）。"
          : "已暂停邮箱通道后台收信轮询（夜间工场状态不受影响）。",
      );
    } catch (err) {
      setDraft((prev) => ({ ...prev, emailEnabled: !nextEnabled }));
      setErrorMsg(err instanceof Error ? err.message : "切换邮箱通道状态失败。");
    }
  };

  const handleSaveEmailPolicy = async () => {
    setSavingEmailPolicy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const payload = buildOvernightEmailPolicySavePayload(draft);
      const updated = await daemon.updateOvernightConfig(payload);
      applySnapshot(updated, false);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("prismux:overnight-config-updated"));
      }
      setStatusMsg(
        updated.config.emailEnabled
          ? "邮箱入站路由与发件人白名单已保存并立即生效（独立运行，无需开启夜间工场）。"
          : "邮箱入站路由与发件人白名单已保存（邮箱通道当前待命）。",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存邮箱路由策略失败。");
    }
    setSavingEmailPolicy(false);
  };

  const handlePollNow = async () => {
    setPollingNow(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res =
        workspaceViewMode === "email" && daemon.pollEmailChannelNow
          ? await daemon.pollEmailChannelNow()
          : await daemon.pollOvernightNow();
      setLastPollAt(res.polledAt);
      setLastPollError(null);
      const [runsResp, inboxResp] = await Promise.all([
        daemon.fetchOvernightRuns(30),
        daemon.fetchEmailInbox
          ? daemon.fetchEmailInbox(30).catch(() => ({ ok: true as const, records: [] }))
          : Promise.resolve({ ok: true as const, records: [] as DaemonEmailInboxRecordDto[] }),
      ]);
      setRuns(runsResp.runs);
      setEmailInbox(inboxResp.records);
      setStatusMsg(res.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "立即拉取邮件失败。";
      setLastPollError(msg);
      setErrorMsg(msg);
    }
    setPollingNow(false);
  };

  const handleDeleteEmailInboxRecord = async (recordId: string) => {
    if (!daemon.deleteEmailInboxRecord) return;
    setBusyInboxId(recordId);
    setErrorMsg(null);
    try {
      await daemon.deleteEmailInboxRecord(recordId);
      setEmailInbox((prev) => prev.filter((item) => item.id !== recordId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "删除收件记录失败。");
    }
    setBusyInboxId(null);
  };

  const effectiveTaskProvider =
    taskProviderOverride === "__default__" ? draft.agentProvider : taskProviderOverride;
  const taskAgyCompliance = evaluateOvernightAgyCompliance({
    agentProvider: effectiveTaskProvider,
    agentModel: draft.agentModel,
    chiefProvider,
    allowedSenders: parsedAllowedSenders,
    waiver,
  });

  const handleRunNow = async () => {
    if (!daemon.runOvernightNow) {
      setErrorMsg("当前 Daemon 版本不支持手动立即执行夜间任务。");
      return;
    }
    const workspaceDir = taskWorkspaceDir.trim() || draft.targetWorkspaceDir.trim();
    const prompt = taskPrompt.trim();
    if (!workspaceDir) {
      setErrorMsg("请先选择或填写目标本地 Git 工作区路径。");
      return;
    }
    if (!prompt) {
      setErrorMsg("请填写任务目标 / Prompt 后再执行。");
      return;
    }
    if (taskAgyCompliance.blocked) {
      setErrorMsg(taskAgyCompliance.warningMessage);
      return;
    }
    setRunningNow(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await daemon.runOvernightNow({
        title: taskTitle.trim() || prompt.slice(0, 48),
        prompt,
        workspaceDir,
        provider: effectiveTaskProvider,
        ...(draft.agentModel.trim() ? { model: draft.agentModel.trim() } : {}),
        ...(taskVerifyCommand.trim() ? { verifyCommand: taskVerifyCommand.trim() } : {}),
        sendEmailReport: taskSendReport,
        allowNoFileChanges: taskAllowNoFileChanges,
      });
      setRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      setExpandedRunLogs((prev) => ({ ...prev, [res.run.id]: true }));
      setStatusMsg(res.message || "任务已提交至隔离 Worktree 后台执行，可实时查看阶段与日志。");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "立即执行夜间任务失败。");
    }
    setRunningNow(false);
  };

  const handleCreateTask = async () => {
    if (!daemon.createOvernightTask) {
      setErrorMsg("当前 Daemon 版本不支持夜间任务队列管理。");
      return;
    }
    const workspaceDir = taskWorkspaceDir.trim() || draft.targetWorkspaceDir.trim();
    const prompt = taskPrompt.trim();
    if (!workspaceDir) {
      setErrorMsg("请先选择或填写目标本地 Git 工作区路径。");
      return;
    }
    if (!prompt) {
      setErrorMsg("请填写任务目标 / Prompt 后再加入队列。");
      return;
    }
    if (taskAgyCompliance.blocked) {
      setErrorMsg(taskAgyCompliance.warningMessage);
      return;
    }
    setCreatingTask(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await daemon.createOvernightTask({
        title: taskTitle.trim() || prompt.slice(0, 48),
        prompt,
        workspaceDir,
        provider: effectiveTaskProvider,
        ...(draft.agentModel.trim() ? { model: draft.agentModel.trim() } : {}),
        ...(taskVerifyCommand.trim() ? { verifyCommand: taskVerifyCommand.trim() } : {}),
        sendEmailReport: taskSendReport,
        allowNoFileChanges: taskAllowNoFileChanges,
        triggerMode: "manual",
      });
      setTasks((prev) => [res.task, ...prev.filter((t) => t.id !== res.task.id)]);
      setTaskTitle("");
      setTaskPrompt("");
      setStatusMsg(`已将任务「${res.task.title}」加入夜间工场队列，可随时一键运行或交由定时调度。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "创建夜间任务失败。");
    }
    setCreatingTask(false);
  };

  const handleRunSavedTask = async (task: DaemonOvernightTaskDto) => {
    if (!daemon.runOvernightTask) return;
    setBusyTaskId(task.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await daemon.runOvernightTask(task.id);
      setRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      setExpandedRunLogs((prev) => ({ ...prev, [res.run.id]: true }));
      setStatusMsg(res.message || `已启动队列任务「${task.title}」。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `启动任务「${task.title}」失败。`);
    }
    setBusyTaskId(null);
  };

  const handleDeleteSavedTask = async (task: DaemonOvernightTaskDto) => {
    if (!daemon.deleteOvernightTask) return;
    setBusyTaskId(task.id);
    setErrorMsg(null);
    try {
      await daemon.deleteOvernightTask(task.id);
      setTasks((prev) => prev.filter((item) => item.id !== task.id));
      setStatusMsg(`已删除队列任务「${task.title}」。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `删除任务「${task.title}」失败。`);
    }
    setBusyTaskId(null);
  };

  const handleCancelRun = async (runId: string) => {
    if (!daemon.cancelOvernightRun) return;
    setBusyRunId(runId);
    setErrorMsg(null);
    try {
      const res = await daemon.cancelOvernightRun(runId);
      setRuns((prev) => prev.map((r) => (r.id === runId ? res.run : r)));
      setStatusMsg(res.message || "已发送取消信号。");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "取消任务运行失败。");
    }
    setBusyRunId(null);
  };

  const handleRetryRun = async (runId: string) => {
    if (!daemon.retryOvernightRun) return;
    setBusyRunId(runId);
    setErrorMsg(null);
    try {
      const res = await daemon.retryOvernightRun(runId);
      setRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      setExpandedRunLogs((prev) => ({ ...prev, [res.run.id]: true }));
      setStatusMsg(res.message || "已重新提交执行。");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "重新运行任务失败。");
    }
    setBusyRunId(null);
  };

  const handleDeleteRun = async (runId: string) => {
    if (!daemon.deleteOvernightRun) return;
    setBusyRunId(runId);
    setErrorMsg(null);
    try {
      await daemon.deleteOvernightRun(runId);
      setRuns((prev) => prev.filter((r) => r.id !== runId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "删除运行记录失败。");
    }
    setBusyRunId(null);
  };

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- window Escape key listener closes standalone work panel when no input/dialog owns focus
  useEffect(() => {
    if (!standalone) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (isOvernightFactoryEscapeTarget(event.target)) return;
      event.preventDefault();
      void navigateToMainApp();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [navigateToMainApp, standalone]);

  const mailConfigured = isMailChannelConfigured(draft);
  const agentMailAutoCollapsed = shouldAutoCollapseAgentMailSetup({
    draft,
    userExpandedSetup,
  });
  const mailViewMode = resolveMailSectionViewMode({
    draft,
    mailExpanded,
    userExpandedSetup,
  });
  const handleToggleMailSection = () => {
    const next = toggleMailSectionState({
      draft,
      mailExpanded,
      userExpandedSetup,
    });
    setMailExpanded(next.mailExpanded);
    setUserExpandedSetup(next.userExpandedSetup);
  };
  const connectionChecklist = buildOvernightConnectionChecklist(draft, testResult);
  const fallbackTestRecipient = resolveFallbackTestRecipient(draft);
  const isAgentMailSelected =
    draft.mode === "imap" &&
    (draft.preset === "agent_mail" || draft.emailProvider === "agent_mail");
  const activeAgentMailEmail = (draft.agentMailAuthorizedEmail || draft.agentMailAddress).trim();
  const activeNeteaseSpec = NETEASE_DOMAIN_PRESETS[draft.neteaseDomain];
  const parsedWhitelistCount = parseAllowedSendersInput(draft.allowedSendersText).length;
  const activePresetSpec =
    OVERNIGHT_MAIL_PRESETS.find((item) => item.id === draft.preset) ?? OVERNIGHT_MAIL_PRESETS[0]!;

  const defaultRedirectUri = resolveGmailOAuthRedirectUri({ daemonBaseUrl });
  const effectiveRedirectUri = resolveGmailOAuthRedirectUri({
    draftRedirectUri: draft.gmailRedirectUri,
    daemonBaseUrl,
  });
  const oauthReadiness = evaluateGmailOAuthReadiness(draft);
  const currentTutorialStepSpec =
    GMAIL_OAUTH_TUTORIAL_STEPS.find((item) => item.step === activeTutorialStep) ??
    GMAIL_OAUTH_TUTORIAL_STEPS[0]!;
  const completedStepCount = completedTutorialSteps.length;
  const isCurrentStepCompleted = completedTutorialSteps.includes(activeTutorialStep);

  const trimmedAgentModel = draft.agentModel.trim();
  const activeModelOption = modelOptions.find((m) => m.slug === trimmedAgentModel);
  const selectedModelSelectValue =
    trimmedAgentModel.length > 0 ? trimmedAgentModel : OVERNIGHT_DEFAULT_MODEL_SENTINEL;

  const workspaceModeSwitcher = (
    <div
      data-testid="overnight-workspace-mode-switcher"
      className="inline-flex items-center rounded-xl border border-border/70 bg-background/55 p-0.5 backdrop-blur-md"
      role="tablist"
      aria-label="切换邮箱管理与夜间工场面板"
    >
      <button
        type="button"
        role="tab"
        aria-selected={workspaceViewMode === "email"}
        data-testid="workspace-tab-email"
        onClick={() => handleSelectWorkspaceViewMode("email")}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-[background-color,color,box-shadow] duration-150",
          workspaceViewMode === "email"
            ? "bg-primary/16 text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] ring-1 ring-primary/35"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <MailIcon className="size-3.5 text-info" aria-hidden="true" />
        <span>邮箱管理</span>
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-full",
            draft.emailEnabled ? "bg-emerald-400" : "bg-muted-foreground/35",
          )}
        />
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={workspaceViewMode === "factory"}
        data-testid="workspace-tab-factory"
        onClick={() => handleSelectWorkspaceViewMode("factory")}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-[background-color,color,box-shadow] duration-150",
          workspaceViewMode === "factory"
            ? "bg-primary/16 text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] ring-1 ring-primary/35"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <MoonStarIcon className="size-3.5 text-primary" aria-hidden="true" />
        <span>夜间工场</span>
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-full",
            draft.enabled ? "bg-primary" : "bg-muted-foreground/35",
          )}
        />
      </button>
    </div>
  );

  const alertBanners = (
    <>
      {!chiefEnabled ? (
        <div
          role="status"
          data-testid="overnight-chief-disabled-banner"
          data-pmx-work-panel-card="1"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/45 bg-destructive/10 px-4 py-2.5 text-xs text-destructive"
        >
          <span className="inline-flex min-w-0 items-center gap-2 font-medium">
            <BanIcon className="size-4 shrink-0" />
            <span>
              {workspaceViewMode === "email"
                ? "主秘书已关闭 · 邮件智能受理与自动派发已禁用（但下方邮箱配置与普通对话中的独立邮箱 MCP `prismux_email_check` / `prismux_email_send` 仍可正常使用）。"
                : "主秘书已关闭 · 夜间工场定时调度与自动立项已禁用；如需使用请先在「主秘书与人设」中重新启用主秘书。"}
            </span>
          </span>
          <Button
            type="button"
            size="xs"
            variant="destructive-outline"
            onClick={() => void navigate({ to: "/settings/memory" })}
          >
            前往主秘书设置
          </Button>
        </div>
      ) : null}
      {errorMsg ? (
        <div
          role="alert"
          data-pmx-work-panel-card="1"
          className="flex items-center gap-2 rounded-xl border border-destructive/45 bg-destructive/12 px-3.5 py-2.5 text-xs text-destructive"
        >
          <AlertTriangleIcon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-all">{errorMsg}</span>
        </div>
      ) : null}

      {statusMsg ? (
        <div
          role="status"
          aria-live="polite"
          data-pmx-work-panel-card="1"
          className="flex items-center gap-2 rounded-xl border border-success/35 bg-success/10 px-3.5 py-2.5 text-xs text-foreground"
        >
          <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />
          <span className="min-w-0 flex-1">{statusMsg}</span>
        </div>
      ) : null}
    </>
  );

  const factoryRuns = useMemo(
    () => runs.filter((item) => !item.jobId.startsWith("chief-mail-")),
    [runs],
  );
  const queuedScheduledTasksCount = useMemo(
    () => tasks.filter((t) => t.enabled && t.triggerMode === "scheduled").length,
    [tasks],
  );

  const kpiStrip = (
    <div
      data-testid="overnight-kpi-strip"
      data-pmx-work-panel-card="1"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-border/60 bg-foreground/[0.025] px-3.5 py-2.5 dark:bg-white/[0.03]"
    >
      {/* Left: Single Master Switch + Compact Live Status */}
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground">
          <Switch
            aria-label="启用夜间全自动工场调度"
            data-testid="overnight-enabled-switch"
            checked={draft.enabled}
            onCheckedChange={(checked) => void handleToggleMasterEnabled(checked)}
          />
          <span>自动调度</span>
        </label>
        <Badge
          variant={draft.enabled ? "success" : "secondary"}
          className="text-[10.5px]"
          data-testid="overnight-master-status-badge"
        >
          {draft.enabled ? "值守中" : "已关闭"}
        </Badge>
        {circuitBreakerStatus?.tripped || circuitBreakerStatus?.state.pausedUntil ? (
          <Badge variant="error" className="text-[10.5px]">
            熔断暂停
          </Badge>
        ) : null}

        <span aria-hidden="true" className="hidden h-3.5 w-px bg-border/65 sm:inline-block" />

        {/* Slim inline metrics instead of 3 heavy cards */}
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span>
            {draft.windowMode === "always" ? "全天" : `${draft.windowStart}–${draft.windowEnd}`}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-medium text-foreground/90">
            {activeProviderOption?.label ?? draft.agentProvider}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            队列{" "}
            {queuedScheduledTasksCount > 0 ? `${queuedScheduledTasksCount}` : `${tasks.length}`}
          </span>
        </div>
      </div>

      {/* Right: Quick Email Settings link + Strategy Toggle */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="factory-goto-email-btn"
          onClick={() => handleSelectWorkspaceViewMode("email")}
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-border/60 bg-background/55 px-2.5 text-2xs font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground"
        >
          <span
            aria-hidden="true"
            data-testid="overnight-kpi-mail-badge"
            className={cn(
              "size-1.5 rounded-full",
              draft.emailEnabled
                ? "bg-emerald-400"
                : mailConfigured
                  ? "bg-amber-400"
                  : "bg-muted-foreground/40",
            )}
          />
          <span>邮箱通道</span>
        </button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-pmx-work-panel-control="1"
          onClick={() => setStrategyExpanded((prev) => !prev)}
        >
          {strategyExpanded ? "收起策略" : "策略设置"}
        </Button>
      </div>
    </div>
  );

  const emailInboundRecords: readonly DaemonEmailInboxRecordDto[] = useMemo(() => {
    if (emailInbox.length > 0) return emailInbox;
    return runs
      .filter((item) => item.source === "email")
      .map((item) => ({
        id: item.id,
        messageId: item.messageId,
        threadId: item.threadId,
        serverProjectId: item.serverProjectId ?? null,
        serverThreadId: item.serverThreadId ?? null,
        subject: item.subject,
        sender: item.sender,
        status:
          item.status === "blocked_whitelist"
            ? "blocked_whitelist"
            : item.status === "completed"
              ? "completed"
              : item.status === "running" || item.status === "queued"
                ? "running"
                : "failed",
        prompt: item.prompt ?? "",
        summary: item.oracleSummary ?? "",
        deepLink: item.deepLink,
        replied: item.reportSent,
        recipient: item.reportRecipient ?? item.sender,
        createdAt: item.createdAt,
        completedAt: item.completedAt,
        errorMessage: item.errorMessage,
      }));
  }, [emailInbox, runs]);
  const emailDisplayAddress =
    draft.mode === "gmail-oauth2"
      ? draft.gmailBoundEmail || "Gmail OAuth2"
      : isAgentMailSelected
        ? activeAgentMailEmail || "Agent 邮箱 · agently-cli"
        : draft.email.trim() || `${activePresetSpec.label} · 未填写地址`;

  const emailKpiStrip = (
    <div
      data-testid="email-kpi-strip"
      className="rounded-xl border border-border/60 bg-foreground/[0.025] p-3.5 dark:bg-white/[0.03]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <MailCheckIcon className="size-4 text-primary" aria-hidden="true" />
            <span className="text-xs font-semibold text-foreground">邮箱通道与独立收信</span>
            <Badge variant={draft.emailEnabled ? "success" : "secondary"} className="text-[10.5px]">
              {draft.emailEnabled ? "24h 独立收信中" : "已关闭"}
            </Badge>
            <Badge variant="outline" className="gap-1 text-[10.5px]">
              <LockIcon className="size-3" />
              凭据 0600 加密
            </Badge>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            白名单发件人来信统一由主秘书受理并回邮，识别到夜间批处理意图时自动转派至夜间工场队列；此开关独立于夜间工场，互不绑定。
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1 text-xs font-medium text-foreground">
            <span>启用收信</span>
            <Switch
              aria-label="独立启用邮箱通道与后台收信轮询"
              data-testid="email-enabled-switch"
              checked={draft.emailEnabled}
              onCheckedChange={(checked) => void handleToggleEmailEnabled(checked)}
            />
          </label>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="email-poll-now-btn"
            disabled={pollingNow || !daemonReady}
            aria-busy={pollingNow}
            onClick={() => void handlePollNow()}
          >
            <RefreshCwIcon className={cn("size-3.5", pollingNow && "animate-spin")} />
            立即拉取
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={detectingEnv}
            aria-busy={detectingEnv}
            onClick={() => void loadAll(false, true)}
          >
            <SearchCheckIcon className={cn("size-3.5", detectingEnv && "animate-pulse")} />
            检测环境
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={loading}
            aria-busy={loading}
            onClick={() => void loadAll(false)}
          >
            <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
            刷新
          </Button>
        </div>
      </div>

      <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
        <div className="rounded-lg border border-border/50 bg-background/50 px-3 py-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-muted-foreground">当前收发邮箱</span>
            <Badge variant={mailConfigured ? "success" : "secondary"} className="text-[10px]">
              {mailConfigured ? "通道就绪" : "待配置"}
            </Badge>
          </div>
          <div className="mt-1 truncate font-mono text-xs font-semibold text-foreground">
            {emailDisplayAddress}
          </div>
          <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
            {draft.mode === "gmail-oauth2"
              ? "Gmail OAuth2"
              : isAgentMailSelected
                ? "Tencent Agent Mail"
                : `${activePresetSpec.label} · IMAP/SMTP`}
          </div>
        </div>

        <div className="rounded-lg border border-border/50 bg-background/50 px-3 py-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-muted-foreground">发件人白名单</span>
            <Badge
              variant={parsedWhitelistCount > 0 ? "success" : "warning"}
              className="text-[10px]"
            >
              {parsedWhitelistCount > 0 ? `${parsedWhitelistCount} 位` : "未配置"}
            </Badge>
          </div>
          <div className="mt-1 truncate text-xs font-semibold text-foreground">
            {parsedWhitelistCount > 0 ? "精确个人邮箱白名单已生效" : "默认拦截所有外部发件人"}
          </div>
          <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
            非白名单发件人将被物理拦截，零误触发风险
          </div>
        </div>

        <div className="rounded-lg border border-border/50 bg-background/50 px-3 py-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-muted-foreground">后台轮询与防重</span>
            <span className="font-mono text-[10.5px] font-medium tabular-nums text-foreground">
              每 {draft.pollIntervalMinutes || "5"} 分钟
            </span>
          </div>
          <div className="mt-1 truncate text-xs font-semibold tabular-nums text-foreground">
            上次拉取：{formatOvernightTimestamp(lastPollAt)}
          </div>
          <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
            永久防重账本 + 水位线保护，历史旧信不复活
          </div>
        </div>
      </div>
    </div>
  );

  const emailRoutingAnchorProps = getAnchorHighlightProps(highlightedAnchor, "email-routing");
  const emailRoutingSection = (
    <div
      {...emailRoutingAnchorProps}
      data-testid="overnight-anchor-email-routing"
      className="h-full rounded-xl transition-[border-color,box-shadow] duration-200"
    >
      <OvernightSectionCard
        standalone={standalone}
        embeddedInSettingsCard={!standalone && workspaceViewMode === "email"}
        id="email-routing-policy"
        title="入站受理与发件人白名单"
        icon={<ShieldCheckIcon className="size-4 text-primary" />}
        className="flex h-full flex-col"
        headerAction={
          <Button
            type="button"
            size="xs"
            variant="default"
            data-testid="email-save-policy-btn"
            disabled={savingEmailPolicy || !daemonReady}
            aria-busy={savingEmailPolicy}
            onClick={() => void handleSaveEmailPolicy()}
          >
            <SaveIcon className="size-3.5" />
            {savingEmailPolicy ? "保存中..." : "保存策略"}
          </Button>
        }
      >
        <div data-testid="email-routing-section" className="space-y-4 p-4">
          <p className="text-xs leading-relaxed text-muted-foreground">
            此处的邮箱受理策略与发件人白名单完全独立于「夜间工场」：你可以只开邮箱通道让主秘书全天候收发你的私人邮件，而保持夜间代码工场关闭。
          </p>

          <div className="grid gap-3 md:grid-cols-2">
            <div
              data-pmx-work-panel-card="1"
              className="flex flex-col justify-between gap-1 rounded-xl border border-border/65 bg-background/55 px-3 py-2.5"
            >
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <MailCheckIcon className="size-3.5 text-primary" />
                <span>主秘书统一受理与意图分流</span>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                白名单发件人的普通邮件直入主秘书对话并直接处理回邮；识别到「今晚/夜间/睡后/#factory」等夜间批处理意图时，自动存入夜间工场队列定时执行，避免重复处理。
              </p>
            </div>

            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-foreground">
                后台收信轮询间隔（分钟）
              </span>
              <Input
                size="sm"
                type="number"
                min={1}
                max={1440}
                data-testid="email-poll-interval-input"
                data-pmx-work-panel-control="1"
                value={draft.pollIntervalMinutes}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, pollIntervalMinutes: e.target.value }))
                }
              />
              <p className="text-[11px] text-muted-foreground">
                建议 3–10 分钟；开启邮箱通道后全天候独立轮询，不受夜间工场时间窗口限制。
              </p>
            </label>
          </div>

          <label className="block space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <ShieldAlertIcon className="size-3.5 text-warning" />
                精确发件人白名单（一行一个个人邮箱地址）
              </span>
              <Badge variant={parsedWhitelistCount > 0 ? "success" : "warning"} size="sm">
                已配置 {parsedWhitelistCount} 个
              </Badge>
            </div>
            <Textarea
              size="sm"
              rows={4}
              data-testid="email-whitelist-textarea"
              data-pmx-work-panel-control="1"
              value={draft.allowedSendersText}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, allowedSendersText: e.target.value }))
              }
              placeholder={"owner@example.com\nbackup@qq.com"}
            />
            {agyCompliance.senderWhitelistWarning ? (
              <p
                role="alert"
                data-testid="overnight-agy-wildcard-sender-warning"
                className="text-xs leading-relaxed text-destructive"
              >
                {agyCompliance.senderWhitelistWarning}
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                安全红线：默认留空时拦截所有外部邮件；使用个人版 Antigravity 主秘书时严禁填写
                *@domain 域通配符。
              </p>
            )}
          </label>
        </div>
      </OvernightSectionCard>
    </div>
  );

  const emailInboxSection = (
    <OvernightSectionCard
      standalone={standalone}
      embeddedInSettingsCard={!standalone && workspaceViewMode === "email"}
      id="email-inbox-history"
      title="近期入站邮件受理记录"
      description="删除展示记录不会清空永久防重账本，历史旧邮件不会再次触发。"
      icon={<MailIcon className="size-4 text-primary" />}
      className="flex h-full flex-col"
      headerAction={
        <Badge
          variant={emailInboundRecords.length > 0 ? "info" : "secondary"}
          className="text-[10.5px]"
        >
          {emailInboundRecords.length} 封记录
        </Badge>
      }
    >
      <div data-testid="email-inbox-section" className="space-y-3 p-4">
        {emailInboundRecords.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/70 bg-muted/15 px-4 py-8 text-center text-xs text-muted-foreground">
            <MailIcon className="size-5 opacity-60" aria-hidden="true" />
            <div className="font-medium text-foreground/85">暂无白名单入站邮件记录</div>
            <p className="max-w-xs leading-relaxed">
              完成上方邮箱配置、添加白名单发件人并开启「邮箱通道总开关」后，发给该邮箱的邮件将在此展示受理与回邮状态（与夜间工场执行历史完全隔离）。
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {emailInboundRecords.slice(0, 12).map((record) => {
              const badge = formatOvernightRunStatusBadge(record.status);
              return (
                <div
                  key={record.id}
                  data-pmx-work-panel-card="1"
                  className="space-y-1.5 rounded-xl border border-border/65 bg-background/55 px-3 py-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-foreground">{record.subject}</div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        来自 {record.sender} · {formatOvernightTimestamp(record.createdAt)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {record.routedTaskId ? (
                        <Badge variant="info" size="sm">
                          已转夜间队列
                        </Badge>
                      ) : null}
                      <Badge variant={badge.variant} size="sm">
                        {badge.label}
                      </Badge>
                    </div>
                  </div>
                  {record.summary ? (
                    <p className="line-clamp-2 text-[11.5px] leading-relaxed text-muted-foreground">
                      {record.summary}
                    </p>
                  ) : null}
                  {record.errorMessage ? (
                    <p className="text-[11px] text-destructive">{record.errorMessage}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
                    <span>{record.replied ? "✓ 已自动回邮" : "等待/未回邮"}</span>
                    <div className="flex items-center gap-2">
                      {record.serverThreadId && primaryEnvironmentId ? (
                        <button
                          type="button"
                          onClick={() =>
                            void navigate({
                              to: "/$environmentId/$threadId",
                              params: {
                                environmentId: primaryEnvironmentId,
                                threadId: record.serverThreadId!,
                              },
                            })
                          }
                          className="cursor-pointer font-medium text-primary hover:underline"
                        >
                          查看处理会话 →
                        </button>
                      ) : null}
                      {daemon.deleteEmailInboxRecord ? (
                        <button
                          type="button"
                          disabled={busyInboxId === record.id}
                          onClick={() => void handleDeleteEmailInboxRecord(record.id)}
                          className="cursor-pointer text-muted-foreground hover:text-destructive"
                          aria-label={`删除邮件记录 ${record.subject}`}
                        >
                          <Trash2Icon className="size-3" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </OvernightSectionCard>
  );

  const renderMailTestRow = (options: { readonly includeSaveButton: boolean }) => (
    <div
      data-testid="overnight-mail-test-row"
      className={cn(
        "flex flex-wrap items-center gap-2.5",
        options.includeSaveButton && "border-t border-border/60 pt-3",
      )}
    >
      {options.includeSaveButton ? (
        <Button
          type="button"
          size="sm"
          variant="default"
          data-testid="overnight-save-mail-btn"
          disabled={savingMail}
          aria-busy={savingMail}
          onClick={() => void handleSaveMail()}
        >
          <SaveIcon className="size-3.5" />
          {savingMail ? "保存中..." : "保存邮箱配置"}
        </Button>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-testid="overnight-test-mail-btn"
        data-pmx-work-panel-control="1"
        disabled={testingMail}
        aria-busy={testingMail}
        onClick={() => void handleTestMail()}
      >
        <WifiIcon className="size-3.5" />
        {testingMail ? "测试连接中..." : "测试收发连通性"}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-testid="overnight-send-report-btn"
        data-pmx-work-panel-control="1"
        disabled={sendingReport}
        aria-busy={sendingReport}
        onClick={() => void handleSendTestReport()}
      >
        <SendIcon className="size-3.5" />
        {sendingReport ? "发送中..." : "发送测试早报"}
      </Button>

      <span
        aria-hidden="true"
        className={cn(
          "hidden h-4 w-px shrink-0 bg-border/75",
          options.includeSaveButton ? "lg:inline-block" : "md:inline-block",
        )}
      />

      <div
        data-testid="overnight-test-recipient-group"
        className="flex min-w-60 flex-1 items-center gap-2 sm:max-w-sm"
      >
        <label
          htmlFor="overnight-test-recipient-input"
          className="shrink-0 whitespace-nowrap text-xs font-medium text-muted-foreground"
        >
          测试收件人：
        </label>
        <Input
          id="overnight-test-recipient-input"
          size="sm"
          type="email"
          data-testid="overnight-test-recipient-input"
          data-pmx-work-panel-control="1"
          value={testRecipientInput}
          onChange={(e) => handleTestRecipientChange(e.target.value)}
          onBlur={handleTestRecipientBlur}
          placeholder={fallbackTestRecipient || "留空默认发往当前配置邮箱"}
          className="min-w-0 flex-1"
        />
      </div>
    </div>
  );

  const mailTestResultBlock = testResult ? (
    <div
      data-testid="overnight-mail-test-result"
      data-pmx-work-panel-card="1"
      className={cn(
        "space-y-2 rounded-xl border px-3.5 py-2.5 text-xs",
        testResult.ok
          ? "border-success/35 bg-success/10 text-foreground"
          : "border-destructive/40 bg-destructive/10 text-foreground",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium">
          {testResult.ok ? (
            <CheckCircle2Icon className="size-4 text-success-foreground" />
          ) : (
            <XCircleIcon className="size-4 text-destructive" />
          )}
          <span>{testResult.message}</span>
        </div>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          总耗时 {testResult.durationMs} ms
        </span>
      </div>
      <div className="grid gap-2 text-xs sm:grid-cols-2">
        <div
          data-pmx-work-panel-card="1"
          className={cn(
            "rounded-lg border bg-card/75 px-2.5 py-1.5",
            testResult.inbound.ok ? "border-success/30" : "border-destructive/40",
          )}
        >
          <div className="flex items-center justify-between font-medium">
            <span className="flex items-center gap-1">
              {testResult.inbound.ok ? (
                <CheckCircle2Icon className="size-3.5 text-success-foreground" />
              ) : (
                <XCircleIcon className="size-3.5 text-destructive" />
              )}
              收信通道（Inbound）
            </span>
            <span className="font-mono text-muted-foreground tabular-nums">
              {testResult.inbound.latencyMs} ms
            </span>
          </div>
          <div className="mt-0.5 text-muted-foreground">{testResult.inbound.message}</div>
          {testResult.inbound.hint ? (
            <div
              data-testid="overnight-inbound-hint"
              className="mt-1.5 rounded-md border border-warning/35 bg-warning/10 px-2 py-1 text-2xs leading-relaxed text-foreground"
            >
              修复建议：{testResult.inbound.hint}
            </div>
          ) : null}
        </div>
        <div
          data-pmx-work-panel-card="1"
          className={cn(
            "rounded-lg border bg-card/75 px-2.5 py-1.5",
            testResult.outbound.ok ? "border-success/30" : "border-destructive/40",
          )}
        >
          <div className="flex items-center justify-between font-medium">
            <span className="flex items-center gap-1">
              {testResult.outbound.ok ? (
                <CheckCircle2Icon className="size-3.5 text-success-foreground" />
              ) : (
                <XCircleIcon className="size-3.5 text-destructive" />
              )}
              发信通道（Outbound）
            </span>
            <span className="font-mono text-muted-foreground tabular-nums">
              {testResult.outbound.latencyMs} ms
            </span>
          </div>
          <div className="mt-0.5 text-muted-foreground">{testResult.outbound.message}</div>
          {testResult.outbound.hint ? (
            <div
              data-testid="overnight-outbound-hint"
              className="mt-1.5 rounded-md border border-warning/35 bg-warning/10 px-2 py-1 text-2xs leading-relaxed text-foreground"
            >
              修复建议：{testResult.outbound.hint}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  ) : null;

  const mailBindingSection = (
    <OvernightSectionCard
      standalone={standalone}
      embeddedInSettingsCard={!standalone && workspaceViewMode === "email"}
      id="overnight-mail-binding"
      title="邮箱绑定与收发测试"
      icon={<MailIcon className="size-4 text-primary" />}
      headerAction={
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            data-testid="overnight-mail-section-badge"
            variant={mailConfigured ? "success" : "secondary"}
          >
            {mailConfigured
              ? draft.mode === "gmail-oauth2"
                ? `Gmail 已配置${draft.gmailBoundEmail ? ` · ${draft.gmailBoundEmail}` : ""}`
                : isAgentMailSelected
                  ? `Agent 邮箱已配置${activeAgentMailEmail ? ` · ${activeAgentMailEmail}` : ""}`
                  : `IMAP/SMTP 已配置${draft.email ? ` · ${draft.email}` : ""}`
              : mailViewMode === "expanded_setup"
                ? "待配置邮箱通道"
                : "通道未配置（已折叠）"}
          </Badge>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="overnight-redetect-env-btn"
            data-pmx-work-panel-control="1"
            disabled={detectingEnv}
            aria-busy={detectingEnv}
            onClick={() => void loadAll(false, true)}
          >
            <SearchCheckIcon
              className={cn("size-3.5", detectingEnv && "animate-pulse motion-reduce:animate-none")}
            />
            {detectingEnv ? "检测中..." : "重新检测环境"}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="overnight-mail-toggle-btn"
            data-pmx-work-panel-control="1"
            aria-expanded={mailViewMode === "expanded_setup"}
            onClick={handleToggleMailSection}
          >
            {mailViewMode === "expanded_setup" ? (
              <>
                <ChevronDownIcon className="size-3.5" />
                收起配置
              </>
            ) : agentMailAutoCollapsed ? (
              <>
                <ChevronRightIcon className="size-3.5" />
                展开配置 / 切换邮箱
              </>
            ) : (
              <>
                <ChevronRightIcon className="size-3.5" />
                展开配置
              </>
            )}
          </Button>
        </div>
      }
    >
      <div
        data-testid="overnight-mail-section"
        data-mail-view-mode={mailViewMode}
        className="space-y-3.5 p-4"
      >
        {mailViewMode === "agent_mail_verified_compact" ? (
          <>
            {/* Sleek Verified Agent Mail Summary Bar (original onboarding/presets auto-collapsed) */}
            <div
              data-testid="overnight-agent-mail-verified-summary"
              data-pmx-work-panel-card="1"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border/75 bg-muted/20 px-3.5 py-2.5 text-xs"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <CheckCircle2Icon
                  className="size-4 shrink-0 text-success-foreground"
                  aria-hidden="true"
                />
                <span className="font-medium text-foreground">Agent 邮箱已验证</span>
                <code
                  data-testid="overnight-agent-mail-verified-address"
                  className="rounded-md border border-border/70 bg-card/85 px-2 py-0.5 font-mono text-xs font-semibold text-foreground"
                >
                  {activeAgentMailEmail}
                </code>
                <Badge data-testid="overnight-agent-mail-cli-badge" variant="secondary">
                  {`agently-cli 已安装${draft.agentMailVersion ? ` v${draft.agentMailVersion}` : ""}`}
                </Badge>
                {draft.agentMailDailySendQuota !== null ? (
                  <Badge variant="outline">日发信额度 {draft.agentMailDailySendQuota}</Badge>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="overnight-agent-mail-copy-address-btn"
                  data-pmx-work-panel-control="1"
                  onClick={() =>
                    void handleCopyText(
                      "agent-mail-address",
                      activeAgentMailEmail,
                      "Agent 邮箱地址",
                    )
                  }
                >
                  {copiedKey === "agent-mail-address" ? (
                    <>
                      <CheckIcon className="size-3.5 text-success-foreground" />
                      已复制
                    </>
                  ) : (
                    <>
                      <CopyIcon className="size-3.5" />
                      复制邮箱
                    </>
                  )}
                </Button>
              </div>
            </div>

            {/* Test Pathway ONLY: buttons left + inline recipient input right on SAME ROW */}
            {renderMailTestRow({ includeSaveButton: false })}
            {mailTestResultBlock}
          </>
        ) : mailViewMode === "collapsed_summary" ? (
          <div
            data-pmx-work-panel-card="1"
            className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border/65 bg-muted/20 px-3.5 py-2.5 text-xs text-muted-foreground"
          >
            <div className="flex flex-wrap items-center gap-2">
              <MailIcon className="size-4 shrink-0" style={PMX_ACCENT_ICON_STYLE} />
              <span>
                当前接入方式：
                <strong className="font-medium text-foreground">
                  {draft.mode === "gmail-oauth2"
                    ? "Gmail OAuth2"
                    : isAgentMailSelected
                      ? "Agent 邮箱（agent.qq.com）"
                      : "IMAP / SMTP 通用邮箱"}
                </strong>
                {" · 凭据文件："}
                <code className="rounded bg-muted/75 px-1.5 py-0.5 font-mono text-xs text-foreground">
                  {credentialsFile}
                </code>
              </span>
            </div>
            <Button type="button" size="xs" variant="default" onClick={() => setMailExpanded(true)}>
              配置收发邮箱
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-xs leading-relaxed text-muted-foreground">
              支持通用 IMAP / SMTP（内置谷歌邮箱 Gmail / QQ / Agent 邮箱 / Outlook / 网易 163 & 126
              / 自定义预设）与 Google OAuth2 授权。所有授权码与密钥仅写加密落盘，界面永不回显明文。
            </p>

            {/* 4-Step Visual Connection Status Checklist (expanded setup view) */}
            <div
              data-testid="overnight-connection-checklist"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4"
            >
              {connectionChecklist.map((step, index) => (
                <div
                  key={step.id}
                  data-testid={`overnight-checklist-${step.id}`}
                  data-status={step.status}
                  data-pmx-work-panel-card="1"
                  className={cn(
                    "flex min-w-0 items-start gap-2 rounded-lg border px-2.5 py-2 text-xs",
                    step.status === "passed"
                      ? "border-success/35 bg-success/10 text-foreground"
                      : step.status === "error"
                        ? "border-destructive/45 bg-destructive/10 text-foreground"
                        : step.status === "warning"
                          ? "border-warning/40 bg-warning/10 text-foreground"
                          : "border-border/65 bg-muted/20 text-muted-foreground",
                  )}
                >
                  <span className="mt-0.5 shrink-0">
                    {step.status === "passed" ? (
                      <CheckCircle2Icon
                        className="size-3.5 text-success-foreground"
                        aria-hidden="true"
                      />
                    ) : step.status === "error" ? (
                      <XCircleIcon className="size-3.5 text-destructive" aria-hidden="true" />
                    ) : step.status === "warning" ? (
                      <AlertTriangleIcon className="size-3.5 text-warning" aria-hidden="true" />
                    ) : (
                      <CircleIcon
                        className="size-3.5 text-muted-foreground/70"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="truncate font-semibold text-foreground">
                      {index + 1}. {step.label}
                    </div>
                    <div className="line-clamp-2 text-2xs leading-snug text-muted-foreground">
                      {step.detail}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Mode Switcher: IMAP / SMTP 通用邮箱 FIRST (left), Gmail OAuth2 SECOND (right) */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-medium text-foreground">接入方式</div>
                <div className="truncate text-xs text-muted-foreground">
                  所有密码/授权码/Client Secret 仅写入 {credentialsFile}（0600 加密密封）
                </div>
              </div>
              <ToggleGroup
                variant="segmented"
                aria-label="邮箱接入方式"
                data-testid="overnight-mail-mode-switcher"
                value={[draft.mode]}
                onValueChange={(next) => {
                  const selected = next[0];
                  if (selected === "gmail-oauth2" || selected === "imap") {
                    setDraft((prev) => ({
                      ...prev,
                      mode: selected as DaemonOvernightInboundMode,
                      emailProvider:
                        selected === "gmail-oauth2"
                          ? "gmail_oauth2"
                          : prev.preset === "agent_mail"
                            ? "agent_mail"
                            : "imap_smtp",
                    }));
                  }
                }}
              >
                <Toggle value="imap" data-testid="overnight-mode-imap">
                  IMAP / SMTP 通用邮箱
                </Toggle>
                <Toggle value="gmail-oauth2" data-testid="overnight-mode-gmail">
                  Gmail OAuth2
                </Toggle>
              </ToggleGroup>
            </div>

            {/* Generic IMAP / SMTP & Agent Mail Preset Workbench (Default) */}
            {draft.mode === "imap" ? (
              <div
                data-testid="overnight-imap-form"
                data-pmx-work-panel-card="1"
                className="space-y-3.5 rounded-xl border border-border/75 bg-muted/20 p-3.5"
              >
                {/* Exact 6-Card Mailbox Preset Grid (3x2 Balanced Grid) */}
                <div className="space-y-2">
                  <div className="text-xs font-medium text-foreground">国内 / 国际邮箱一键预设</div>
                  <div
                    data-testid="overnight-mailbox-presets-grid"
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3"
                  >
                    {OVERNIGHT_MAIL_PRESETS.map((preset) => {
                      const active = draft.preset === preset.id;
                      const subtitleText =
                        preset.id === "netease" && active ? activeNeteaseSpec.note : preset.note;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          data-testid={`overnight-preset-${preset.id}`}
                          data-pmx-work-panel-control={active ? undefined : "1"}
                          aria-pressed={active}
                          onClick={() =>
                            setDraft((prev) => applyOvernightMailPreset(prev, preset.id))
                          }
                          className={cn(
                            "cursor-pointer rounded-lg border px-3 py-2 text-left text-xs transition-all motion-reduce:transition-none active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            active
                              ? "border-primary/70 bg-primary/15 font-semibold text-foreground shadow-sm ring-1 ring-primary/30"
                              : "border-border/80 bg-card/80 text-foreground/90 hover:border-primary/45 hover:bg-accent/55 hover:text-foreground",
                          )}
                        >
                          <div className="truncate">{preset.label}</div>
                          <div
                            className={cn(
                              "mt-0.5 truncate text-2xs font-normal",
                              active ? "text-foreground/75" : "text-muted-foreground",
                            )}
                          >
                            {subtitleText}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Self-contained Tencent Agent Mail (agent.qq.com) Setup Card */}
                {isAgentMailSelected ? (
                  <div
                    data-testid="overnight-agent-mail-card"
                    data-pmx-work-panel-card="1"
                    className="space-y-3.5 rounded-xl border border-primary/30 bg-card/75 p-4 text-xs text-foreground"
                  >
                    {/* Top Status Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/60 pb-3">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <BotIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                        <span className="font-semibold text-foreground">
                          Agent 邮箱（agent.qq.com）
                        </span>
                        <Badge
                          data-testid="overnight-agent-mail-cli-badge"
                          variant={draft.agentMailCliInstalled ? "success" : "secondary"}
                        >
                          {draft.agentMailCliInstalled
                            ? `agently-cli 已安装${draft.agentMailVersion ? ` v${draft.agentMailVersion}` : ""}`
                            : "未安装 CLI"}
                        </Badge>
                        <Badge
                          data-testid="overnight-agent-mail-auth-badge"
                          variant={
                            activeAgentMailEmail
                              ? "success"
                              : draft.agentMailAuthInProgress
                                ? "warning"
                                : "outline"
                          }
                        >
                          {activeAgentMailEmail
                            ? "已配置 · 已授权"
                            : draft.agentMailAuthInProgress
                              ? "等待浏览器授权..."
                              : "未授权"}
                        </Badge>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="overnight-agent-mail-portal-btn"
                        data-pmx-work-panel-control="1"
                        onClick={() => handleOpenHttpsUrl(AGENT_MAIL_PORTAL_URL)}
                      >
                        <ExternalLinkIcon className="size-3.5" />
                        打开 agent.qq.com ↗
                      </Button>
                    </div>

                    {/* Authorized Identity Highlight */}
                    {activeAgentMailEmail ? (
                      <div
                        data-testid="overnight-agent-mail-address"
                        className="space-y-1.5 rounded-lg border border-border/75 bg-muted/25 px-3 py-2 text-xs text-foreground"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />
                            <span>已配置 Agent 邮箱：</span>
                            <code className="rounded bg-card/80 px-1.5 py-0.5 font-mono font-semibold text-foreground">
                              {activeAgentMailEmail}
                            </code>
                            {draft.agentMailDailySendQuota !== null ? (
                              <Badge variant="outline">
                                日发信额度 {draft.agentMailDailySendQuota}
                              </Badge>
                            ) : null}
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            data-pmx-work-panel-control="1"
                            onClick={() =>
                              void handleCopyText(
                                "agent-mail-address",
                                activeAgentMailEmail,
                                "Agent 邮箱地址",
                              )
                            }
                          >
                            {copiedKey === "agent-mail-address" ? (
                              <>
                                <CheckIcon className="size-3.5 text-success-foreground" />
                                已复制
                              </>
                            ) : (
                              <>
                                <CopyIcon className="size-3.5" />
                                复制邮箱
                              </>
                            )}
                          </Button>
                        </div>
                        {draft.agentMailCliPath || draft.agentMailScopes.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-6 text-2xs text-muted-foreground">
                            {draft.agentMailCliPath ? (
                              <span className="truncate font-mono">
                                CLI: {draft.agentMailCliPath}
                              </span>
                            ) : null}
                            {draft.agentMailScopes.length > 0 ? (
                              <span>权限：{draft.agentMailScopes.join(", ")}</span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <p className="leading-relaxed text-muted-foreground">
                        腾讯 QQ 邮箱专为 AI Agent 打造的原生邮箱，无需配置 IMAP / SMTP
                        授权码。按下方 3 步完成 CLI 安装与 OAuth 浏览器授权即可直接收发邮件。
                      </p>
                    )}

                    {/* 3-Step Guided Action Bar */}
                    <div className="grid gap-2.5 md:grid-cols-3">
                      {/* Step 1: Install / Update CLI */}
                      <div
                        data-pmx-work-panel-card="1"
                        className="flex flex-col justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 p-3"
                      >
                        <div className="space-y-1">
                          <div className="font-semibold text-foreground">1. 安装 / 更新 CLI</div>
                          <code className="block truncate rounded bg-card/80 px-2 py-1 font-mono text-2xs text-muted-foreground">
                            {AGENT_MAIL_INSTALL_CMD}
                          </code>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="default"
                            data-testid="overnight-agent-mail-install-btn"
                            disabled={installingAgentMail}
                            aria-busy={installingAgentMail}
                            onClick={() => void handleInstallAgentMail()}
                          >
                            <DownloadIcon className="size-3.5" />
                            {installingAgentMail ? "安装中..." : "一键安装 / 更新 CLI"}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            data-testid="overnight-agent-mail-copy-install-btn"
                            data-pmx-work-panel-control="1"
                            onClick={() =>
                              void handleCopyText(
                                "agent-mail-install-cmd",
                                AGENT_MAIL_INSTALL_CMD,
                                "安装命令",
                              )
                            }
                          >
                            {copiedKey === "agent-mail-install-cmd" ? (
                              <CheckIcon className="size-3.5 text-success-foreground" />
                            ) : (
                              <CopyIcon className="size-3.5" />
                            )}
                            复制命令
                          </Button>
                        </div>
                      </div>

                      {/* Step 2: OAuth Login */}
                      <div
                        data-pmx-work-panel-card="1"
                        className="flex flex-col justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 p-3"
                      >
                        <div className="space-y-1">
                          <div className="font-semibold text-foreground">
                            2. 发起 OAuth 浏览器授权
                          </div>
                          <div className="text-2xs leading-relaxed text-muted-foreground">
                            后台启动{" "}
                            <code className="font-mono text-foreground">
                              agently-cli auth login
                            </code>
                            ，浏览器授权完成后自动回填邮箱。
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="default"
                            data-testid="overnight-agent-mail-login-btn"
                            disabled={loggingInAgentMail}
                            aria-busy={loggingInAgentMail}
                            onClick={() => void handleStartAgentMailLogin()}
                          >
                            <KeyRoundIcon className="size-3.5" />
                            {loggingInAgentMail ? "正在获取授权链接..." : "发起 OAuth 浏览器授权"}
                          </Button>
                        </div>
                      </div>

                      {/* Step 3: Verify Identity */}
                      <div
                        data-pmx-work-panel-card="1"
                        className="flex flex-col justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 p-3"
                      >
                        <div className="space-y-1">
                          <div className="font-semibold text-foreground">3. 检测授权身份</div>
                          <div className="text-2xs leading-relaxed text-muted-foreground">
                            运行 <code className="font-mono text-foreground">agently-cli +me</code>{" "}
                            验证已绑定的 @agent.qq.com 邮箱地址。
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            data-testid="overnight-agent-mail-status-btn"
                            data-pmx-work-panel-control="1"
                            disabled={checkingAgentMail}
                            aria-busy={checkingAgentMail}
                            onClick={() => void handleCheckAgentMailStatus()}
                          >
                            <RefreshCwIcon
                              className={cn(
                                "size-3.5",
                                checkingAgentMail && "animate-spin motion-reduce:animate-none",
                              )}
                            />
                            {checkingAgentMail ? "检测中..." : "检测授权身份（agently-cli +me）"}
                          </Button>
                        </div>
                      </div>
                    </div>

                    {/* Verbatim Unmodified Opaque OAuth URL Display */}
                    {draft.agentMailPendingAuthUrl ? (
                      <div
                        data-testid="overnight-agent-mail-oauth-box"
                        className="space-y-2 rounded-lg border border-primary/40 bg-primary/10 p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">
                            请点击或复制以下链接在浏览器中完成授权：
                          </span>
                          {draft.agentMailAuthInProgress ? (
                            <Badge variant="warning">等待浏览器授权，自动刷新中...</Badge>
                          ) : null}
                        </div>
                        <pre
                          data-testid="overnight-agent-mail-oauth-url"
                          className="overflow-x-auto rounded-md border border-border/75 bg-card/90 px-3 py-2 font-mono text-2xs break-all whitespace-pre-wrap text-foreground select-all"
                        >
                          <code>{draft.agentMailPendingAuthUrl}</code>
                        </pre>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="xs"
                            variant="default"
                            data-testid="overnight-agent-mail-open-auth-btn"
                            onClick={() => handleOpenHttpsUrl(draft.agentMailPendingAuthUrl!)}
                          >
                            <ExternalLinkIcon className="size-3.5" />
                            在浏览器打开授权 ↗
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            data-testid="overnight-agent-mail-copy-auth-btn"
                            data-pmx-work-panel-control="1"
                            onClick={() =>
                              void handleCopyText(
                                "agent-mail-oauth-url",
                                draft.agentMailPendingAuthUrl!,
                                "授权链接",
                              )
                            }
                          >
                            {copiedKey === "agent-mail-oauth-url" ? (
                              <>
                                <CheckIcon className="size-3.5 text-success-foreground" />
                                已复制授权链接
                              </>
                            ) : (
                              <>
                                <CopyIcon className="size-3.5" />
                                复制授权链接
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {/* Optional CLI Action Output / Error Feedback */}
                    {agentMailActionDetail ? (
                      <pre className="max-h-32 overflow-auto rounded-lg border border-border/70 bg-muted/40 px-3 py-2 font-mono text-2xs whitespace-pre-wrap text-muted-foreground">
                        {agentMailActionDetail}
                      </pre>
                    ) : null}

                    {/* Compact Collapsible Official Agent Prompt Tip */}
                    <div className="overflow-hidden rounded-lg border border-border/70 bg-muted/20">
                      <button
                        type="button"
                        data-testid="overnight-agent-mail-prompt-toggle"
                        aria-expanded={agentMailPromptOpen}
                        onClick={() => setAgentMailPromptOpen((prev) => !prev)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span className="flex items-center gap-1.5">
                          <TerminalIcon className="size-3.5 text-primary" aria-hidden="true" />
                          <span>让 AI Agent 自动安装并配置（一键复制官方接入提示词）</span>
                        </span>
                        {agentMailPromptOpen ? (
                          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                        ) : (
                          <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                        )}
                      </button>
                      {agentMailPromptOpen ? (
                        <div
                          data-testid="overnight-agent-mail-prompt-body"
                          className="space-y-2 border-t border-border/60 bg-card/75 px-3 py-2.5"
                        >
                          <code className="block rounded-md bg-muted/75 px-2.5 py-1.5 font-mono text-2xs break-all text-foreground select-all">
                            {AGENT_MAIL_OFFICIAL_PROMPT}
                          </code>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              data-testid="overnight-agent-mail-copy-prompt-btn"
                              data-pmx-work-panel-control="1"
                              onClick={() =>
                                void handleCopyText(
                                  "agent-mail-official-prompt",
                                  AGENT_MAIL_OFFICIAL_PROMPT,
                                  "官方 Agent 接入提示词",
                                )
                              }
                            >
                              {copiedKey === "agent-mail-official-prompt" ? (
                                <>
                                  <CheckIcon className="size-3.5 text-success-foreground" />
                                  已复制提示词
                                </>
                              ) : (
                                <>
                                  <CopyIcon className="size-3.5" />
                                  复制官方接入提示词
                                </>
                              )}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              data-pmx-work-panel-control="1"
                              onClick={() => handleOpenHttpsUrl(AGENT_MAIL_DOC_URL)}
                            >
                              <ExternalLinkIcon className="size-3.5" />
                              查看 cli-setup.md ↗
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Contextual NetEase 163.com / 126.com Inline Segmented Switch */}
                    {draft.preset === "netease" ? (
                      <div
                        data-testid="overnight-netease-domain-bar"
                        data-pmx-work-panel-card="1"
                        className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2.5 text-xs text-foreground"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold text-foreground">
                            网易邮箱域名切换（163.com / 126.com）
                          </div>
                          <div className="text-2xs text-muted-foreground">
                            当前服务器：{activeNeteaseSpec.note} · 输入 @126.com 或 @163.com
                            邮箱时也会自动切换主机
                          </div>
                        </div>
                        <ToggleGroup
                          variant="segmented"
                          aria-label="网易邮箱域名"
                          data-testid="overnight-netease-domain-switch"
                          value={[draft.neteaseDomain]}
                          onValueChange={(next) => {
                            const selected = next[0];
                            if (selected === "163.com" || selected === "126.com") {
                              setDraft((prev) =>
                                applyNeteaseDomain(prev, selected as OvernightNeteaseDomain),
                              );
                            }
                          }}
                        >
                          <Toggle value="163.com" data-testid="overnight-netease-domain-163">
                            163.com
                          </Toggle>
                          <Toggle value="126.com" data-testid="overnight-netease-domain-126">
                            126.com
                          </Toggle>
                        </ToggleGroup>
                      </div>
                    ) : null}

                    {/* Contextual Gmail App Password Banner */}
                    {draft.preset === "gmail" ? (
                      <div
                        data-testid="overnight-gmail-imap-hint"
                        data-pmx-work-panel-card="1"
                        className="space-y-2.5 rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-3 text-xs text-foreground"
                      >
                        <div className="flex items-start gap-2">
                          <KeyRoundIcon
                            className="mt-0.5 size-4 shrink-0 text-primary"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 space-y-1">
                            <div className="font-semibold text-foreground">
                              谷歌邮箱 (Gmail) 通用接入指南（无需配置 Google Cloud OAuth）
                            </div>
                            <p className="leading-relaxed text-foreground/90">
                              Gmail 通用邮箱登录需先开启 Google 两步验证，再生成一个 16
                              位「应用专用密码 (App Password)」，直接填入下方 IMAP/SMTP
                              授权码即可完成绑定。
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pl-6">
                          {GMAIL_APP_PASSWORD_LINKS.map((link) => (
                            <Button
                              key={link.id}
                              type="button"
                              size="xs"
                              variant={link.id === "apppasswords" ? "default" : "outline"}
                              data-testid={`overnight-gmail-imap-${link.id}-btn`}
                              data-pmx-work-panel-control={
                                link.id === "apppasswords" ? undefined : "1"
                              }
                              onClick={() => handleOpenHttpsUrl(link.url)}
                            >
                              <ExternalLinkIcon className="size-3.5" />
                              {link.label}
                            </Button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* Email & Write-only Auth Code */}
                    <div className="grid gap-3 md:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-xs font-medium text-foreground">
                          发件 / 收件邮箱地址
                        </span>
                        <Input
                          size="sm"
                          data-pmx-work-panel-control="1"
                          type="email"
                          data-testid="overnight-imap-email-input"
                          value={draft.email}
                          onChange={(e) =>
                            setDraft((prev) => applyOvernightEmailInput(prev, e.target.value))
                          }
                          placeholder={
                            draft.preset === "gmail"
                              ? "you@gmail.com"
                              : draft.preset === "netease"
                                ? "you@163.com / you@126.com"
                                : "you@qq.com / you@163.com / you@126.com / you@gmail.com"
                          }
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                          <span>邮箱授权码 / 密码（仅写加密密封）</span>
                          <Badge
                            data-testid="overnight-imap-secret-badge"
                            variant={draft.hasImapPassword ? "success" : "secondary"}
                          >
                            {draft.hasImapPassword ? "已密封保存" : "未配置"}
                          </Badge>
                        </span>
                        <Input
                          size="sm"
                          data-pmx-work-panel-control="1"
                          type="password"
                          autoComplete="new-password"
                          data-testid="overnight-imap-password-input"
                          value={draft.imapPasswordInput}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, imapPasswordInput: e.target.value }))
                          }
                          placeholder={
                            draft.hasImapPassword
                              ? "已密封保存（留空保留原授权码，输入新值则覆盖）"
                              : draft.preset === "gmail"
                                ? "请输入 16 位 Google 应用专用密码"
                                : "请输入邮箱客户端专用授权码"
                          }
                        />
                      </label>
                    </div>

                    {/* IMAP & SMTP Host / Port / TLS */}
                    <div className="grid gap-3 md:grid-cols-2">
                      <div
                        data-pmx-work-panel-card="1"
                        className="space-y-2 rounded-lg border border-border/70 bg-card/65 p-3"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-foreground">
                            IMAP 收信服务器
                          </span>
                          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                            <span>SSL/TLS</span>
                            <Switch
                              checked={draft.imapSecure}
                              onCheckedChange={(checked) =>
                                setDraft((prev) => ({ ...prev, imapSecure: checked }))
                              }
                            />
                          </label>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <Input
                            size="sm"
                            data-pmx-work-panel-control="1"
                            data-testid="overnight-imap-host-input"
                            value={draft.imapHost}
                            onChange={(e) =>
                              setDraft((prev) => ({ ...prev, imapHost: e.target.value }))
                            }
                            placeholder="imap.qq.com"
                            className="col-span-2"
                          />
                          <Input
                            size="sm"
                            data-pmx-work-panel-control="1"
                            data-testid="overnight-imap-port-input"
                            value={draft.imapPort}
                            onChange={(e) =>
                              setDraft((prev) => ({ ...prev, imapPort: e.target.value }))
                            }
                            placeholder="993"
                          />
                        </div>
                      </div>

                      <div
                        data-pmx-work-panel-card="1"
                        className="space-y-2 rounded-lg border border-border/70 bg-card/65 p-3"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-foreground">
                            SMTP 发信服务器
                          </span>
                          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                            <span>SSL/TLS</span>
                            <Switch
                              checked={draft.smtpSecure}
                              onCheckedChange={(checked) =>
                                setDraft((prev) => ({ ...prev, smtpSecure: checked }))
                              }
                            />
                          </label>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <Input
                            size="sm"
                            data-pmx-work-panel-control="1"
                            data-testid="overnight-smtp-host-input"
                            value={draft.smtpHost}
                            onChange={(e) =>
                              setDraft((prev) => ({ ...prev, smtpHost: e.target.value }))
                            }
                            placeholder="smtp.qq.com"
                            className="col-span-2"
                          />
                          <Input
                            size="sm"
                            data-pmx-work-panel-control="1"
                            data-testid="overnight-smtp-port-input"
                            value={draft.smtpPort}
                            onChange={(e) =>
                              setDraft((prev) => ({ ...prev, smtpPort: e.target.value }))
                            }
                            placeholder="465"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Optional Separate SMTP Password */}
                    <div className="space-y-2">
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                        <Switch
                          checked={draft.useSeparateSmtpPassword}
                          onCheckedChange={(checked) =>
                            setDraft((prev) => ({ ...prev, useSeparateSmtpPassword: checked }))
                          }
                        />
                        <span>使用与 IMAP 不同的独立 SMTP 授权码</span>
                      </label>
                      {draft.useSeparateSmtpPassword ? (
                        <Input
                          size="sm"
                          data-pmx-work-panel-control="1"
                          type="password"
                          autoComplete="new-password"
                          value={draft.smtpPasswordInput}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, smtpPasswordInput: e.target.value }))
                          }
                          placeholder="输入独立 SMTP 授权码（留空默认复用 IMAP 授权码）"
                          className="max-w-md"
                        />
                      ) : null}
                    </div>
                  </>
                )}
              </div>
            ) : (
              /* Gmail OAuth2 Mode */
              <div
                data-testid="overnight-gmail-form"
                data-pmx-work-panel-card="1"
                className="space-y-4 rounded-xl border border-border/75 bg-muted/20 p-3.5"
              >
                {/* Quick-Tip Comparison Banner: Switch to Generic Gmail App Password */}
                <div
                  data-testid="overnight-gmail-oauth-switch-banner"
                  data-pmx-work-panel-card="1"
                  className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2.5 text-xs text-foreground"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="font-semibold text-foreground">
                      个人 Gmail 推荐更简方案：无需创建 Google Cloud OAuth 项目
                    </div>
                    <p className="text-foreground/85">
                      如果你只想快速用 Gmail 收发夜间工场邮件，直接切到通用邮箱预设并填入 16
                      位应用专用密码即可。
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-testid="overnight-switch-to-gmail-imap-btn"
                    data-pmx-work-panel-control="1"
                    onClick={() =>
                      setDraft((prev) =>
                        applyOvernightMailPreset({ ...prev, mode: "imap" }, "gmail"),
                      )
                    }
                    className="shrink-0"
                  >
                    <ArrowRightLeftIcon className="size-3.5" />
                    改用通用邮箱 · 谷歌邮箱 (应用专用密码，1 分钟完成)
                  </Button>
                </div>

                {/* OAuth Status Header */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <MailCheckIcon className="size-4 text-primary" />
                    <span className="text-xs font-semibold text-foreground">
                      Gmail OAuth2 授权状态
                    </span>
                    <Badge variant={draft.gmailConnected ? "success" : "secondary"}>
                      {draft.gmailConnected ? "已在线绑定" : "未绑定"}
                    </Badge>
                    <Badge variant={draft.hasGmailRefreshToken ? "success" : "outline"}>
                      {draft.hasGmailRefreshToken ? "Refresh Token 已密封保存" : "Token 未配置"}
                    </Badge>
                  </div>
                  {draft.gmailConnected ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-pmx-work-panel-control="1"
                      disabled={disconnectingGmail}
                      aria-busy={disconnectingGmail}
                      onClick={() => void handleDisconnectGmail()}
                    >
                      <Unlink2Icon className="size-3.5" />
                      解除绑定
                    </Button>
                  ) : null}
                </div>

                {draft.gmailConnected && draft.gmailBoundEmail ? (
                  <div className="rounded-lg border border-success/35 bg-success/10 px-3 py-2 text-xs text-foreground">
                    已绑定邮箱：
                    <strong className="font-mono font-semibold">{draft.gmailBoundEmail}</strong>
                    {draft.gmailConnectedAt ? (
                      <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                        （绑定于 {formatOvernightTimestamp(draft.gmailConnectedAt)}）
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {/* Direct Quick-Jump Bar: 直达获取 OAuth 凭据 */}
                <div
                  data-testid="overnight-gmail-oauth-quick-links"
                  data-pmx-work-panel-card="1"
                  className="space-y-2 rounded-xl border border-border/70 bg-card/65 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      直达获取 OAuth 凭据（Google Cloud 官方控制台）
                    </span>
                    <span className="text-xs text-muted-foreground">
                      按顺序点开 4 步即可拿到密钥
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {GMAIL_OAUTH_QUICK_LINKS.map((item) => (
                      <Button
                        key={item.id}
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid={`overnight-oauth-quick-${item.id}`}
                        data-pmx-work-panel-control="1"
                        onClick={() => handleOpenHttpsUrl(item.url)}
                        className="justify-between"
                      >
                        <span className="truncate">{item.label}</span>
                        <ExternalLinkIcon className="size-3.5 shrink-0 opacity-75" />
                      </Button>
                    ))}
                  </div>
                </div>

                {/* Interactive Step-by-Step Guided Tutorial */}
                <div
                  data-testid="overnight-gmail-oauth-tutorial"
                  data-pmx-work-panel-card="1"
                  className="overflow-hidden rounded-xl border border-border/75 bg-card/75"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <BookOpenIcon className="size-4 text-primary" aria-hidden="true" />
                      <span className="text-xs font-semibold text-foreground">
                        Google OAuth2 互动获取教程
                      </span>
                      <Badge
                        data-testid="overnight-oauth-tutorial-progress-badge"
                        variant={completedStepCount === 5 ? "success" : "secondary"}
                      >
                        已完成 {completedStepCount} / 5 步
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="overnight-oauth-tutorial-toggle"
                      data-pmx-work-panel-control="1"
                      aria-expanded={oauthTutorialOpen}
                      onClick={() => setOauthTutorialOpen((prev) => !prev)}
                    >
                      {oauthTutorialOpen ? (
                        <>
                          <ChevronDownIcon className="size-3.5" />
                          收起教程
                        </>
                      ) : (
                        <>
                          <ChevronRightIcon className="size-3.5" />
                          展开互动教程
                        </>
                      )}
                    </Button>
                  </div>

                  {oauthTutorialOpen ? (
                    <div data-testid="overnight-oauth-tutorial-body" className="space-y-3 p-3.5">
                      {/* Progress bar */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>点击下方步骤自由跳转，每步完成后可打勾记录进度</span>
                          <span className="font-mono font-medium text-foreground tabular-nums">
                            {Math.round((completedStepCount / 5) * 100)}%
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-label="Google OAuth2 配置教程进度"
                          aria-valuemin={0}
                          aria-valuemax={5}
                          aria-valuenow={completedStepCount}
                          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                        >
                          <div
                            className="h-full rounded-full bg-primary transition-all duration-200 motion-reduce:transition-none"
                            style={{ width: `${(completedStepCount / 5) * 100}%` }}
                          />
                        </div>
                      </div>

                      {/* 5 Clickable Step Pills */}
                      <div
                        role="tablist"
                        aria-label="Google OAuth2 获取步骤"
                        className="grid grid-cols-2 gap-1.5 sm:grid-cols-5"
                      >
                        {GMAIL_OAUTH_TUTORIAL_STEPS.map((item) => {
                          const isActive = activeTutorialStep === item.step;
                          const isDone = completedTutorialSteps.includes(item.step);
                          return (
                            <button
                              key={item.step}
                              type="button"
                              role="tab"
                              aria-selected={isActive}
                              aria-current={isActive ? "step" : undefined}
                              data-testid={`overnight-oauth-step-pill-${item.step}`}
                              data-pmx-work-panel-control={isActive ? undefined : "1"}
                              onClick={() => setActiveTutorialStep(item.step)}
                              className={cn(
                                "flex cursor-pointer items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition-all motion-reduce:transition-none active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                isActive
                                  ? "border-primary/70 bg-primary/15 font-semibold text-foreground shadow-sm ring-1 ring-primary/30"
                                  : isDone
                                    ? "border-success/45 bg-success/12 text-foreground hover:bg-success/20"
                                    : "border-border/75 bg-card/80 text-foreground/90 hover:border-primary/45 hover:bg-accent/55 hover:text-foreground",
                              )}
                            >
                              {isDone ? (
                                <CheckIcon
                                  className={cn(
                                    "size-3 shrink-0",
                                    !isActive && "text-success-foreground",
                                  )}
                                  style={isActive ? PMX_ACCENT_ICON_STYLE : undefined}
                                />
                              ) : null}
                              <span className="truncate">{item.shortLabel}</span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Active Step Panel */}
                      <div
                        data-testid={`overnight-oauth-step-panel-${currentTutorialStepSpec.step}`}
                        data-pmx-work-panel-card="1"
                        className="space-y-3 rounded-xl border border-border/70 bg-muted/25 p-3.5 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="text-sm font-semibold text-foreground">
                            {currentTutorialStepSpec.title}
                          </div>
                          <p className="leading-relaxed text-foreground/90">
                            {currentTutorialStepSpec.description}
                          </p>
                        </div>

                        {currentTutorialStepSpec.pitfall ? (
                          <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-surface px-3 py-2 text-xs text-foreground">
                            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" />
                            <span className="leading-relaxed">
                              {currentTutorialStepSpec.pitfall}
                            </span>
                          </div>
                        ) : null}

                        {/* Step 3 Scopes Copy Box */}
                        {currentTutorialStepSpec.step === 3 ? (
                          <div className="space-y-1.5 rounded-lg border border-border/70 bg-card/80 p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-foreground">
                                所需 Gmail API Scope（一键复制）
                              </span>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                data-testid="overnight-copy-oauth-scopes-btn"
                                data-pmx-work-panel-control="1"
                                onClick={() =>
                                  void handleCopyText(
                                    "oauth-scopes",
                                    GMAIL_OAUTH_SCOPES_TEXT,
                                    "Gmail OAuth Scope",
                                  )
                                }
                              >
                                {copiedKey === "oauth-scopes" ? (
                                  <>
                                    <CheckIcon className="size-3.5 text-success-foreground" />
                                    已复制 Scope
                                  </>
                                ) : (
                                  <>
                                    <CopyIcon className="size-3.5" />
                                    复制 Scope
                                  </>
                                )}
                              </Button>
                            </div>
                            <code className="block break-all rounded-md bg-muted/75 px-2.5 py-1.5 font-mono text-2xs text-foreground">
                              {GMAIL_OAUTH_SCOPES_TEXT}
                            </code>
                          </div>
                        ) : null}

                        {/* Step 4 Dynamic Live Redirect URI Copy Box */}
                        {currentTutorialStepSpec.step === 4 ? (
                          <div className="space-y-1.5 rounded-lg border border-border/70 bg-card/80 p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-foreground">
                                Authorized redirect URI（已获授权的重定向 URI）
                              </span>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                data-testid="overnight-tutorial-copy-redirect-btn"
                                data-pmx-work-panel-control="1"
                                onClick={() =>
                                  void handleCopyText(
                                    "tutorial-redirect",
                                    effectiveRedirectUri,
                                    "回调地址",
                                  )
                                }
                              >
                                {copiedKey === "tutorial-redirect" ? (
                                  <>
                                    <CheckIcon className="size-3.5 text-success-foreground" />
                                    已复制回调地址
                                  </>
                                ) : (
                                  <>
                                    <CopyIcon className="size-3.5" />
                                    复制回调地址
                                  </>
                                )}
                              </Button>
                            </div>
                            <code
                              data-testid="overnight-tutorial-redirect-uri-code"
                              className="block break-all rounded-md bg-muted/75 px-2.5 py-1.5 font-mono text-2xs text-foreground"
                            >
                              {effectiveRedirectUri}
                            </code>
                          </div>
                        ) : null}

                        {/* Step 5 Live Readiness Check & Inline Launch Action */}
                        {currentTutorialStepSpec.step === 5 ? (
                          <div
                            data-testid="overnight-oauth-step5-readiness"
                            className="space-y-2.5 rounded-lg border border-border/70 bg-card/80 p-3"
                          >
                            <div className="font-medium text-foreground">
                              实时表单就绪检测（与下方表单实时同步）
                            </div>
                            <div className="grid gap-2 sm:grid-cols-2">
                              <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">
                                {oauthReadiness.clientIdReady ? (
                                  <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />
                                ) : (
                                  <CircleIcon className="size-4 shrink-0 text-muted-foreground" />
                                )}
                                <span className="text-xs text-foreground">
                                  Client ID：{oauthReadiness.clientIdReady ? "已填写" : "待填写"}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">
                                {oauthReadiness.clientSecretReady ? (
                                  <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />
                                ) : (
                                  <CircleIcon className="size-4 shrink-0 text-muted-foreground" />
                                )}
                                <span className="text-xs text-foreground">
                                  Client Secret：
                                  {oauthReadiness.clientSecretReady
                                    ? draft.gmailClientSecretInput.trim()
                                      ? "已填写待密封"
                                      : "已密封保存"
                                    : "待填写"}
                                </span>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              <Button
                                type="button"
                                size="xs"
                                variant="default"
                                data-testid="overnight-tutorial-start-oauth-btn"
                                disabled={!oauthReadiness.canStartOAuth || startingOAuth}
                                aria-busy={startingOAuth}
                                onClick={() => void handleStartGmailOAuth()}
                              >
                                <ExternalLinkIcon className="size-3.5" />
                                {startingOAuth ? "正在启动授权..." : "保存凭据并启动浏览器授权"}
                              </Button>
                              {!oauthReadiness.canStartOAuth ? (
                                <span className="text-xs text-muted-foreground">
                                  请先在下方表单填入 Client ID 与 Client Secret 后即可一键授权
                                </span>
                              ) : null}
                            </div>
                          </div>
                        ) : null}

                        {/* Action + Step Completion + Prev/Next */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {currentTutorialStepSpec.actionLabel &&
                            currentTutorialStepSpec.actionUrl ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="default"
                                data-testid={`overnight-oauth-step-action-${currentTutorialStepSpec.step}`}
                                onClick={() =>
                                  handleOpenHttpsUrl(currentTutorialStepSpec.actionUrl!)
                                }
                              >
                                <ExternalLinkIcon className="size-3.5" />
                                {currentTutorialStepSpec.actionLabel}
                              </Button>
                            ) : null}

                            <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-border/75 bg-card/80 px-2.5 py-1 text-xs font-medium text-foreground select-none hover:border-primary/45">
                              <Checkbox
                                data-testid={`overnight-oauth-step-complete-${currentTutorialStepSpec.step}`}
                                checked={isCurrentStepCompleted}
                                onCheckedChange={() =>
                                  setCompletedTutorialSteps((prev) =>
                                    toggleTutorialStepCompletion(prev, activeTutorialStep),
                                  )
                                }
                              />
                              <span>标记完成</span>
                            </label>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              data-testid="overnight-oauth-step-prev"
                              data-pmx-work-panel-control="1"
                              disabled={activeTutorialStep <= 1}
                              onClick={() =>
                                setActiveTutorialStep(
                                  (prev) => Math.max(1, prev - 1) as GmailOAuthTutorialStepNumber,
                                )
                              }
                            >
                              <ChevronLeftIcon className="size-3.5" />
                              上一步
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              data-testid="overnight-oauth-step-next"
                              data-pmx-work-panel-control="1"
                              disabled={activeTutorialStep >= 5}
                              onClick={() =>
                                setActiveTutorialStep(
                                  (prev) => Math.min(5, prev + 1) as GmailOAuthTutorialStepNumber,
                                )
                              }
                            >
                              下一步
                              <ChevronRightIcon className="size-3.5" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* OAuth Credentials Form */}
                <div className="grid gap-3 md:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-foreground">OAuth Client ID</span>
                    <Input
                      size="sm"
                      data-pmx-work-panel-control="1"
                      data-testid="overnight-gmail-client-id-input"
                      value={draft.gmailClientId}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, gmailClientId: e.target.value }))
                      }
                      placeholder="xxxx.apps.googleusercontent.com"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                      <span>OAuth Client Secret（仅写密封）</span>
                      <Badge variant={draft.hasGmailClientSecret ? "success" : "secondary"}>
                        {draft.hasGmailClientSecret ? "已密封保存" : "未配置"}
                      </Badge>
                    </span>
                    <Input
                      size="sm"
                      data-pmx-work-panel-control="1"
                      data-testid="overnight-gmail-client-secret-input"
                      type="password"
                      autoComplete="new-password"
                      value={draft.gmailClientSecretInput}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          gmailClientSecretInput: e.target.value,
                        }))
                      }
                      placeholder={
                        draft.hasGmailClientSecret
                          ? "已密封保存（留空保留原密钥，输入新值则覆盖）"
                          : "输入 Google OAuth Client Secret"
                      }
                    />
                  </label>

                  <div className="space-y-1 md:col-span-2">
                    <label
                      htmlFor="overnight-gmail-redirect-uri-input"
                      className="block text-xs font-medium text-foreground"
                    >
                      Redirect URI（本地回调地址，留空自动使用当前 Daemon 地址）
                    </label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="overnight-gmail-redirect-uri-input"
                        size="sm"
                        data-pmx-work-panel-control="1"
                        data-testid="overnight-gmail-redirect-uri-input"
                        value={draft.gmailRedirectUri}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, gmailRedirectUri: e.target.value }))
                        }
                        placeholder={defaultRedirectUri}
                        className="min-w-0 flex-1"
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="overnight-copy-redirect-uri-btn"
                        data-pmx-work-panel-control="1"
                        onClick={() =>
                          void handleCopyText("field-redirect", effectiveRedirectUri, "回调地址")
                        }
                        className="shrink-0"
                      >
                        {copiedKey === "field-redirect" ? (
                          <>
                            <CheckIcon className="size-3.5 text-success-foreground" />
                            已复制
                          </>
                        ) : (
                          <>
                            <CopyIcon className="size-3.5" />
                            复制回调地址
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    data-testid="overnight-gmail-login-btn"
                    disabled={startingOAuth}
                    aria-busy={startingOAuth}
                    onClick={() => void handleStartGmailOAuth()}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    {startingOAuth ? "正在生成授权链接..." : "一键浏览器登录绑定 Gmail"}
                  </Button>
                  {oauthPendingUrl ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-pmx-work-panel-control="1"
                      onClick={() => void loadAll(false)}
                    >
                      <RefreshCwIcon className="size-3.5" />
                      已完成授权，同步状态
                    </Button>
                  ) : null}
                </div>
              </div>
            )}

            {/* Bottom Mail Action Buttons + Inline Right-Side Test Recipient (SAME ROW) */}
            {renderMailTestRow({ includeSaveButton: true })}

            {/* Connectivity Probe Inline Report */}
            {mailTestResultBlock}
          </div>
        )}
      </div>
    </OvernightSectionCard>
  );

  const taskWorkbenchSection = (
    <OvernightSectionCard
      standalone={standalone}
      id="overnight-tasks"
      title="任务队列"
      description="在隔离 Git Worktree 中执行，绝不自动 push。"
      icon={<ListTodoIcon className="size-4 text-primary" />}
      className="flex h-full flex-col"
      headerAction={
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={tasks.length > 0 ? "info" : "secondary"} className="text-[10.5px]">
            {tasks.length} 项
          </Badge>
          {hasActiveRuns ? (
            <Badge variant="warning" className="text-[10.5px]">
              执行中
            </Badge>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="overnight-toggle-composer-btn"
            data-pmx-work-panel-control="1"
            onClick={() => setTaskComposerOpen((prev) => !prev)}
          >
            {taskComposerOpen ? (
              <>
                <ChevronDownIcon className="size-3.5" />
                收起
              </>
            ) : (
              <>
                <PlusIcon className="size-3.5" />
                新建任务
              </>
            )}
          </Button>
        </div>
      }
    >
      <div data-testid="overnight-task-workbench" className="space-y-3 p-3.5">
        {/* Streamlined Task Composer */}
        {taskComposerOpen ? (
          <div
            data-pmx-work-panel-card="1"
            className="space-y-2.5 rounded-lg border border-border/50 bg-background/50 p-3"
          >
            {/* Row 1: Target Workspace + Quick Project Pills */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <FolderGit2Icon className="size-3.5 text-primary" />
                  目标仓库
                </span>
                {workspaceOptions.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {workspaceOptions.slice(0, 4).map((proj) => (
                      <button
                        key={proj.cwd}
                        type="button"
                        data-pmx-work-panel-control="1"
                        onClick={() => setTaskWorkspaceDir(proj.cwd)}
                        className={cn(
                          "cursor-pointer rounded-md border px-2 py-0.5 text-2xs transition-colors",
                          taskWorkspaceDir === proj.cwd
                            ? "border-primary/50 bg-primary/12 font-medium text-foreground"
                            : "border-border/65 bg-card/70 text-muted-foreground hover:border-border hover:text-foreground",
                        )}
                      >
                        {proj.title}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <Input
                size="sm"
                data-pmx-work-panel-control="1"
                data-testid="overnight-task-workspace-input"
                value={taskWorkspaceDir}
                onChange={(e) => setTaskWorkspaceDir(e.target.value)}
                placeholder={draft.targetWorkspaceDir || "例如 D:\\Projects\\Prismux"}
              />
            </div>

            {/* Row 2: Goal Prompt */}
            <label className="block space-y-1">
              <span className="text-xs font-medium text-foreground">任务内容</span>
              <Textarea
                size="sm"
                data-pmx-work-panel-control="1"
                data-testid="overnight-task-prompt-input"
                rows={3}
                value={taskPrompt}
                onChange={(e) => setTaskPrompt(e.target.value)}
                placeholder="描述要完成的编码改动与验收要求..."
              />
            </label>

            {/* Collapsible Advanced Options (Title, Provider override, Verify command, Switches) */}
            <div>
              <button
                type="button"
                data-testid="overnight-task-advanced-toggle"
                onClick={() => setTaskAdvancedOpen((prev) => !prev)}
                className="inline-flex cursor-pointer items-center gap-1 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {taskAdvancedOpen ? (
                  <ChevronDownIcon className="size-3" />
                ) : (
                  <ChevronRightIcon className="size-3" />
                )}
                <span>高级选项（标题 / 代理 / 验收命令）</span>
              </button>

              {taskAdvancedOpen ? (
                <div className="mt-2.5 space-y-2.5 border-t border-border/45 pt-2.5">
                  <div className="grid gap-2.5 md:grid-cols-2">
                    <label className="space-y-1">
                      <span className="text-2xs font-medium text-muted-foreground">任务标题</span>
                      <Input
                        size="sm"
                        data-pmx-work-panel-control="1"
                        data-testid="overnight-task-title-input"
                        value={taskTitle}
                        onChange={(e) => setTaskTitle(e.target.value)}
                        placeholder="留空则按任务内容自动生成"
                      />
                    </label>

                    <div className="space-y-1">
                      <span className="block text-2xs font-medium text-muted-foreground">
                        执行代理
                      </span>
                      <Select
                        modal={false}
                        value={taskProviderOverride}
                        onValueChange={(nextValue) => {
                          if (typeof nextValue === "string") {
                            setTaskProviderOverride(nextValue);
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          data-testid="overnight-task-provider-select"
                          data-pmx-work-panel-control="1"
                          className="w-full"
                        >
                          <SelectValue>
                            <span className="truncate">
                              {taskProviderOverride === "__default__"
                                ? `默认（${activeProviderOption?.label ?? draft.agentProvider}）`
                                : (providerOptions.find((p) => p.id === taskProviderOverride)
                                    ?.label ?? taskProviderOverride)}
                            </span>
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup alignItemWithTrigger={false} className="max-h-72">
                          <SelectItem value="__default__">
                            默认（{activeProviderOption?.label ?? draft.agentProvider}）
                          </SelectItem>
                          {providerOptions.map((prov) => (
                            <SelectItem key={prov.id} value={prov.id}>
                              {prov.isAntigravity ? `${prov.label}（Gemini 免签）` : prov.label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  </div>

                  <div className="grid gap-2.5 md:grid-cols-2">
                    <label className="space-y-1">
                      <span className="text-2xs font-medium text-muted-foreground">验收命令</span>
                      <Input
                        size="sm"
                        data-pmx-work-panel-control="1"
                        data-testid="overnight-task-verify-input"
                        value={taskVerifyCommand}
                        onChange={(e) => setTaskVerifyCommand(e.target.value)}
                        placeholder="例如 pnpm test"
                      />
                    </label>
                    <div className="flex flex-col justify-end gap-1.5 pb-0.5">
                      <label className="flex cursor-pointer items-center gap-2 text-2xs text-foreground">
                        <Switch checked={taskSendReport} onCheckedChange={setTaskSendReport} />
                        <span>完成后发送邮件早报</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-2xs text-muted-foreground">
                        <Switch
                          checked={taskAllowNoFileChanges}
                          onCheckedChange={setTaskAllowNoFileChanges}
                        />
                        <span>允许无代码改动完工</span>
                      </label>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            {taskAgyCompliance.blocked ? (
              <div
                role="alert"
                data-testid="overnight-task-agy-guard"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-foreground"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <ShieldAlertIcon className="size-4 shrink-0 text-destructive" />
                  <span className="truncate">{taskAgyCompliance.warningTitle}</span>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="destructive-outline"
                  onClick={handleOpenWaiverSettings}
                >
                  查看风控策略
                </Button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button
                type="button"
                size="sm"
                variant="default"
                data-testid="overnight-create-task-btn"
                disabled={creatingTask || taskAgyCompliance.blocked || !daemon.createOvernightTask}
                aria-busy={creatingTask}
                onClick={() => void handleCreateTask()}
              >
                <PlusIcon className="size-3.5" />
                {creatingTask ? "保存中..." : "加入队列"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="overnight-run-now-btn"
                data-pmx-work-panel-control="1"
                disabled={runningNow || taskAgyCompliance.blocked || !daemon.runOvernightNow}
                aria-busy={runningNow}
                onClick={() => void handleRunNow()}
              >
                <PlayIcon className="size-3.5" />
                {runningNow ? "正在启动..." : "立即试跑"}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Saved Task Queue */}
        {tasks.length > 0 ? (
          <div data-testid="overnight-task-list" className="space-y-2">
            <div className="text-xs font-semibold text-foreground">
              已入队任务（按顺序在夜间窗口执行）
            </div>
            {tasks.map((task) => {
              const isBusy = busyTaskId === task.id;
              const lastBadge = task.lastRunStatus
                ? formatOvernightRunStatusBadge(task.lastRunStatus)
                : null;
              return (
                <div
                  key={task.id}
                  data-testid="overnight-task-row"
                  data-pmx-work-panel-card="1"
                  className="flex flex-wrap items-start justify-between gap-2.5 rounded-lg border border-border/50 bg-background/50 px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-semibold text-foreground">{task.title}</span>
                      <Badge variant="outline">{task.provider || "默认代理"}</Badge>
                      <Badge variant="secondary">
                        {task.source === "chief_email"
                          ? "主秘书邮件转派"
                          : task.source === "chief_chat"
                            ? "主秘书对话转派"
                            : task.triggerMode === "scheduled"
                              ? "夜间队列"
                              : "手动队列"}
                      </Badge>
                      {task.triggerMode === "scheduled" ? (
                        <Badge variant={task.enabled ? "info" : "outline"}>
                          {task.scheduleKind === "recurring"
                            ? task.enabled
                              ? "周期执行"
                              : "已暂停"
                            : task.enabled
                              ? "单次待执行"
                              : "已执行完"}
                        </Badge>
                      ) : null}
                      {lastBadge ? (
                        <Badge variant={lastBadge.variant}>{lastBadge.label}</Badge>
                      ) : null}
                    </div>
                    <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
                      {task.prompt}
                    </p>
                    <div className="truncate font-mono text-2xs text-muted-foreground">
                      {task.workspaceDir}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="overnight-task-run-btn"
                      data-pmx-work-panel-control="1"
                      disabled={isBusy || !daemon.runOvernightTask}
                      onClick={() => void handleRunSavedTask(task)}
                    >
                      <PlayIcon className="size-3" />
                      立即运行
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="overnight-task-delete-btn"
                      data-pmx-work-panel-control="1"
                      disabled={isBusy || !daemon.deleteOvernightTask}
                      onClick={() => void handleDeleteSavedTask(task)}
                      aria-label={`删除任务 ${task.title}`}
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </OvernightSectionCard>
  );

  const strategySection = (
    <OvernightSectionCard
      standalone={standalone}
      id="overnight-strategy"
      title="执行策略与安全护栏"
      icon={<ShieldCheckIcon className="size-4 text-primary" />}
      headerAction={
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="overnight-strategy-toggle-btn"
          data-pmx-work-panel-control="1"
          aria-expanded={strategyExpanded}
          onClick={() => setStrategyExpanded((prev) => !prev)}
        >
          {strategyExpanded ? (
            <>
              <ChevronDownIcon className="size-3.5" />
              收起策略
            </>
          ) : (
            <>
              <ChevronRightIcon className="size-3.5" />
              展开策略
            </>
          )}
        </Button>
      }
    >
      <div data-testid="overnight-strategy-section" className="space-y-4 p-3.5">
        {!strategyExpanded ? (
          <div
            data-pmx-work-panel-card="1"
            className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border/50 bg-background/50 px-3 py-2 text-xs text-muted-foreground"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="tabular-nums">
                时段：
                <span className="font-medium text-foreground">
                  {draft.windowMode === "always"
                    ? "全天运行"
                    : `${draft.windowStart}–${draft.windowEnd}`}
                </span>
              </span>
              <span>·</span>
              <span>
                执行引擎：
                <span className="font-medium text-foreground">
                  {activeProviderOption?.label ?? draft.agentProvider}
                </span>
              </span>
              <span>·</span>
              <span>
                安全保护：
                <span className="font-medium text-foreground">
                  {draft.localWorktreeOnlyNoPush ? "仅本地分支不 push" : "已放开"}
                </span>
              </span>
              <span>·</span>
              <span className="tabular-nums">
                日上限：
                <span className="font-medium text-foreground">
                  {circuitBreakerStatus
                    ? `${circuitBreakerStatus.state.dailyRuns}/${circuitBreakerStatus.effectiveDailyCapForAgy}`
                    : `${draft.cbDailyTaskCap || "3"} 次`}
                </span>
              </span>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-pmx-work-panel-control="1"
              onClick={() => setStrategyExpanded(true)}
            >
              编辑执行策略
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Execution Window */}
            <div
              data-pmx-work-panel-card="1"
              className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-border/75 bg-muted/20 p-3.5"
            >
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Clock3Icon className="size-3.5 text-primary" />
                  允许执行时段（队列任务将在此时段内自动顺序拉起）
                </div>
                <ToggleGroup
                  variant="segmented"
                  aria-label="允许执行时段"
                  value={[draft.windowMode]}
                  onValueChange={(next) => {
                    const val = next[0];
                    if (val === "scheduled" || val === "always") {
                      setDraft((prev) => ({ ...prev, windowMode: val }));
                    }
                  }}
                >
                  <Toggle value="scheduled">指定夜间时段</Toggle>
                  <Toggle value="always">全天运行</Toggle>
                </ToggleGroup>
              </div>

              {draft.windowMode === "scheduled" ? (
                <div className="flex flex-wrap items-end gap-2.5">
                  <div className="space-y-1">
                    <span className="block text-xs text-muted-foreground">开始时间</span>
                    <TimePicker
                      data-pmx-work-panel-control="1"
                      ariaLabel="开始时间"
                      value={draft.windowStart}
                      presets={["22:00", "23:00", "00:00", "01:00"]}
                      onValueChange={(next) => setDraft((prev) => ({ ...prev, windowStart: next }))}
                    />
                  </div>
                  <span className="pb-2 text-xs text-muted-foreground">-</span>
                  <div className="space-y-1">
                    <span className="block text-xs text-muted-foreground">结束时间</span>
                    <TimePicker
                      data-pmx-work-panel-control="1"
                      ariaLabel="结束时间"
                      value={draft.windowEnd}
                      presets={["06:00", "07:00", "08:00", "09:00"]}
                      onValueChange={(next) => setDraft((prev) => ({ ...prev, windowEnd: next }))}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {/* Workspace Directory */}
            <div className="space-y-2">
              <label className="space-y-1">
                <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <FolderGit2Icon className="size-3.5 text-primary" />
                  目标项目目录（本地 Git 仓库路径，执行时自动派生独立 Worktree 工作区）
                </span>
                <Input
                  size="sm"
                  data-pmx-work-panel-control="1"
                  data-testid="overnight-workspace-input"
                  value={draft.targetWorkspaceDir}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, targetWorkspaceDir: e.target.value }))
                  }
                  placeholder="例如 D:\Projects\Prismux"
                />
              </label>
              {workspaceOptions.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">快速选择当前项目：</span>
                  {workspaceOptions.slice(0, 5).map((proj) => (
                    <button
                      key={proj.cwd}
                      type="button"
                      data-pmx-work-panel-control="1"
                      onClick={() =>
                        setDraft((prev) => ({ ...prev, targetWorkspaceDir: proj.cwd }))
                      }
                      className="cursor-pointer rounded-md border border-border/75 bg-card/80 px-2 py-0.5 text-xs text-foreground/90 transition-all motion-reduce:transition-none hover:border-primary/50 hover:bg-accent/60 hover:text-foreground active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      {proj.title}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Live Configured Agent Provider & Live Model Selector */}
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    执行代理（仅展示已启用提供方）
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    已启用 {liveConfiguredProviders.length} 项
                  </span>
                </div>
                <div
                  data-testid="overnight-live-provider-list"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {providerOptions.map((prov) => {
                    const active = draft.agentProvider === prov.id;
                    return (
                      <button
                        key={prov.id}
                        type="button"
                        data-testid={`overnight-provider-${prov.id}`}
                        data-pmx-work-panel-control={active ? undefined : "1"}
                        aria-pressed={active}
                        onClick={() =>
                          setDraft((prev) => {
                            const keepsModel =
                              prev.agentModel.trim().length > 0 &&
                              prov.models.some((m) => m.slug === prev.agentModel.trim());
                            return {
                              ...prev,
                              agentProvider: prov.id,
                              agentModel: keepsModel ? prev.agentModel : "",
                            };
                          })
                        }
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-all motion-reduce:transition-none active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          active
                            ? "border-primary/70 bg-primary/15 font-semibold text-foreground shadow-sm ring-1 ring-primary/30"
                            : "border-border/80 bg-card/80 text-foreground/90 hover:border-primary/45 hover:bg-accent/55 hover:text-foreground",
                        )}
                      >
                        {prov.isChief ? (
                          <BotIcon className="size-3.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <AgentBrandLogo
                            provider={prov.brandProvider}
                            size={14}
                            className="shrink-0"
                          />
                        )}
                        <span>{prov.label}</span>
                        {prov.isAntigravity ? (
                          <span
                            data-testid="overnight-provider-antigravity-exempt-badge"
                            className="rounded bg-success/15 px-1.5 py-0.5 text-3xs font-medium text-success-foreground"
                          >
                            Gemini 免签
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {liveConfiguredProviders.length === 0 ? (
                  <div
                    data-testid="overnight-no-live-providers-hint"
                    data-pmx-work-panel-card="1"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs text-muted-foreground"
                  >
                    <span>
                      当前暂无已启用的实时智能体提供方，可先使用「跟随主秘书槽位」或前往配置。
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="overnight-open-providers-settings-btn"
                      data-pmx-work-panel-control="1"
                      onClick={handleOpenProvidersSettings}
                    >
                      前往配置智能体
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">
                  指定模型（实时同步所选提供方已配置模型）
                </span>
                <Select
                  modal={false}
                  value={selectedModelSelectValue}
                  onValueChange={(nextValue) => {
                    if (typeof nextValue !== "string") return;
                    setDraft((prev) => ({
                      ...prev,
                      agentModel: nextValue === OVERNIGHT_DEFAULT_MODEL_SENTINEL ? "" : nextValue,
                    }));
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    data-testid="overnight-agent-model-select"
                    data-pmx-work-panel-control="1"
                    className="w-full"
                  >
                    <SelectValue>
                      <span className="truncate">
                        {trimmedAgentModel.length === 0
                          ? activeProviderOption?.isChief
                            ? "跟随主秘书默认模型"
                            : "跟随提供方默认"
                          : (activeModelOption?.label ?? `已保存：${trimmedAgentModel}`)}
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false} className="max-h-72">
                    <SelectItem value={OVERNIGHT_DEFAULT_MODEL_SENTINEL}>
                      <div className="flex flex-col">
                        <span className="font-medium">
                          {activeProviderOption?.isChief ? "跟随主秘书默认模型" : "跟随提供方默认"}
                        </span>
                        <span className="text-2xs text-muted-foreground">
                          {activeProviderOption?.isChief
                            ? "自动继承主秘书槽位当前配置的执行模型"
                            : `使用 ${activeProviderOption?.label ?? "所选提供方"} 的默认模型`}
                        </span>
                      </div>
                    </SelectItem>
                    {modelOptions.map((model) => (
                      <SelectItem key={model.slug} value={model.slug}>
                        <div className="flex flex-col">
                          <span className="font-medium">{model.label}</span>
                          {model.subtitle ? (
                            <span className="text-2xs text-muted-foreground">{model.subtitle}</span>
                          ) : null}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {activeProviderOption?.isChief
                    ? "当前将继承主秘书槽位的实时引擎与默认模型。"
                    : activeProviderOption && activeProviderOption.models.length > 0
                      ? `已同步 ${activeProviderOption.label} 的 ${activeProviderOption.models.length} 个实时配置模型。`
                      : "当前提供方暂无额外模型清单，将使用提供方默认模型。"}
                </p>
              </div>
            </div>

            {/* AGY Unattended / Unsigned Compliance Warning Strip */}
            {agyCompliance.blocked ? (
              <div
                role="alert"
                data-testid="overnight-agy-compliance-warning"
                data-pmx-work-panel-card="1"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive bg-destructive/10 px-3.5 py-3 text-xs text-foreground"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <ShieldAlertIcon
                    className="mt-0.5 size-4 shrink-0 text-destructive"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-destructive">
                      {agyCompliance.warningTitle}
                    </div>
                    <p className="leading-relaxed text-foreground/90">
                      {agyCompliance.warningMessage}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {firstCompliantProvider ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="overnight-agy-switch-compliant-btn"
                      data-pmx-work-panel-control="1"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          agentProvider: firstCompliantProvider.id,
                          agentModel: "",
                        }))
                      }
                    >
                      改用 {firstCompliantProvider.label}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive-outline"
                    data-testid="overnight-agy-waiver-jump-btn"
                    onClick={handleOpenWaiverSettings}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    需签署免责 · 前往设置
                  </Button>
                </div>
              </div>
            ) : null}

            {/* Oracle Review & Local Worktree Safety Switches */}
            <div className="grid gap-2.5 lg:grid-cols-2">
              <label
                data-pmx-work-panel-card="1"
                className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-border/75 bg-card/75 px-3.5 py-2.5 transition-colors motion-reduce:transition-none hover:border-border"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <BotIcon className="size-3.5 text-primary" />
                    Oracle 只读挑刺审校
                  </div>
                  <div className="text-xs leading-relaxed text-muted-foreground">
                    编码提交后自动启动只读 Oracle 审阅 Diff、单测与安全风险并写入早报
                  </div>
                </div>
                <Switch
                  checked={draft.oracleReviewEnabled}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => ({ ...prev, oracleReviewEnabled: checked }))
                  }
                />
              </label>

              <label
                data-pmx-work-panel-card="1"
                className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-border/75 bg-card/75 px-3.5 py-2.5 transition-colors motion-reduce:transition-none hover:border-border"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <ShieldCheckIcon className="size-3.5 text-success-foreground" />
                    安全保护：仅提交本地隔离 Worktree 分支
                  </div>
                  <div className="text-xs leading-relaxed text-muted-foreground">
                    绝不自动执行 git push，所有改动留在本地独立分支待次日人工审阅合并
                  </div>
                </div>
                <Switch
                  checked={draft.localWorktreeOnlyNoPush}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => ({ ...prev, localWorktreeOnlyNoPush: checked }))
                  }
                />
              </label>
            </div>

            {/* 4-Layer Anti-Loop Circuit Breaker Guardrails */}
            <div
              data-testid="overnight-circuit-breaker-card"
              data-pmx-work-panel-card="1"
              className="space-y-3 rounded-xl border border-border/75 bg-card/75 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-foreground">
                    <ShieldCheckIcon className="size-3.5 text-primary" />
                    <span>防死循环四层熔断护栏</span>
                    {circuitBreakerStatus ? (
                      <Badge
                        variant={
                          circuitBreakerStatus.tripped ||
                          circuitBreakerStatus.pauseRemainingMs > 0 ||
                          Boolean(circuitBreakerStatus.state.lastTripReason)
                            ? "warning"
                            : "success"
                        }
                        size="sm"
                        data-testid="overnight-circuit-breaker-status-badge"
                      >
                        今日 {circuitBreakerStatus.state.dailyRuns}/
                        {circuitBreakerStatus.config.dailyTaskCap} · 连败{" "}
                        {circuitBreakerStatus.state.consecutiveFailures}/
                        {circuitBreakerStatus.config.consecutiveFailureThreshold}
                        {circuitBreakerStatus.pauseRemainingMs > 0
                          ? ` · 暂停剩余 ${Math.ceil(circuitBreakerStatus.pauseRemainingMs / 60000)} 分钟`
                          : ""}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-2xs leading-relaxed text-muted-foreground">
                    限制单任务超时、最大自愈重试、任务间冷却/连败自动暂停与单日任务上限，防止无人值守循环触发上游限流。
                  </p>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="overnight-reset-circuit-breaker-btn"
                  data-pmx-work-panel-control="1"
                  disabled={resettingCircuitBreaker}
                  onClick={() => void handleResetCircuitBreaker()}
                >
                  {resettingCircuitBreaker ? "复位中..." : "手动复位熔断器"}
                </Button>
              </div>
              {circuitBreakerStatus?.state.lastTripReason ? (
                <p
                  role="alert"
                  data-testid="overnight-circuit-breaker-tripped-reason"
                  className="rounded-lg border border-warning/45 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-foreground"
                >
                  {circuitBreakerStatus.state.lastTripReason}
                </p>
              ) : null}
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                <label className="space-y-1">
                  <span className="block text-2xs font-medium text-muted-foreground">
                    单任务超时（分钟，1-60）
                  </span>
                  <Input
                    size="sm"
                    type="number"
                    min={1}
                    max={60}
                    data-testid="overnight-cb-timeout-input"
                    data-pmx-work-panel-control="1"
                    value={draft.cbTaskTimeoutMinutes}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, cbTaskTimeoutMinutes: e.target.value }))
                    }
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-2xs font-medium text-muted-foreground">
                    单任务最大重试（0-5 次）
                  </span>
                  <Input
                    size="sm"
                    type="number"
                    min={0}
                    max={5}
                    data-testid="overnight-cb-retries-input"
                    data-pmx-work-panel-control="1"
                    value={draft.cbMaxRetries}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, cbMaxRetries: e.target.value }))
                    }
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-2xs font-medium text-muted-foreground">
                    任务间冷却（秒，AGY ≥ 30）
                  </span>
                  <Input
                    size="sm"
                    type="number"
                    min={0}
                    max={3600}
                    data-testid="overnight-cb-cooldown-input"
                    data-pmx-work-panel-control="1"
                    value={draft.cbCooldownSeconds}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, cbCooldownSeconds: e.target.value }))
                    }
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-2xs font-medium text-muted-foreground">
                    连败熔断阈值（1-10 次）
                  </span>
                  <Input
                    size="sm"
                    type="number"
                    min={1}
                    max={10}
                    data-testid="overnight-cb-fail-threshold-input"
                    data-pmx-work-panel-control="1"
                    value={draft.cbConsecutiveFailureThreshold}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        cbConsecutiveFailureThreshold: e.target.value,
                      }))
                    }
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-2xs font-medium text-muted-foreground">
                    连败自动暂停（分钟，5-240）
                  </span>
                  <Input
                    size="sm"
                    type="number"
                    min={5}
                    max={240}
                    data-testid="overnight-cb-pause-minutes-input"
                    data-pmx-work-panel-control="1"
                    value={draft.cbTripPauseMinutes}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, cbTripPauseMinutes: e.target.value }))
                    }
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-2xs font-medium text-muted-foreground">
                    单日任务上限（AGY ≤ 20）
                  </span>
                  <Input
                    size="sm"
                    type="number"
                    min={1}
                    max={50}
                    data-testid="overnight-cb-daily-cap-input"
                    data-pmx-work-panel-control="1"
                    value={draft.cbDailyTaskCap}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, cbDailyTaskCap: e.target.value }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="default"
                data-testid="overnight-save-strategy-btn"
                disabled={
                  savingStrategy || agyCompliance.blocked || agyCompliance.hasWildcardSenders
                }
                aria-busy={savingStrategy}
                onClick={() => void handleSaveStrategy()}
              >
                <SaveIcon className="size-3.5" />
                {savingStrategy ? "保存中..." : "保存执行策略"}
              </Button>
              {agyCompliance.blocked ? (
                <span className="text-xs text-destructive">
                  当前所选为未解锁的 Antigravity 内置第三方模型，请改选 Gemini 模型或先签署免责。
                </span>
              ) : agyCompliance.hasWildcardSenders ? (
                <span className="text-xs text-destructive">
                  个人版 Antigravity 禁止通配发件人域名，请改为精确个人邮箱后再保存。
                </span>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </OvernightSectionCard>
  );

  const runsHistorySection = (
    <OvernightSectionCard
      standalone={standalone}
      id="overnight-runs"
      title="运行历史"
      icon={<Clock3Icon className="size-4 text-primary" />}
      className="flex h-full flex-col"
      headerAction={
        <Badge variant={factoryRuns.length > 0 ? "info" : "secondary"} className="text-[10.5px]">
          {factoryRuns.length} 条记录
        </Badge>
      }
    >
      <div data-testid="overnight-runs-section" className="flex flex-1 flex-col gap-3 p-3.5">
        {factoryRuns.length === 0 ? (
          <div
            data-pmx-work-panel-card="1"
            className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/20 px-4 py-10 text-center"
          >
            <span className="inline-flex size-10 items-center justify-center rounded-xl border border-border/70 bg-card/75 text-muted-foreground">
              <MoonStarIcon className="size-5" aria-hidden="true" />
            </span>
            <div className="mt-2.5 text-xs font-semibold text-foreground">暂无夜间工场执行记录</div>
            <div className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
              在左侧「立即执行 /
              试跑」下发任务，或向主秘书发送带夜间执行意图的邮件/指令由主秘书自动排入队列后，即可在此查看隔离
              Worktree 执行进度与早报回执。
            </div>
          </div>
        ) : (
          <div
            className={cn(
              "space-y-2.5",
              standalone
                ? "xl:max-h-[calc(100dvh-18rem)] xl:overflow-y-auto xl:pr-1"
                : "xl:max-h-[40rem] xl:overflow-y-auto xl:pr-1",
            )}
          >
            {factoryRuns.map((run) => {
              const badge = formatOvernightRunStatusBadge(run.status);
              const isRunning = run.status === "queued" || run.status === "running";
              const isRunBusy = busyRunId === run.id;
              const logs = run.logs ?? [];
              const logsOpen = expandedRunLogs[run.id] ?? isRunning;
              const sourceLabel =
                run.source === "manual"
                  ? run.taskId
                    ? "队列任务"
                    : "手动试跑"
                  : run.source === "scheduled"
                    ? "定时调度"
                    : "邮件触发";
              return (
                <div
                  key={run.id}
                  data-testid="overnight-run-row"
                  data-pmx-work-panel-card="1"
                  className="space-y-2 rounded-lg border border-border/50 bg-background/50 px-3 py-2.5 transition-colors motion-reduce:transition-none hover:border-border"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-foreground">
                          {run.subject}
                        </span>
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                        {run.stage && isRunning ? (
                          <Badge data-testid="overnight-run-stage-badge" variant="outline">
                            {formatOvernightExecutionStageLabel(run.stage)}
                          </Badge>
                        ) : null}
                        {run.source ? <Badge variant="secondary">{sourceLabel}</Badge> : null}
                        {run.provider ? <Badge variant="outline">{run.provider}</Badge> : null}
                        {run.reportSent ? <Badge variant="outline">已回发早报</Badge> : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>来源：{run.sender}</span>
                        <span>·</span>
                        <span className="tabular-nums">
                          {formatOvernightTimestamp(run.createdAt)}
                        </span>
                        {run.branchName ? (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/70 px-1.5 py-0.5 font-mono text-2xs text-foreground">
                              <GitBranchIcon className="size-3" />
                              {run.branchName}
                            </span>
                          </>
                        ) : null}
                        {run.changedFilesCount > 0 ? (
                          <span className="tabular-nums">· {run.changedFilesCount} 个文件改动</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {isRunning && daemon.cancelOvernightRun ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive-outline"
                          data-testid="overnight-run-cancel-btn"
                          disabled={isRunBusy}
                          onClick={() => void handleCancelRun(run.id)}
                        >
                          <SquareIcon className="size-3" />
                          取消运行
                        </Button>
                      ) : null}
                      {!isRunning && run.prompt && daemon.retryOvernightRun ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-testid="overnight-run-retry-btn"
                          data-pmx-work-panel-control="1"
                          disabled={isRunBusy}
                          onClick={() => void handleRetryRun(run.id)}
                        >
                          <RotateCcwIcon className="size-3" />
                          重跑
                        </Button>
                      ) : null}
                      {run.serverThreadId ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-testid="overnight-run-open-thread-btn"
                          data-pmx-work-panel-control="1"
                          onClick={() => {
                            const envId =
                              run.serverEnvironmentId ?? primaryEnvironmentId ?? "primary";
                            void navigate({
                              to: "/$environmentId/$threadId",
                              params: {
                                environmentId: envId,
                                threadId: run.serverThreadId!,
                              },
                            });
                          }}
                        >
                          <ExternalLinkIcon className="size-3" />
                          打开实时会话 →
                        </Button>
                      ) : null}
                      {run.deepLink ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-pmx-work-panel-control="1"
                          onClick={() => onOpenExternalUrl(run.deepLink!)}
                        >
                          <ExternalLinkIcon className="size-3" />
                          审查分支
                        </Button>
                      ) : null}
                      {!isRunning && daemon.deleteOvernightRun ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          data-testid="overnight-run-delete-btn"
                          disabled={isRunBusy}
                          aria-label={`删除运行记录 ${run.subject}`}
                          onClick={() => void handleDeleteRun(run.id)}
                        >
                          <Trash2Icon className="size-3" />
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {run.errorMessage &&
                  (run.status === "failed" ||
                    run.status === "blocked_policy" ||
                    run.status === "cancelled") ? (
                    <div className="rounded-lg border border-destructive/35 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                      {run.errorMessage}
                    </div>
                  ) : null}

                  {run.oracleSummary ? (
                    <div className="rounded-lg border border-border/60 bg-muted/35 px-2.5 py-1.5 text-xs leading-relaxed text-foreground/90">
                      <span className="mr-1.5 font-medium" style={PMX_ACCENT_ICON_STYLE}>
                        Oracle 摘要：
                      </span>
                      {run.oracleSummary}
                    </div>
                  ) : null}

                  {run.changedFiles && run.changedFiles.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1">
                      {run.changedFiles.slice(0, 6).map((file) => (
                        <code
                          key={file.path}
                          className="rounded border border-border/60 bg-muted/50 px-1.5 py-0.5 font-mono text-2xs text-foreground"
                        >
                          {file.path} (+{file.additions}/-{file.deletions})
                        </code>
                      ))}
                      {run.changedFiles.length > 6 ? (
                        <span className="text-2xs text-muted-foreground">
                          +{run.changedFiles.length - 6} 个文件
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  {logs.length > 0 ? (
                    <div className="space-y-1.5">
                      <button
                        type="button"
                        data-testid="overnight-run-logs-toggle"
                        onClick={() =>
                          setExpandedRunLogs((prev) => ({ ...prev, [run.id]: !logsOpen }))
                        }
                        className="inline-flex cursor-pointer items-center gap-1 text-2xs font-medium text-muted-foreground hover:text-foreground"
                      >
                        <TerminalIcon className="size-3" />
                        {logsOpen
                          ? `收起执行日志 (${logs.length})`
                          : `展开执行日志 (${logs.length})`}
                      </button>
                      {logsOpen ? (
                        <div
                          data-testid="overnight-run-logs"
                          className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border/65 bg-muted/40 p-2 font-mono text-2xs"
                        >
                          {logs.map((entry) => (
                            <div
                              key={`${run.id}-${entry.timestamp}-${entry.stage}-${entry.message}`}
                              className={cn(
                                "flex items-start gap-2 leading-snug",
                                entry.level === "error"
                                  ? "text-destructive"
                                  : entry.level === "warn"
                                    ? "text-warning"
                                    : "text-foreground/85",
                              )}
                            >
                              <span className="shrink-0 text-muted-foreground tabular-nums">
                                [{formatOvernightExecutionStageLabel(entry.stage)}]
                              </span>
                              <span className="min-w-0 flex-1 break-all">{entry.message}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </OvernightSectionCard>
  );

  if (standalone) {
    return (
      <SidebarInset className="h-dvh min-w-0 flex-1 overflow-hidden">
        <PrismuxStageFrame
          glassZone="workPanels"
          rightPanelOpen={topbarPortal.standaloneRightPanelOpen}
        >
          <div
            id="prismux-overnight-factory"
            data-pmx-overnight-settings-page=""
            data-testid="prismux-overnight-factory-page"
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            {/* Unified Compact Full-Bleed Header Bar with Decoupled Email / Factory Mode Switcher */}
            <header className="flex flex-none flex-wrap items-center justify-between gap-2.5 border-b border-border/65 px-4 py-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <span
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg"
                  style={PMX_ACCENT_BADGE_STYLE}
                >
                  {workspaceViewMode === "email" ? (
                    <MailIcon className="size-4" aria-hidden="true" />
                  ) : (
                    <MoonStarIcon className="size-4" aria-hidden="true" />
                  )}
                </span>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
                    {workspaceViewMode === "email" ? "邮箱管理中心" : "夜间工场"}
                  </h1>
                  {lockedViewMode ? null : workspaceModeSwitcher}
                  <Badge
                    variant={
                      workspaceViewMode === "email"
                        ? draft.emailEnabled
                          ? "success"
                          : "secondary"
                        : draft.enabled
                          ? "success"
                          : "secondary"
                    }
                    className="text-[10.5px]"
                  >
                    {workspaceViewMode === "email"
                      ? draft.emailEnabled
                        ? "独立收信中"
                        : "已关闭"
                      : draft.enabled
                        ? "夜间值守中"
                        : "默认关闭"}
                  </Badge>
                  {!daemonReady ? (
                    <Badge variant="warning" className="text-[10.5px]">
                      Daemon 离线
                    </Badge>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {workspaceViewMode === "email" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-pmx-work-panel-control="1"
                    disabled={detectingEnv}
                    aria-busy={detectingEnv}
                    onClick={() => void loadAll(false, true)}
                  >
                    <SearchCheckIcon
                      className={cn(
                        "size-3.5",
                        detectingEnv && "animate-pulse motion-reduce:animate-none",
                      )}
                    />
                    {detectingEnv ? "检测中..." : "重新检测环境"}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-pmx-work-panel-control="1"
                  disabled={loading}
                  aria-busy={loading}
                  onClick={() => void loadAll(false)}
                >
                  <RefreshCwIcon
                    className={cn("size-3.5", loading && "animate-spin motion-reduce:animate-none")}
                  />
                  刷新
                </Button>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost-muted"
                        size="icon-sm"
                        data-testid="overnight-factory-close-button"
                        onClick={() => void navigateToMainApp()}
                        aria-label="关闭当前工作面板"
                      />
                    }
                  >
                    <XIcon className="size-4" />
                  </TooltipTrigger>
                  <TooltipPopup side="bottom" sideOffset={6}>
                    返回主会话 (Esc)
                  </TooltipPopup>
                </Tooltip>
              </div>
            </header>

            {/* Decoupled Full-Bleed Workspace Body */}
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 scrollbar-gutter-both">
              {workspaceViewMode === "email" ? (
                <div
                  data-testid="prismux-email-panel"
                  className="flex w-full min-w-0 flex-col gap-4"
                >
                  {alertBanners}
                  {emailKpiStrip}
                  <div data-testid="overnight-mail-band" className="w-full min-w-0">
                    {mailBindingSection}
                  </div>
                  <div className="grid w-full min-w-0 grid-cols-1 items-stretch gap-4 xl:grid-cols-12">
                    <div className="flex min-w-0 flex-col xl:col-span-7">{emailRoutingSection}</div>
                    <div className="flex min-w-0 flex-col xl:col-span-5">{emailInboxSection}</div>
                  </div>
                </div>
              ) : (
                <div
                  data-testid="prismux-factory-panel"
                  className="flex w-full min-w-0 flex-col gap-4"
                >
                  {alertBanners}
                  {kpiStrip}

                  <div
                    data-testid="overnight-workbench-grid"
                    className="grid w-full min-w-0 grid-cols-1 items-stretch gap-4 xl:grid-cols-12"
                  >
                    <div className="flex min-w-0 flex-col xl:col-span-7">
                      {taskWorkbenchSection}
                    </div>
                    <div className="flex min-w-0 flex-col xl:col-span-5">{runsHistorySection}</div>
                  </div>

                  <div data-testid="overnight-strategy-band" className="w-full min-w-0">
                    {strategySection}
                  </div>
                </div>
              )}
            </div>
          </div>
        </PrismuxStageFrame>
      </SidebarInset>
    );
  }

  if (workspaceViewMode === "email") {
    return (
      <SettingsSection id="prismux-email-channel" title="主秘书邮箱通道、发件人白名单与入站记录">
        <div
          id="prismux-overnight-factory"
          data-pmx-overnight-settings-page=""
          data-testid="prismux-email-panel"
          className="space-y-4 px-4 py-4"
        >
          {alertBanners}
          {emailKpiStrip}
          <div data-testid="overnight-mail-band" className="w-full min-w-0">
            {mailBindingSection}
          </div>
          <div className="grid w-full min-w-0 grid-cols-1 items-stretch gap-4 xl:grid-cols-12">
            <div className="flex min-w-0 flex-col xl:col-span-7">{emailRoutingSection}</div>
            <div className="flex min-w-0 flex-col xl:col-span-5">{emailInboxSection}</div>
          </div>
        </div>
      </SettingsSection>
    );
  }

  return (
    <SettingsPageContainer className="gap-4">
      <div
        id="prismux-overnight-factory"
        data-pmx-overnight-settings-page=""
        data-testid="prismux-factory-panel"
        className="flex w-full min-w-0 flex-col gap-4"
      >
        {alertBanners}
        {kpiStrip}

        <div
          data-testid="overnight-workbench-grid"
          className="grid w-full min-w-0 grid-cols-1 items-stretch gap-4 xl:grid-cols-12"
        >
          <div className="flex min-w-0 flex-col xl:col-span-7">{taskWorkbenchSection}</div>
          <div className="flex min-w-0 flex-col xl:col-span-5">{runsHistorySection}</div>
        </div>

        <div data-testid="overnight-strategy-band" className="w-full min-w-0">
          {strategySection}
        </div>
      </div>
    </SettingsPageContainer>
  );
}

export function PrismuxOvernightFactorySettingsPage({
  standalone,
  initialViewModeOverride,
  lockedViewMode,
  daemonOverride,
  daemonReadyOverride,
  daemonBaseUrlOverride,
  serverProvidersOverride,
  settingsOverride,
  waiverOverride,
  chiefProviderOverride,
  initialSnapshotOverride,
  initialRunsOverride,
  initialTasksOverride,
  initialMailSetupExpandedOverride,
  workspaceOptionsOverride,
  onOpenExternalUrl,
}: PrismuxOvernightFactorySettingsPageProps = {}) {
  const locationInfo = useLocation({
    select: (loc) => ({ pathname: loc.pathname, hash: loc.hash }),
  });
  const isStandaloneWorkPanel = standalone ?? locationInfo.pathname === "/overnight-factory";
  const normalizedRouteHash = locationInfo.hash.replace(/^#/, "").toLowerCase();
  const resolvedInitialViewMode: OvernightWorkspaceViewMode =
    initialViewModeOverride ??
    (normalizedRouteHash === "email" ||
    normalizedRouteHash === "email-routing" ||
    normalizedRouteHash === "email-routing-policy"
      ? "email"
      : "factory");
  const runtime = useOptionalPrismuxRuntime();
  const projects = useProjects();
  const liveServerProviders = useAtomValue(primaryServerProvidersAtom);
  const primarySettings = usePrimarySettings();
  const liveWaiver = useSubscriptionWaiverState(runtime?.daemon ?? prismuxDaemonClient);

  const daemon = daemonOverride ?? runtime?.daemon ?? prismuxDaemonClient;
  const daemonReady = daemonReadyOverride ?? runtime?.daemonInfo.ready ?? false;
  const daemonBaseUrl =
    daemonBaseUrlOverride ??
    runtime?.daemonInfo.baseUrl ??
    prismuxDaemonClient.getCachedConnectionInfo().baseUrl;
  const serverProviders = serverProvidersOverride ?? liveServerProviders;
  const settings = settingsOverride !== undefined ? settingsOverride : primarySettings;
  const waiver = waiverOverride ?? liveWaiver;
  const chiefProvider = chiefProviderOverride ?? runtime?.chiefProvider ?? "";
  const workspaceOptions =
    workspaceOptionsOverride ??
    projects
      .filter((p) => p.archivedAt === null && !p.isScratch && !isChiefWorkspaceProject(p))
      .map((p) => ({
        title: p.title,
        cwd: p.workspaceRoot,
      }));

  return (
    <PrismuxOvernightFactoryShell
      standalone={isStandaloneWorkPanel}
      initialViewMode={resolvedInitialViewMode}
      {...(lockedViewMode !== undefined ? { lockedViewMode } : {})}
      daemon={daemon}
      daemonReady={daemonReady}
      daemonBaseUrl={daemonBaseUrl}
      serverProviders={serverProviders}
      settings={settings}
      waiver={waiver}
      chiefProvider={chiefProvider}
      {...(initialSnapshotOverride !== undefined ? { initialSnapshotOverride } : {})}
      {...(initialRunsOverride !== undefined ? { initialRunsOverride } : {})}
      {...(initialTasksOverride !== undefined ? { initialTasksOverride } : {})}
      {...(initialMailSetupExpandedOverride !== undefined
        ? { initialMailSetupExpandedOverride }
        : {})}
      workspaceOptions={workspaceOptions}
      onOpenExternalUrl={onOpenExternalUrl ?? defaultOpenExternalUrl}
    />
  );
}

/**
 * Dedicated Chief Secretary Email Channel settings view embedded inside `/settings/memory#email`,
 * completely decoupled from the Nightly Factory execution workbench.
 */
export function PrismuxEmailChannelSettingsSection(
  props: Omit<PrismuxOvernightFactorySettingsPageProps, "standalone" | "lockedViewMode"> = {},
) {
  return (
    <PrismuxOvernightFactorySettingsPage
      {...props}
      standalone={false}
      lockedViewMode="email"
      initialViewModeOverride="email"
    />
  );
}
